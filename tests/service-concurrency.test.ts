/** Deterministic evidence for queue overlap, incremental commits, and shutdown ownership. */
import { readFile } from 'node:fs/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { AiDailyService, type AiDailyServiceConfig } from '../src/service.js'
import { ArticleRepository } from '../src/storage/repository.js'
import type { ArticleAnalysis, ArticleDocument, ArticleRecord, PeerNewsContext } from '../src/types.js'
import { MemoryArticleTable } from './helpers/memory-article-table.js'

const settings = {
  aiera: true, jiqizhixin: false, qbitai: true, modelProvider: 'test', model: 'test',
  webSearchEnabled: false, analysisConcurrency: 2,
}

function summary(article: ArticleDocument): ArticleAnalysis {
  return {
    contentHash: article.contentHash, category: 'other', duplicateOfArticleIds: [],
    summary: `Summary of ${article.title}`, detailedSummary: '## Evidence\n\nArticle summary.',
    importanceScore: 80, importanceReason: 'Relevant research.', modelProvider: 'test', model: 'test',
  }
}

async function fixture(count = 5, concurrency?: number, peer = false) {
  const aiera = await readFile(new URL('./fixtures/aiera-article.html', import.meta.url), 'utf8')
  const qbit = await readFile(new URL('./fixtures/qbitai-article.html', import.meta.url), 'utf8')
  const closeStorage = vi.fn(async () => {})
  const table = new MemoryArticleTable()
  const repository = new ArticleRepository(table, closeStorage)
  await repository.registerDiscovered(Array.from({ length: count }, (_, index) => ({
    source: 'aiera' as const, title: `Article ${index}`,
    url: `https://aiera.com.cn/concurrent-${index}`, canonicalUrl: `https://aiera.com.cn/concurrent-${index}`,
    publishedAt: `2026-11-12T12:0${index}:00Z`,
  })))
  if (peer) await repository.registerDiscovered([{
    source: 'qbitai', title: 'Duplicate report', url: 'https://www.qbitai.com/duplicate',
    canonicalUrl: 'https://www.qbitai.com/duplicate', publishedAt: '2026-11-12T01:00:00Z',
  }])
  const gates = new Map(repository.list().map(article => [article.canonicalUrl, Promise.withResolvers<void>()]))
  const calls: { article: ArticleDocument; peers: readonly PeerNewsContext[]; signal?: AbortSignal }[] = []
  let failUrl: string | undefined
  const analyze = vi.fn(async (article: ArticleDocument, peers: readonly PeerNewsContext[], signal?: AbortSignal) => {
    calls.push({ article, peers, ...(signal === undefined ? {} : { signal }) })
    const gate = gates.get(article.canonicalUrl)
    if (gate === undefined) throw new Error('Missing article gate')
    await gate.promise
    if (article.canonicalUrl === failUrl) throw new Error('Provider unavailable')
    if (article.source === 'qbitai') {
      const original = peers.find(item => item.canBeDuplicateTarget)
      if (original === undefined) throw new Error('Missing committed duplicate target')
      return {
        contentHash: article.contentHash, duplicateOfArticleIds: [original.id], modelProvider: 'test', model: 'test',
      }
    }
    return summary(article)
  })
  const config: AiDailyServiceConfig = {
    aieraFeedUrl: 'https://aiera.com.cn/feed/', qbitFeedUrl: 'https://www.qbitai.com/feed/',
    maxFeedItems: 10, maxArticleChars: 10000, requestTimeoutMs: 5000,
    modelProvider: 'test', model: 'test', maxAnalysisTokens: 500, modelTimeoutMs: 5000,
    maxArticlesPerRefresh: 10, timeZone: 'UTC',
    ...(concurrency === undefined ? {} : { analysisConcurrency: concurrency }),
  }
  const service = new AiDailyService({
    search: async () => { throw new Error('Unexpected search') },
    fetch: async request => ({
      url: request.url, statusCode: 200, truncated: false,
      body: { kind: 'html', content: request.url.includes('qbitai.com') ? qbit : aiera },
    }),
  }, { stream: () => { throw new Error('Unexpected model stream') } }, repository, config, { analyze },
  () => new Date('2026-11-12T15:00:00Z'))
  onTestFinished(async () => {
    for (const gate of gates.values()) gate.resolve()
    await service.close()
  })
  const release = (article: Pick<ArticleRecord, 'canonicalUrl'>): void => {
    const gate = gates.get(article.canonicalUrl)
    if (gate === undefined) throw new Error('Missing release gate')
    gate.resolve()
  }
  return { service, repository, table, calls, analyze, gates, closeStorage, release, fail: (url: string) => { failUrl = url } }
}

