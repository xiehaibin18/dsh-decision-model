import { useState } from 'react'
import {
  ENV_REF,
  credentialTargetChanged,
  PROFILE_ID,
  PROTOCOL_DEFAULTS as defaults,
  validEndpoint,
  type DecisionProtocol,
  type ProfileInput,
  type PublicProfile,
} from '../shared/contracts.js'
import type { Translate } from './messages.js'
export function Editor({
  t,
  initial,
  profiles,
  onSave,
  close,
}: {
  t: Translate
  initial: PublicProfile | null
  profiles: PublicProfile[]
  onSave: (p: ProfileInput) => void
  close: () => void
}) {
  const [protocol, setProtocol] = useState<DecisionProtocol>(initial?.protocol ?? 'openai-decisions')
  const [endpoint, setEndpoint] = useState(
    initial && initial.endpoint !== defaults[protocol].endpoint ? initial.endpoint : null,
  )
  const [model, setModel] = useState(
    initial && initial.model !== defaults[protocol].model ? initial.model : null,
  )
  const [env, setEnv] = useState(initial?.auth.kind === 'env'),
    [clear, setClear] = useState(false),
    [invalid, setInvalid] = useState(false)
  const stored = initial?.auth.kind === 'record' && initial.hasCredential
  const [hasKey, setHasKey] = useState(false)
  const changed =
    stored && credentialTargetChanged(initial, protocol, (endpoint ?? defaults[protocol].endpoint).trim())
  const needsKey = changed && !clear && (env || !hasKey)
  return (
    <form
      className="dm-editor"
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget),
          get = (k: string) => String(data.get(k) ?? '').trim()
        const id = get('id'),
          ref = get('ref'),
          apiKey = get('key')
        if (
          !PROFILE_ID.test(id) ||
          (!initial && profiles.some((p) => p.id === id)) ||
          !validEndpoint(get('endpoint')) ||
          !get('model') ||
          !get('name') ||
          (changed && !clear && !apiKey) ||
          (env && !ENV_REF.test(ref)) ||
          (apiKey && !/^[\x21-\x7E]+$/.test(apiKey))
        ) {
          setInvalid(true)
          return
        }
        onSave({
          id,
          name: get('name'),
          protocol,
          model: get('model'),
          endpoint: get('endpoint'),
          auth: env ? { kind: 'env', ref } : { kind: 'record' },
          ...(env ? {} : { apiKey }),
          clearApiKey: clear,
        })
      }}
    >
      <label>
        {t('id')}
        <input
          required
          name="id"
          readOnly={!!initial}
          defaultValue={initial?.id}
          placeholder="my-model"
          maxLength={64}
        />
      </label>
      <label>
        {t('name')}
        <input required name="name" defaultValue={initial?.name} />
      </label>
      <label>
        {t('protocol')}
        <select value={protocol} onChange={(e) => setProtocol(e.target.value as DecisionProtocol)}>
          {Object.entries(defaults).map(([id, p]) => (
            <option key={id} value={id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('model')}
        <input
          required
          name="model"
          value={model ?? defaults[protocol].model}
          onChange={(e) => setModel(e.target.value)}
        />
      </label>
      <label className="dm-wide">
        {t('endpoint')}
        <input
          required
          type="url"
          name="endpoint"
          value={endpoint ?? defaults[protocol].endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
        />
      </label>
      <label>
        {t('auth')}
        <select
          value={env ? 'env' : 'record'}
          onChange={(e) => {
            setHasKey(false)
            setEnv(e.target.value === 'env')
          }}
        >
          <option value="record">{t('record')}</option>
          <option value="env">{t('env')}</option>
        </select>
      </label>
      {env ? (
        <label key="ref">
          {t('ref')}
          <input required name="ref" defaultValue={initial?.auth.kind === 'env' ? initial.auth.ref : ''} />
        </label>
      ) : (
        <label key="key">
          {t('key')}
          <input
            disabled={clear}
            type="password"
            autoComplete="new-password"
            name="key"
            onChange={(e) => setHasKey(!!e.target.value.trim())}
            placeholder={stored && !changed ? t('keep') : ''}
          />
        </label>
      )}
      {stored && (!env || changed) && (
        <label className="dm-wide">
          <span>
            <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />{' '}
            {t('clear')}
          </span>
        </label>
      )}
      {needsKey && (
        <span className="dm-warning dm-wide" role="alert">
          {t('newKey')}
        </span>
      )}
      {invalid && <span className="dm-warning dm-wide">{t('invalid')}</span>}
      <div className="dm-flex dm-wide">
        <button className="dm-primary" disabled={needsKey}>
          {t('save')}
        </button>
        <button type="button" onClick={close}>
          {t('cancel')}
        </button>
      </div>
    </form>
  )
}
