// @vitest-environment jsdom

import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DashboardPage, DashboardToast } from '../src/client/Dashboard.js'
import type { DashboardState } from '../src/client/controller.js'
import { zh } from '../src/client/locales.js'
import type { ArticleId } from '../src/types.js'

afterEach(cleanup)

function translate(key: string, values?: Record<string, unknown>): string {
  const labels: Record<string, string> = zh
  let copy = labels[key] ?? key
  for (const [name, value] of Object.entries(values ?? {})) copy = copy.replace(`{${name}}`, String(value))
  return copy
}

function renderDashboard(state: DashboardState) {
  const store = createSnapshotStore(state)
  const useAiDaily = <Selected,>(selector: (snapshot: DashboardState) => Selected): Selected =>
    useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()))
  const crawl = vi.fn(async () => {})
  const summarize = vi.fn(async () => {})
  const retryFailures = vi.fn(async () => {})
  const props = {
    ensureLoaded: vi.fn(),
    dismissToast: vi.fn(),
    crawl,
    dismissArticle: vi.fn(),
    dismissMessage: vi.fn(),
    load: vi.fn(),
    loadMore: vi.fn(),
    openArticle: vi.fn(),
    reanalyzeArticle: vi.fn(),
    retryFailures,
    summarize,
    useAiDaily,
    t: translate,
  }
  render(<><DashboardPage {...props} /><DashboardToast {...props} /></>)
  return { ...props, store }
}

function emptySnapshot(date = '2026-09-07') {
  return {
    currentDate: '2026-09-07',
    digest: {
      date,
      generatedAt: '2026-09-07T01:00:00.000Z',
      timeZone: 'Asia/Shanghai',
      articles: [],
    },
    sourceSettings: { aiera: true, jiqizhixin: true, qbitai: true },
    articles: [],
    totalProcessed: 0,
    queue: [],
    totalQueued: 0,
    totalFailed: 0,
  } as const
}

