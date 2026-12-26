import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatBlock } from '@/chat/types'
import { AppContextProvider } from '@/lib/app-context'
import { HubClock } from '@/lib/hubClock'
import { I18nProvider } from '@/lib/i18n-context'
import type { ApiClient } from '@/api/client'
import type { DecryptedMessage, Session } from '@/types/api'
import { SessionSecretaryPanel } from './SessionSecretaryPanel'

const now = Date.UTC(2026, 11, 1)
const session: Session = {
    id: 's', namespace: 'default', seq: 1, createdAt: now - 60_000, updatedAt: now,
    active: true, activeAt: now, thinking: true, thinkingAt: now, activeTurnStartedAt: now - 30_000,
    metadata: null, metadataVersion: 0, agentState: null, agentStateVersion: 0,
    model: null, modelReasoningEffort: null, effort: null, serviceTier: null
}
const message: DecryptedMessage = {
    id: 'u', seq: 1, localId: null, createdAt: now - 1_000, content: { role: 'user' }, invokedAt: null
}
const blocks: ChatBlock[] = [
    { kind: 'agent-text', text: 'Starting', id: 'reply', createdAt: now - 20_000, localId: null },
    {
        kind: 'tool-call', id: 'task', localId: null, createdAt: now - 5_000, children: [],
        tool: {
            id: 'task', name: 'Test', state: 'running', input: {}, createdAt: now - 5_000, startedAt: now - 5_000,
            completedAt: null, execStartedAt: null, execCompletedAt: null, description: null
        }
    }
]

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    localStorage.removeItem('hapi-lang')
})

