import { matches, type Subject } from './bundle.js'
import { useState, useEffect } from 'react'
import {
  API_BASE,
  PROTOCOL_DEFAULTS,
  type PublicProfile,
  type Snapshot,
  type DecisionSlotDescriptor,
} from '../shared/contracts.js'
import type { Translate } from './messages.js'
import { Editor } from './editor.js'
export interface Props {
  t: Translate
  view?: string
  overview?: boolean
  subject?: Subject
}
type Run = (path: string, body: unknown) => Promise<void>
function Slot({ slot, s, t, run }: { slot: DecisionSlotDescriptor; s: Snapshot; t: Translate; run: Run }) {
  const choice = s.slotBindings[slot.id] ?? { mode: slot.defaultSource ?? 'default' }
  const def = s.profiles.find((p) => p.id === s.defaultProfileId),
    active = choice.mode === 'profile' ? s.profiles.find((p) => p.id === choice.profileId) : def
  const compatible = (p: PublicProfile) => slot.supportedProtocols.includes(p.protocol)
  const label = typeof slot.label === 'string' ? slot.label : t('lang') === 'zh' ? slot.label.zh : slot.label.en
  const warning = !active
    ? t('unavailable')
    : !compatible(active)
      ? t('incompatible')
      : !active.hasCredential
        ? t('missing')
        : null
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>
        <select
          aria-label={label}
          value={choice.mode === 'profile' ? 'profile:' + choice.profileId : choice.mode}
          onChange={(e) => {
            const value = e.target.value
            void run('set-slot', {
              slotId: slot.id,
              selection: value.startsWith('profile:')
                ? { mode: 'profile', profileId: value.slice(8) }
                : { mode: value },
            })
          }}
        >
          <option value="default">
            {t('follow')} · {def?.name ?? t('none')}
          </option>
          <optgroup label={t('choose')}>
            {choice.mode === 'profile' && (!active || !compatible(active)) && (
              <option disabled value={'profile:' + choice.profileId}>
                {choice.profileId}
              </option>
            )}
            {s.profiles.filter(compatible).map((p) => (
              <option key={p.id} value={'profile:' + p.id}>
                {p.name} · {p.model}
              </option>
            ))}
          </optgroup>
          <option value="custom">{t('custom')}</option>
        </select>
      </td>
      <td>
        {choice.mode === 'custom' ? (
          t('custom')
        ) : (
          <>
            {active?.model}
            {warning && <div className="dm-warning">{warning}</div>}
          </>
        )}
      </td>
    </tr>
  )
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    API_BASE + '/' + path,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  )
  if (!r.ok) throw Error()
  return r.json() as Promise<T>
}
export function Panel({ subject, t, overview }: Props) {
  const [s, set] = useState<Snapshot>(),
    [busy, start] = useState(false),
    [error, fail] = useState(false),
    [result, report] = useState(''),
    [editing, edit] = useState<PublicProfile | null>()
  const load = async () => {
    try {
      set(await request<Snapshot>('config'))
      fail(false)
    } catch {
      fail(true)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const run: Run = async (path, body) => {
    start(true)
    fail(false)
    report('')
    try {
      const r = await request<{ ok: boolean; message?: string }>(path, body)
      if (path === 'test-profile')
        report(r.ok ? t('success') : t('failure') + (r.message?.startsWith('HTTP ') ? ' · ' + r.message : ''))
      else {
        if (path === 'save-profile' || path === 'delete-profile') edit(undefined)
        await load()
      }
    } catch {
      fail(true)
    } finally {
      start(false)
    }
  }
  if (!s)
    return subject ? null : error ? <button onClick={load}>{t('retry')}</button> : <span>{t('loading')}</span>
  const slots = subject ? s.slots.filter((slot) => matches(slot, subject)) : s.slots
  if (subject && !slots.length) return null
  const sources = s.migration.sources,
    review = sources['decision-review'],
    ptc = sources['ptc-tool-discovery']
  const imported = [
    review?.source === 'decision-review' && Object.keys(review.importedProfileMap).length > 0 && review.source,
    ptc?.source === 'ptc-tool-discovery' && ptc.importedProfileId && ptc.source,
  ].filter(Boolean)
  return (
    <fieldset className="dm-card" disabled={busy} aria-busy={busy}>
      <strong>{t('title')}</strong>
      {!subject && (
        <>
          {imported.length > 0 && (
            <small>
              {t('imported')} · {imported.join(', ')}
            </small>
          )}
          {s.warnings.length > 0 && <small className="dm-warning">{t('warning')}</small>}
          <label className="dm-flex">
            <span className="dm-grow">{t('default')}</span>
            <select
              value={s.defaultProfileId ?? ''}
              onChange={(e) => run('set-default', { profileId: e.target.value || null })}
            >
              <option value="">{t('none')}</option>
              {s.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {s.profiles.map((p) => (
            <div key={p.id} className="dm-flex dm-row">
              <div className="dm-grow">
                <b>{p.name}</b> <span className="dm-tag">{PROTOCOL_DEFAULTS[p.protocol].label}</span>
                <div>
                  {p.model}{' '}
                  <span className={'dm-tag ' + (p.hasCredential ? 'dm-ok' : 'dm-warning')}>
                    {t(p.auth.kind)} · {t(p.hasCredential ? 'available' : 'missing')}
                  </span>
                </div>
                {p.auth.kind === 'record' && !p.writable && <small>{t('readonly')}</small>}
              </div>
              <button disabled={!p.hasCredential} onClick={() => run('test-profile', { profileId: p.id })}>
                {t('test')}
              </button>
              <button onClick={() => edit(p)}>{t('edit')}</button>
              <button
                className="dm-warning"
                onClick={() => {
                  if (window.confirm(t('confirm'))) void run('delete-profile', { profileId: p.id })
                }}
              >
                {t('delete')}
              </button>
            </div>
          ))}
          {editing === undefined ? (
            <button className="dm-add" onClick={() => edit(null)}>
              {t('add')}
            </button>
          ) : (
            <Editor
              key={editing?.id ?? ''}
              t={t}
              initial={editing}
              profiles={s.profiles}
              close={() => edit(undefined)}
              onSave={(profile) => run('save-profile', { profile })}
            />
          )}
        </>
      )}
      {(overview || subject) && slots.length > 0 && (
        <div className="dm-scroll">
          {overview && <b>{t('consumers')}</b>}
          <table>
            <thead>
              <tr>
                <th>{t('plugin')}</th>
                <th>{t('selection')}</th>
                <th>{t('effective')}</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((slot) => (
                <Slot key={slot.id} slot={slot} s={s} t={t} run={run} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && (
        <div role="alert" className="dm-warning">
          {t('error')} <button onClick={load}>{t('retry')}</button>
        </div>
      )}
      {(busy || result) && <div role="status">{busy ? t('loading') : result}</div>}
    </fieldset>
  )
}
