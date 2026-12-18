/** AI Daily service plugin for DeepSeek Harness. */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-client-connection'
import { registerDashboardRpc } from './dashboard/rpc.js'
import { installAutomaticRefresh } from './scheduler.js'
import { DEFAULT_ANALYSIS_CONCURRENCY, MAX_ANALYSIS_CONCURRENCY, type AiDailySettings } from './settings.js'
import { AiDailyService } from './service.js'
import { DEFAULT_RESEARCH_LIMITS } from './analysis/research.js'
import { DEFAULT_JIQIZHIXIN_CACHE_MS } from './sources/jiqizhixin.js'
import { ArticleRepository } from './storage/repository.js'
import { registerAiDailyTools } from './tools.js'

export * from './analysis/model.js'
export * from './digest.js'
export * from './dashboard/rpc.js'
export * from './dashboard/protocol.js'
export * from './dashboard/types.js'
export * from './scheduler.js'
export * from './settings.js'
export * from './service.js'
export * from './tools.js'
export * from './types.js'
export * from './url.js'
export * from './extraction/html.js'
export * from './sources/aiera.js'
export * from './sources/jiqizhixin.js'
export * from './sources/qbitai.js'
export * from './sources/types.js'
export * from './sources/wordpress-rss.js'
export * from './storage/repository.js'
export * from './storage/spec.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    aiDaily: AiDailyService
  }
}

/** Cordis plugin name. */
export const name = 'ai-daily'

/** Services required before the persistent source service can start. */
export const inject = ['web', 'storageDomain', 'settings', 'llm', 'tools', 'timer', 'connection'] as const

/** Plugin configuration. */
export interface Config {
  /** Aiera WordPress RSS feed URL. */
  readonly aieraFeedUrl?: string
  /** Whether Aiera discovery is enabled. */
  readonly aiera?: boolean
  /** Authorized Machine Heart RSS token, stored as a redacted Harness secret. */
  readonly jiqizhixinToken?: string
  /** Minimum interval between Machine Heart RSS requests, including connection tests. */
  readonly jiqizhixinCacheMs?: number
  /** Whether Machine Heart discovery is enabled. */
  readonly jiqizhixin?: boolean
  /** QbitAI discovery URL: official WordPress posts API by default, or an explicit RSS URL. */
  readonly qbitFeedUrl?: string
  /** Whether QbitAI discovery is enabled. */
  readonly qbitai?: boolean
  /** Maximum feed entries considered by one scan. */
  readonly maxFeedItems?: number
  /** Maximum normalized characters returned for one article. */
  readonly maxArticleChars?: number
  /** Timeout applied to each source request. */
  readonly requestTimeoutMs?: number
  /** Harness model-provider route used for article analysis. */
  readonly modelProvider?: string
  /** Harness model id used for article analysis. */
  readonly model?: string
  /** Optional reasoning effort for article analysis. */
  readonly reasoningEffort?: string
  /** Allow model-selected search and page retrieval during analysis; disabled by default. */
  readonly webSearchEnabled?: boolean
  /** Maximum articles analyzed concurrently within one publisher batch. */
  readonly analysisConcurrency?: number
  /** Shared search/fetch attempt budget for each article. */
  readonly maxResearchCalls?: number
  /** Maximum sources returned by one research search. */
  readonly maxSearchResults?: number
  /** Maximum reference text characters returned by one research call. */
  readonly maxResearchChars?: number
  /** Maximum output tokens for one article analysis. */
  readonly maxAnalysisTokens?: number
  /** End-to-end timeout for one article analysis. */
  readonly modelTimeoutMs?: number
  /** Maximum articles analyzed by one refresh. */
  readonly maxArticlesPerRefresh?: number
  /** IANA time zone used to group articles into daily digests. */
  readonly timeZone?: string
  /** Whether to crawl enabled sources automatically once per local day. */
  readonly automaticRefresh?: boolean
  /** Local hour for the automatic source crawl. */
  readonly dailyHour?: number
  /** Local minute for the automatic source crawl. */
  readonly dailyMinute?: number
  /** Scheduler polling interval. */
  readonly schedulerCheckIntervalMs?: number
}

/** Runtime validation and defaults for plugin configuration. */
type DefaultConfig = Required<Omit<Config, 'reasoningEffort'>>
type RuntimeConfig = Omit<DefaultConfig, 'aiera' | 'jiqizhixin' | 'qbitai' | 'modelProvider' | 'model' | 'webSearchEnabled' | 'analysisConcurrency' | 'jiqizhixinToken'> & {
  jiqizhixinToken: Volatile<string>
  aiera: Volatile<boolean>
  jiqizhixin: Volatile<boolean>
  qbitai: Volatile<boolean>
  modelProvider: Volatile<string>
  model: Volatile<string>
  webSearchEnabled: Volatile<boolean>
  analysisConcurrency: Volatile<number>
  reasoningEffort: Volatile<string | undefined>
}

const MAX_TIMER_DELAY_MS = 2_147_483_647