describe('SessionSecretaryPanel', () => {
    it('shows measured activity and plan counts, using hub time despite local clock skew', () => {
        vi.useFakeTimers()
        const hubClock = new HubClock()
        hubClock.observe(now)
        const planned: Session = { ...session, todos: [
            { id: '1', content: 'Read', priority: 'medium', status: 'completed' },
            { id: '2', content: 'Run tests', priority: 'medium', status: 'in_progress' }
        ] }
        render(
            <AppContextProvider value={{ api: { hubClock } as ApiClient, token: '', baseUrl: '' }}>
                <I18nProvider>
                    <SessionSecretaryPanel session={planned} blocks={blocks} messages={[]} isLive onClose={vi.fn()} />
                </I18nProvider>
            </AppContextProvider>
        )
        expect(screen.getByText('Tasks 1/2')).toBeInTheDocument()
        expect(screen.getByText('Last reply').nextElementSibling).toHaveTextContent('20 sec. ago')
        expect(screen.getByText('Last activity').nextElementSibling).toHaveTextContent('5 sec. ago')
        expect(screen.getByText('5.0s')).toBeInTheDocument()
        const bar = screen.getByText('5.0s').parentElement?.nextElementSibling?.firstElementChild
        expect(bar).toHaveStyle({ width: '25%' })
        act(() => vi.advanceTimersByTime(1_000))
        expect(screen.getByText('6.0s')).toBeInTheDocument()
    })

    it('answers immediately, ignores IME confirmation, and never sends keys to the main chat', () => {
        vi.useFakeTimers().setSystemTime(now)
        localStorage.setItem('hapi-lang', 'zh-CN')
        const onKeyDown = vi.fn()
        const view = (latest: DecryptedMessage) => (
            <I18nProvider>
                <div onKeyDown={onKeyDown}>
                    <SessionSecretaryPanel session={session} blocks={[]} messages={[latest]} isLive onClose={vi.fn()} />
                </div>
            </I18nProvider>
        )
        const { rerender } = render(view(message))
        const input = screen.getByRole('textbox')
        fireEvent.change(input, { target: { value: '我的消息收到了吗？' } })
        fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
        expect(screen.queryByRole('status')).toBeNull()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(screen.getByRole('status')).toHaveTextContent('仍在排队')
        rerender(view({ ...message, invokedAt: now }))
        expect(screen.getByRole('status')).toHaveTextContent('已交给助手')
        fireEvent.change(input, { target: { value: '为什么不理我' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(screen.getByRole('status')).toHaveTextContent('回复延迟')
        fireEvent.change(input, { target: { value: '换个模型' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(screen.getByRole('status')).toHaveTextContent('我可以查进度')
        expect(onKeyDown).not.toHaveBeenCalled()
    })

    it('acknowledges every question even when the live answer is identical, and resets per session', () => {
        localStorage.setItem('hapi-lang', 'zh-CN')
        const view = (id: string) => (
            <I18nProvider>
                <SessionSecretaryPanel session={{ ...session, id }} blocks={blocks} messages={[]} isLive onClose={vi.fn()} />
            </I18nProvider>
        )
        const { rerender } = render(view('first'))
        const input = screen.getByRole('textbox')
        const send = screen.getByRole('button', { name: '问问会话秘书' })
        let previous: HTMLElement | null = null
        for (const text of ['现在完成了吗', '跑完了吗', '跑完了吗', '我需要知道他进行到哪一步']) {
            fireEvent.change(input, { target: { value: text } })
            fireEvent.click(send)
            expect(input).toHaveValue('')
            expect(screen.getByText(text)).toBeVisible()
            expect(screen.getByRole('status')).not.toBe(previous)
            previous = screen.getByRole('status')
            expect(screen.queryByText(/^#\d+$/)).toBeNull()
            expect(screen.getByRole('status')).toHaveTextContent('正在执行「Test」')
            expect(screen.getByRole('status')).not.toHaveTextContent('我可以查进度')
        }
        const shortcut = screen.getByRole('button', { name: '进度如何？' })
        fireEvent.click(shortcut)
        fireEvent.click(shortcut)
        expect(screen.getByRole('status')).not.toBe(previous)
        expect(screen.getByRole('status')).toHaveTextContent('正在执行「Test」')
        rerender(view('second'))
        expect(screen.queryByRole('status')).toBeNull()
        expect(screen.queryByText('我需要知道他进行到哪一步')).toBeNull()
    })

    it('handles native form submission and gives a live status for unrecognized questions', () => {
        localStorage.setItem('hapi-lang', 'zh-CN')
        const parentSubmit = vi.fn()
        render(
            <I18nProvider>
                <div onSubmit={parentSubmit}>
                    <SessionSecretaryPanel session={session} blocks={blocks} messages={[]} isLive onClose={vi.fn()} />
                </div>
            </I18nProvider>
        )
        const input = screen.getByRole<HTMLInputElement>('textbox')
        fireEvent.change(input, { target: { value: '你好' } })
        fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
        expect(screen.queryByRole('status')).toBeNull()
        fireEvent.submit(input.form!)
        expect(screen.getByText('你好')).toBeVisible()
        expect(screen.getByRole('status')).toHaveTextContent('我在。')
        expect(screen.getByRole('status')).toHaveTextContent('Starting')
        expect(screen.getByRole('status')).toHaveTextContent('正在执行「Test」')
        fireEvent.change(input, { target: { value: '天气如何' } })
        fireEvent.submit(input.form!)
        expect(screen.getByText('天气如何')).toBeVisible()
        expect(screen.getByRole('status')).toHaveTextContent('我可以查进度')
        expect(input).toHaveValue('')
        expect(parentSubmit).not.toHaveBeenCalled()
    })

    it('quotes public progress for HI and follows the result live without attributing it to a later request', () => {
        vi.useFakeTimers().setSystemTime(now)
        localStorage.setItem('hapi-lang', 'zh-CN')
        const onOpenReply = vi.fn()
        const view = (thinking: boolean, text: string, newTurn = false) => (
            <I18nProvider>
                <SessionSecretaryPanel
                    session={{ ...session, thinking, activeTurnStartedAt: newTurn ? now : now - 90_000 }}
                    messages={[]}
                    blocks={[{ kind: 'agent-text', id: 'public', localId: null, createdAt: now - 55_000, text }]}
                    isLive onClose={vi.fn()} onOpenReply={onOpenReply}
                />
            </I18nProvider>
        )
        const { rerender } = render(view(true, '已修复导入，正在验证。'))
        const input = screen.getByRole('textbox')
        fireEvent.change(input, { target: { value: 'HI' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        const answer = screen.getByRole('status')
        expect(answer).toHaveTextContent('我在。')
        expect(answer).toHaveTextContent('已修复导入，正在验证。')
        expect(answer).toHaveTextContent('暂时没有需要你')
        fireEvent.click(screen.getByRole('button', { name: '有结果吗？' }))
        expect(screen.getByRole('status')).toHaveTextContent('还没看到最终回复')
        rerender(view(false, '**18 项测试通过**，重复导入已修复。'))
        expect(screen.getByRole('status')).toHaveTextContent('18 项测试通过')
        expect(screen.getByRole('status')).not.toHaveTextContent('还没看到最终回复')
        fireEvent.click(screen.getByRole('button', { name: '查看原文' }))
        expect(onOpenReply).toHaveBeenCalledWith('public')
        rerender(view(true, '18 项测试通过', true))
        expect(screen.getByRole('status')).not.toHaveTextContent('18 项测试通过')
        expect(screen.getByRole('status')).toHaveTextContent('暂时没有新步骤')
        expect(screen.queryByRole('button', { name: '查看原文' })).toBeNull()
    })

    it('explains a tool-only Codex session without showing the raw command or promising success', () => {
        vi.useFakeTimers().setSystemTime(now)
        localStorage.setItem('hapi-lang', 'zh-CN')
        const tool = blocks[1]
        if (tool.kind !== 'tool-call') throw new Error('Missing fixture tool')
        const finished: ChatBlock = { ...tool, tool: {
            ...tool.tool, name: 'CodexBash', state: 'completed', completedAt: now - 1_000,
            input: { command: ['bash', '-lc', 'cd project && bun run test:web -- private-file'] }
        } }
        render(
            <I18nProvider>
                <SessionSecretaryPanel session={session} blocks={[finished]} messages={[]} isLive onClose={vi.fn()} />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('button', { name: '有结果吗？' }))
        expect(screen.getByRole('status')).toHaveTextContent('刚完成的操作是「运行测试」')
        expect(screen.getByRole('status')).toHaveTextContent('还没看到最终回复')
        expect(screen.queryByText(/CodexBash|private-file/)).toBeNull()
    })

    it('reports actual steps and the plan while waiting for a reply', () => {
        vi.useFakeTimers().setSystemTime(now)
        localStorage.setItem('hapi-lang', 'zh-CN')
        const tool = blocks[1]
        if (tool.kind !== 'tool-call') throw new Error('Missing fixture tool')
        const finished: ChatBlock = { ...tool, tool: {
            ...tool.tool, state: 'completed', completedAt: now - 1_000, nativeTitle: '修复导入逻辑'
        } }
        render(
            <I18nProvider>
                <SessionSecretaryPanel session={{ ...session, todos: [
                    { id: '1', content: '修复', priority: 'medium', status: 'completed' },
                    { id: '2', content: '跑回归测试', priority: 'medium', status: 'in_progress' },
                    { id: '3', content: '整理报告', priority: 'medium', status: 'pending' }
                ] }} blocks={[finished]} messages={[]} isLive onClose={vi.fn()} />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('button', { name: '进度如何？' }))
        const status = screen.getByRole('status')
        for (const text of ['修复导入逻辑', '跑回归测试', '1/3', '整理报告']) expect(status).toHaveTextContent(text)
        fireEvent.click(screen.getByRole('button', { name: '有结果吗？' }))
        expect(screen.getByRole('status')).toHaveTextContent('还没看到最终回复')
    })

    it('explains a reported model error without exposing the raw log or retaining recovered errors', () => {
        const view = (recovered: boolean) => (
            <I18nProvider>
                <SessionSecretaryPanel session={{ ...session, metadata: {
                    host: 'test', path: '/', lastModelError: {
                        kind: 'timeout', transient: true, atTs: now, rawSnippet: 'private log',
                        eventId: 'err', priorAssistantClaimsDone: false, bridgedForEventId: recovered ? 'err' : undefined
                    }
                } }} blocks={[]} messages={[]} isLive onClose={vi.fn()} />
            </I18nProvider>
        )
        const { rerender } = render(view(false))
        fireEvent.click(screen.getByRole('button', { name: 'Why no reply?' }))
        expect(screen.getByRole('status')).toHaveTextContent('timeout')
        expect(screen.queryByText(/private log/)).toBeNull()
        rerender(view(true))
        expect(screen.getByRole('status')).not.toHaveTextContent('timeout')
    })

    it('navigates to the requested approval without acting on it', () => {
        const onClose = vi.fn()
        const onOpenRequest = vi.fn()
        const waiting = { ...session, agentState: { requests: {
            r1: { tool: 'Bash', arguments: { command: 'test.sh' }, createdAt: now }
        } } }
        render(
            <I18nProvider>
                <SessionSecretaryPanel session={waiting} blocks={[]} messages={[]} isLive onClose={onClose} onOpenRequest={onOpenRequest} />
            </I18nProvider>
        )
        fireEvent.click(screen.getByRole('button', { name: 'Need me?' }))
        expect(screen.getByRole('status')).toHaveTextContent('Approval required')
        expect(onOpenRequest).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: /test.sh/ }))
        expect(onOpenRequest).toHaveBeenCalledWith('r1')
        fireEvent.click(screen.getByRole('button', { name: 'Close' }))
        expect(onClose).toHaveBeenCalledOnce()
    })

    it('shows the last known timeline and delivery offline without extending a live tool', () => {
        render(
            <I18nProvider>
                <SessionSecretaryPanel session={session} blocks={blocks} messages={[message]} isLive isConnected={false} onClose={vi.fn()} />
            </I18nProvider>
        )
        expect(screen.getByText('Cached session')).toBeInTheDocument()
        expect(screen.getByText('Test')).toBeInTheDocument()
        expect(screen.queryByText('Running')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Delivered?' }))
        expect(screen.getByRole('status')).toHaveTextContent('Live updates disconnected')
        expect(screen.getByRole('status')).toHaveTextContent('queued')
    })

    it('includes a background job even when the agent has gone idle', () => {
        vi.useFakeTimers().setSystemTime(now)
        render(
            <I18nProvider>
                <SessionSecretaryPanel
                    session={{ ...session, thinking: false, active: false }}
                    blocks={[]} messages={[]} isLive onClose={vi.fn()}
                    attachedJob={{
                        key: 'j', label: 'Import', status: 'running', heartbeatAt: now,
                        startedAt: now - 90_000, updatedAt: now, done: 1, total: 10
                    }}
                />
            </I18nProvider>
        )
        expect(screen.getByText('Background tasks running')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Progress?' }))
        expect(screen.getByRole('status')).toHaveTextContent('Import · 10% · 1/10 · 1m')
    })

    it('does not present partial records as current or fabricate plan progress', () => {
        render(
            <I18nProvider>
                <SessionSecretaryPanel session={session} blocks={blocks} messages={[message]} isLive={false} onClose={vi.fn()} />
            </I18nProvider>
        )
        expect(screen.queryByText('Test')).toBeNull()
        expect(screen.queryByText(/Tasks/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Delivered?' }))
        expect(screen.getByRole('status')).toHaveTextContent('wait for sync')
    })
})