describe('AI Daily dashboard queue', () => {
  it('uses the shared completion toast when a crawl finds no new articles', () => {
    renderDashboard({
      toast: { kind: 'crawl', discoveredCount: 0 },
      snapshot: emptySnapshot(),
    })

    expect(screen.getByRole('alert').textContent).toContain('没有新增的文章。')
    expect(screen.getByRole('alert').textContent).not.toContain('新增 0 篇')
  })

  it('renders in the main panel without a dialog and uses the selected date for crawling', () => {
    const { crawl } = renderDashboard({
      snapshot: emptySnapshot('2026-09-05'),
    })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'AI 日报' })).toBeDefined()
    expect(screen.queryByRole('button', { name: '关闭 AI 日报' })).toBeNull()
    expect((screen.getByLabelText('日报日期') as HTMLInputElement).value).toBe('2026-09-05')
    fireEvent.click(screen.getByRole('button', { name: '爬取所有文章' }))
    expect(crawl).toHaveBeenCalledWith('2026-09-05')
  })

  it('offers a retry after the initial request fails without showing empty lists', () => {
    const { ensureLoaded } = renderDashboard({ error: 'Snapshot unavailable' })
    expect(screen.getByRole('alert').textContent).toContain('Snapshot unavailable')
    expect(screen.queryByText('待读队列为空')).toBeNull()
    expect(ensureLoaded).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(ensureLoaded).toHaveBeenCalledTimes(2)
  })

  it('returns from the reader to the selected category and focused article', () => {
    const item = {
      id: 'a'.repeat(64) as ArticleId,
      title: 'Paper title',
      source: 'aiera' as const,
      url: 'https://example.com/paper',
      category: 'latest-papers' as const,
      importanceScore: 80,
      importanceReason: 'Relevant paper',
      summary: 'Short summary',
    }
    const snapshot = emptySnapshot()
    const { store, openArticle, dismissArticle } = renderDashboard({
      snapshot: { ...snapshot, digest: { ...snapshot.digest, articles: [item] } },
    })
    const papers = screen.getByRole('button', { name: /最新论文/ })
    fireEvent.click(papers)
    const opener = screen.getByRole('button', { name: /Paper title/ })
    opener.focus()
    fireEvent.click(opener)
    expect(openArticle).toHaveBeenCalledWith(item.id)
    act(() => store.set({
      ...store.getSnapshot(),
      selected: {
        ...item, processedAt: '2026-09-07T02:00:00Z', duplicateOfCount: 0,
        modelProvider: 'provider', model: 'model', detailedSummary: 'Article details',
      },
    }))
    expect(screen.getByRole('article').textContent).toContain('Article details')
    expect(screen.queryByRole('heading', { name: 'AI 日报' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: '返回日报' }), { key: 'Escape' })
    expect(dismissArticle).toHaveBeenCalledOnce()
    act(() => store.set({ ...store.getSnapshot(), selected: undefined }))
    expect(papers.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(opener)
  })

  it('shows pending and failed articles together and retries all errors with one action', () => {
    const pendingId = 'a'.repeat(64) as ArticleId
    const failedId = 'b'.repeat(64) as ArticleId
    const { retryFailures, summarize } = renderDashboard({
      snapshot: {
        ...emptySnapshot(),
        queue: [{
          id: pendingId,
          source: 'qbitai',
          title: 'Pending article',
          url: 'https://www.qbitai.com/pending',
          excerpt: 'Rough metadata from the feed.',
          status: 'pending',
        }, {
          id: failedId,
          source: 'aiera',
          title: 'Failed article',
          url: 'https://aiera.com.cn/failed',
          status: 'failed',
          error: 'Model route was unavailable.',
        }],
        totalQueued: 2,
        totalFailed: 1,
      },
    })

    expect(screen.getByText('Rough metadata from the feed.')).toBeDefined()
    expect(screen.getByText('Model route was unavailable.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '请求全部总结' }))
    expect(summarize).toHaveBeenCalledWith('2026-09-07')
    fireEvent.click(screen.getByRole('button', { name: '重试错误' }))
    expect(retryFailures).toHaveBeenCalledWith('2026-09-07')
  })

  it('renders independent progress inside multiple active queue articles', () => {
    const activeId = 'c'.repeat(64) as ArticleId
    const searchingId = 'd'.repeat(64) as ArticleId
    const waitingId = 'e'.repeat(64) as ArticleId
    renderDashboard({
      operation: 'summarize',
      progress: {
        operation: 'summarize',
        phase: 'analyzing',
        startedAt: '2026-09-07T01:00:00.000Z',
        completedArticles: 0,
        totalArticles: 3,
        currentArticleId: activeId,
        currentArticleIndex: 1,
        currentArticleTitle: 'Active article',
        activeArticles: [
          { id: activeId, title: 'Active article', index: 1, phase: 'analyzing' },
          { id: searchingId, title: 'Searching article', index: 2, phase: 'searching' },
        ],
      },
      snapshot: {
        ...emptySnapshot(),
        queue: [{
          id: activeId,
          source: 'jiqizhixin',
          title: 'Active article',
          url: 'https://www.jiqizhixin.com/articles/active',
          status: 'pending',
        }, {
          id: searchingId, source: 'jiqizhixin', title: 'Searching article',
          url: 'https://www.jiqizhixin.com/articles/searching', status: 'pending',
        }, {
          id: waitingId, source: 'qbitai', title: 'Waiting article',
          url: 'https://www.qbitai.com/waiting', status: 'pending',
        }],
        totalQueued: 3,
      },
    })

    const row = screen.getByText('Active article').closest('li')
    expect(row?.textContent).toContain('正在请求模型总结')
    expect(row?.querySelector('[aria-hidden="true"]')).not.toBeNull()
    expect(screen.getByText('Searching article').closest('li')?.textContent).toContain('正在搜索核验资料')
    expect(screen.getByText('Waiting article').closest('li')?.textContent).toContain('等待处理')
    expect((screen.getByLabelText('日报日期') as HTMLInputElement).disabled).toBe(false)
  })
})
