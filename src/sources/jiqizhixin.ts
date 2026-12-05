/** Authorized Machine Heart RSS discovery, cached independently from article summaries. */
import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { WebRuntime } from '@deepseek-ai/dsh-web'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { z } from 'zod'
import { htmlToText } from '../extraction/html.js'
import type { ArticleDocument, DiscoveredArticle, JiqizhixinFeedCache } from '../types.js'
import { canonicalizeArticleUrl } from '../url.js'
import type { ArticleSourceAdapter } from './types.js'
import type { JiqizhixinSourceErrorCode, JiqizhixinTestResult } from './jiqizhixin-contract.js'
export { JIQIZHIXIN_ERROR_CODES, type JiqizhixinSourceErrorCode, type JiqizhixinTestResult } from './jiqizhixin-contract.js'

const RSS_URL = 'https://mcp.applications.jiqizhixin.com/rss'
const PUBLIC_ORIGIN = 'https://www.jiqizhixin.com'

/** Default interval between authorized RSS requests, matching the free subscription limit. */
export const DEFAULT_JIQIZHIXIN_CACHE_MS = 60 * 60 * 1000

/** Source failure whose diagnostics never contain the subscription token. */
export class JiqizhixinSourceError extends HarnessError {
  constructor(override readonly code: JiqizhixinSourceErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/** Limits for the official authorized RSS endpoint; tokens are supplied through live settings. */
export interface JiqizhixinSourceConfig {
  readonly maxItems: number
  readonly maxArticleChars: number
  readonly requestTimeoutMs: number
  readonly cacheMs: number
}

/** Durable feed-cache operations owned by the plugin repository. */
export interface JiqizhixinFeedCacheStore {
  /** @returns The latest saved RSS attempt, or undefined before any attempt. */
  getJiqizhixinFeedCache(): JiqizhixinFeedCache | undefined
  /** @param cache - Attempt metadata or RSS to commit before resolving. */
  saveJiqizhixinFeedCache(cache: JiqizhixinFeedCache): Promise<void>
}

/** Parsed feed containing full public articles and a count of excluded member previews. */
export interface JiqizhixinFeed {
  readonly articles: readonly DiscoveredArticle[]
  readonly skippedPreviewCount: number
}

interface LoadedFeed {
  readonly feed: JiqizhixinFeed
  readonly fetchedAt: string
  readonly cached: boolean
}

const itemSchema = z.object({
  title: z.string().min(1), link: z.string().min(1),
  pubDate: z.string().optional(), author: z.string().optional(),
  description: z.string().optional(), 'content:encoded': z.string().optional(),
})
const feedSchema = z.object({ rss: z.object({ channel: z.object({ item: z.unknown().optional() }) }) })

function unwrapCdata(value: string): string {
  return value.trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
}

function articleUrl(value: string): string | undefined {
  let url: URL
  try {
    url = new URL(value)
  } catch (_invalidArticleUrl) {
    return undefined
  }
  if (url.origin !== PUBLIC_ORIGIN || url.username !== '' || url.password !== '') return undefined
  if (!/^\/articles\/[^/]+\/?$/.test(url.pathname)) return undefined
  // The official RSS adds tracking queries; article identity remains the existing public URL.
  return canonicalizeArticleUrl(`${PUBLIC_ORIGIN}${url.pathname}`)
}

/**
 * Parse the official RSS, retaining complete public article text and excluding Pro previews.
 * @param xml - Untrusted RSS document, including escaped CDATA used by the official endpoint.
 * @param maxItems - Maximum public articles retained from this response.
 * @returns Article metadata and normalized source text without subscription credentials.
 */
export function parseJiqizhixinRss(xml: string, maxItems: number): JiqizhixinFeed {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
    throw new RangeError('maxItems must be a positive safe integer')
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new JiqizhixinSourceError('INVALID_RESPONSE', 'Machine Heart RSS did not return valid XML')
  }
  let parsed: unknown
  try {
    parsed = new XMLParser({ ignoreAttributes: true, parseTagValue: false }).parse(xml)
  } catch (_invalidXml) {
    throw new JiqizhixinSourceError('INVALID_RESPONSE', 'Machine Heart RSS could not be parsed')
  }
  const result = feedSchema.safeParse(parsed)
  if (!result.success) {
    throw new JiqizhixinSourceError('INVALID_RESPONSE', 'Machine Heart returned a page instead of an RSS feed')
  }
  const rawItems = result.data.rss.channel.item
  const items = rawItems === undefined ? [] : Array.isArray(rawItems) ? rawItems : [rawItems]
  const articles: DiscoveredArticle[] = []
  const seen = new Set<string>()
  let skippedPreviewCount = 0
  for (const raw of items) {
    const item = itemSchema.safeParse(raw)
    if (!item.success) continue
    if (item.data.link.startsWith('https://pro.jiqizhixin.com/')) {
      skippedPreviewCount++
      continue
    }
    const canonicalUrl = articleUrl(item.data.link)
    if (canonicalUrl === undefined || seen.has(canonicalUrl) || articles.length >= maxItems) continue
    const title = htmlToText(item.data.title, 500)
    if (title === '') continue
    seen.add(canonicalUrl)
    const content = htmlToText(unwrapCdata(item.data['content:encoded'] ?? ''), Number.MAX_SAFE_INTEGER)
    const excerpt = htmlToText(unwrapCdata(item.data.description ?? ''), 1000)
    const timestamp = item.data.pubDate === undefined ? NaN : Date.parse(item.data.pubDate)
    const author = item.data.author?.trim().slice(0, 500)
    articles.push({
      source: 'jiqizhixin', title, url: canonicalUrl, canonicalUrl,
      ...(Number.isNaN(timestamp) ? {} : { publishedAt: new Date(timestamp).toISOString() }),
      ...(author === undefined || author === '' ? {} : { author }),
      ...(excerpt === '' ? {} : { excerpt }),
      ...(content === '' ? {} : { sourceContent: content }),
    })
  }
  return { articles, skippedPreviewCount }
}

/** Official RSS reader. Tests and crawls share a durable cache; reading saved text uses no quota. */
export class JiqizhixinSource implements ArticleSourceAdapter {
  readonly source = 'jiqizhixin' as const
  private token = ''
  private inFlight: { fingerprint: string; promise: Promise<LoadedFeed> } | undefined

