import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { WebFetchResult, WebRuntime } from '@deepseek-ai/dsh-web'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { DEFAULT_JIQIZHIXIN_CACHE_MS, JiqizhixinSource, parseJiqizhixinRss } from '../src/sources/jiqizhixin.js'
import { ArticleRepository } from '../src/storage/repository.js'
import { jiqizhixinFeedCacheSchema } from '../src/storage/spec.js'
import { MemoryArticleTable, MemoryKvTable } from './helpers/memory-article-table.js'
import type { JiqizhixinFeedCache } from '../src/types.js'

const fixtureUrl = new URL('./fixtures/jiqizhixin-feed.xml', import.meta.url)
const config = { maxItems: 10, maxArticleChars: 10000, requestTimeoutMs: 5000, cacheMs: DEFAULT_JIQIZHIXIN_CACHE_MS }
const token = 'test-token'
function response(content: string, statusCode = 200): WebFetchResult {
  return { url: 'https://mcp.applications.jiqizhixin.com/rss', statusCode, body: { kind: 'text', content }, truncated: false }
}

describe('Machine Heart authorized RSS', () => {
  it('normalizes escaped and ordinary CDATA and excludes Pro member previews', async () => {
    const xml = await readFile(fixtureUrl, 'utf8')
    const feed = parseJiqizhixinRss(xml, 10)
    expect(feed.skippedPreviewCount).toBe(1)
    expect(feed.articles).toHaveLength(2)
    expect(feed.articles[0]).toMatchObject({
      source: 'jiqizhixin', title: 'A mathematical system improves agent reasoning',
      canonicalUrl: 'https://www.jiqizhixin.com/articles/2026-09-06-6',
      url: 'https://www.jiqizhixin.com/articles/2026-09-06-6',
      author: 'Machine Heart', publishedAt: '2026-09-06T11:08:26.000Z',
      excerpt: 'Researchers introduced a system for testing adaptive reasoning.',
      sourceContent: expect.stringContaining('important evidence'),
    })
    expect(feed.articles[0]?.sourceContent).not.toMatch(/CDATA|ignoreMe|<p>/)
    expect(feed.articles[1]?.sourceContent).toBe('A complete report describing efficient model inference.')
    expect(parseJiqizhixinRss(xml, 1).articles).toHaveLength(1)
  })

  it('rejects data-service pages, malformed XML, and entity declarations', () => {
    for (const xml of ['{', '<html><body>Data service</body></html>', '<!DOCTYPE rss [<!ENTITY test "unsafe">]><rss/>']) {
      expect(() => parseJiqizhixinRss(xml, 10)).toThrow(expect.objectContaining({ code: 'INVALID_RESPONSE' }))
    }
    expect(parseJiqizhixinRss('<rss><channel><title>Empty feed</title></channel></rss>', 10).articles).toEqual([])
  })

  it('refuses foreign hosts and never uses descriptions as full article bodies', async () => {
    const xml = '<rss><channel><item><title>Foreign</title><link>https://attacker.example/article</link><content:encoded>Foreign content</content:encoded></item><item><title>Metadata only</title><link>https://www.jiqizhixin.com/articles/missing</link><description>Excerpt only</description></item></channel></rss>'
    const article = parseJiqizhixinRss(xml, 10).articles[0]!
    expect(article.title).toBe('Metadata only')
    expect(article).not.toHaveProperty('sourceContent')
    const source = new JiqizhixinSource({ fetch: async () => response(xml) }, config, new ArticleRepository(new MemoryArticleTable()))
    source.setToken(token)
    await expect(source.read(article)).rejects.toMatchObject({ code: 'EMPTY_CONTENT' })
  })

  it('tests, crawls, restarts, and reads saved source text with one RSS request', async () => {
    const xml = await readFile(fixtureUrl, 'utf8')
    const fetch = vi.fn<WebRuntime['fetch']>(async () => response(xml))
    const table = new MemoryArticleTable()
    const feeds = new MemoryKvTable<'jiqizhixin', JiqizhixinFeedCache>()
    const repository = new ArticleRepository(table, undefined, feeds)
    const source = new JiqizhixinSource({ fetch }, config, repository)
    source.setToken(token)
    await expect(source.test()).resolves.toMatchObject({ articleCount: 2, skippedPreviewCount: 1, cached: false })
    expect(table.size).toBe(0)
    await expect(source.test()).resolves.toMatchObject({ cached: true })
    await repository.registerDiscovered(await source.discover())
    expect(fetch).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith({ url: 'https://mcp.applications.jiqizhixin.com/rss?token=test-token' }, expect.any(AbortSignal))
    const reopened = new ArticleRepository(table, undefined, feeds)
    const restarted = new JiqizhixinSource({ fetch }, { ...config, maxArticleChars: 50 }, reopened)
    restarted.setToken(token)
    await expect(restarted.test()).resolves.toMatchObject({ cached: true })
    restarted.setToken('')
    const article = new ArticleRepository(table).list()[0]!
    const document = await restarted.read(article)
    expect(document.content).toHaveLength(50)
    expect(document.contentHash).toBe(createHash('sha256').update(article.sourceContent!).digest('hex'))
    expect(fetch).toHaveBeenCalledOnce()
    expect(JSON.stringify(repository.getJiqizhixinFeedCache())).not.toContain(token)
    expect(jiqizhixinFeedCacheSchema.safeParse(repository.getJiqizhixinFeedCache()).success).toBe(true)
  })

  it('requires a token before dispatch and refreshes only after the configured interval', async () => {
    vi.useFakeTimers()
    try {
      const xml = await readFile(fixtureUrl, 'utf8')
      const fetch = vi.fn<WebRuntime['fetch']>(async () => response(xml))
      const source = new JiqizhixinSource({ fetch }, config, new ArticleRepository(new MemoryArticleTable()))
      await expect(source.test()).rejects.toMatchObject({ code: 'TOKEN_REQUIRED' })
      expect(fetch).not.toHaveBeenCalled()
      source.setToken(token)
      await source.test()
      vi.setSystemTime(Date.now() + config.cacheMs - 1)
      await source.test()
      expect(fetch).toHaveBeenCalledOnce()
      vi.setSystemTime(Date.now() + 1)
      await source.test()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it.each([[401, 'UNAUTHORIZED'], [403, 'UNAUTHORIZED'], [429, 'RATE_LIMITED'], [503, 'HTTP_ERROR']] as const)(
    'reports HTTP %s and caches the failure instead of consuming quota again', async (status, code) => {
      const fetch = vi.fn<WebRuntime['fetch']>(async () => response('failure', status))
      const repository = new ArticleRepository(new MemoryArticleTable())
      const source = new JiqizhixinSource({ fetch }, config, repository)
      source.setToken(token)
      await expect(source.test()).rejects.toMatchObject({ code })
      await expect(source.discover()).rejects.toMatchObject({ code })
      expect(fetch).toHaveBeenCalledOnce()
      expect(jiqizhixinFeedCacheSchema.safeParse(repository.getJiqizhixinFeedCache()).success).toBe(true)
    },
  )

  it('redacts transport credentials and preserves structured causes', async () => {
    const fetch = vi.fn<WebRuntime['fetch']>(async () => { throw new HarnessError(`Failed https://mcp.applications.jiqizhixin.com/rss?token=${token}`, 'NETWORK') })
    const source = new JiqizhixinSource({ fetch }, config, new ArticleRepository(new MemoryArticleTable()))
    source.setToken(token)
    try { await source.test(); expect.fail('Expected transport failure') }
    catch (error) {
      expect(error).toMatchObject({ code: 'FETCH_FAILED', cause: { code: 'NETWORK', message: expect.stringContaining('[redacted]') } })
      expect(String(error)).not.toContain(token)
      expect(JSON.stringify(error)).not.toContain(token)
    }
  })

  it('coalesces simultaneous RSS reads and never substitutes another article for a legacy record', async () => {
    const xml = await readFile(fixtureUrl, 'utf8')
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const fetch = vi.fn<WebRuntime['fetch']>(async () => { started.resolve(); await gate.promise; return response(xml) })
    const source = new JiqizhixinSource({ fetch }, config, new ArticleRepository(new MemoryArticleTable()))
    source.setToken(token)
    const first = source.test()
    try {
      await started.promise
      const second = source.discover()
      gate.resolve()
      await first
      await second
      expect(fetch).toHaveBeenCalledOnce()
      await expect(source.read({ source: 'jiqizhixin', title: 'Old article', url: 'https://www.jiqizhixin.com/articles/old', canonicalUrl: 'https://www.jiqizhixin.com/articles/old' }))
        .rejects.toMatchObject({ code: 'ARTICLE_NOT_AVAILABLE' })
      expect(fetch).toHaveBeenCalledOnce()
    } finally { gate.resolve(); await first }
  })

  it('retains the attempt after cancellation and rejects truncated feeds', async () => {
    const controller = new AbortController()
    const fetch = vi.fn<WebRuntime['fetch']>(async () => {
      controller.abort(new Error('Stopped'))
      return response('<rss/>')
    })
    const repository = new ArticleRepository(new MemoryArticleTable())
    const source = new JiqizhixinSource({ fetch }, config, repository)
    source.setToken(token)
    await expect(source.test(controller.signal)).rejects.toThrow('Stopped')
    await expect(source.test()).rejects.toMatchObject({ code: 'FETCH_FAILED' })
    expect(fetch).toHaveBeenCalledOnce()
    const truncated = new JiqizhixinSource({ fetch: async () => ({ ...response('partial'), truncated: true }) }, config, new ArticleRepository(new MemoryArticleTable()))
    truncated.setToken(token)
    await expect(truncated.test()).rejects.toMatchObject({ code: 'TRUNCATED_RESPONSE' })
  })
})
