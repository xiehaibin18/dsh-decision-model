import { CREDENTIAL_SCOPE, type StoredDecisionProfile } from '../shared/contracts.js'
export interface Credentials {
  readRecord?(key: string): Promise<{ kind: string; key?: string } | undefined>
  describeRecord?(key: string): Promise<{ writable: boolean }>
  modifyRecord?(key: string, fn: () => Promise<{ kind: 'api-key'; key: string }>): Promise<unknown>
  deleteRecord?(key: string): Promise<void>
  resolve?(ref: string): Promise<string | { value: string } | undefined>
  describe?(ref: string): Promise<{ writable: boolean }>
}
export const address = (id: string) => CREDENTIAL_SCOPE + '/' + id
export function cleanKey(value: unknown) {
  const key = typeof value === 'string' ? value.trim() : ''
  return /^[\x21-\x7E]+$/.test(key) ? key : undefined
}
export async function storeKey(c: Credentials | undefined, id: string, value: string) {
  const key = cleanKey(value),
    path = address(id)
  if (!key || !c?.modifyRecord || !c.readRecord || (await c.describeRecord?.(path))?.writable === false)
    throw Error('Credential not writable')
  await c.modifyRecord(path, async () => ({ kind: 'api-key', key }))
  const record = await c.readRecord(path)
  if (record?.kind !== 'api-key' || record.key !== key) throw Error('Credential verification failed')
}
export async function resolveKey(c: Credentials | undefined, p: StoredDecisionProfile) {
  try {
    if (p.auth.kind === 'env') {
      const v = c ? await c.resolve?.(p.auth.ref) : process.env[p.auth.ref]
      return cleanKey(typeof v === 'string' ? v : v?.value)
    }
    const record = await c?.readRecord?.(address(p.id))
    return record?.kind === 'api-key' ? cleanKey(record.key) : undefined
  } catch {
    return undefined
  }
}
export async function describeCredential(c: Credentials | undefined, p: StoredDecisionProfile) {
  const hasCredential = !!(await resolveKey(c, p))
  let writable = false
  try {
    writable =
      p.auth.kind === 'record'
        ? !!c?.modifyRecord && !!c.readRecord && (await c.describeRecord?.(address(p.id)))?.writable !== false
        : !!(await c?.describe?.(p.auth.ref))?.writable
  } catch {}
  return {
    hasCredential,
    credentialSource: p.auth.kind,
    credentialMasked: hasCredential ? '••••••••' : null,
    writable,
  }
}
