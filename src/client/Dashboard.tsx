import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import clsx from 'clsx'
import {
  Button,
  HoverCard,
  IconCheckCircleOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconClockOutlineRegular,
  FailureNotice,
  IconDownloadOutlineRegular,
  IconListPenOutlineRegular,
  IconRefreshOutlineRegular,
  IconWarningOutlineRegular,
  SegmentedTabs,
  StateDot,
  Tag,
  Toast,
  LinkIconRegular,
  MarkdownText,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  TranslateNS,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {
  DashboardArticleDetail,
  DashboardArticleItem,
  DashboardDuplicateTarget,
  DashboardQueueItem,
} from '../dashboard/types.js'
import type { ArticleCategory, ArticleSource, DailyOperationPhase } from '../types.js'
import type { DashboardInjected, DashboardState } from './controller.js'
import { NS } from './locales.js'
import { NewsIcon } from './NewsIcon.js'
import css from './Dashboard.module.css'

type DashboardActions = Omit<DashboardInjected, 'hooks'>
type DashboardPageProps = InjectFace<DashboardInjected> & PropsLocale<typeof NS>
type DashboardStatusProps = InjectFace<Pick<DashboardInjected, 'hooks'>> & PropsLocale<typeof NS>
type PanelProps = {
  readonly state: DashboardState
  readonly actions: DashboardActions
  readonly t: TranslateNS<typeof NS>
}
type Pane = 'digest' | 'queue' | 'library'

function sourceName(source: DashboardArticleItem['source'], t: TranslateNS<typeof NS>): string {
  if (source === 'aiera') return t('source.aiera')
  if (source === 'jiqizhixin') return t('source.jiqizhixin')
  return t('source.qbitai')
}

type DigestCategory = ArticleCategory | 'all'

const DIGEST_CATEGORIES: readonly DigestCategory[] = [
  'all',
  'latest-papers',
  'major-companies',
  'ai-applications',
  'other',
]

function categoryName(category: DigestCategory, t: TranslateNS<typeof NS>): string {
  if (category === 'all') return t('category.all')
  if (category === 'latest-papers') return t('category.latestPapers')
  if (category === 'major-companies') return t('category.majorCompanies')
  if (category === 'ai-applications') return t('category.aiApplications')
  return t('category.other')
}

function OriginalLink({ url, t }: {
  readonly url: string
  readonly t: TranslateNS<typeof NS>
}) {
  return (
    <a className={css.link} href={url} target="_blank" rel="noopener noreferrer">
      <LinkIconRegular kind="url" size={12} />
      {t('article.original')}
    </a>
  )
}

function ScoreBadge({ score, t }: {
  readonly score: number
  readonly t: TranslateNS<typeof NS>
}) {
  const style = {
    '--ai-daily-score-red-yellow': `${Math.min(100, Math.max(0, (score - 50) * 4))}%`,
    '--ai-daily-score-yellow-green': `${Math.min(100, Math.max(0, (score - 75) * 4))}%`,
  } as CSSProperties
  return <span className={css.score} style={style}>{t('article.score', { score })}</span>
}

function DuplicateStatus({ count, t }: {
  readonly count: number
  readonly t: TranslateNS<typeof NS>
}) {
  return (
    <span className={css.duplicateStatus}>
      <small>{t('library.duplicates', { count })}</small>
      <Tag tone="warning">{t('article.duplicate')}</Tag>
    </span>
  )
}

function EarliestReportLink({ target, openArticle, includeTitle = false, t }: {
  readonly target: DashboardDuplicateTarget
  readonly openArticle: DashboardActions['openArticle']
  readonly includeTitle?: boolean
  readonly t: TranslateNS<typeof NS>
}) {
  return (
    <button
      type="button"
      className={css.link}
      onClick={() => { void openArticle(target.id) }}
    >
      {includeTitle ? t('article.earliest', { title: target.title }) : t('article.earliestShort')}
    </button>
  )
}

function ReanalyzeButton({ article, reanalyzeArticle, state, t }: {
  readonly article: { readonly id: string; readonly source: ArticleSource }
  readonly reanalyzeArticle: DashboardActions['reanalyzeArticle']
  readonly state: DashboardState
  readonly t: TranslateNS<typeof NS>
}) {
  const active = state.reanalyzingArticleId === article.id
  return (
    <button
      type="button"
      className={css.reanalyze}
      disabled={
        state.operation !== undefined
        || state.activity !== undefined
        || state.snapshot?.sourceSettings[article.source] === false
      }
      onClick={() => { void reanalyzeArticle(article.id) }}
    >
      {active ? <StateDot state="ongoing" size={14} /> : null}
      {t(active ? 'article.reanalyzing' : 'article.reanalyze')}
    </button>
  )
}

function displayTime(value: string | undefined, t: TranslateNS<typeof NS>): string {
  if (value === undefined) return t('date.unknown')
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  return new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date)
}

