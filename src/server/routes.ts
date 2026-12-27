import {
  API_BASE,
  type DecisionModelService,
  type ProfileInput,
  type DecisionSlotSelection,
} from '../shared/contracts.js'
import { Invalid, object } from './settings.js'
function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
export function createRoutes(service: DecisionModelService) {
  return ['config', 'save-profile', 'delete-profile', 'set-default', 'set-slot', 'test-profile'].map((action) => ({
    path: API_BASE + '/' + action,
    methods: [action === 'config' ? 'GET' : 'POST'],
    requestBody: 'buffered' as const,
    async fetch(req: Request) {
      try {
        if (action === 'config') return json(await service.getPublicSnapshot())
        const bytes = await req.arrayBuffer()
        if (bytes.byteLength > 65536) return json({ error: 'Request too large' }, 413)
        let body: unknown
        try {
          body = JSON.parse(new TextDecoder().decode(bytes))
        } catch {
          throw new Invalid('Invalid JSON')
        }
        if (!object(body)) throw new Invalid('Expected object')
        const id = (Object.hasOwn(body, 'profileId') ? body.profileId : body.id) as string
        switch (action) {
          case 'save-profile': {
            const p = body.profile ?? body
            if (!object(p)) throw new Invalid('Invalid profile')
            await service.upsertProfile({
              ...p,
              ...(body.apiKey !== undefined ? { apiKey: body.apiKey } : {}),
              ...(body.clearApiKey === true ? { clearApiKey: true } : {}),
            } as ProfileInput)
            break
          }
          case 'delete-profile':
            await service.deleteProfile(id)
            break
          case 'set-default':
            await service.setDefaultProfile(id)
            break
          case 'set-slot':
            await service.setSlotSelection(body.slotId as string, body.selection as DecisionSlotSelection)
            break
          case 'test-profile':
            return json(await service.testProfile(id))
        }
        return json({ ok: true })
      } catch (e) {
        return e instanceof Invalid ? json({ error: e.message }, 400) : json({ error: 'Operation failed' }, 500)
      }
    },
  }))
}