describe('parallel summary queue', () => {
  it('fills only the configured slots and commits results before the whole queue finishes', async () => {
    const run = await fixture(5, 2)
    const task = run.service.summarize()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    expect(run.service.operationProgress()).toMatchObject({
      totalArticles: 5, completedArticles: 0,
      activeArticles: [{ phase: 'analyzing' }, { phase: 'analyzing' }],
    })
    const first = run.calls[0]!.article
    run.release(first)
    await vi.waitFor(() => { expect(run.calls).toHaveLength(3) })
    expect(run.service.listProcessedArticles()).toMatchObject([{ canonicalUrl: first.canonicalUrl }])
    expect(run.service.listQueuedArticles()).toHaveLength(4)
    expect(run.service.operationProgress()).toMatchObject({ completedArticles: 1, activeArticles: [{ phase: 'analyzing' }, { phase: 'analyzing' }] })
    for (const gate of run.gates.values()) gate.resolve()
    await expect(task).resolves.toMatchObject({ processedCount: 5, failedCount: 0 })
    expect(run.calls).toHaveLength(5)
    expect(run.service.operationProgress()).toBeUndefined()
    await run.service.summarize()
    expect(run.calls).toHaveLength(5)
  })

  it('defaults to three slots and snapshots concurrency until the next queue run', async () => {
    const run = await fixture(5)
    const task = run.service.summarize()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(3) })
    run.service.setSettings({ ...settings, analysisConcurrency: 1 })
    run.release(run.calls[0]!.article)
    await vi.waitFor(() => { expect(run.calls).toHaveLength(4) })
    expect(run.service.operationProgress()?.activeArticles).toHaveLength(3)
    for (const gate of run.gates.values()) gate.resolve()
    await task
    for (const article of run.repository.list()) await run.repository.markFailed(article.id, 'Explicit retry')
    run.calls.length = 0
    for (const article of run.repository.list()) run.gates.set(article.canonicalUrl, Promise.withResolvers<void>())
    const retry = run.service.retryFailures()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(1) })
    expect(run.service.operationProgress()?.activeArticles).toHaveLength(1)
    for (const gate of run.gates.values()) gate.resolve()
    await expect(retry).resolves.toMatchObject({ processedCount: 5, failedCount: 0 })
  })

  it('contains article failures, skips them in summaries, and retries them explicitly in parallel', async () => {
    const run = await fixture(4, 2)
    const previous = run.repository.list()[0]!
    await run.repository.markFailed(previous.id, 'Previous failure')
    const task = run.service.summarize()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    const failed = run.calls[0]!.article
    run.fail(failed.canonicalUrl)
    run.release(failed)
    await vi.waitFor(() => { expect(run.calls).toHaveLength(3) })
    expect(run.service.listQueuedArticles().find(item => item.canonicalUrl === failed.canonicalUrl))
      .toMatchObject({ status: 'failed', error: 'Provider unavailable' })
    for (const gate of run.gates.values()) gate.resolve()
    await expect(task).resolves.toMatchObject({ processedCount: 2, failedCount: 1 })
    expect(run.calls.some(call => call.article.canonicalUrl === previous.canonicalUrl)).toBe(false)
    await run.service.summarize()
    expect(run.calls).toHaveLength(3)
    run.calls.length = 0
    run.fail('')
    for (const article of run.service.listQueuedArticles()) run.gates.set(article.canonicalUrl, Promise.withResolvers<void>())
    const retry = run.service.retryFailures()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    for (const gate of run.gates.values()) gate.resolve()
    await expect(retry).resolves.toMatchObject({ processedCount: 2, failedCount: 0 })
  })

  it('waits for a publisher batch to commit before offering it as duplicate context', async () => {
    const run = await fixture(2, 2, true)
    const task = run.service.summarize()
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    expect(run.calls.every(call => call.article.source === 'aiera')).toBe(true)
    for (const call of run.calls) {
      expect(call.peers).toMatchObject([{ source: 'qbitai', canBeDuplicateTarget: false }])
    }
    run.release(run.calls[0]!.article)
    await vi.waitFor(() => { expect(run.service.listProcessedArticles()).toHaveLength(1) })
    expect(run.calls).toHaveLength(2)
    run.release(run.calls[1]!.article)
    await vi.waitFor(() => { expect(run.calls).toHaveLength(3) })
    expect(run.calls[2]!.peers).toMatchObject([
      { source: 'aiera', canBeDuplicateTarget: true }, { source: 'aiera', canBeDuplicateTarget: true },
    ])
    run.release(run.calls[2]!.article)
    await expect(task).resolves.toMatchObject({ processedCount: 3, failedCount: 0 })
    expect(run.service.dailyDigest().articles).toHaveLength(2)
    const duplicate = run.repository.list().find(article => article.source === 'qbitai')!
    expect(duplicate.duplicateOfArticleIds).toHaveLength(1)
    expect(duplicate).not.toHaveProperty('summary')
  })

  it('cancels every active request and awaits late workers before releasing storage', async () => {
    const run = await fixture(5, 2)
    const task = run.service.summarize()
    const rejected = expect(task).rejects.toThrow('closing')
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    const closing = run.service.close()
    expect(run.calls.every(call => call.signal?.aborted)).toBe(true)
    expect(run.closeStorage).not.toHaveBeenCalled()
    run.release(run.calls[0]!.article)
    await vi.waitFor(() => { expect(run.service.operationProgress()?.activeArticles).toHaveLength(1) })
    expect(run.closeStorage).not.toHaveBeenCalled()
    run.release(run.calls[1]!.article)
    await closing
    await rejected
    expect(run.calls).toHaveLength(2)
    expect(run.repository.list().every(article => article.status === 'discovered')).toBe(true)
    expect(run.closeStorage).toHaveBeenCalledOnce()
    expect(run.service.operationProgress()).toBeUndefined()
  })

  it.each(['processed', 'failed'])('drains workers when saving a %s record fails', async status => {
    const run = await fixture(5, 2)
    const task = run.service.summarize()
    const outcome = task.then(value => ({ value }), error => ({ error }))
    await vi.waitFor(() => { expect(run.calls).toHaveLength(2) })
    const first = run.calls[0]!.article
    if (status === 'failed') run.fail(first.canonicalUrl)
    vi.spyOn(run.table, 'update').mockRejectedValueOnce(new Error('Storage unavailable'))
    run.release(first)
    await vi.waitFor(() => { expect(run.calls[1]!.signal?.aborted).toBe(true) })
    expect(run.service.operationProgress()?.activeArticles).toHaveLength(1)
    expect(run.calls).toHaveLength(2)
    expect(run.closeStorage).not.toHaveBeenCalled()
    run.release(run.calls[1]!.article)
    expect(await outcome).toMatchObject({ error: new Error('Storage unavailable') })
    expect(run.service.operationProgress()).toBeUndefined()
    expect(run.repository.list().every(article => article.status === 'discovered')).toBe(true)
  })
})
