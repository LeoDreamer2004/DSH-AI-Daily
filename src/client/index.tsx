/** Browser contribution for the AI Daily dashboard. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AiDailySettings } from '../settings-contract.js'
import { AI_DAILY_SETTINGS_NAMESPACE } from '../settings-contract.js'
import { DashboardController } from './controller.js'
import { DashboardPage, DashboardActivity, DashboardToast } from './Dashboard.js'
import { NewsIcon } from './NewsIcon.js'
import { en, NS, zh } from './locales.js'
import { SettingsPage } from './SettingsPage.js'
import { SettingsPageController } from './settings-page-controller.js'

const PANEL_ID = 'ai-daily' as MainPanelId

/** Client services and slots required by the dashboard contribution. */
export const inject = ['connection', 'slots', 'locale', 'remote', 'remote.models', 'configForms']

/** Register the AI Daily main panel, sidebar entry and settings. */
export function apply(ctx: ClientContext): void {
  const connection = ctx.get('connection') as ConnectionHandle
  const controller = new DashboardController(connection.rpc)
  const settings = new SettingsPageController(
    ctx.configForms.get<AiDailySettings>(AI_DAILY_SETTINGS_NAMESPACE),
    ctx.remote.models,
    connection.rpc,
  )
  const dashboard = controller.inject()
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ai-daily: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.effect(() => () => { controller.dispose() }, 'ai-daily: dashboard controller')
  ctx.effect(() => () => { settings.dispose() }, 'ai-daily: settings controller')
  ctx.effect(
    () => ctx.remote.$on('llm/adapters-updated', () => { settings.refreshCatalog() }),
    'ai-daily: model catalog changes',
  )
  ctx.effect(
    () => ctx.remote.$on('credentials/reference-updated', () => { settings.refreshCatalog() }),
    'ai-daily: model credential changes',
  )
  ctx.effect(
    () => ctx.on('connection/reset', () => { settings.refreshCatalog() }),
    'ai-daily: model catalog connection generation',
  )
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => dashboard,
  }, DashboardPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    order: 30,
    label: () => t('name'),
    locale: NS,
  }, NewsIcon))
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing',
    id: PANEL_ID,
    locale: NS,
    inject: () => ({ hooks: dashboard.hooks }),
  }, DashboardActivity))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'ai-daily-completion',
    locale: NS,
    inject: () => ({ hooks: dashboard.hooks, dismissToast: dashboard.dismissToast }),
  }, DashboardToast))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'ai-daily',
    order: 20,
    label: () => t('name'),
    locale: NS,
    inject: () => settings.inject(),
  }, SettingsPage))
}
