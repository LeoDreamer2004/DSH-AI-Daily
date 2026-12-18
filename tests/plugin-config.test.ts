/** Configuration defaults must survive Desktop serialization without YAML expression tags. */
import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('portable plugin configuration', () => {
  it('uses the QbitAI posts API by default while retaining explicit RSS URLs', async () => {
    const { Config } = await import('../src/index.js')
    expect(Config({}).qbitFeedUrl).toBe('https://www.qbitai.com/wp-json/wp/v2/posts')
    expect(Config({ qbitFeedUrl: 'https://www.qbitai.com/feed/' }).qbitFeedUrl).toBe('https://www.qbitai.com/feed/')
  })

  it('ships a static bundle that delegates automatic crawling to the plugin defaults', async () => {
    const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    expect(patch).not.toContain('!!js')
    expect(patch).not.toContain('automaticRefresh:')
    expect(patch).toContain('name: dsh-ai-daily')
  })

  it.each([
    [undefined, true],
    ['true', true],
    ['false', false],
  ] as const)('resolves the environment default %s to the boolean %s', async (environment, expected) => {
    vi.stubEnv('AI_DAILY_AUTOMATIC_REFRESH', environment)
    vi.resetModules()
    try {
      const { Config } = await import('../src/index.js')
      expect(Config({}).automaticRefresh).toBe(expected)
      expect(Config({ automaticRefresh: true }).automaticRefresh).toBe(true)
      expect(Config({ automaticRefresh: false }).automaticRefresh).toBe(false)
      const schema = Config.dict?.automaticRefresh
      expect(schema).toBeDefined()
      expect(() => schema?.("process.env.AI_DAILY_AUTOMATIC_REFRESH !== 'false'")).toThrow()
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})