function MarkdownContent({ text, t }: {
  readonly text: string
  readonly t: TranslateNS<typeof NS>
}) {
  const labels = useMemo<MarkdownLabels>(() => ({
    code: { copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') },
    footnotes: t('markdown.footnotes'),
  }), [t])
  return <div className={css.markdown}><MarkdownText text={text} labels={labels} /></div>
}

/** The sidebar keeps showing the task state when the page is not selected. */
export function DashboardActivity({ useAiDaily, wide, t }: PropsRuntime<'sidebar.panellist.trailing'> & DashboardStatusProps) {
  const running = useAiDaily(state => state.operation !== undefined)
  if (!running) return null
  return (
    <span className={css.running} role="status" aria-label={t('background.running')}>
      {wide ? t('background.short') : null}
    </span>
  )
}

/** Completion feedback belongs to the shell so it survives panel changes. */
export function DashboardToast({ useAiDaily, t, dismissToast }: DashboardStatusProps & Pick<DashboardInjected, 'dismissToast'>) {
  const toast = useAiDaily(state => state.toast)
  if (toast === undefined) return null
  if (toast.kind === 'crawl') {
    const text = toast.discoveredCount === 0
      ? t('queue.crawlNoChanges')
      : t('queue.crawlSuccess', { discovered: toast.discoveredCount })
    return <Toast text={text} tone="success" onDone={dismissToast} />
  }
  if (toast.failedCount > 0) {
    return <Toast text={t('queue.analysisFailures', { failed: toast.failedCount })} icon={<IconWarningOutlineRegular />} onDone={dismissToast} />
  }
  return <Toast text={t('queue.analysisSuccess', { processed: toast.processedCount })} tone="success" onDone={dismissToast} />
}

function EmptyState({ pane, title, description }: {
  readonly pane: Pane
  readonly title: string
  readonly description: string
}) {
  const Icon = { digest: NewsIcon, queue: IconClockOutlineRegular, library: IconCheckCircleOutlineRegular }[pane]
  return (
    <div className={css.empty}>
      <Icon size={30} />
      <strong>{title}</strong>
      <span>{description}</span>
    </div>
  )
}

function ArticleDetail({ article, actions, state, t }: PanelProps & { readonly article: DashboardArticleDetail }) {
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [])
  const duplicate = article.duplicateOfCount > 0
  return (
    <article className={css.reader} tabIndex={-1} aria-labelledby="ai-daily-article" onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.stopPropagation()
        actions.dismissArticle()
      }
    }}>
      <header className={css.toolbar}>
        <Button ref={back} icon={<IconChevronLeftOutlineRegular size={16} />} onClick={actions.dismissArticle}>
          {t('article.back')}
        </Button>
        <div className={css.rowFooterActions}>
          <ReanalyzeButton article={article} reanalyzeArticle={actions.reanalyzeArticle} state={state} t={t} />
          <OriginalLink url={article.url} t={t} />
        </div>
      </header>
      <div className={css.readerScroll}>
        <div className={css.prose}>
          <div className={css.meta}>
            <span>{sourceName(article.source, t)}</span>
            {duplicate
              ? <DuplicateStatus count={article.duplicateOfCount} t={t} />
              : <Tag tone="info">{categoryName(article.category ?? 'other', t)}</Tag>}
            {!duplicate && article.importanceScore !== undefined ? <ScoreBadge score={article.importanceScore} t={t} /> : null}
            <span>{displayTime(article.publishedAt, t)}</span>
          </div>
          <h1 id="ai-daily-article" className={css.detailTitle}>{article.title}</h1>
          {duplicate ? (
            <section className={css.duplicateDetail}>
              <p>{t('article.duplicateDescription')}</p>
              {article.duplicateTarget === undefined ? null
                : <EarliestReportLink target={article.duplicateTarget} openArticle={actions.openArticle} includeTitle t={t} />}
            </section>
          ) : (
            <>
              {article.detailedSummary === undefined ? null : <MarkdownContent text={article.detailedSummary} t={t} />}
              {article.importanceReason === undefined ? null : (
                <section className={css.reason}>
                  <h2>{t('article.why')}</h2>
                  <MarkdownContent text={article.importanceReason} t={t} />
                </section>
              )}
            </>
          )}
          <footer className={css.detailFooter}>{t('article.model', { provider: article.modelProvider, model: article.model })}</footer>
        </div>
      </div>
    </article>
  )
}

