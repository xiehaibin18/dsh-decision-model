import { describe, test, expect, afterEach, beforeEach } from 'bun:test'
import { mkdtemp, readFile, writeFile, stat, rm, realpath } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  PROTOCOL_DEFAULTS,
  API_BASE,
  PROFILE_ID,
  type ProfileInput,
  type DecisionProtocol,
  type DecisionSlotDescriptor,
} from '../src/shared/contracts.js'
import { DecisionService } from '../src/server/service.js'
import { storeKey, resolveKey, type Credentials } from '../src/server/credentials.js'
import { createRoutes } from '../src/server/routes.js'
import { apply } from '../src/server/index.js'
import { matches } from '../src/client/bundle.js'
let dir: string, root: string
beforeEach(async () => {
  root = await realpath(tmpdir())
  dir = await mkdtemp(join(root, 'decision-model-test-'))
})
afterEach(async () => {
  const path = await realpath(dir)
  if (path === dir && dirname(path) === root && path.startsWith(join(root, 'decision-model-test-')))
    await rm(path, { recursive: true })
})
const file = (name = 'decision-model') => join(dir, name + '.settings.json')
const secret = 'sk-Private-Test-Key'
const slot: DecisionSlotDescriptor = {
  id: 'review',
  label: 'Review',
  supportedProtocols: ['openai-decisions'],
}
function input(protocol: DecisionProtocol = 'openai-decisions'): ProfileInput {
  const { label, endpoint, model } = PROTOCOL_DEFAULTS[protocol]
  return { id: protocol, name: label, endpoint, model, protocol, auth: { kind: 'record' }, apiKey: secret }
}
function fixture() {
  const records = new Map<string, { kind: string; key: string }>()
  let writes = 0
  const c: Credentials = {
    async readRecord(k) {
      return records.get(k)
    },
    async describeRecord() {
      return { writable: true }
    },
    async modifyRecord(k, fn) {
      writes++
      records.set(k, await fn())
    },
    async deleteRecord(k) {
      records.delete(k)
    },
    async resolve(ref) {
      return ref === 'API_TOKEN' ? { value: secret } : undefined
    },
  }
  return { records, c, count: () => writes, open: () => new DecisionService(dir, () => c) }
}
const review = 'decision-review',
  ptc = 'ptc-tool-discovery'
