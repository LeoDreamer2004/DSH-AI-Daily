import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPageController } from '../src/client/settings-page-controller.js'
import type { AiDailySettings } from '../src/settings-contract.js'

const rpc = { call: vi.fn(async () => ({ ok: true, value: { configured: false } })) } as Pick<ClientConnectionRpc, 'call'>

function memoryScope(initial: AiDailySettings): ConfigForm<AiDailySettings> {
  let snapshot: ConfigFormSnapshot<AiDailySettings> = {
    status: 'ready',
    value: initial,
    base: initial,
    user: {},
    revision: 1,
    writable: true,
  }
  const listeners = new Set<() => void>()
  const publish = (value: AiDailySettings): void => {
    snapshot = { ...snapshot, value, revision: (snapshot.revision ?? 0) + 1 }
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set: async (field, value) => { publish({ ...snapshot.value, [field]: value } as AiDailySettings); return true },
    unset: async (field) => {
      const next = { ...snapshot.value } as Record<string, unknown>
      delete next[field]
      publish(next as unknown as AiDailySettings)
      return true
    },
    mutate: async (ops) => {
      const next = { ...snapshot.value } as Record<string, unknown>
      for (const op of ops) {
        const field = op.path[0]
        if (field === undefined) continue
        if (op.op === 'set') next[field] = op.value
        else delete next[field]
      }
      publish(next as unknown as AiDailySettings)
      return true
    },
  }
}

