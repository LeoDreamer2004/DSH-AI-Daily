import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import type { WebFetchResult } from '@deepseek-ai/dsh-web'
import { parseQbitFeed, parseQbitPosts, QbitSource, QbitSourceError } from '../src/sources/qbitai.js'
import { ArticleRepository } from '../src/storage/repository.js'
import { MemoryArticleTable } from './helpers/memory-article-table.js'

const feedFixtureUrl = new URL('./fixtures/qbitai-feed.xml', import.meta.url)
const articleFixtureUrl = new URL('./fixtures/qbitai-article.html', import.meta.url)
const postsFixtureUrl = new URL('./fixtures/qbitai-posts.json', import.meta.url)
const postsUrl = 'https://www.qbitai.com/wp-json/wp/v2/posts'
const feedUrl = 'https://www.qbitai.com/feed/'

function response(content: string, kind: 'html' | 'text' = 'text'): WebFetchResult {
  return {
    url: feedUrl,
    statusCode: 200,
    body: { kind, content },
    truncated: false,
  }
}

describe('parseQbitFeed', () => {
  it('normalizes official entries and refuses external article links', async () => {
    const xml = await readFile(feedFixtureUrl, 'utf8')
    const articles = parseQbitFeed(xml, feedUrl, 10)

    expect(articles).toHaveLength(2)
    expect(articles[0]).toEqual({
      source: 'qbitai',
      url: 'https://www.qbitai.com/2026/09/484897.html?utm_source=feed',
      canonicalUrl: 'https://www.qbitai.com/2026/09/484897.html',
      title: 'Embodied learning reaches a new milestone',
      publishedAt: '2026-09-06T11:44:21.000Z',
      author: 'QbitAI Editor',
      excerpt: 'Robots learn from longer multimodal context.',
    })
  })

  it('rejects malformed or empty feeds with a stable error code', () => {
    expect(() => parseQbitFeed('<rss>', feedUrl, 10)).toThrow(QbitSourceError)
    expect(() => parseQbitFeed('<rss><channel /></rss>', feedUrl, 10))
      .toThrow(/no valid article entries/)
  })
})

describe('parseQbitPosts', () => {
  it('retains current articles, GMT dates, and stable identities while excluding duplicate and external entries', async () => {
    const json = await readFile(postsFixtureUrl, 'utf8')
    const articles = parseQbitPosts(json, 10)
    expect(articles).toHaveLength(2)
    const first = articles[0]
    if (first === undefined) throw new Error('fixture did not yield an article')
    expect(first).toEqual({
      source: 'qbitai',
      url: 'https://www.qbitai.com/2026/12/517852.html?utm_source=api',
      canonicalUrl: 'https://www.qbitai.com/2026/12/517852.html',
      title: 'New research & applications',
      publishedAt: '2026-12-18T00:55:23.000Z',
      excerpt: 'Evidence from a new study.',
    })
    expect(parseQbitPosts(json, 1)).toHaveLength(1)
    expect(articles[1]?.publishedAt).toBe('2026-12-17T11:50:19.000Z')
  })

  it('distinguishes an empty list from malformed JSON, error objects, and unusable records', () => {
    expect(parseQbitPosts('[]', 10)).toEqual([])
    for (const body of ['<html>Login required</html>', '{', '{"code":"1000"}', '[{"link":"https://example.test"}]']) {
      expect(() => parseQbitPosts(body, 10)).toThrow(expect.objectContaining({
        name: 'WordPressRssSourceError', code: 'INVALID_RESPONSE',
      }))
    }
  })

  it('preserves a previously summarized RSS article when the API lists it again', async () => {
    const repository = new ArticleRepository(new MemoryArticleTable())
    const rss = '<rss><channel><item><title>Previous RSS title</title><link>https://www.qbitai.com/2026/12/517852.html</link><pubDate>Fri, 18 Dec 2026 00:55:23 GMT</pubDate></item></channel></rss>'
    const prior = await repository.registerDiscovered(parseQbitFeed(rss, feedUrl, 10))
    const article = prior.added[0]
    if (article === undefined) throw new Error('fixture did not yield an article')
    await repository.markProcessed(article.id, {
      contentHash: 'a'.repeat(64), modelProvider: 'test-provider', model: 'test-model',
      category: 'other', duplicateOfArticleIds: [], summary: 'Saved summary.',
      detailedSummary: 'Saved detail.', importanceScore: 70, importanceReason: 'Saved reason.',
    }, new Date('2026-12-18T01:00:00.000Z'))
    const updated = await repository.registerDiscovered(parseQbitPosts(await readFile(postsFixtureUrl, 'utf8'), 10))
    expect(updated.existing.map(item => item.id)).toEqual([article.id])
    expect(updated.added).toHaveLength(1)
    expect(repository.get(article.id)).toMatchObject({ status: 'processed', summary: 'Saved summary.' })
    await repository.close()
  })
})