function DigestPanel({ state, actions, t }: PanelProps) {
  const [category, setCategory] = useState<DigestCategory>('all')
  const snapshot = state.snapshot
  const digest = snapshot?.digest
  const articles = digest?.articles.filter(article => category === 'all' || article.category === category) ?? []
  return (
    <section className={clsx(css.panel, css.digest)} id="daily-digest" aria-label={t('digest.title')}>
      <div className={css.filters} role="group" aria-label={t('category.tabs')}>
        {DIGEST_CATEGORIES.map(value => {
          const count = digest?.articles.filter(article => value === 'all' || article.category === value).length ?? 0
          return (
            <Button
              size="sm"
              aria-pressed={category === value}
              className={css.filter}
              key={value}
              onClick={() => { setCategory(value) }}
            >
              {categoryName(value, t)}
              <span className={css.count}>{count}</span>
            </Button>
          )
        })}
      </div>
      {digest === undefined || digest.articles.length === 0
        ? <EmptyState pane="digest"
            title={t(snapshot?.totalProcessed ? 'empty.date.title' : 'empty.none.title')}
            description={t(snapshot?.totalProcessed ? 'empty.date.body' : 'empty.none.body')} />
        : articles.length === 0
          ? <EmptyState pane="digest" title={t('empty.category.title')} description={t('empty.category.body')} />
        : (
          <ol className={css.list} key={`${digest.date}-${category}`}>
            {articles.map((article, index) => (
              <li className={clsx(css.row, css.item)} key={article.id}>
                <button className={css.cardButton} type="button" onClick={() => { void actions.openArticle(article.id) }}>
                  <span className={css.rowTop}>
                    <span className={css.rank}>{index + 1}</span>
                    <span className={css.rowTitle}>{article.title}</span>
                    <ScoreBadge score={article.importanceScore} t={t} />
                  </span>
                  <span className={css.summary}>{article.summary}</span>
                </button>
                <div className={css.rowFooter}>
                  <div className={css.meta}><span>{sourceName(article.source, t)}</span><span>{displayTime(article.publishedAt, t)}</span></div>
                  <div className={css.rowFooterActions}>
                    <ReanalyzeButton article={article} reanalyzeArticle={actions.reanalyzeArticle} state={state} t={t} />
                    <OriginalLink url={article.url} t={t} />
                  </div>
                </div>
              </li>
            ))}
          </ol>
        )}
    </section>
  )
}

function LibraryItem({ article, state, actions, t }: PanelProps & { readonly article: DashboardArticleItem }) {
  const anchor = (
    <div className={css.item}>
      <button className={css.cardButton} type="button" onClick={() => { void actions.openArticle(article.id) }}>
        <span className={css.rowTop}>
          <span className={css.rowTitle}>{article.title}</span>
          {article.duplicateOfCount > 0
            ? <DuplicateStatus count={article.duplicateOfCount} t={t} />
            : article.importanceScore === undefined ? null : <ScoreBadge score={article.importanceScore} t={t} />}
        </span>
      </button>
      <div className={css.rowFooter}>
        <div className={css.meta}>
          {article.category === undefined ? null : <Tag tone="info">{categoryName(article.category, t)}</Tag>}
          <span>{t('library.badge')}</span>
          <span>{sourceName(article.source, t)}</span>
          <span>{t('library.analyzed', { time: displayTime(article.processedAt, t) })}</span>
        </div>
        <div className={css.rowFooterActions}>
          {article.duplicateTarget === undefined ? null
            : <EarliestReportLink target={article.duplicateTarget} openArticle={actions.openArticle} t={t} />}
          <ReanalyzeButton article={article} reanalyzeArticle={actions.reanalyzeArticle} state={state} t={t} />
          <OriginalLink url={article.url} t={t} />
        </div>
      </div>
    </div>
  )
  if (!article.summary) return anchor
  return (
    <HoverCard
      anchor={anchor}
      variant="preview"
      openDelayMs={300}
      disabled={state.selected !== undefined}
      content={<div className={css.preview}>{article.summary}</div>}
    />
  )
}

