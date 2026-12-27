import {
  PROTOCOL_DEFAULTS,
  isProtocol,
  validEndpoint,
  type DecisionProtocol,
  type DecisionSlotSelection,
  type MigrationSourceReceipt,
  type Settings,
  type Source,
} from '../shared/contracts.js'
import { address, resolveKey, storeKey, type Credentials } from './credentials.js'
import { readJson, object, text } from './settings.js'
function sanitized(raw: string) {
  let base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  if (!/^[a-z]/.test(base)) base = 'p-' + base
  return base.slice(0, 64)
}
function unique(raw: string, s: Settings) {
  const base = sanitized(raw)
  let id = base
  for (let i = 2; s.profiles.some((p) => p.id === id); i++) {
    const suffix = '-' + i
    id = base.slice(0, 64 - suffix.length) + suffix
  }
  return id
}
function hasReviewRecord(p: Record<string, unknown>) {
  return p.credentialStored === true || typeof p.credentialKeyId === 'string'
}
export async function migrate(dir: string, s: Settings, c: Credentials | undefined, warnings: string[]) {
  const keys = new Map<string, string>()
  const missingReviewKeys = new Set<string>()
  const sources = s.migration.sources
  async function importOne(
    raw: Record<string, unknown>,
    protocol: DecisionProtocol,
    reuse: boolean,
    previousId?: string,
  ) {
    const defaults = PROTOCOL_DEFAULTS[protocol],
      endpoint = text(raw.endpoint) || defaults.endpoint,
      model = text(raw.model) || defaults.model
    if (!validEndpoint(endpoint)) {
      warnings.push('Skipped invalid legacy endpoint')
      return
    }
    let key = text(raw.apiKey)
    const fromRecord = !reuse && !key && hasReviewRecord(raw)
    if (fromRecord && c?.readRecord) {
      const id = text(raw.credentialKeyId) || sanitized(text(raw.id))
      try {
        const record = await c.readRecord('decision-review/' + id)
        if (record?.kind === 'api-key') key = text(record.key)
      } catch {
        // Missing and unreadable legacy records both leave the source pending.
      }
    }
    let profile = s.profiles.find((p) => p.id === previousId)
    // Never redirect a pending key to a profile edited or deleted since import.
    if (
      previousId &&
      (!profile || profile.protocol !== protocol || profile.endpoint !== endpoint || profile.model !== model)
    ) {
      warnings.push('Skipped changed migration target: ' + previousId)
      return { id: previousId, verified: false, incomplete: true }
    }
    if (reuse && !profile)
      for (const p of s.profiles) {
        if (p.protocol !== protocol || p.endpoint !== endpoint || p.model !== model) continue
        // A missing review record may later resolve to a different key than JEV's.
        if (key && missingReviewKeys.has(p.id)) continue
        // An unreadable record is not proof that a managed key is empty.
        let existing = keys.get(p.id)
        if (key && existing === undefined) {
          if (p.auth.kind === 'record') {
            if (!c?.readRecord) continue
            try {
              const record = await c.readRecord(address(p.id))
              if (record && record.kind !== 'api-key') continue
              existing = record?.key
            } catch {
              continue
            }
          } else existing = await resolveKey(c, p)
        }
        if (!key || key === existing || (!existing && p.auth.kind === 'record')) {
          profile = p
          break
        }
      }
    if (!profile) {
      profile = {
        id: unique(reuse ? protocol : text(raw.id) || protocol, s),
        name: text(raw.name) || defaults.label,
        protocol,
        endpoint,
        model,
        auth: { kind: 'record' },
      }
      s.profiles.push(profile)
    }
    if (fromRecord && !key) missingReviewKeys.add(profile.id)
    if (!keys.has(profile.id)) keys.set(profile.id, key)
    let verified = false
    if (key) {
      keys.set(profile.id, key)
      try {
        if (profile.auth.kind === 'record') {
          await storeKey(c, profile.id, key)
          verified = true
        } else verified = (await resolveKey(c, profile)) === key
      } catch {}
    }
    const incomplete = (!!key || fromRecord) && !verified
    if (incomplete) warnings.push('Credential not verified: ' + profile.id)
    return { id: profile.id, verified, incomplete }
  }
  function follow(id?: string): DecisionSlotSelection {
    return !id || s.defaultProfileId === id ? { mode: 'default' } : { mode: 'profile', profileId: id }
  }
  let changed = false
  for (const source of ['decision-review', 'ptc-tool-discovery'] satisfies Source[]) {
    if (sources[source]) continue
    const raw = await readJson(dir, source).catch(() => {
      warnings.push('Could not read ' + source)
      return undefined
    })
    if (!raw) continue
    const migratedAt = new Date().toISOString()
    const previous = s.migration.pending?.[source]
    let receipt: MigrationSourceReceipt
    let incomplete = false
    if (source === 'decision-review') {
      if (!Array.isArray(raw.profiles)) continue
      // Defer the whole source before creating profiles so retries cannot duplicate them.
      if (
        !c &&
        raw.profiles.some((p) => object(p) && p.kind === 'decision' && (text(p.apiKey) || hasReviewRecord(p)))
      )
        continue
      const prior = previous?.source === source ? previous : undefined
      const importedProfileMap: Record<string, string> = Object.create(null),
        verifiedCredentialProfileIds: string[] = []
      let first: string | undefined
      for (const p of raw.profiles) {
        if (
          !object(p) ||
          p.kind !== 'decision' ||
          typeof p.id !== 'string' ||
          (p.protocol !== 'openai-decisions' && p.protocol !== 'google-decisions')
        )
          continue
        const previousId =
          prior && Object.hasOwn(prior.importedProfileMap, p.id) ? prior.importedProfileMap[p.id] : undefined
        const result =
          previousId && prior?.verifiedCredentialProfileIds.includes(p.id)
            ? { id: previousId, verified: true, incomplete: false }
            : await importOne(p, p.protocol, false, previousId)
        if (!result) continue
        incomplete ||= result.incomplete
        first ??= result.id
        importedProfileMap[p.id] = result.id
        if (result.verified) verifiedCredentialProfileIds.push(p.id)
      }
      const active = importedProfileMap[text(raw.activeProfileId)]
      s.defaultProfileId ??= active ?? first ?? null
      const recommendedSlotSelection: DecisionSlotSelection =
        raw.activeProfileId === 'session' ||
        raw.profiles.some((p) => object(p) && p.kind === 'llm' && p.id === raw.activeProfileId)
          ? { mode: 'custom' }
          : follow(active)
      receipt = {
        source,
        migratedAt,
        importedProfileMap,
        verifiedCredentialProfileIds,
        recommendedSlotSelection,
      }
    } else {
      const j = raw.jev
      if (!object(j) || !isProtocol(j.protocol)) continue
      if (!c && text(j.apiKey)) continue
      const previousId = previous?.source === source ? previous.importedProfileId : null
      const result = await importOne(j, j.protocol, true, previousId ?? undefined)
      incomplete = !!result?.incomplete
      const id = result?.id ?? null
      const recommendedSlotSelection: DecisionSlotSelection =
        id && j.enabled === true
          ? follow(id)
          : id && text(j.apiKey)
            ? { mode: 'profile', profileId: id }
            : { mode: 'default' }
      receipt = {
        source,
        migratedAt,
        importedProfileId: id,
        credentialVerified: !!result?.verified,
        recommendedSlotSelection,
      }
    }
    s.slotBindings[source] ??= receipt.recommendedSlotSelection
    // Only complete receipts may authorize consumers to retire legacy credentials.
    if (incomplete) {
      s.migration.pending ??= {}
      s.migration.pending[source] = receipt
    } else {
      sources[source] = receipt
      if (s.migration.pending) {
        delete s.migration.pending[source]
        if (!Object.keys(s.migration.pending).length) delete s.migration.pending
      }
    }
    changed = true
  }
  return changed
}
