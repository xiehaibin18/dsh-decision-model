import {
  credentialTargetChanged,
  validEndpoint,
  type DecisionModelService,
  type DecisionSlotDescriptor,
  type DecisionSlotSelection,
  type Settings,
  type ResolvedDecisionSlot,
  type ProfileInput,
  type Source,
  type Snapshot,
} from '../shared/contracts.js'
import {
  address,
  cleanKey,
  describeCredential,
  resolveKey,
  storeKey,
  type Credentials,
} from './credentials.js'
import { headers, smoke, type FetchImpl } from './connectivity.js'
import { idOf, Invalid, load, profile, save, selection } from './settings.js'
import { migrate } from './migration.js'
export class DecisionService implements DecisionModelService {
  readonly version = 1
  private settings!: Settings
  private warnings: string[] = []
  private slots = new Map<string, DecisionSlotDescriptor>()
  private listeners = new Set<() => void>()
  private startup: Promise<void>
  private writes = Promise.resolve()
  constructor(
    private dir: string,
    private credentials: () => Credentials | undefined = () => undefined,
    private fetchImpl?: FetchImpl,
  ) {
    this.startup = this.initialize()
  }
  private async initialize() {
    this.settings = await load(this.dir)
    if (await migrate(this.dir, this.settings, this.credentials(), this.warnings))
      await save(this.dir, this.settings)
  }
  retryMigration(): Promise<void> {
    return this.update(async (draft) => {
      const c = this.credentials()
      if (!c) return false
      const warnings: string[] = []
      const changed = await migrate(this.dir, draft, c, warnings)
      if (changed) this.warnings = warnings
      return changed
    })
  }
  ready() {
    return this.startup
  }
  onChange(fn: () => void) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  private notify() {
    for (const fn of this.listeners)
      try {
        fn()
      } catch {
        /* Independent consumer */
      }
  }
  // Serialize the entire read-modify-write, not just the final rename.
  private update(edit: (draft: Settings) => void | Promise<void | boolean>) {
    const op = this.writes.then(async () => {
      await this.ready()
      const next = structuredClone(this.settings)
      if ((await edit(next)) === false) return
      await save(this.dir, next)
      this.settings = next
      this.notify()
    })
    this.writes = op.catch(() => {})
    return op
  }
  getMigrationReceipt(source: Source) {
    return structuredClone(this.settings.migration.sources[source])
  }
  async getPublicSnapshot(): Promise<Snapshot> {
    await this.ready()
    const s = structuredClone(this.settings),
      c = this.credentials()
    const profiles = await Promise.all(
      s.profiles.map(async (p) => ({ ...p, ...(await describeCredential(c, p)) })),
    )
    return { ...s, profiles, warnings: [...this.warnings], slots: structuredClone([...this.slots.values()]) }
  }
  registerSlot(slot: DecisionSlotDescriptor) {
    if (!slot.id || slot.id === '__proto__' || this.slots.has(slot.id))
      throw new Invalid('Invalid or duplicate slot')
    const entry = structuredClone({
      defaultSource: 'default' as const,
      renderInPluginSettings: true,
      ...slot,
    })
    this.slots.set(entry.id, entry)
    this.notify()
    return () => {
      if (this.slots.get(entry.id) === entry) {
        this.slots.delete(entry.id)
        this.notify()
      }
    }
  }
  bindSlot(slot: DecisionSlotDescriptor) {
    const dispose = this.registerSlot(slot)
    return { resolve: () => this.resolveSlot(slot.id), dispose }
  }
  setSlotSelection(id: string, value: DecisionSlotSelection) {
    return this.update((s) => {
      const slot = this.slots.get(id)
      if (!slot) throw new Invalid('Unknown slot')
      const v = selection(value)
      if (v.mode === 'profile') {
        const p = s.profiles.find((p) => p.id === v.profileId)
        if (!p || !slot.supportedProtocols.includes(p.protocol))
          throw new Invalid('Missing or incompatible profile')
      }
      s.slotBindings[id] = v
    })
  }
  async resolveSlot(id: string): Promise<ResolvedDecisionSlot> {
    await this.ready()
    const slot = this.slots.get(id)
    if (!slot) throw new Invalid('Unknown slot')
    const s = this.settings
    const choice = Object.hasOwn(s.slotBindings, id)
      ? s.slotBindings[id]!
      : ({ mode: slot.defaultSource ?? 'default' } as const)
    if (choice.mode === 'custom') return { mode: 'custom' }
    const profileId = choice.mode === 'profile' ? choice.profileId : s.defaultProfileId
    if (!profileId)
      return { mode: 'unavailable', reason: 'no-default-profile', message: 'No default profile' }
    const p = s.profiles.find((p) => p.id === profileId)
    if (!p)
      return { mode: 'unavailable', reason: 'profile-not-found', message: 'Profile not found', profileId }
    const { protocol, endpoint, model } = p
    if (!slot.supportedProtocols.includes(protocol))
      return {
        mode: 'unavailable',
        reason: 'incompatible-protocol',
        message: 'Unsupported protocol',
        profileId,
        protocol,
      }
    if (!validEndpoint(endpoint))
      return {
        mode: 'unavailable',
        reason: 'invalid-endpoint',
        message: 'Invalid endpoint',
        profileId,
        protocol,
      }
    const apiKey = await resolveKey(this.credentials(), p)
    if (!apiKey)
      return {
        mode: 'unavailable',
        reason: 'missing-credential',
        message: 'Credential missing',
        profileId,
        protocol,
      }
    return {
      mode: 'shared',
      source: choice.mode,
      profileId,
      profileName: p.name,
      protocol,
      endpoint,
      model,
      apiKey,
      headers: headers(protocol, apiKey),
    }
  }
  upsertProfile(input: ProfileInput) {
    return this.update(async (s) => {
      const p = profile(input),
        i = s.profiles.findIndex((x) => x.id === p.id),
        old = s.profiles[i],
        c = this.credentials()
      const hasKey = input.apiKey !== undefined && input.apiKey !== ''
      const key = cleanKey(input.apiKey)
      if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean')
        throw new Invalid('Invalid clearApiKey')
      if (hasKey && (!key || p.auth.kind !== 'record' || input.clearApiKey))
        throw new Invalid('Invalid API key')
      if (
        !key &&
        input.clearApiKey !== true &&
        old?.auth.kind === 'record' &&
        credentialTargetChanged(old, p.protocol, p.endpoint)
      ) {
        // Only a successful, empty read proves there is no credential to carry over.
        if (!c?.readRecord || (await c.readRecord(address(p.id))))
          throw new Invalid(
            'Changing protocol or endpoint origin requires a new API key or clearing the stored key',
          )
      }

      if (key) await storeKey(c, p.id, key)
      else if (input.clearApiKey === true || (p.auth.kind === 'env' && old?.auth.kind === 'record')) {
        if (!c?.deleteRecord) throw new Invalid('Credential storage unavailable')
        await c.deleteRecord(address(p.id))
      }
      if (i < 0) s.profiles.push(p)
      else s.profiles[i] = p
    })
  }
  deleteProfile(id: string) {
    return this.update(async (s) => {
      idOf(id)
      const p = s.profiles.find((p) => p.id === id)
      if (!p) throw new Invalid('Unknown profile')
      if (p.auth.kind === 'record') {
        const c = this.credentials()
        if (!c?.deleteRecord)
          throw new Invalid('Credential store unavailable; cannot delete managed credential')
        await c.deleteRecord(address(id))
      }
      s.profiles = s.profiles.filter((p) => p.id !== id)
      if (s.defaultProfileId === id) s.defaultProfileId = null
      // Keep explicit bindings unavailable rather than silently switching models.
    })
  }
  setDefaultProfile(id: string | null) {
    return this.update((s) => {
      if (id !== null && !s.profiles.some((p) => p.id === id)) throw new Invalid('Unknown profile')
      s.defaultProfileId = id
    })
  }
  async testProfile(id: string) {
    await this.ready()
    const p = this.settings.profiles.find((p) => p.id === id)
    if (!p || !validEndpoint(p.endpoint)) throw new Invalid('Invalid profile')
    const key = await resolveKey(this.credentials(), p)
    if (!key) throw new Invalid('Missing credential')
    return smoke(p, key, this.fetchImpl)
  }
}
