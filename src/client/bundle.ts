import type { DecisionSlotDescriptor } from '../shared/contracts.js'
export type Subject = {
  kind: string
  pkg: { name: string; enabled: boolean; rows: { rowId: string; enabled: boolean }[] }
}
export function matches(slot: DecisionSlotDescriptor, subject: Subject) {
  return (
    subject.kind === 'bundle' &&
    subject.pkg.enabled &&
    slot.renderInPluginSettings !== false &&
    !!(slot.packageName || slot.rowId) &&
    (slot.packageName === undefined || slot.packageName === subject.pkg.name) &&
    (slot.rowId === undefined || subject.pkg.rows.some((r) => r.enabled && r.rowId === slot.rowId))
  )
}