describe('SettingsPageController', () => {
  it('saves a token before testing, coalesces blur and click writes, and never republishes its saved value', async () => {
    const scope = memoryScope({ ...{ aiera: true, jiqizhixin: true, qbitai: true }, modelProvider: 'test', model: 'test', webSearchEnabled: false, analysisConcurrency: 3 })
    const set = vi.spyOn(scope, 'set')
    const result = { articleCount: 2, skippedPreviewCount: 1, cached: true, fetchedAt: '2026-12-05T10:00:00Z' }
    const call = vi.fn<ClientConnectionRpc['call']>(async () => ({ ok: true, value: result }))
    const controller = new SettingsPageController(scope, { modelCatalog: vi.fn() } as never, { call })
    controller.inject().setJiqizhixinTokenDraft(' test-secret ')
    controller.inject().saveJiqizhixinToken()
    controller.inject().testJiqizhixin()
    controller.inject().testJiqizhixin()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().jiqizhixin?.result).toEqual(result) })
    expect(set).toHaveBeenCalledExactlyOnceWith('jiqizhixinToken', 'test-secret')
    expect(call).toHaveBeenCalledExactlyOnceWith('/api', 'ai-daily.test-jiqizhixin', {})
    expect(controller.store.getSnapshot().jiqizhixin).toMatchObject({ configured: true, draft: '', running: false })
    expect(JSON.stringify(controller.store.getSnapshot())).not.toContain('test-secret')
    controller.dispose()
  })

  it('does not test an unsaved token after the Host refuses its settings write', async () => {
    const scope = memoryScope({ aiera: true, jiqizhixin: true, qbitai: true, modelProvider: 'test', model: 'test', webSearchEnabled: false, analysisConcurrency: 3 })
    vi.spyOn(scope, 'set').mockResolvedValue(false)
    const call = vi.fn<ClientConnectionRpc['call']>()
    const controller = new SettingsPageController(scope, { modelCatalog: vi.fn() } as never, { call })
    controller.inject().setJiqizhixinTokenDraft('test-secret')
    controller.inject().testJiqizhixin()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().jiqizhixin?.error).toBe('SAVE_FAILED') })
    expect(call).not.toHaveBeenCalled()
    expect(controller.store.getSnapshot().jiqizhixin?.draft).toBe('test-secret')
    controller.dispose()
  })

  it('reads only credential presence and reports typed quota failures without server diagnostics', async () => {
    const scope = memoryScope({ aiera: true, jiqizhixin: true, qbitai: true, modelProvider: 'test', model: 'test', webSearchEnabled: false, analysisConcurrency: 3 })
    const call = vi.fn<ClientConnectionRpc['call']>(async (_channel, endpoint) => endpoint === 'ai-daily.jiqizhixin-status'
      ? { ok: true, value: { configured: true } }
      : { ok: false, error: { code: 'RATE_LIMITED', message: 'Sensitive upstream diagnostic', details: {} } })
    const controller = new SettingsPageController(scope, { modelCatalog: vi.fn() } as never, { call })
    await controller.loadJiqizhixinStatus()
    expect(controller.store.getSnapshot().jiqizhixin?.configured).toBe(true)
    controller.inject().testJiqizhixin()
    await vi.waitFor(() => { expect(controller.store.getSnapshot().jiqizhixin?.error).toBe('RATE_LIMITED') })
    expect(JSON.stringify(controller.store.getSnapshot())).not.toContain('Sensitive upstream diagnostic')
    controller.dispose()
  })

  it('persists the research switch and retains it across model and source changes', async () => {
    const scope = memoryScope({
      aiera: true, jiqizhixin: true, qbitai: true, modelProvider: 'test', model: 'test', webSearchEnabled: false, analysisConcurrency: 3,
    })
    const controller = new SettingsPageController(scope, { modelCatalog: vi.fn() } as never, rpc)
    controller.inject().setAnalysisConcurrency(5)
    await vi.waitFor(() => { expect(scope.getSnapshot().value?.analysisConcurrency).toBe(5) })
    controller.inject().setWebSearchEnabled(true)
    await vi.waitFor(() => { expect(scope.getSnapshot().value?.webSearchEnabled).toBe(true) })
    controller.inject().selectModel({ provider: 'another', model: 'another' })
    await vi.waitFor(() => { expect(scope.getSnapshot().value?.model).toBe('another') })
    expect(scope.getSnapshot().value?.webSearchEnabled).toBe(true)
    controller.inject().setSourceEnabled('qbitai', false)
    await vi.waitFor(() => { expect(scope.getSnapshot().value?.qbitai).toBe(false) })
    expect(controller.store.getSnapshot().settings?.webSearchEnabled).toBe(true)
    expect(controller.store.getSnapshot().settings?.analysisConcurrency).toBe(5)
    controller.dispose()
  })

  it('keeps source changes visible while persistence is pending', async () => {
    const initial: AiDailySettings = {
      aiera: true,
      jiqizhixin: true,
      qbitai: true,
      webSearchEnabled: false, analysisConcurrency: 3,
      modelProvider: 'deepseek-official',
      model: 'deepseek-v4-flash',
    }
    const base = memoryScope(initial)
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const originalSet = base.set.bind(base)
    const scope: ConfigForm<AiDailySettings> = {
      ...base,
      set: async (field, value) => {
        await pending
        return originalSet(field, value)
      },
    }
    const controller = new SettingsPageController(scope, {
      modelCatalog: vi.fn(),
    } as never, rpc)

    controller.inject().setSourceEnabled('qbitai', false)

    expect(controller.store.getSnapshot().settings?.qbitai).toBe(false)
    expect(controller.store.getSnapshot()).not.toHaveProperty('saving')
    expect(base.getSnapshot().value?.qbitai).toBe(true)

    release()
    await vi.waitFor(() => { expect(base.getSnapshot().value?.qbitai).toBe(false) })
    expect(controller.store.getSnapshot().settings?.qbitai).toBe(false)
    controller.dispose()
  })

  it('loads the Harness model catalog and persists an atomic model selection', async () => {
    const scope = memoryScope({
      aiera: true,
      jiqizhixin: true,
      qbitai: true,
      webSearchEnabled: false, analysisConcurrency: 3,
      modelProvider: 'deepseek-official',
      model: 'deepseek-v4-flash',
    })
    const modelCatalog = vi.fn(async () => ({
      ok: true as const,
      value: {
        default: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
        routableProviders: ['deepseek-official'],
        groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [] }],
        failures: [],
      },
    }))
    const controller = new SettingsPageController(scope, { modelCatalog } as never, rpc)

    await controller.loadCatalog()
    expect(controller.store.getSnapshot()).toMatchObject({ catalogStatus: 'ready' })

    controller.inject().selectModel({
      provider: 'deepseek-official',
      model: 'deepseek-v4',
      reasoningEffort: 'high',
    })
    await vi.waitFor(() => {
      expect(controller.store.getSnapshot()).toMatchObject({
        writeFailed: false,
        settings: {
          modelProvider: 'deepseek-official',
          model: 'deepseek-v4',
          reasoningEffort: 'high',
        },
      })
    })
    controller.dispose()
  })

  it('reports a Host-refused source change', async () => {
    const base = memoryScope({
      aiera: true,
      jiqizhixin: true,
      qbitai: true,
      webSearchEnabled: false, analysisConcurrency: 3,
      modelProvider: 'deepseek-official',
      model: 'deepseek-v4-flash',
    })
    const scope: ConfigForm<AiDailySettings> = {
      ...base,
      set: async () => false,
    }
    const controller = new SettingsPageController(scope, {
      modelCatalog: vi.fn(),
    } as never, rpc)

    controller.inject().setSourceEnabled('qbitai', false)

    await vi.waitFor(() => { expect(controller.store.getSnapshot().writeFailed).toBe(true) })
    expect(controller.store.getSnapshot().settings?.qbitai).toBe(true)
    controller.dispose()
  })
})