  constructor(
    private readonly web: Pick<WebRuntime, 'fetch'>,
    private readonly config: JiqizhixinSourceConfig,
    private readonly cache: JiqizhixinFeedCacheStore,
  ) {}

  /**
   * Apply a token without modifying saved articles or an already dispatched request.
   * @param token - Saved RSS key; an empty value disables new requests.
   */
  setToken(token: string): void {
    this.token = token.trim()
  }

  /** @returns Whether the Host has a token, without exposing its value. */
  hasToken(): boolean {
    return this.token !== ''
  }

  async discover(signal?: AbortSignal): Promise<readonly DiscoveredArticle[]> {
    return (await this.load(signal)).feed.articles
  }

  /**
   * Validate the saved token once, or reuse the cached response without another request.
   * @param signal - Caller cancellation; omission leaves the configured request timeout active.
   * @returns Counts and freshness metadata without modifying the reading queue.
   */
  async test(signal?: AbortSignal): Promise<JiqizhixinTestResult> {
    const result = await this.load(signal)
    return {
      articleCount: result.feed.articles.length, skippedPreviewCount: result.feed.skippedPreviewCount,
      cached: result.cached, fetchedAt: result.fetchedAt,
    }
  }

  async read(article: DiscoveredArticle, signal?: AbortSignal): Promise<ArticleDocument> {
    if (article.source !== this.source || articleUrl(article.canonicalUrl) !== article.canonicalUrl) {
      throw new TypeError('Machine Heart cannot read an article outside its public article library')
    }
    signal?.throwIfAborted()
    const saved = article.sourceContent === undefined
      ? (await this.load(signal)).feed.articles.find(item => item.canonicalUrl === article.canonicalUrl)
      : article
    if (saved === undefined) {
      throw new JiqizhixinSourceError(
        'ARTICLE_NOT_AVAILABLE',
        'Machine Heart article is outside the saved RSS response. Crawl again; the free feed only includes recent articles.',
      )
    }
    const content = saved.sourceContent
    if (content === undefined || content.trim() === '') {
      throw new JiqizhixinSourceError('EMPTY_CONTENT', 'Machine Heart RSS entry contains no article body; no summary was requested')
    }
    return {
      ...article, ...saved,
      content: content.slice(0, this.config.maxArticleChars),
      contentHash: createHash('sha256').update(content).digest('hex'),
    }
  }

