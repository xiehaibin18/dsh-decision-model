import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Credentials } from './credentials.js'
import { DecisionService } from './service.js'
import { createRoutes } from './routes.js'
export const name = 'decision-model',
  inject: string[] = []
type Dispose = () => void
interface Scope {
  effect(fn: () => Dispose): unknown
}
interface Context extends Scope {
  get(key: 'profileContext'): { dir?: string } | undefined
  get(key: 'credentials'): Credentials | undefined
  provide(key: 'decisionModel', value: DecisionService): Dispose
  inject(
    keys: string[],
    cb: (
      scope: Scope & {
        connection: { fetch: { register(route: ReturnType<typeof createRoutes>[number]): Dispose } }
      },
    ) => void,
  ): unknown
}
export async function apply(ctx: Context) {
  const dir =
    ctx.get('profileContext')?.dir ??
    process.env.DSH_PROFILE_DIR ??
    (homedir() ? join(homedir(), '.dsh/profiles/web') : process.cwd())
  const service = new DecisionService(dir, () => ctx.get('credentials'))
  await service.ready()
  ctx.effect(() => ctx.provide('decisionModel', service))
  ctx.inject(['credentials'], () => {
    void service.retryMigration()
  })
  ctx.inject(['connection'], (scope) => {
    for (const route of createRoutes(service)) scope.effect(() => scope.connection.fetch.register(route))
  })
}