async function legacy(
  activeProfileId = 'google-decisions',
  jev: unknown = { ...input('google-decisions'), enabled: true },
) {
  const data = {
    profiles: [
      { ...input(), kind: 'decision' },
      { ...input('google-decisions'), kind: 'decision' },
      { id: 'remote', kind: 'llm', apiKey: 'other-key' },
    ],
    activeProfileId,
  }
  const texts = [JSON.stringify(data), JSON.stringify({ jev })] as const
  await Promise.all([writeFile(file(review), texts[0]), writeFile(file(ptc), texts[1])])
  return texts
}
describe('settings and credentials', () => {
  test('a managed key cannot follow a new protocol or origin without explicit replacement or clearing', async () => {
    const f = fixture(),
      svc = f.open(),
      p = input()
    await svc.upsertProfile(p)
    const edit = { ...p, apiKey: '' }
    await svc.upsertProfile({ ...edit, endpoint: 'https://API.openai.com:443/another-path' })
    const message = 'Changing protocol or endpoint origin requires a new API key or clearing the stored key'
    for (const endpoint of [
      'https://other.example/v1',
      'http://api.openai.com',
      'https://api.openai.com:444',
    ])
      await expect(svc.upsertProfile({ ...edit, endpoint })).rejects.toThrow(message)
    await expect(svc.upsertProfile({ ...edit, protocol: 'google-decisions' })).rejects.toThrow(message)
    const changed = { ...edit, endpoint: 'https://other.example' }
    await expect(svc.upsertProfile({ ...changed, auth: { kind: 'env', ref: 'API_TOKEN' } })).rejects.toThrow(
      message,
    )
    await expect(new DecisionService(dir).upsertProfile(changed)).rejects.toThrow(message)
    expect(f.records.get('decision-model/' + p.id)?.key).toBe(secret)
    await svc.upsertProfile({ ...changed, apiKey: 'replacement' })
    expect(f.records.get('decision-model/' + p.id)?.key).toBe('replacement')
    await svc.upsertProfile({ ...edit, clearApiKey: true })
    expect(f.records.size).toBe(0)
    await svc.upsertProfile(changed)
  })
  test('invalid saves never write or delete credentials', async () => {
    const f = fixture(),
      svc = f.open(),
      p = input()
    await svc.upsertProfile(p)
    let deletes = 0
    f.c.deleteRecord = async () => {
      deletes++
    }
    for (const bad of [
      { id: '!' },
      { name: ' ' },
      { model: '' },
      { protocol: 'unknown' },
      { endpoint: 'bad' },
      { auth: { kind: 'env', ref: '!' } },
    ]) {
      for (const edit of [{ apiKey: 'replacement' }, { apiKey: '', clearApiKey: true }])
        await expect(svc.upsertProfile({ ...p, ...bad, ...edit } as ProfileInput)).rejects.toThrow()
    }
    await expect(svc.upsertProfile({ ...p, apiKey: 'bad key' })).rejects.toThrow()
    await expect(svc.upsertProfile({ ...p, clearApiKey: true })).rejects.toThrow()
    expect(f.count()).toBe(1)
    expect(deletes).toBe(0)
  })
  test('deletion requires managed storage only for record profiles', async () => {
    const f = fixture(),
      svc = f.open(),
      p = input()
    await svc.upsertProfile(p)
    await svc.setDefaultProfile(p.id)
    const before = await readFile(file(), 'utf8')
    delete f.c.deleteRecord
    for (const service of [svc, new DecisionService(dir)]) {
      await expect(service.deleteProfile(p.id)).rejects.toThrow(
        'Credential store unavailable; cannot delete managed credential',
      )
      expect((await service.getPublicSnapshot()).defaultProfileId).toBe(p.id)
    }
    expect(await readFile(file(), 'utf8')).toBe(before)
    expect(f.records.size).toBe(1)
    await svc.upsertProfile({ ...p, id: 'env', apiKey: '', auth: { kind: 'env', ref: 'API_TOKEN' } })
    await svc.deleteProfile('env')
  })
  test('strict profile validation and serialized atomic writes', async () => {
    const { open, records } = fixture(),
      svc = open()
    const p = input()
    for (const bad of ['0id', 'A', 'a_', 'a/', 'a'.repeat(65), ''])
      await expect(svc.upsertProfile({ ...p, id: bad })).rejects.toThrow()
    for (const endpoint of ['https://user:pass@host', 'http://user@host', 'file:///host', 'invalid'])
      await expect(svc.upsertProfile({ ...p, endpoint })).rejects.toThrow()
    for (const apiKey of ['bad key', 'bad\nkey', '你好', '  '])
      await expect(svc.upsertProfile({ ...p, apiKey })).rejects.toThrow()
    await expect(
      svc.upsertProfile({ ...p, auth: { kind: 'env', ref: '1BAD' }, apiKey: '' }),
    ).rejects.toThrow()
    await Promise.all([
      svc.upsertProfile({ ...p, apiKey: ' ' + secret + ' ' }),
      svc.upsertProfile({ ...p, id: 'a'.repeat(64) }),
    ])
    await svc.upsertProfile({ ...p, apiKey: '', name: 'Renamed' })
    expect(records.get('decision-model/' + p.id)?.key).toBe(secret)
    const text = await readFile(file(), 'utf8')
    expect(text).not.toContain(secret)
    expect(text).not.toContain('apiKey')
    expect((await stat(file())).mode & 0o777).toBe(0o600)
    const snap = await open().getPublicSnapshot()
    expect(snap.profiles.length).toBe(2)
    expect(snap.profiles[0]).toMatchObject({ hasCredential: true, writable: true, name: 'Renamed' })
    expect(JSON.stringify(snap)).not.toContain(secret)
    await svc.upsertProfile({ ...p, apiKey: '', clearApiKey: true })
    expect(records.has('decision-model/' + p.id)).toBe(false)
  })
  test('provider authoritative, environment fallback only if absent, exact readback', async () => {
    const { c } = fixture()
    const p: ProfileInput = { ...input(), auth: { kind: 'env', ref: 'API_TOKEN' } }
    expect(await resolveKey(c, p)).toBe(secret)
    const ref = 'DSH_TEST_DECISION_MODEL_KEY'
    process.env[ref] = 'ambient'
    try {
      p.auth = { kind: 'env', ref }
      expect(await resolveKey(c, p)).toBeUndefined()
      expect(await resolveKey(undefined, p)).toBe('ambient')
    } finally {
      delete process.env[ref]
    }
    c.readRecord = async () => ({ kind: 'api-key', key: secret + ' ' })
    await expect(storeKey(c, 'a', secret)).rejects.toThrow()
  })
})
describe('read-only stage 1', () => {
  test('review-first records use explicit or sanitized legacy IDs, even after a late mount', async () => {
    const f = fixture(),
      p = { ...input(), kind: 'decision', apiKey: '' }
    await writeFile(
      file(review),
      JSON.stringify({
        profiles: [
          { ...p, id: 'My_Model', credentialStored: true },
          { ...p, id: 'other', credentialKeyId: 'explicit' },
        ],
      }),
    )
    let provider: Credentials | undefined
    const svc = new DecisionService(dir, () => provider)
    await svc.ready()
    expect(svc.getMigrationReceipt(review)).toBeUndefined()
    provider = f.c
    f.records.set('decision-review/my-model', { kind: 'api-key', key: secret })
    await svc.retryMigration()
    expect(svc.getMigrationReceipt(review)).toBeUndefined()
    f.records.set('decision-review/explicit', { kind: 'api-key', key: 'other-secret' })
    await svc.retryMigration()
    expect(f.records.get('decision-model/my-model')?.key).toBe(secret)
    expect(f.records.get('decision-model/other')?.key).toBe('other-secret')
    expect(f.count()).toBe(2)
    expect(svc.getMigrationReceipt(review)).toMatchObject({
      verifiedCredentialProfileIds: ['My_Model', 'other'],
    })
    expect((await svc.getPublicSnapshot()).profiles).toHaveLength(2)
    expect(await readFile(file(), 'utf8')).not.toContain(secret)
  })
  for (const restart of [false, true])
    test('partial imports retry in place on ' + (restart ? 'restart' : 'retryMigration'), async () => {
      await legacy('google-decisions', input('typesafe-system-one'))
      const f = fixture(),
        read = f.c.readRecord!
      f.c.readRecord = async (id) => (id.endsWith('/openai-decisions') ? read(id) : undefined)
      const svc = f.open()
      const before = await svc.getPublicSnapshot()
      expect(before.migration.sources).toEqual({})
      expect(before.profiles).toHaveLength(3)
      for (const id of [review, ptc]) {
        svc.registerSlot({ ...slot, id })
        await svc.setSlotSelection(id, { mode: 'custom' })
      }
      f.c.readRecord = read
      const next = restart ? f.open() : svc
      if (!restart) await next.retryMigration()
      const after = await next.getPublicSnapshot()
      expect(after.profiles.map((p) => p.id)).toEqual(before.profiles.map((p) => p.id))
      expect(after.slotBindings).toEqual({ [review]: { mode: 'custom' }, [ptc]: { mode: 'custom' } })
      expect(after.migration.pending).toBeUndefined()
      expect(after.warnings).toEqual([])
      expect(next.getMigrationReceipt(review)).toMatchObject({
        verifiedCredentialProfileIds: [input().id, 'google-decisions'],
      })
      expect(next.getMigrationReceipt(ptc)).toMatchObject({ credentialVerified: true })
      expect(f.count()).toBe(5)
    })
  test('an unavailable review record is not an empty key for JEV to fill', async () => {
    const f = fixture(),
      p = input()
    await writeFile(
      file(review),
      JSON.stringify({ profiles: [{ ...p, kind: 'decision', apiKey: '', credentialStored: true }] }),
    )
    await writeFile(file(ptc), JSON.stringify({ jev: p }))
    const svc = f.open()
    await svc.ready()
    expect(svc.getMigrationReceipt(ptc)).toMatchObject({ importedProfileId: p.id + '-2' })
    f.records.set('decision-review/' + p.id, { kind: 'api-key', key: 'review-only' })
    await svc.retryMigration()
    expect(f.records.get('decision-model/' + p.id)?.key).toBe('review-only')
    expect(f.records.get('decision-model/' + p.id + '-2')?.key).toBe(secret)
  })
  test('reuses matching JEV, follows active model and never reruns', async () => {
    const texts = await legacy(),
      f = fixture(),
      svc = f.open()
    await svc.ready()
    const snapshot = await svc.getPublicSnapshot()
    expect(snapshot.profiles.map((p) => p.id)).toEqual(['openai-decisions', 'google-decisions'])
    expect(snapshot.defaultProfileId).toBe('google-decisions')
    expect(snapshot.slotBindings).toEqual({ [review]: { mode: 'default' }, [ptc]: { mode: 'default' } })
    expect(svc.getMigrationReceipt(review)).toMatchObject({
      verifiedCredentialProfileIds: ['openai-decisions', 'google-decisions'],
    })
    expect(svc.getMigrationReceipt(ptc)).toMatchObject({
      credentialVerified: true,
      importedProfileId: 'google-decisions',
    })
    const n = f.count(),
      before = await readFile(file(), 'utf8')
    expect(before).not.toContain(secret)
    expect(await f.open().getPublicSnapshot()).toEqual(snapshot)
    expect(f.count()).toBe(n)
    expect(await readFile(file(), 'utf8')).toBe(before)
    expect(await Promise.all([readFile(file(review), 'utf8'), readFile(file(ptc), 'utf8')])).toEqual([
      ...texts,
    ])
  })
  for (const active of ['remote', 'session'])
    test('custom ' + active + ' and different keys do not merge', async () => {
      await legacy(active, { ...input(), apiKey: 'alternative', enabled: false })
      const f = fixture(),
        s = await f.open().getPublicSnapshot()
      expect(s.slotBindings[review]).toEqual({ mode: 'custom' })
      expect(s.defaultProfileId).toEqual('openai-decisions')
      expect(s.slotBindings[ptc]).toEqual({ mode: 'profile', profileId: 'openai-decisions-2' })
      expect(f.records.get('decision-model/openai-decisions-2')?.key).toBe('alternative')
    })
  test('sanitizes collisions and preserves existing default', async () => {
    const f = fixture(),
      svc = f.open()
    await svc.upsertProfile(input())
    await svc.setDefaultProfile(input().id)
    const names = ['2.invalid', '2 invalid', 'z'.repeat(90)]
    await writeFile(
      file(review),
      JSON.stringify({
        activeProfileId: names[1],
        profiles: names.map((id) => ({ ...input(), kind: 'decision', id })),
      }),
    )
    const s = await f.open().getPublicSnapshot()
    expect(s.profiles.every((p) => PROFILE_ID.test(p.id))).toBe(true)
    expect(new Set(s.profiles.map((p) => p.id)).size).toBe(4)
    expect(s.defaultProfileId).toBe(input().id)
    expect(s.slotBindings[review]).toEqual({ mode: 'profile', profileId: s.profiles[2]!.id })
  })
  test('late credentials trigger migration once without duplicating profiles', async () => {
    await legacy()
    const f = fixture()
    let credentials: Credentials | undefined, svc!: DecisionService, mount!: () => void
    await apply({
      get: ((key: string) => (key === 'profileContext' ? { dir } : credentials)) as Parameters<
        typeof apply
      >[0]['get'],
      provide(_, service) {
        svc = service
        return () => {}
      },
      effect: (fn) => fn(),
      inject(deps, fn) {
        if (deps.includes('credentials')) mount = () => fn({} as Parameters<typeof fn>[0])
      },
    })
    expect(svc.getMigrationReceipt(review)).toBeUndefined()
    expect(svc.getMigrationReceipt(ptc)).toBeUndefined()
    expect((await svc.getPublicSnapshot()).profiles).toHaveLength(0)
    const changed = new Promise<void>((resolve) => svc.onChange(resolve))
    credentials = f.c
    mount()
    await changed
    expect(svc.getMigrationReceipt(review)).toMatchObject({
      verifiedCredentialProfileIds: ['openai-decisions', 'google-decisions'],
    })
    expect(svc.getMigrationReceipt(ptc)).toMatchObject({ credentialVerified: true })
    const writes = f.count()
    await svc.retryMigration()
    expect(f.count()).toBe(writes)
    const snapshot = await svc.getPublicSnapshot()
    expect(snapshot.profiles.map((p) => p.id)).toEqual(['openai-decisions', 'google-decisions'])
    for (const p of snapshot.profiles) expect(f.records.get('decision-model/' + p.id)?.key).toBe(secret)
    expect(await f.open().getPublicSnapshot()).toEqual(snapshot)
  })
  test('verified review IDs retain the legacy spelling after reload', async () => {
    const id = 'My_OpenAI_Decision',
      f = fixture()
    await writeFile(file(review), JSON.stringify({ profiles: [{ ...input(), kind: 'decision', id }] }))
    await f.open().ready()
    const svc = f.open()
    await svc.ready()
    expect(svc.getMigrationReceipt(review)).toMatchObject({
      importedProfileMap: { [id]: 'my-openai-decision' },
      verifiedCredentialProfileIds: [id],
    })
    expect(f.records.get('decision-model/my-openai-decision')?.key).toBe(secret)
  })
  for (const mode of ['readonly', 'mismatch', 'throw'])
    test('safe migration: ' + mode, async () => {
      await legacy('session', { ...input('typesafe-system-one'), enabled: true })
      const { c } = fixture()
      if (mode === 'readonly') c.describeRecord = async () => ({ writable: false })
      if (mode === 'mismatch') c.readRecord = async () => ({ kind: 'api-key', key: 'wrong' })
      if (mode === 'throw')
        c.modifyRecord = async () => {
          throw Error(secret)
        }
      const svc = new DecisionService(dir, () => c),
        s = await svc.getPublicSnapshot()
      expect(s.warnings.length).toBeGreaterThan(0)
      expect(JSON.stringify(s)).not.toContain(secret)
      expect(svc.getMigrationReceipt(review)).toBeUndefined()
      expect(svc.getMigrationReceipt(ptc)).toBeUndefined()
      expect(s.migration.pending?.[review]).toMatchObject({ verifiedCredentialProfileIds: [] })
      expect(s.migration.pending?.[ptc]).toMatchObject({
        credentialVerified: false,
        importedProfileId: 'typesafe-system-one',
      })
      expect(s.slotBindings[ptc]).toEqual({ mode: 'profile', profileId: 'typesafe-system-one' })
    })
})
test('slot registration, compatibility, explicit and unavailable modes', async () => {
  const svc = fixture().open()
  let changes = 0
  const off = svc.onChange(() => changes++),
    binding = svc.bindSlot(slot)
  expect(await binding.resolve()).toMatchObject({ reason: 'no-default-profile' })
  await svc.upsertProfile(input('google-decisions'))
  await svc.setDefaultProfile('google-decisions')
  expect(await binding.resolve()).toMatchObject({ reason: 'incompatible-protocol' })
  await expect(
    svc.setSlotSelection(slot.id, { mode: 'profile', profileId: 'google-decisions' }),
  ).rejects.toThrow()
  await svc.upsertProfile({ ...input(), apiKey: '' })
  await svc.setDefaultProfile(input().id)
  expect(await binding.resolve()).toMatchObject({ reason: 'missing-credential' })
  await svc.upsertProfile(input())
  expect(await binding.resolve()).toMatchObject({ mode: 'shared', source: 'default', apiKey: secret })
  await svc.setSlotSelection(slot.id, { mode: 'custom' })
  expect(await binding.resolve()).toEqual({ mode: 'custom' })
  await svc.setSlotSelection(slot.id, { mode: 'profile', profileId: input().id })
  expect(await binding.resolve()).toMatchObject({ source: 'profile' })
  await svc.deleteProfile(input().id)
  expect(await binding.resolve()).toMatchObject({ reason: 'profile-not-found' })
  binding.dispose()
  off()
  expect(changes).toBeGreaterThan(5)
  expect((await svc.getPublicSnapshot()).slots).toEqual([])
})
test('bundle visibility', () => {
  const subject = {
    kind: 'bundle',
    pkg: { name: 'pkg', enabled: true, rows: [{ rowId: 'r', enabled: true }] },
  }
  expect(matches(slot, subject)).toBe(false)
  expect(matches({ ...slot, rowId: 'r' }, subject)).toBe(true)
  expect(matches({ ...slot, packageName: 'pkg', renderInPluginSettings: false }, subject)).toBe(false)
  expect(matches({ ...slot, packageName: 'pkg' }, subject)).toBe(true)
  const both = { ...slot, packageName: 'pkg', rowId: 'r' }
  expect(matches(both, subject)).toBe(true)
  expect(matches({ ...both, packageName: 'another' }, subject)).toBe(false)
  expect(matches({ ...both, rowId: 'missing' }, subject)).toBe(false)
  subject.pkg.rows[0]!.enabled = false
  expect(matches(both, subject)).toBe(false)
})
for (const protocol of Object.keys(PROTOCOL_DEFAULTS) as DecisionProtocol[])
  test('smoke ' + protocol, async () => {
    const { c } = fixture(),
      p = input(protocol)
    const predicate = protocol === 'openai-decisions'
    const type = predicate ? 'predicate' : 'noul'
    const answers = (score: unknown, name = 'greeting', kind = type) =>
      predicate ? [{ name, type: kind, probability: score }] : { [name]: { type: kind, noul: score } }
    let request: RequestInit = {},
      response: unknown = answers(0.95)
    const svc = new DecisionService(
      dir,
      () => c,
      async (url, init) => {
        request = init
        return Response.json({ answers: response })
      },
    )
    await svc.upsertProfile(p)
    expect((await svc.testProfile(p.id)).ok).toBe(true)
    expect(request.method).toBe('POST')
    expect(request.signal).toBeDefined()
    expect(request.headers).toMatchObject(
      protocol === 'google-decisions' ? { 'x-goog-api-key': secret } : { Authorization: 'Bearer ' + secret },
    )
    const q = JSON.parse(String(request.body)).questions
    expect(Object.keys(q)).toHaveLength(1)
    expect(q[0]?.type ?? q.greeting.type).toBe(protocol === 'openai-decisions' ? 'predicate' : 'noul')
    for (const bad of [
      null,
      [],
      {},
      answers(1, 'other'),
      answers(1, 'greeting', predicate ? 'noul' : 'predicate'),
      answers(undefined),
      predicate ? [{ name: 'greeting', type, noul: 0.95 }] : { greeting: { type, probability: 0.95 } },
      answers('1'),
      answers(-0.1),
      answers(1.1),
      answers(Infinity),
    ]) {
      response = bad
      expect((await svc.testProfile(p.id)).ok).toBe(false)
    }
    for (const value of [0, 1]) {
      response = answers(value)
      expect((await svc.testProfile(p.id)).ok).toBe(true)
    }
  })
