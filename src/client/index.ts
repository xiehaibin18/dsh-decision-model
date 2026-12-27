import { createElement as h } from 'react'
import { PLUGIN_ID, PLUGIN_NAME } from '../shared/contracts.js'
import { NS, MESSAGES } from './messages.js'
import { Panel, type Props } from './panel.js'
import css from './styles.css' with { type: 'text' }
export const inject = ['slots', 'locale']
type Dispose = () => void
interface Context {
  locale: { register(ns: string, m: typeof MESSAGES): Dispose }
  slots: {
    inject(name: string, fn: () => Dispose): void
    register(
      options: { name: string; key?: string; id?: string; locale: string; order?: number },
      component: (p: Props) => unknown,
    ): Dispose
  }
}
export function apply(ctx: Context) {
  const dispose = ctx.locale.register(NS, MESSAGES)
  const style = document.createElement('style')
  style.setAttribute('data-decision-model', '')
  style.textContent = css
  document.head.append(style)
  for (const options of [
    { name: 'settings.models.footer', id: PLUGIN_NAME, order: 20 },
    { name: 'plugins.bundle.settings', id: PLUGIN_NAME },
    { name: 'plugins.row.config', key: PLUGIN_ID + '#' + PLUGIN_NAME },
  ]) {
    ctx.slots.inject(options.name, () =>
      ctx.slots.register({ ...options, locale: NS }, (props) =>
        props.view === 'summary'
          ? h('span', null, props.t('desc'))
          : h(Panel, { ...props, overview: options.name === 'plugins.row.config' }),
      ),
    )
  }
  return () => {
    style.remove()
    dispose()
  }
}