function LibraryPanel({ state, actions, t }: PanelProps) {
  const snapshot = state.snapshot
  const articles = snapshot?.articles ?? []
  return (
    <section className={clsx(css.panel, css.library)} id="daily-library" aria-label={t('library.title')}>
      <header className={css.panelHead}>
        <h2>{t('library.title')}</h2>
        <Tag tone="neutral">{t('library.count', { count: snapshot?.totalProcessed ?? 0 })}</Tag>
      </header>
      {articles.length === 0
        ? <EmptyState pane="library" title={t('empty.none.title')} description={t('empty.none.body')} />
        : (
          <ul className={css.list} key={snapshot?.digest.date}>
            {articles.map(article => (
              <li className={css.row} key={article.id}>
                <LibraryItem article={article} state={state} actions={actions} t={t} />
              </li>
            ))}
          </ul>
        )}
      {snapshot !== undefined && articles.length < snapshot.totalProcessed
        ? <Button size="sm" className={css.more} disabled={state.activity !== undefined || state.operation !== undefined} onClick={() => { void actions.loadMore() }}>{t('library.more')}</Button>
        : null}
    </section>
  )
}

function queueProgressLabel(phase: DailyOperationPhase | undefined, t: TranslateNS<typeof NS>): string {
  if (phase === 'reading') return t('queue.phase.reading')
  if (phase === 'searching') return t('queue.phase.searching')
  if (phase === 'fetching') return t('queue.phase.fetching')
  if (phase === 'analyzing') return t('queue.phase.analyzing')
  if (phase === 'saving') return t('queue.phase.saving')
  return t('queue.phase.waiting')
}

function QueueRow({ article, state, t }: {
  readonly article: DashboardQueueItem
  readonly state: DashboardState
  readonly t: TranslateNS<typeof NS>
}) {
  const progress = state.progress
  const phase = progress?.activeArticles === undefined
    ? progress?.currentArticleId === article.id ? progress.phase : undefined
    : progress.activeArticles.find(entry => entry.id === article.id)?.phase
  const active = phase !== undefined
  const queued = (
    (state.operation === 'summarize' && article.status === 'pending')
    || (state.operation === 'retry-failures' && article.status === 'failed')
  )
  return (
    <li className={clsx(css.queueRow, article.status === 'failed' && css.queueRowFailed, active && css.queueRowActive)}>
      <div className={css.rowTop}>
        <h3>{article.title}</h3>
        <span className={clsx(css.queueState, article.status === 'failed' && !active && css.queueStateFailed)}>
          {active ? <StateDot state="ongoing" size={14} /> : null}
          {active
            ? queueProgressLabel(phase, t)
            : queued
              ? t('queue.status.queued')
              : t(article.status === 'failed' ? 'queue.status.failed' : 'queue.status.pending')}
        </span>
      </div>
      {article.excerpt === undefined ? null : <p className={css.queueExcerpt}>{article.excerpt}</p>}
      {article.status === 'failed' ? <p className={css.queueError}>{article.error}</p> : null}
      <div className={css.rowFooter}>
        <div className={css.meta}>
          <span>{sourceName(article.source, t)}</span>
          <span>{displayTime(article.publishedAt, t)}</span>
        </div>
        <OriginalLink url={article.url} t={t} />
      </div>
      {active ? <span className={css.queueProgress} aria-hidden="true" /> : null}
    </li>
  )
}

function QueuePanel({ state, t }: PanelProps) {
  const snapshot = state.snapshot
  const queue = snapshot?.queue ?? []
  const crawling = state.operation === 'crawl'
  return (
    <section className={clsx(css.panel, css.queue)} id="daily-queue" aria-label={t('queue.title')}>
      <header className={css.panelHead}>
        <h2>{t('queue.title')}</h2>
        <Tag tone="neutral">{t('queue.count', { count: snapshot?.totalQueued ?? 0 })}</Tag>
      </header>
      {queue.length === 0 && !crawling
        ? <EmptyState pane="queue" title={t('queue.empty.title')} description={t('queue.empty.body')} />
        : (
          <ul className={css.list} key={snapshot?.digest.date}>
            {crawling
              ? (
                <li className={css.queueCrawl} role="status" aria-live="polite">
                  <StateDot state="ongoing" size={14} />
                  <span>{t('queue.crawling')}</span>
                </li>
              )
              : null}
            {queue.map(article => <QueueRow article={article} state={state} t={t} key={article.id} />)}
          </ul>
        )}
    </section>
  )
}

