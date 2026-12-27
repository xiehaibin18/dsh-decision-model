import { readFile, mkdir, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ENV_REF,
  PROFILE_ID,
  isProtocol,
  validEndpoint,
  type Settings,
  type StoredDecisionProfile,
  type DecisionSlotSelection,
} from '../shared/contracts.js'
export class Invalid extends Error {}
export function object(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}
export function text(x: unknown) {
  return typeof x === 'string' ? x.trim() : ''
}
export function idOf(x: unknown) {
  if (typeof x !== 'string' || !PROFILE_ID.test(x)) throw new Invalid('Invalid profile ID')
  return x
}
export function profile(x: unknown, stored = false): StoredDecisionProfile {
  if (!object(x) || !isProtocol(x.protocol) || !object(x.auth) || !text(x.model) || !text(x.name))
    throw new Invalid('Invalid profile')
  const endpoint = text(x.endpoint)
  if (!stored && !validEndpoint(endpoint)) throw new Invalid('Invalid endpoint')
  const auth =
    x.auth.kind === 'record'
      ? { kind: 'record' as const }
      : x.auth.kind === 'env' && typeof x.auth.ref === 'string' && ENV_REF.test(x.auth.ref)
        ? { kind: 'env' as const, ref: x.auth.ref }
        : null
  if (!auth) throw new Invalid('Invalid authentication')
  return { id: idOf(x.id), name: text(x.name), protocol: x.protocol, model: text(x.model), endpoint, auth }
}
export function selection(x: unknown): DecisionSlotSelection {
  if (object(x)) {
    if (x.mode === 'default' || x.mode === 'custom') return { mode: x.mode }
    if (x.mode === 'profile') return { mode: 'profile', profileId: idOf(x.profileId) }
  }
  throw new Invalid('Invalid slot selection')
}
export async function readJson(dir: string, name: string) {
  try {
    const data: unknown = JSON.parse(await readFile(join(dir, name + '.settings.json'), 'utf8'))
    if (!object(data)) throw Error('Invalid settings')
    return data
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}
// Only persist and publish the receipt fields we own, even after manual edits.
function receipts(raw: Record<string, unknown>): Settings['migration']['sources'] {
  const sources: Settings['migration']['sources'] = {}
  for (const source of ['decision-review', 'ptc-tool-discovery'] as const) {
    const entry = raw[source]
    if (entry === undefined) continue
    if (!object(entry) || entry.source !== source || typeof entry.migratedAt !== 'string')
      throw new Invalid('Invalid migration receipt')
    const common = {
      migratedAt: entry.migratedAt,
      recommendedSlotSelection: selection(entry.recommendedSlotSelection),
    }
    if (source === 'decision-review') {
      if (!object(entry.importedProfileMap) || !Array.isArray(entry.verifiedCredentialProfileIds))
        throw new Invalid('Invalid review receipt')
      sources[source] = {
        ...common,
        source,
        importedProfileMap: Object.fromEntries(
          Object.entries(entry.importedProfileMap).map(([k, v]) => [k, idOf(v)]),
        ),
        verifiedCredentialProfileIds: entry.verifiedCredentialProfileIds.map((id) => {
          if (typeof id !== 'string') throw new Invalid('Invalid legacy profile ID')
          return id
        }),
      }
    } else {
      sources[source] = {
        ...common,
        source,
        importedProfileId: entry.importedProfileId === null ? null : idOf(entry.importedProfileId),
        credentialVerified: entry.credentialVerified === true,
      }
    }
  }
  return sources
}
export async function load(dir: string): Promise<Settings> {
  const raw = await readJson(dir, 'decision-model')
  if (!raw)
    return { version: 1, profiles: [], defaultProfileId: null, slotBindings: {}, migration: { sources: {} } }
  if (
    raw.version !== 1 ||
    !Array.isArray(raw.profiles) ||
    !object(raw.slotBindings) ||
    !object(raw.migration) ||
    !object(raw.migration.sources)
  )
    throw Error('Invalid settings')
  const profiles = raw.profiles.map((p) => profile(p, true))
  if (new Set(profiles.map((p) => p.id)).size !== profiles.length) throw Error('Duplicate profile')
  return {
    version: 1,
    profiles,
    defaultProfileId: raw.defaultProfileId === null ? null : idOf(raw.defaultProfileId),
    slotBindings: Object.fromEntries(Object.entries(raw.slotBindings).map(([id, v]) => [id, selection(v)])),
    migration: {
      sources: receipts(raw.migration.sources),
      ...(object(raw.migration.pending) ? { pending: receipts(raw.migration.pending) } : {}),
    },
  }
}
export async function save(dir: string, s: Settings) {
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'decision-model.settings.json'),
    tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(s, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
  } catch (e) {
    await unlink(tmp).catch(() => {})
    throw e
  }
}