  private async load(signal?: AbortSignal): Promise<LoadedFeed> {
    signal?.throwIfAborted()
    const token = this.token
    if (token === '') {
      throw new JiqizhixinSourceError('TOKEN_REQUIRED', 'Enter the Machine Heart RSS token in AI Daily settings before crawling')
    }
    const fingerprint = createHash('sha256').update(token).digest('hex')
    if (this.inFlight?.fingerprint === fingerprint) return this.inFlight.promise
    const cached = this.cache.getJiqizhixinFeedCache()
    if (cached?.fingerprint === fingerprint && Date.now() < cached.attemptedAt + this.config.cacheMs) {
      if (cached.failure !== undefined) {
        throw new JiqizhixinSourceError(cached.failure.code, cached.failure.message)
      }
      if (cached.xml !== undefined) {
        return {
          feed: parseJiqizhixinRss(cached.xml, this.config.maxItems),
          fetchedAt: new Date(cached.attemptedAt).toISOString(), cached: true,
        }
      }
    }
    const promise = this.request(token, fingerprint, signal)
    const flight = { fingerprint, promise }
    this.inFlight = flight
    try {
      return await promise
    } finally {
      if (this.inFlight === flight) this.inFlight = undefined
    }
  }

  private async request(token: string, fingerprint: string, signal?: AbortSignal): Promise<LoadedFeed> {
    const attemptedAt = Date.now()
    const pending: JiqizhixinFeedCache = {
      fingerprint, attemptedAt,
      failure: {
        code: 'FETCH_FAILED',
        message: 'The previous Machine Heart RSS request did not complete. Wait for the cache interval before retrying.',
      },
    }
    await this.cache.saveJiqizhixinFeedCache(pending)
    const operationSignal = AbortSignal.any([
      AbortSignal.timeout(this.config.requestTimeoutMs), ...(signal === undefined ? [] : [signal]),
    ])
    operationSignal.throwIfAborted()
    const url = new URL(RSS_URL)
    url.searchParams.set('token', token)
    let response
    try {
      response = await this.web.fetch({ url: url.href }, operationSignal)
    } catch (error) {
      operationSignal.throwIfAborted()
      const message = (error instanceof Error ? error.message : String(error)).replaceAll(token, '[redacted]')
      const cause = error instanceof HarnessError ? new HarnessError(message, error.code) : new Error(message)
      if (error instanceof Error) cause.name = error.name
      throw new JiqizhixinSourceError('FETCH_FAILED', 'Machine Heart RSS request failed. Check the network and try after the cache interval.', { cause })
    }
    operationSignal.throwIfAborted()
    try {
      if (response.statusCode === 401 || response.statusCode === 403) {
        throw new JiqizhixinSourceError('UNAUTHORIZED', 'Machine Heart rejected this token. Check its RSS access in the official data-service account.')
      }
      if (response.statusCode === 429) {
        throw new JiqizhixinSourceError('RATE_LIMITED', 'Machine Heart RSS request quota was reached. Wait for the official quota to reset.')
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new JiqizhixinSourceError('HTTP_ERROR', `Machine Heart RSS returned HTTP ${response.statusCode}; try after the cache interval`)
      }
      if (response.truncated) {
        throw new JiqizhixinSourceError('TRUNCATED_RESPONSE', 'Machine Heart RSS response was truncated; no partial article was accepted')
      }
      const xml = response.body.content.replaceAll(token, '[redacted]')
      const feed = parseJiqizhixinRss(xml, this.config.maxItems)
      await this.cache.saveJiqizhixinFeedCache({ fingerprint, attemptedAt, xml })
      return { feed, fetchedAt: new Date(attemptedAt).toISOString(), cached: false }
    } catch (error) {
      if (error instanceof JiqizhixinSourceError) {
        await this.cache.saveJiqizhixinFeedCache({
          fingerprint, attemptedAt, failure: { code: error.code, message: error.message },
        })
      }
      throw error
    }
  }
}