function PageHeader({ state, actions, t }: PanelProps) {
  const snapshot = state.snapshot
  const date = snapshot?.digest.date
  const busy = !snapshot || state.operation !== undefined || state.activity !== undefined
  return (
    <header className={css.toolbar}>
      <div className={css.heading}>
        <h1>{t('name')}</h1>
        <input
          className={css.date}
          type="date"
          aria-label={t('digest.date')}
          value={date ?? ''}
          disabled={!snapshot || state.activity !== undefined}
          onChange={event => {
            const value = event.currentTarget.value
            if (value !== '') void actions.load(value)
          }}
        />
        {snapshot && state.activity === 'loading'
          ? <span role="status" aria-label={t('loading')}><StateDot state="ongoing" size={16} /></span>
          : null}
      </div>
      <div className={css.operations}>
        <Button
          variant="outline"
          icon={<IconDownloadOutlineRegular size={16} />}
          disabled={busy}
          onClick={() => { void actions.crawl(date) }}
        >
          {t(state.operation === 'crawl' ? 'queue.crawling' : 'queue.crawl')}
        </Button>
        <Button
          variant="primary"
          icon={<IconListPenOutlineRegular size={16} />}
          disabled={busy || !snapshot?.queue.some(article => article.status === 'pending')}
          onClick={() => { void actions.summarize(date) }}
        >
          {t(state.operation === 'summarize' ? 'queue.summarizing' : 'queue.summarize')}
        </Button>
        <Button
          icon={<IconRefreshOutlineRegular size={16} />}
          disabled={busy || !snapshot?.totalFailed}
          onClick={() => { void actions.retryFailures(date) }}
        >
          {t(state.operation === 'retry-failures' ? 'queue.retrying' : 'queue.retryFailures')}
        </Button>
      </div>
    </header>
  )
}

/** Full workspace selected by the native Harness sidebar. */
export function DashboardPage(props: DashboardPageProps) {
  const { ensureLoaded, dismissMessage, t, useAiDaily } = props
  const state = useAiDaily(snapshot => snapshot)
  const [pane, setPane] = useState<Pane>('digest')
  const lastFocus = useRef<HTMLElement | null>(null)
  const selected = state.selected
  const panelProps = { state, actions: props, t }
  useEffect(ensureLoaded, [ensureLoaded])
  useEffect(() => {
    if (!selected) lastFocus.current?.focus({ preventScroll: true })
  }, [selected])

  return (
    <section className={css.page} aria-label={t('name')}>
      {state.error !== undefined && (
        <FailureNotice
          className={css.error}
          message={state.error || t('error.generic')}
          retryLabel={t(state.snapshot ? 'message.dismiss' : 'retry')}
          onRetry={state.snapshot ? dismissMessage : ensureLoaded}
        />
      )}
      <div
        className={css.workspace}
        hidden={selected !== undefined}
        onFocusCapture={event => { lastFocus.current = event.target }}
      >
        <PageHeader {...panelProps} />
        {!state.snapshot ? (
          state.error === undefined && (
            <div className={css.loading} role="status" aria-label={t('loading')}>
              <StateDot state="ongoing" size={22} />
            </div>
          )
        ) : (
          <>
            <SegmentedTabs<Pane>
              className={css.views}
              label={t('sections')}
              value={pane}
              onChange={setPane}
              items={[
                { id: 'daily-tab-digest', panelId: 'daily-digest', value: 'digest', label: t('digest.title') },
                { id: 'daily-tab-queue', panelId: 'daily-queue', value: 'queue', label: t('sections.queue') },
                { id: 'daily-tab-library', panelId: 'daily-library', value: 'library', label: t('sections.library') },
              ]}
            />
            <div className={css.grid} data-pane={pane}>
              <DigestPanel {...panelProps} />
              <QueuePanel {...panelProps} />
              <LibraryPanel {...panelProps} />
            </div>
          </>
        )}
      </div>
      {selected && <ArticleDetail {...panelProps} article={selected} key={selected.id} />}
    </section>
  )
}
