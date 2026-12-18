import type { WebRuntime } from '@deepseek-ai/dsh-web'
import { z } from 'zod'
import { htmlToText } from '../extraction/html.js'
import type { DiscoveredArticle } from '../types.js'
import { canonicalizeArticleUrl } from '../url.js'
import {
  parseWordPressFeed,
  WordPressRssSource,
  WordPressRssSourceError,
  type WordPressRssSourceConfig,
  type WordPressRssSourceErrorCode,
} from './wordpress-rss.js'

/** Source-specific configuration resolved from plugin config. */
export type QbitSourceConfig = WordPressRssSourceConfig

/** Stable failure codes exposed by the QbitAI adapter. */
export type QbitSourceErrorCode = WordPressRssSourceErrorCode

/** Error constructor exposed for QbitAI consumers. */
export type QbitSourceError = WordPressRssSourceError
export const QbitSourceError = WordPressRssSourceError

const QBIT_DESCRIPTOR = {
  source: 'qbitai',
  label: 'QbitAI',
  allowedHostnames: ['qbitai.com'],
} as const

const postSchema = z.object({
  link: z.url(),
  title: z.object({ rendered: z.string() }),
  date_gmt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/),
  excerpt: z.object({ rendered: z.string() }).optional(),
})

/**
 * Parse public WordPress posts without using the server's local publication time.
 * @param json - Untrusted posts response; a valid empty array means no articles.
 * @param maxItems - Maximum distinct publisher articles retained.
 * @returns Metadata with the same canonical URLs and identities as RSS entries.
 */
export function parseQbitPosts(json: string, maxItems: number): readonly DiscoveredArticle[] {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
    throw new RangeError('maxItems must be a positive safe integer')
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(json)
  } catch (error) {
    throw new QbitSourceError('INVALID_RESPONSE', 'QbitAI posts did not return valid JSON', { cause: error })
  }
  const result = z.array(z.unknown()).safeParse(decoded)
  if (!result.success) {
    throw new QbitSourceError('INVALID_RESPONSE', 'QbitAI posts response is not an article list')
  }
  const articles: DiscoveredArticle[] = []
  const seen = new Set<string>()
  for (const raw of result.data) {
    if (articles.length >= maxItems) break
    const item = postSchema.safeParse(raw)
    if (!item.success) continue
    let canonicalUrl: string
    try {
      canonicalUrl = canonicalizeArticleUrl(item.data.link)
    } catch (_invalidArticleUrl) {
      continue
    }
    const hostname = new URL(canonicalUrl).hostname
    if (hostname !== 'qbitai.com' && !hostname.endsWith('.qbitai.com')) continue
    const title = htmlToText(item.data.title.rendered, 500)
    const timestamp = Date.parse(`${item.data.date_gmt}Z`)
    if (title === '' || Number.isNaN(timestamp) || seen.has(canonicalUrl)) continue
    const excerpt = htmlToText(item.data.excerpt?.rendered ?? '', 1_000)
    seen.add(canonicalUrl)
    articles.push({
      source: 'qbitai', url: item.data.link, canonicalUrl, title,
      publishedAt: new Date(timestamp).toISOString(),
      ...(excerpt === '' ? {} : { excerpt }),
    })
  }
  if (result.data.length > 0 && articles.length === 0) {
    throw new QbitSourceError('INVALID_RESPONSE', 'QbitAI posts response contains no valid article entries')
  }
  return articles
}

/** Parse the QbitAI WordPress RSS feed into normalized discovery records. */
export function parseQbitFeed(xml: string, feedUrl: string, maxItems: number): readonly DiscoveredArticle[] {
  return parseWordPressFeed(xml, feedUrl, maxItems, QBIT_DESCRIPTOR)
}

/** QbitAI posts API discovery and article reader; explicitly configured RSS URLs remain supported. */
export class QbitSource extends WordPressRssSource {
  constructor(web: Pick<WebRuntime, 'fetch'>, config: QbitSourceConfig) {
    super(web, config, QBIT_DESCRIPTOR)
  }

  override async discover(signal?: AbortSignal): Promise<readonly DiscoveredArticle[]> {
    const url = new URL(this.config.feedUrl)
    if (!url.pathname.replace(/\/+$/, '').endsWith('/wp-json/wp/v2/posts')) {
      return super.discover(signal)
    }
    // WordPress caps a posts page at 100; the plugin's discovery bound may be smaller.
    url.searchParams.set('per_page', String(Math.min(this.config.maxFeedItems, 100)))
    url.searchParams.set('_fields', 'link,title,date_gmt,excerpt')
    const content = await this.fetchText(url.href, 'QbitAI posts', signal)
    return parseQbitPosts(content, this.config.maxFeedItems)
  }
}
