// @vitest-environment jsdom

import { useSyncExternalStore, type ComponentProps } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, vi } from 'vitest'
import { SettingsPage } from '../src/client/SettingsPage.js'
import type { SettingsPageState } from '../src/client/settings-page-controller.js'
import { zh } from '../src/client/locales.js'

function translate(key: keyof typeof zh, values?: Record<string, string | number>): string {
  let copy: string = zh[key]
  for (const [name, value] of Object.entries(values ?? {})) copy = copy.replace(`{${name}}`, String(value))
  return copy
}

describe('AI Daily settings page', () => {
  it('renders sources and submits catalog-backed model choices', () => {
    const store = createSnapshotStore<SettingsPageState>({
      status: 'ready',
      settings: {
        webSearchEnabled: false, analysisConcurrency: 3,
        aiera: true,
        jiqizhixin: true,
        qbitai: true,
        modelProvider: 'deepseek-official',
        model: 'deepseek-v4-flash',
      },
      writable: true,
      writeFailed: false,
      catalogStatus: 'ready',
      catalog: {
        default: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
        routableProviders: ['deepseek-official', 'openai-news'],
        groups: [{
          id: 'deepseek-official',
          name: 'DeepSeek',
          models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
        }, {
          id: 'openai-news',
          name: 'News account',
          models: [{
            id: 'gpt-news',
            name: 'GPT News',
            reasoning: {
              efforts: [{ id: 'high', name: 'High' }],
              defaultEffort: 'high',
            },
          }],
        }],
        failures: [],
      },
    })
    const useAiDailySettings = <Selected,>(selector: (state: SettingsPageState) => Selected): Selected =>
      useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()))
    const setSourceEnabled = vi.fn()
    const selectModel = vi.fn()
    const setWebSearchEnabled = vi.fn()
    const setAnalysisConcurrency = vi.fn()
    const setJiqizhixinTokenDraft = vi.fn()
    const saveJiqizhixinToken = vi.fn()
    const testJiqizhixin = vi.fn()
    const props = {
      close: vi.fn(),
      useAiDailySettings,
      loadCatalog: vi.fn(),
      setSourceEnabled,
      selectModel,
      setWebSearchEnabled,
      setAnalysisConcurrency,
      loadJiqizhixinStatus: vi.fn(),
      setJiqizhixinTokenDraft,
      saveJiqizhixinToken,
      testJiqizhixin,
      t: translate,
    } as unknown as ComponentProps<typeof SettingsPage>

    render(<SettingsPage {...props} />)
    const token = screen.getByLabelText('机器之心 RSS Token')
    expect(token.getAttribute('type')).toBe('password')
    fireEvent.change(token, { target: { value: 'test-token' } })
    expect(setJiqizhixinTokenDraft).toHaveBeenCalledWith('test-token')
    fireEvent.blur(token)
    expect(saveJiqizhixinToken).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '测试' }))
    expect(testJiqizhixin).toHaveBeenCalledOnce()

    expect(screen.getByRole('heading', { name: 'AI 日报设置' }).parentElement?.querySelector('svg'))
      .toBeNull()
    expect(screen.getAllByRole('switch').map(control => control.getAttribute('aria-label'))).toEqual([
      '机器之心',
      '量子位',
      '新智元',
      '启用联网搜索',
    ])
    expect(screen.getByText(/官方 RSS\/API/)).toBeTruthy()
    expect(screen.getByText(/若要让日报使用独立密钥/)).toBeTruthy()
    const modelSelect = screen.getByLabelText('模型')
    const reloadButton = screen.getByRole('button', { name: '刷新模型' })
    expect(modelSelect.parentElement?.parentElement).toBe(reloadButton.parentElement)

    fireEvent.click(screen.getAllByRole('switch')[1] as HTMLElement)
    expect(setSourceEnabled).toHaveBeenCalledWith('qbitai', false)
    const researchSwitch = screen.getByRole('switch', { name: '启用联网搜索' })
    expect(researchSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(researchSwitch)
    expect(setWebSearchEnabled).toHaveBeenCalledWith(true)
    expect(screen.getByText(/可能产生搜索费用/)).toBeTruthy()
    const concurrency = screen.getByRole('combobox', { name: '并行总结数量' })
    expect((concurrency as HTMLSelectElement).value).toBe('3')
    fireEvent.change(concurrency, { target: { value: '5' } })
    expect(setAnalysisConcurrency).toHaveBeenCalledWith(5)

    fireEvent.change(modelSelect, {
      target: { value: JSON.stringify(['openai-news', 'gpt-news']) },
    })
    expect(selectModel).toHaveBeenCalledWith({ provider: 'openai-news', model: 'gpt-news' })

    act(() => store.set({ ...store.getSnapshot(), jiqizhixin: { configured: true, draft: '', running: true } }))
    expect((screen.getByRole('button', { name: '测试中…' }) as HTMLButtonElement).disabled).toBe(true)
    expect((token as HTMLInputElement).disabled).toBe(true)
    act(() => store.set({ ...store.getSnapshot(), jiqizhixin: {
      configured: true, draft: '', running: false,
      result: { articleCount: 6, skippedPreviewCount: 4, cached: true, fetchedAt: '2026-12-05T10:00:00Z' },
    } }))
    expect(screen.getByText(/连接成功：6 篇文章，跳过 4 篇会员预览/)).toBeTruthy()
    expect(screen.getByText(/使用缓存，未额外请求/)).toBeTruthy()
    expect((token as HTMLInputElement).placeholder).toContain('已保存 Token')
    act(() => store.set({ ...store.getSnapshot(), jiqizhixin: { configured: true, draft: '', running: false, error: 'UNAUTHORIZED' } }))
    expect(screen.getByText(/Token 无效或尚未开通 RSS 权限/)).toBeTruthy()
  })
})