const DEFAULT_CONFIG: DefaultConfig = {
  aieraFeedUrl: 'https://aiera.com.cn/feed/',
  aiera: true,
  jiqizhixinToken: '',
  jiqizhixinCacheMs: DEFAULT_JIQIZHIXIN_CACHE_MS,
  jiqizhixin: true,
  qbitFeedUrl: 'https://www.qbitai.com/wp-json/wp/v2/posts',
  qbitai: true,
  maxFeedItems: 50,
  maxArticleChars: 50_000,
  requestTimeoutMs: 30_000,
  modelProvider: 'deepseek-official',
  model: 'deepseek-v4-flash',
  webSearchEnabled: false,
  analysisConcurrency: DEFAULT_ANALYSIS_CONCURRENCY,
  maxResearchCalls: DEFAULT_RESEARCH_LIMITS.maxCalls,
  maxSearchResults: DEFAULT_RESEARCH_LIMITS.maxResults,
  maxResearchChars: DEFAULT_RESEARCH_LIMITS.maxResultChars,
  maxAnalysisTokens: 16_384,
  modelTimeoutMs: 120_000,
  maxArticlesPerRefresh: 20,
  timeZone: 'Asia/Shanghai',
  automaticRefresh: process.env.AI_DAILY_AUTOMATIC_REFRESH !== 'false',
  dailyHour: 8,
  dailyMinute: 0,
  schedulerCheckIntervalMs: 60_000,
}

export const Config = Schema.object({
  aieraFeedUrl: Schema.string().default(DEFAULT_CONFIG.aieraFeedUrl),
  aiera: Schema.boolean().default(DEFAULT_CONFIG.aiera).volatile(),
  jiqizhixinToken: Schema.string().max(512).pattern(/^[A-Za-z0-9_-]*$/).role('secret').default('').volatile(),
  jiqizhixinCacheMs: Schema.number().default(DEFAULT_CONFIG.jiqizhixinCacheMs),
  jiqizhixin: Schema.boolean().default(DEFAULT_CONFIG.jiqizhixin).volatile(),
  qbitFeedUrl: Schema.string().default(DEFAULT_CONFIG.qbitFeedUrl),
  qbitai: Schema.boolean().default(DEFAULT_CONFIG.qbitai).volatile(),
  maxFeedItems: Schema.number().default(DEFAULT_CONFIG.maxFeedItems),
  maxArticleChars: Schema.number().default(DEFAULT_CONFIG.maxArticleChars),
  requestTimeoutMs: Schema.number().default(DEFAULT_CONFIG.requestTimeoutMs),
  modelProvider: Schema.string().min(1).default(DEFAULT_CONFIG.modelProvider).volatile(),
  model: Schema.string().min(1).default(DEFAULT_CONFIG.model).volatile(),
  reasoningEffort: Schema.string().volatile(),
  webSearchEnabled: Schema.boolean().default(DEFAULT_CONFIG.webSearchEnabled).volatile(),
  analysisConcurrency: Schema.number().min(1).max(MAX_ANALYSIS_CONCURRENCY).step(1)
    .default(DEFAULT_CONFIG.analysisConcurrency).volatile(),
  maxResearchCalls: Schema.number().default(DEFAULT_CONFIG.maxResearchCalls),
  maxSearchResults: Schema.number().default(DEFAULT_CONFIG.maxSearchResults),
  maxResearchChars: Schema.number().default(DEFAULT_CONFIG.maxResearchChars),
  maxAnalysisTokens: Schema.number().default(DEFAULT_CONFIG.maxAnalysisTokens),
  modelTimeoutMs: Schema.number().default(DEFAULT_CONFIG.modelTimeoutMs),
  maxArticlesPerRefresh: Schema.number().default(DEFAULT_CONFIG.maxArticlesPerRefresh),
  timeZone: Schema.string().default(DEFAULT_CONFIG.timeZone),
  automaticRefresh: Schema.boolean().default(DEFAULT_CONFIG.automaticRefresh),
  dailyHour: Schema.number().default(DEFAULT_CONFIG.dailyHour),
  dailyMinute: Schema.number().default(DEFAULT_CONFIG.dailyMinute),
  schedulerCheckIntervalMs: Schema.number().default(DEFAULT_CONFIG.schedulerCheckIntervalMs),
}) as Schema<Config, RuntimeConfig>

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`ai-daily: ${name} must be a positive safe integer`)
  }
}

