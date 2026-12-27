import type { StoredDecisionProfile, DecisionProtocol } from '../shared/contracts.js'
import { object } from './settings.js'
export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>
export function headers(protocol: DecisionProtocol, key: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(protocol === 'google-decisions' ? { 'x-goog-api-key': key } : { Authorization: 'Bearer ' + key }),
  }
}
export async function smoke(p: StoredDecisionProfile, key: string, fetchImpl: FetchImpl = fetch) {
  const { model, protocol } = p,
    input = 'Hello',
    instructions = 'Is the input a greeting?',
    q = { type: 'noul', instructions }
  const payload =
    protocol === 'openai-decisions'
      ? {
          model,
          input: [{ role: 'user', content: [{ type: 'input_text', text: input }] }],
          questions: [{ type: 'predicate', name: 'greeting', instructions }],
        }
      : protocol === 'google-decisions'
        ? { model, input, questions: { greeting: q } }
        : {
            model,
            state: { input },
            questions: { greeting: { ...q, criteria: { true: 'A greeting', false: 'Not a greeting' } } },
          }
  try {
    const r = await fetchImpl(p.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: headers(protocol, key),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    })
    if (!r.ok) return { ok: false, message: 'HTTP ' + r.status }
    const data: unknown = await r.json()
    const answers = object(data) ? data.answers : undefined
    const predicate = protocol === 'openai-decisions'
    const answer: unknown = predicate
      ? Array.isArray(answers) && answers.find((a) => object(a) && a.name === 'greeting')
      : object(answers) && answers.greeting
    if (!object(answer) || answer.type !== (predicate ? 'predicate' : 'noul'))
      return { ok: false, message: 'Invalid response' }
    const score = predicate ? answer.probability : answer.noul
    const ok = typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1
    return { ok, message: ok ? 'OK' : 'Invalid response' }
  } catch {
    return { ok: false, message: 'Connection failed' }
  }
}
