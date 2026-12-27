export const PLUGIN_ID = '@local/decision-model',
  PLUGIN_NAME = 'decision-model',
  API_BASE = '/api/plugins/decision-model',
  CREDENTIAL_SCOPE = 'decision-model'
export const PROTOCOL_DEFAULTS = {
  'openai-decisions': {
    endpoint: 'https://api.openai.com/v1/decisions',
    model: 'gpt-6-luna',
    label: 'OpenAI Decisions',
  },
  'google-decisions': {
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
    model: 'gemini-decision-1',
    label: 'Google Decisions',
  },
  'typesafe-system-one': {
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
    label: 'TypeSafe System One',
  },
} as const
export type DecisionProtocol = keyof typeof PROTOCOL_DEFAULTS
export const PROFILE_ID = /^[a-z][a-z0-9-]{0,63}$/
export const ENV_REF = /^[A-Za-z_][A-Za-z0-9_]*$/
export function isProtocol(x: unknown): x is DecisionProtocol {
  return typeof x === 'string' && Object.hasOwn(PROTOCOL_DEFAULTS, x)
}
export function validEndpoint(x: string) {
  try {
    const u = new URL(x)
    return /^https?:\/\//i.test(x) && !u.username && !u.password && !/^https?:\/\/[^/?#]*@/i.test(x)
  } catch {
    return false
  }
}
export interface StoredDecisionProfile {
  id: string
  name: string
  protocol: DecisionProtocol
  endpoint: string
  model: string
  auth: { kind: 'record' } | { kind: 'env'; ref: string }
}
export type ProfileInput = StoredDecisionProfile & { apiKey?: string; clearApiKey?: boolean }
export function credentialTargetChanged(
  old: StoredDecisionProfile,
  protocol: DecisionProtocol,
  endpoint: string,
) {
  return (
    old.protocol !== protocol ||
    !validEndpoint(old.endpoint) ||
    !validEndpoint(endpoint) ||
    new URL(old.endpoint).origin !== new URL(endpoint).origin
  )
}
export type DecisionSlotSelection =
  { mode: 'default' } | { mode: 'profile'; profileId: string } | { mode: 'custom' }
export interface DecisionSlotDescriptor {
  id: string
  packageName?: string
  rowId?: string
  label: { en: string; zh: string } | string
  supportedProtocols: readonly DecisionProtocol[]
  defaultSource?: 'default' | 'custom'
  renderInPluginSettings?: boolean
}
export type ResolvedDecisionSlot =
  | {
      mode: 'shared'
      source: 'default' | 'profile'
      profileId: string
      profileName: string
      protocol: DecisionProtocol
      endpoint: string
      model: string
      apiKey: string
      headers: Record<string, string>
    }
  | { mode: 'custom' }
  | {
      mode: 'unavailable'
      reason:
        | 'no-default-profile'
        | 'profile-not-found'
        | 'incompatible-protocol'
        | 'missing-credential'
        | 'invalid-endpoint'
      message: string
      profileId?: string
      protocol?: DecisionProtocol
    }
export type MigrationSourceReceipt = {
  migratedAt: string
  recommendedSlotSelection: DecisionSlotSelection
} & (
  | {
      source: 'decision-review'
      importedProfileMap: Record<string, string>
      verifiedCredentialProfileIds: string[]
    }
  | { source: 'ptc-tool-discovery'; importedProfileId: string | null; credentialVerified: boolean }
)
export type Source = MigrationSourceReceipt['source']
export interface Settings {
  version: 1
  defaultProfileId: string | null
  profiles: StoredDecisionProfile[]
  slotBindings: Record<string, DecisionSlotSelection>
  migration: {
    sources: Partial<Record<Source, MigrationSourceReceipt>>
    pending?: Partial<Record<Source, MigrationSourceReceipt>>
  }
}
export interface PublicProfile extends StoredDecisionProfile {
  hasCredential: boolean
  credentialSource: 'env' | 'record'
  credentialMasked: string | null
  writable: boolean
}
export interface Snapshot extends Omit<Settings, 'profiles'> {
  profiles: PublicProfile[]
  slots: DecisionSlotDescriptor[]
  warnings: string[]
}
export interface DecisionModelService {
  readonly version: 1
  ready(): Promise<void>
  registerSlot(slot: DecisionSlotDescriptor): () => void
  bindSlot(slot: DecisionSlotDescriptor): {
    resolve: () => Promise<ResolvedDecisionSlot>
    dispose: () => void
  }
  resolveSlot(id: string): Promise<ResolvedDecisionSlot>
  getPublicSnapshot(): Promise<Snapshot>
  setSlotSelection(id: string, selection: DecisionSlotSelection): Promise<void>
  getMigrationReceipt(source: Source): MigrationSourceReceipt | undefined
  onChange(fn: () => void): () => void
  upsertProfile(profile: ProfileInput): Promise<void>
  deleteProfile(id: string): Promise<void>
  setDefaultProfile(id: string | null): Promise<void>
  testProfile(id: string): Promise<{ ok: boolean; message: string }>
}