describe('QbitSource', () => {
  it('discovers current posts from the official API without requesting the stale RSS feed', async () => {
    const json = await readFile(postsFixtureUrl, 'utf8')
    const html = await readFile(articleFixtureUrl, 'utf8')
    const requests: string[] = []
    const source = new QbitSource({
      fetch: async request => {
        requests.push(request.url)
        return response(request.url.includes('/wp-json/') ? json : html)
      },
    }, { feedUrl: postsUrl, maxFeedItems: 2, maxArticleChars: 10_000, requestTimeoutMs: 5_000 })
    const articles = await source.discover()
    const first = articles[0]
    if (first === undefined) throw new Error('fixture did not yield an article')
    expect(first.publishedAt).toBe('2026-12-18T00:55:23.000Z')
    expect(new URL(requests[0] ?? '').searchParams.get('per_page')).toBe('2')
    expect(new URL(requests[0] ?? '').searchParams.get('_fields')).toBe('link,title,date_gmt,excerpt')
    expect(await source.read(first)).toMatchObject({ source: 'qbitai', content: expect.stringContaining('longer multimodal context') })
    expect(requests).toHaveLength(2)
    expect(requests).not.toContain(feedUrl)
    expect(requests[1]).toBe(first.canonicalUrl)
  })

  it.each([
    [401, false, 'HTTP_ERROR'],
    [200, true, 'TRUNCATED_RESPONSE'],
  ] as const)('reports HTTP %s and truncation=%s without falling back to stale RSS', async (statusCode, truncated, code) => {
    let requests = 0
    const source = new QbitSource({
      fetch: async () => {
        requests++
        return { ...response('[]'), statusCode, truncated }
      },
    }, { feedUrl: postsUrl, maxFeedItems: 50, maxArticleChars: 10_000, requestTimeoutMs: 5_000 })
    await expect(source.discover()).rejects.toMatchObject({ code })
    expect(requests).toBe(1)
  })

  it('discovers entries and retrieves normalized article content through WebRuntime', async () => {
    const xml = await readFile(feedFixtureUrl, 'utf8')
    const html = await readFile(articleFixtureUrl, 'utf8')
    const requests: string[] = []
    const responses = [response(xml), response(html, 'html')]
    const source = new QbitSource({
      fetch: async request => {
        requests.push(request.url)
        const next = responses.shift()
        if (next === undefined) throw new Error('unexpected fetch')
        return next
      },
    }, {
      feedUrl,
      maxFeedItems: 10,
      maxArticleChars: 10_000,
      requestTimeoutMs: 5_000,
    })

    const articles = await source.discover()
    const first = articles[0]
    if (first === undefined) throw new Error('fixture did not yield an article')
    const document = await source.read(first)

    expect(requests).toEqual([feedUrl, first.canonicalUrl])
    expect(document.source).toBe('qbitai')
    expect(document.author).toBe('QbitAI Editor')
    expect(document.content).toContain('longer multimodal context')
    expect(document.content).not.toContain('Popular articles')
    expect(document.contentHash).toMatch(/^[a-f0-9]{64}$/)
  })

  it('refuses records outside the QbitAI domain before fetching them', async () => {
    const source = new QbitSource({
      fetch: async () => { throw new Error('unexpected fetch') },
    }, {
      feedUrl,
      maxFeedItems: 10,
      maxArticleChars: 10_000,
      requestTimeoutMs: 5_000,
    })

    await expect(source.read({
      source: 'qbitai',
      url: 'https://example.com/article',
      canonicalUrl: 'https://example.com/article',
      title: 'External article',
    })).rejects.toThrow(/outside its publisher domain/)
  })
})