/** Open durable state and provide the AI Daily service. */
export async function apply(ctx: Context, resolved: ReturnType<typeof Config>): Promise<void> {
  assertPositiveInteger('maxFeedItems', resolved.maxFeedItems)
  assertPositiveInteger('jiqizhixinCacheMs', resolved.jiqizhixinCacheMs)
  assertPositiveInteger('maxArticleChars', resolved.maxArticleChars)
  assertPositiveInteger('requestTimeoutMs', resolved.requestTimeoutMs)
  assertPositiveInteger('maxAnalysisTokens', resolved.maxAnalysisTokens)
  assertPositiveInteger('modelTimeoutMs', resolved.modelTimeoutMs)
  assertPositiveInteger('maxArticlesPerRefresh', resolved.maxArticlesPerRefresh)
  assertPositiveInteger('maxResearchCalls', resolved.maxResearchCalls)
  assertRange('maxSearchResults', resolved.maxSearchResults, 1, 50)
  assertPositiveInteger('maxResearchChars', resolved.maxResearchChars)
  assertPositiveInteger('schedulerCheckIntervalMs', resolved.schedulerCheckIntervalMs)
  assertMaximum('requestTimeoutMs', resolved.requestTimeoutMs, MAX_TIMER_DELAY_MS)
  assertMaximum('modelTimeoutMs', resolved.modelTimeoutMs, MAX_TIMER_DELAY_MS)
  assertMaximum('schedulerCheckIntervalMs', resolved.schedulerCheckIntervalMs, MAX_TIMER_DELAY_MS)
  assertRange('dailyHour', resolved.dailyHour, 0, 23)
  assertRange('dailyMinute', resolved.dailyMinute, 0, 59)
  assertNonEmpty('modelProvider', resolved.modelProvider.get())
  assertNonEmpty('model', resolved.model.get())
  assertTimeZone(resolved.timeZone)
  canonicalFeedUrl('aieraFeedUrl', resolved.aieraFeedUrl)
  canonicalFeedUrl('qbitFeedUrl', resolved.qbitFeedUrl)

  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber), 'ai-daily: custom settings page')
  const currentSettings = (): AiDailySettings => {
    const reasoningEffort = resolved.reasoningEffort.get()
    return {
      aiera: resolved.aiera.get(),
      jiqizhixin: resolved.jiqizhixin.get(),
      jiqizhixinToken: resolved.jiqizhixinToken.get(),
      qbitai: resolved.qbitai.get(),
      modelProvider: resolved.modelProvider.get(),
      model: resolved.model.get(),
      webSearchEnabled: resolved.webSearchEnabled.get(),
      analysisConcurrency: resolved.analysisConcurrency.get(),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    }
  }
  const initialSettings = currentSettings()
  const repository = await ArticleRepository.open(ctx.storageDomain)
  const {
    aiera: _aiera,
    jiqizhixin: _jiqizhixin,
    jiqizhixinToken: _jiqizhixinToken,
    qbitai: _qbitai,
    modelProvider: _modelProvider,
    model: _model,
    reasoningEffort: _reasoningEffort,
    webSearchEnabled: _webSearchEnabled,
    analysisConcurrency: _analysisConcurrency,
    maxResearchCalls,
    maxSearchResults,
    maxResearchChars,
    ...serviceConfig
  } = resolved
  const service = new AiDailyService(ctx.web, ctx.llm, repository, {
    ...serviceConfig,
    modelProvider: initialSettings.modelProvider,
    model: initialSettings.model,
    webSearchEnabled: initialSettings.webSearchEnabled,
    jiqizhixinToken: initialSettings.jiqizhixinToken ?? '',
    analysisConcurrency: initialSettings.analysisConcurrency,
    researchLimits: { maxCalls: maxResearchCalls, maxResults: maxSearchResults, maxResultChars: maxResearchChars },
    ...(initialSettings.reasoningEffort === undefined ? {} : { reasoningEffort: initialSettings.reasoningEffort }),
    sourceSettings: {
      aiera: initialSettings.aiera,
      jiqizhixin: initialSettings.jiqizhixin,
      qbitai: initialSettings.qbitai,
    },
  }, undefined, undefined, ctx.logger)
  ctx.provide('aiDaily', service)
  ctx.effect(() => () => service.close(), 'ai-daily.close()')
  ctx.on('loader/volatile-update', () => { service.setSettings(currentSettings()) })
  registerDashboardRpc(ctx, service)
  registerAiDailyTools(ctx, service, resolved.maxArticlesPerRefresh)
  installAutomaticRefresh(ctx, service, {
    enabled: resolved.automaticRefresh,
    hour: resolved.dailyHour,
    minute: resolved.dailyMinute,
    timeZone: resolved.timeZone,
    checkIntervalMs: resolved.schedulerCheckIntervalMs,
  })
}

function assertMaximum(name: string, value: number, maximum: number): void {
  if (value > maximum) throw new RangeError(`ai-daily: ${name} must not exceed ${maximum}`)
}

function assertRange(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RangeError(`ai-daily: ${name} must be an integer from ${minimum} through ${maximum}`)
  }
}

function assertNonEmpty(name: string, value: string): void {
  if (value.trim() === '') throw new TypeError(`ai-daily: ${name} must not be empty`)
}

function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format()
  } catch (error) {
    throw new TypeError(`ai-daily: timeZone '${timeZone}' is not a valid IANA time zone`, { cause: error })
  }
}

function canonicalFeedUrl(name: string, input: string): void {
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`ai-daily: ${name} must use HTTP(S)`)
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError(`ai-daily: ${name} must not contain credentials`)
  }
}
