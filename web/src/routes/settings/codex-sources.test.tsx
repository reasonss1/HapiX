import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CodexSourcesResponse } from '@hapi/protocol'
import { ApiError, type ApiClient } from '@/api/client'
import { AppContextProvider } from '@/lib/app-context'
import { I18nProvider } from '@/lib/i18n-context'
import SettingsCodexSourcesPage from './codex-sources'

const saved = { id: 'source-1', name: 'Example', baseUrl: 'https://example.test/v1', defaultModel: 'old' }
const view: CodexSourcesResponse = { sources: [saved], active: null, devices: [] }
const clients: QueryClient[] = []
function openPage(ns = 'default') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    clients.push(client)
    const api = {
        getCodexSources: vi.fn().mockResolvedValue(view),
        saveCodexSource: vi.fn().mockResolvedValue(view),
        syncCodexSource: vi.fn(),
        discoverCodexModels: vi.fn().mockResolvedValue({ models: ['first', 'second'] })
    }
    const token = 'header.' + btoa(JSON.stringify({ ns })) + '.signature'
    render(
        <AppContextProvider value={{ api: api as unknown as ApiClient, token, baseUrl: '' }}>
            <I18nProvider><QueryClientProvider client={client}><SettingsCodexSourcesPage /></QueryClientProvider></I18nProvider>
        </AppContextProvider>
    )
    return api
}
beforeEach(() => localStorage.setItem('hapi-lang', 'zh-CN'))
afterEach(() => {
    cleanup()
    for (const client of clients.splice(0)) client.clear()
    localStorage.removeItem('hapi-lang')
})

describe('Codex source editor', () => {
    it('discovers with the saved reference, keeps the old choice and saves only checked IDs', async () => {
        const api = openPage()
        fireEvent.click(await screen.findByText('编辑源'))
        const first = await screen.findByRole('checkbox', { name: 'first' })
        expect(api.discoverCodexModels).toHaveBeenCalledWith({ id: saved.id, baseUrl: saved.baseUrl }, expect.anything())
        expect(screen.getByText('接口未返回')).toBeDefined()
        fireEvent.click(first)
        const search = screen.getByRole('searchbox')
        fireEvent.change(search, { target: { value: 'sec' } })
        expect(screen.queryByRole('checkbox', { name: 'first' })).toBeNull()
        fireEvent.click(screen.getByRole('checkbox', { name: 'second' }))
        fireEvent.change(search, { target: { value: '' } })
        fireEvent.click(screen.getByRole('checkbox', { name: /old/ }))
        const selector = screen.getByLabelText('默认模型') as HTMLSelectElement
        expect(selector.value).toBe('first')
        fireEvent.change(selector, { target: { value: 'second' } })
        fireEvent.click(screen.getByText('保存'))
        await waitFor(() => expect(api.saveCodexSource).toHaveBeenCalledWith({
            name: saved.name, baseUrl: saved.baseUrl, defaultModel: 'second', models: ['first', 'second']
        }, saved.id))
        expect(api.syncCodexSource).not.toHaveBeenCalled()
        expect((await screen.findByText(/尚未启用/)).textContent).toContain('同步到设备')
    })

    it('retains manual choices across lookup failure and requires a new key for a changed URL', async () => {
        const api = openPage()
        api.discoverCodexModels.mockRejectedValueOnce(new ApiError('private upstream error', 502, 'rejected'))
        fireEvent.click(await screen.findByText('编辑源'))
        expect((await screen.findByRole('alert')).textContent).toContain('密钥')
        expect(screen.queryByText(/private upstream/)).toBeNull()
        fireEvent.change(screen.getByLabelText('手动输入模型 ID'), { target: { value: 'custom' } })
        fireEvent.click(screen.getByText('添加'))
        fireEvent.click(screen.getByText('刷新模型列表'))
        await screen.findByRole('checkbox', { name: 'second' })
        expect(screen.getByRole('checkbox', { name: /custom/ })).toHaveProperty('checked', true)
        fireEvent.change(screen.getByLabelText('API 基础地址'), { target: { value: 'https://another.test/v1' } })
        expect(screen.getByText('保存')).toHaveProperty('disabled', true)
        expect(screen.getByText(/API 地址变化/)).toBeDefined()
        expect(api.discoverCodexModels).toHaveBeenCalledTimes(2)
    })

    it('auto-loads a new source after key input and prevents empty selections', async () => {
        const api = openPage()
        fireEvent.click(await screen.findByText('新增源'))
        fireEvent.change(screen.getByLabelText('API 基础地址'), { target: { value: saved.baseUrl } })
        expect(api.discoverCodexModels).not.toHaveBeenCalled()
        fireEvent.change(screen.getByLabelText('API 密钥'), { target: { value: 'test-key' } })
        const first = await screen.findByRole('checkbox', { name: 'first' }, { timeout: 3000 })
        expect(api.discoverCodexModels).toHaveBeenCalledWith({ baseUrl: saved.baseUrl, apiKey: 'test-key' }, expect.anything())
        fireEvent.click(first)
        expect(screen.getByLabelText('默认模型')).toHaveProperty('value', 'first')
        fireEvent.click(first)
        expect(screen.getByText('保存')).toHaveProperty('disabled', true)
    })

    it('does not query sources for another namespace', () => {
        const api = openPage('guest')
        expect(api.getCodexSources).not.toHaveBeenCalled()
        expect(screen.queryByText('新增源')).toBeNull()
    })
})