test('HTTP lifecycle, size limit and secret redaction', async () => {
  const { c, records } = fixture()
  const svc = new DecisionService(
    dir,
    () => c,
    async () =>
      Response.json({ answers: [{ name: 'greeting', type: 'predicate', probability: 1 }], echo: secret }),
  )
  svc.registerSlot(slot)
  const routes = createRoutes(svc)
  async function call(action: string, body?: unknown, status = 200) {
    const path = API_BASE + '/' + action,
      route = routes.find((r) => r.path === path)!
    const r = await route.fetch(
      new Request('http://localhost' + path, body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    )
    expect(r.headers.get('Cache-Control')).toBe('no-store')
    expect(r.status).toBe(status)
    const text = await r.text()
    expect(text).not.toContain(secret)
    return JSON.parse(text)
  }
  const profile = input(),
    profileId = profile.id
  await call('save-profile', { profile })
  await call('set-default', { profileId })
  await call('set-slot', { slotId: slot.id, selection: { mode: 'profile', profileId } })
  expect((await call('test-profile', { profileId })).ok).toBe(true)
  expect((await call('config')).profiles[0].hasCredential).toBe(true)
  await call('save-profile', { profile: { ...profile, endpoint: 'https://user:pwd@host' } }, 400)
  await call('save-profile', { data: 'x'.repeat(65536) }, 413)
  await call('delete-profile', { profileId })
  expect(records.size).toBe(0)
  expect((await call('config')).profiles).toEqual([])
  c.modifyRecord = async () => {
    throw Error(secret)
  }
  await call('save-profile', { profile }, 500)
})
test('Cordis provides ready service and cleans up buffered routes', async () => {
  let mounted = false,
    count = 0
  const dispose: Array<() => void> = [],
    effect = (fn: () => () => void) => dispose.push(fn())
  await apply({
    get: ((key: string) => (key === 'profileContext' ? { dir } : undefined)) as Parameters<
      typeof apply
    >[0]['get'],
    provide(key, service) {
      expect(key).toBe('decisionModel')
      mounted = true
      return () => {
        mounted = false
      }
    },
    effect,
    inject(deps, fn) {
      fn({
        effect,
        connection: {
          fetch: {
            register(r) {
              expect(r.requestBody).toBe('buffered')
              count++
              return () => {
                count--
              }
            },
          },
        },
      })
    },
  })
  expect(mounted).toBe(true)
  expect(count).toBe(6)
  dispose.reverse().forEach((f) => f())
  expect(count).toBe(0)
  expect(mounted).toBe(false)
})

test('delayed JEV import fills an empty matching key without duplicating the profile', async () => {
  const f = fixture(),
    original = f.open()
  await original.upsertProfile({ ...input(), apiKey: '' })
  await writeFile(file(ptc), JSON.stringify({ jev: { ...input(), enabled: true } }))
  const s = await f.open().getPublicSnapshot()
  expect(s.profiles).toHaveLength(1)
  expect(s.profiles[0]?.hasCredential).toBe(true)
  expect(s.slotBindings[ptc]).toEqual({ mode: 'profile', profileId: 'openai-decisions' })
})
test('invalid stored endpoint is never contacted, even with a valid credential', async () => {
  const f = fixture(),
    svc = f.open()
  await svc.upsertProfile(input())
  await svc.setDefaultProfile(input().id)
  const data = JSON.parse(await readFile(file(), 'utf8'))
  data.profiles[0].endpoint = 'file:///invalid'
  data.profiles[0].apiKey = secret
  await writeFile(file(), JSON.stringify(data))
  const next = f.open()
  next.registerSlot(slot)
  expect(await next.resolveSlot(slot.id)).toMatchObject({ reason: 'invalid-endpoint' })
  await expect(next.testProfile(input().id)).rejects.toThrow()
  expect(JSON.stringify(await next.getPublicSnapshot())).not.toContain(secret)
})
test('HTTP failures do not disclose upstream content and custom defaults need no key', async () => {
  const { c } = fixture()
  const svc = new DecisionService(
    dir,
    () => c,
    async () => new Response(secret, { status: 403 }),
  )
  await svc.upsertProfile(input())
  expect(await svc.testProfile(input().id)).toEqual({ ok: false, message: 'HTTP 403' })
  const binding = svc.bindSlot({ ...slot, defaultSource: 'custom' })
  expect(await binding.resolve()).toEqual({ mode: 'custom' })
})
