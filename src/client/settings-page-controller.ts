import type { ClientRemote, ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AiDailySettings } from '../settings-contract.js'
import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client'
import { z } from 'zod'
import { AI_DAILY_RPC_CHANNEL, aiDailyRpcMethod } from '../dashboard/protocol.js'
import { JIQIZHIXIN_ERROR_CODES, type JiqizhixinSourceErrorCode, type JiqizhixinTestResult } from '../sources/jiqizhixin-contract.js'
import type { ArticleSource } from '../types.js'

/** State rendered by the dedicated AI Daily settings page. */
export interface SettingsPageState {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly settings?: AiDailySettings
  readonly writable: boolean
  readonly writeFailed: boolean
  readonly catalogStatus: 'idle' | 'loading' | 'ready' | 'error'
  readonly catalog?: ModelCatalog
  readonly catalogError?: string
  readonly jiqizhixin?: {
    readonly configured: boolean
    readonly draft: string
    readonly running: boolean
    readonly result?: JiqizhixinTestResult
    readonly error?: JiqizhixinSourceErrorCode | 'SAVE_FAILED' | 'TEST_FAILED'
  }
}

/** Slot-injected business face for the AI Daily settings page. */
export interface SettingsPageInjected {
  readonly hooks: {
    readonly aiDailySettings: SnapshotStore<SettingsPageState>
  }
  readonly loadCatalog: () => void
  readonly setSourceEnabled: (source: ArticleSource, enabled: boolean) => void
  readonly setWebSearchEnabled: (enabled: boolean) => void
  readonly setAnalysisConcurrency: (count: number) => void
  readonly selectModel: (selection: ModelSelection) => void
  readonly loadJiqizhixinStatus: () => void
  readonly setJiqizhixinTokenDraft: (value: string) => void
  readonly saveJiqizhixinToken: () => void
  readonly testJiqizhixin: () => void
}

type ModelCatalogRemote = Pick<ClientRemote['models'], 'catalog'>
type ModelCatalog = Extract<Awaited<ReturnType<ModelCatalogRemote['catalog']>>, { ok: true }>['value']

function publicSettings(settings: AiDailySettings | undefined): AiDailySettings | undefined {
  if (settings === undefined) return undefined
  const { jiqizhixinToken: _token, ...visible } = settings
  return visible
}

/** Bridge Harness's config form and global model directory into one page state. */
export class SettingsPageController {
  readonly store: SnapshotStore<SettingsPageState>
  private readonly unsubscribe: () => void
  private catalogStatus: SettingsPageState['catalogStatus'] = 'idle'
  private catalog: ModelCatalog | undefined
  private catalogError: string | undefined
  private optimisticSettings: AiDailySettings | undefined
  private writeFailed = false
  private writeGeneration = 0
  private catalogGeneration = 0
  private disposed = false
  private tokenDraft = ''
  private tokenDirty = false
  private tokenConfigured = false
  private tokenGeneration = 0
  private tokenWrite: Promise<boolean> | undefined
  private tokenTesting = false
  private tokenTestResult: JiqizhixinTestResult | undefined
  private tokenError: JiqizhixinSourceErrorCode | 'SAVE_FAILED' | 'TEST_FAILED' | undefined

  constructor(
    private readonly scope: ConfigForm<AiDailySettings>,
    private readonly remote: ModelCatalogRemote,
    private readonly rpc: Pick<ClientConnectionRpc, 'call'>,
  ) {
    this.store = createSnapshotStore(this.project())
    this.unsubscribe = scope.subscribe(() => { this.publish() })
  }

