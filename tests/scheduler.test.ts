import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { dueAutomaticRefreshDate, installAutomaticRefresh } from '../src/scheduler.js'

const config = {
  enabled: true,
  hour: 8,
  minute: 30,
  timeZone: 'Asia/Shanghai',
  checkIntervalMs: 60_000,
}

describe('dueAutomaticRefreshDate', () => {
  it('becomes due at the configured local wall-clock time', () => {
    expect(dueAutomaticRefreshDate(new Date('2026-09-06T00:29:59.000Z'), config)).toBeUndefined()
    expect(dueAutomaticRefreshDate(new Date('2026-09-06T00:30:00.000Z'), config)).toBe('2026-09-06')
  })

  it('runs at most once per process-local date and honors disablement', () => {
    const now = new Date('2026-09-06T12:00:00.000Z')
    expect(dueAutomaticRefreshDate(now, config, '2026-09-06')).toBeUndefined()
    expect(dueAutomaticRefreshDate(now, { ...config, enabled: false })).toBeUndefined()
  })
})

describe('installAutomaticRefresh', () => {
  afterEach(() => { vi.useRealTimers() })

  it('crawls once per day and stops when the Cordis context is disposed', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-06T00:30:00.000Z') })
    const ctx = new Context()
    const crawl = vi.fn(async () => ({ discoveredCount: 2, existingCount: 1 }))
    const levels: string[] = []
    ctx.logger.exporter({ export: message => { levels.push(message.type) } })

    try {
      installAutomaticRefresh(ctx, { crawl }, config)
      expect(crawl).toHaveBeenCalledWith()
      await vi.advanceTimersByTimeAsync(config.checkIntervalMs)
      expect(crawl).toHaveBeenCalledOnce()
      expect(levels).toEqual(['info'])

      vi.setSystemTime(new Date('2026-09-07T00:29:00.000Z'))
      await vi.advanceTimersByTimeAsync(config.checkIntervalMs)
      expect(crawl).toHaveBeenCalledTimes(2)
    } finally {
      await ctx.fiber.dispose()
    }

    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips the initial crawl and interval when disabled', async () => {
    vi.useFakeTimers({ now: new Date('2026-09-06T00:30:00.000Z') })
    const ctx = new Context()
    const crawl = vi.fn(async () => ({ discoveredCount: 0, existingCount: 0 }))
    try {
      installAutomaticRefresh(ctx, { crawl }, { ...config, enabled: false })
      expect(crawl).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