  /** Build the stable functions and observable consumed by the Slot renderer. */
  inject(): SettingsPageInjected {
    return {
      hooks: { aiDailySettings: this.store },
      loadJiqizhixinStatus: () => { void this.loadJiqizhixinStatus() },
      setJiqizhixinTokenDraft: value => {
        this.tokenDraft = value
        this.tokenDirty = true
        this.tokenGeneration++
        this.tokenTestResult = undefined
        this.tokenError = undefined
        this.publish()
      },
      saveJiqizhixinToken: () => { void this.saveJiqizhixinToken() },
      testJiqizhixin: () => { void this.testJiqizhixin() },
      loadCatalog: () => { void this.loadCatalog() },
      setAnalysisConcurrency: (count) => {
        const current = this.currentSettings()
        if (current === undefined) return
        void this.write(
          { ...current, analysisConcurrency: count },
          () => this.scope.set('analysisConcurrency', count),
          settings => settings.analysisConcurrency === count,
        )
      },
      setWebSearchEnabled: (enabled) => {
        const current = this.currentSettings()
        if (current === undefined) return
        void this.write(
          { ...current, webSearchEnabled: enabled },
          () => this.scope.set('webSearchEnabled', enabled),
          settings => settings.webSearchEnabled === enabled,
        )
      },
      setSourceEnabled: (source, enabled) => {
        const current = this.currentSettings()
        if (current === undefined) return
        void this.write(
          { ...current, [source]: enabled },
          () => this.scope.set(source, enabled),
          settings => settings[source] === enabled,
        )
      },
      selectModel: (selection) => {
        const current = this.currentSettings()
        if (current === undefined) return
        const { reasoningEffort: _previousEffort, ...rest } = current
        void this.write(
          {
            ...rest,
            modelProvider: selection.provider,
            model: selection.model,
            ...(selection.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: selection.reasoningEffort }),
          },
          () => this.scope.mutate([
            { op: 'set', path: ['modelProvider'], value: selection.provider },
            { op: 'set', path: ['model'], value: selection.model },
            ...(selection.reasoningEffort === undefined
              ? [{ op: 'unset' as const, path: ['reasoningEffort'] }]
              : [{ op: 'set' as const, path: ['reasoningEffort'], value: selection.reasoningEffort }]),
          ]),
          settings => settings.modelProvider === selection.provider
            && settings.model === selection.model
            && settings.reasoningEffort === selection.reasoningEffort,
        )
      },
    }
  }

  /** Read credential presence without fetching RSS or exposing the saved value. */
  async loadJiqizhixinStatus(): Promise<void> {
    const generation = this.tokenGeneration
    try {
      const response = await this.rpc.call(AI_DAILY_RPC_CHANNEL, aiDailyRpcMethod('jiqizhixin-status'), {})
      if (this.disposed || generation !== this.tokenGeneration || !response.ok) return
      this.tokenConfigured = z.object({ configured: z.boolean() }).strict().parse(response.value).configured
      this.publish()
    } catch (_statusUnavailable) {
      // The test action remains available and reports its own actionable failure.
    }
  }

  private saveJiqizhixinToken(): Promise<boolean> {
    if (this.tokenWrite !== undefined) return this.tokenWrite
    if (!this.tokenDirty) return Promise.resolve(true)
    if (this.disposed || !this.scope.getSnapshot().writable) return Promise.resolve(false)
    const value = this.tokenDraft.trim()
    const generation = this.tokenGeneration
    const write = async (): Promise<boolean> => {
      let applied = false
      try { applied = await this.scope.set('jiqizhixinToken', value) }
      catch (_tokenSaveFailed) { applied = false }
      if (!this.disposed && generation === this.tokenGeneration) {
        this.tokenError = applied ? undefined : 'SAVE_FAILED'
        if (applied) {
          this.tokenConfigured = value !== ''
          this.tokenDraft = ''
          this.tokenDirty = false
        }
        this.publish()
      }
      return applied
    }
    this.tokenWrite = write().finally(() => { this.tokenWrite = undefined })
    return this.tokenWrite
  }

  private async testJiqizhixin(): Promise<void> {
    if (this.disposed || this.tokenTesting || !this.scope.getSnapshot().writable) return
    this.tokenTesting = true
    this.tokenError = undefined
    this.tokenTestResult = undefined
    this.publish()
    const generation = this.tokenGeneration
    try {
      if (!await this.saveJiqizhixinToken()) return
      if (this.disposed || generation !== this.tokenGeneration) return
      const response = await this.rpc.call(AI_DAILY_RPC_CHANNEL, aiDailyRpcMethod('test-jiqizhixin'), {})
      if (this.disposed || generation !== this.tokenGeneration) return
      if (!response.ok) {
        const code = z.enum(JIQIZHIXIN_ERROR_CODES).safeParse(response.error.code)
        this.tokenError = code.success ? code.data : 'TEST_FAILED'
        return
      }
      this.tokenTestResult = z.object({
        articleCount: z.number().int().min(0), skippedPreviewCount: z.number().int().min(0),
        cached: z.boolean(), fetchedAt: z.string().datetime(),
      }).strict().parse(response.value)
      this.tokenConfigured = true
    } catch (_testFailed) {
      if (!this.disposed) this.tokenError = 'TEST_FAILED'
    } finally {
      this.tokenTesting = false
      this.publish()
    }
  }

  /** Load the Host's current provider-grouped model catalog. */
  async loadCatalog(): Promise<void> {
    if (this.disposed || this.catalogStatus === 'loading') return
    const generation = ++this.catalogGeneration
    this.catalogStatus = 'loading'
    this.catalogError = undefined
    this.publish()
    try {
      const response = await this.remote.catalog()
      if (this.disposed || generation !== this.catalogGeneration) return
      if (!response.ok) throw new Error(response.error.message)
      this.catalog = response.value
      this.catalogStatus = 'ready'
    } catch (error) {
      if (this.disposed || generation !== this.catalogGeneration) return
      this.catalogStatus = 'error'
      this.catalogError = error instanceof Error ? error.message : String(error)
    }
    this.publish()
  }

  /** Invalidate Host-generation model facts and reload while the page is resident. */
  refreshCatalog(): void {
    if (this.disposed) return
    this.catalogGeneration += 1
    this.catalogStatus = 'idle'
    this.catalog = undefined
    this.catalogError = undefined
    this.publish()
    void this.loadCatalog()
  }

  /** Release subscriptions and prevent late operations from publishing. */
  dispose(): void {
    this.disposed = true
    this.catalogGeneration += 1
    this.writeGeneration += 1
    this.tokenGeneration += 1
    this.tokenDraft = ''
    this.unsubscribe()
  }

  private async write(
    optimistic: AiDailySettings,
    operation: () => Promise<boolean>,
    accepted: (settings: AiDailySettings) => boolean,
  ): Promise<void> {
    if (this.disposed || !this.scope.getSnapshot().writable) return
    const generation = ++this.writeGeneration
    this.optimisticSettings = optimistic
    this.writeFailed = false
    this.publish()
    try {
      const applied = await operation()
      if (this.disposed || generation !== this.writeGeneration) return
      const value = this.scope.getSnapshot().value
      this.writeFailed = !applied || value === undefined || !accepted(value)
    } catch {
      if (this.disposed || generation !== this.writeGeneration) return
      this.writeFailed = true
    }
    this.optimisticSettings = undefined
    this.publish()
  }

  private project(): SettingsPageState {
    const settings = this.scope.getSnapshot()
    const value = this.optimisticSettings ?? settings.value
    const safeValue = publicSettings(value)
    return {
      status: settings.status,
      ...(safeValue === undefined ? {} : { settings: safeValue }),
      writable: settings.writable,
      writeFailed: this.writeFailed,
      catalogStatus: this.catalogStatus,
      jiqizhixin: {
        configured: this.tokenConfigured, draft: this.tokenDraft, running: this.tokenTesting,
        ...(this.tokenTestResult === undefined ? {} : { result: this.tokenTestResult }),
        ...(this.tokenError === undefined ? {} : { error: this.tokenError }),
      },
      ...(this.catalog === undefined ? {} : { catalog: this.catalog }),
      ...(this.catalogError === undefined ? {} : { catalogError: this.catalogError }),
    }
  }

  private publish(): void {
    if (!this.disposed) this.store.set(this.project())
  }

  private currentSettings(): AiDailySettings | undefined {
    return this.optimisticSettings ?? this.scope.getSnapshot().value
  }
}
