import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { createTodoDesk } from '@/api/todoDesk'
import { I18nProvider } from '@/lib/i18n-context'
import type { TodoAnalysis, TodoSuggestion } from '@/types/todo-workspace'
import { refOf, type TaskRow } from './todo-board'
import { Suggestions } from './todo-suggestions'

const row = (id: string): TaskRow => ({
    list: { id, displayName: 'List ' + id },
    task: {
        id: 'one', title: 'Task ' + id, status: 'notStarted', body: 'Description ' + id, assignment: null,
        importance: null, checklist: [], dueDateTime: null,
    },
})

function mount(kind: TodoSuggestion['kind'], status: TodoSuggestion['status'] = 'open') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const rows = [row('a'), row('b'), row('c')]
    if (kind === 'parallel') rows[1].task.assignment = { id: 'b', sessionId: 's', phase: 'running', updatedAt: 10 }
    const entry: TodoSuggestion = {
        id: 'test', kind, tasks: rows.map(refOf), title: 'Consider these', reason: 'Reason', difference: 'Difference', status,
    }
    let analysis: TodoAnalysis = {
        enabled: false, intervalHours: 24, deviceName: 'Test planner', machineId: 'station', error: null,
        running: false, remaining: 0, lastRunAt: null, nextRunAt: null,
    }
    const configure = vi.fn(async (_device: string, _id: string, enabled?: boolean) => {
        if (enabled !== undefined) analysis = { ...analysis, enabled }
        return analysis
    })
    const setAnalysisInterval = vi.fn(async (intervalHours: TodoAnalysis['intervalHours']) => {
        analysis = { ...analysis, intervalHours, nextRunAt: analysis.enabled ? Date.UTC(2026, 8, 4, 17, 30) : null }
        return analysis
    })
    const update = vi.fn(async () => ({ suggestions: [] }))
    const archive = vi.fn(async () => ({ archived: 1, failed: 0 }))
    const api = {
        getReadStateScope: () => 'scope',
        todoDesk: { configure, setAnalysisInterval, update, archive, legacy: async () => ({ count: 1 }), analysis: async () => analysis },
    } as unknown as ApiClient
    const act = vi.fn()
    const open = vi.fn()
    render(<QueryClientProvider client={client}>
        <I18nProvider><Suggestions api={api} rows={rows} open={open} act={act} suggestions={[entry]} /></I18nProvider>
    </QueryClientProvider>)
    return { client, configure, setAnalysisInterval, update, archive, act, open, rows }
}

describe('To Do suggestion center', () => {
    beforeEach(() => localStorage.setItem('hapi-lang', 'en'))
    afterEach(cleanup)

    it('changes only the interval and keeps analysis paused', async () => {
        localStorage.setItem('hapi-lang', 'zh-CN')
        const { configure, setAnalysisInterval } = mount('group')
        const settings = await screen.findByRole('combobox', { name: '运行设置' })
        expect(settings).toHaveDisplayValue('每天一次')
        expect(screen.getAllByRole('option').map(option => option.getAttribute('value'))).toEqual(['1', '6', '12', '24'])
        fireEvent.change(settings, { target: { value: '6' } })
        await waitFor(() => expect(setAnalysisInterval).toHaveBeenCalledWith(6))
        await waitFor(() => expect(settings).toBeEnabled())
        expect(settings).toHaveValue('6')
        expect(screen.getByRole('switch', { name: '自动分析' })).not.toBeChecked()
        expect(screen.getByRole('button', { name: '立即分析' })).toBeEnabled()
        expect(screen.queryByText(/下次运行/)).toBeNull()
        expect(configure).not.toHaveBeenCalled()
    })

    it('shows the server’s next run in local time and restores the last saved interval on failure', async () => {
        const { configure, setAnalysisInterval } = mount('group')
        const settings = await screen.findByRole('combobox', { name: 'Run settings' })
        const toggle = screen.getByRole('switch', { name: 'Automatic analysis' })
        fireEvent.click(toggle)
        await waitFor(() => expect(toggle).toBeChecked())
        fireEvent.change(settings, { target: { value: '12' } })
        const time = new Date(Date.UTC(2026, 8, 4, 17, 30)).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' })
        expect(await screen.findByText('Next run ' + time)).toBeVisible()
        setAnalysisInterval.mockRejectedValueOnce(new Error('Save failed'))
        fireEvent.change(settings, { target: { value: '1' } })
        expect(await screen.findByRole('alert')).toBeVisible()
        expect(settings).toHaveValue('12')
        expect(toggle).toBeChecked()
        expect(configure).toHaveBeenCalledTimes(1)
    })

    it('sends an interval change as a standalone PATCH without enable or refresh flags', async () => {
        const request = vi.fn()
        await createTodoDesk(request).setAnalysisInterval(24)
        expect(request).toHaveBeenCalledExactlyOnceWith('/api/todo/analysis', {
            method: 'PATCH', body: JSON.stringify({ intervalHours: 24 }),
        })
    })

    it('only sends the displayed destination on explicit analysis requests and requires archive confirmation', async () => {
        const { configure, archive } = mount('group')
        expect(await screen.findByText(/notes and context.*Test planner.*station/)).toBeVisible()
        expect(configure).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('switch'))
        await waitFor(() => expect(screen.getByRole('switch')).toBeChecked())
        expect(configure).toHaveBeenCalledWith('Test planner', 'station', true)
        fireEvent.click(screen.getByRole('button', { name: 'Analyze now' }))
        expect(await screen.findByText('Review old planning sessions (1)')).toBeVisible()
        expect(configure).toHaveBeenCalledWith('Test planner', 'station', undefined)
        fireEvent.click(screen.getByText('Review old planning sessions (1)'))
        expect(archive).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('Confirm archive'))
        expect(await screen.findByText('Archived 1. Failed 0.')).toBeVisible()
    })

    it('compares task notes and folds only after a primary is chosen, without dispatch', async () => {
        const { update, act, rows, open, client } = mount('duplicate')
        fireEvent.click(screen.getByText('Compare tasks'))
        fireEvent.click(screen.getByText('Description b'))
        expect(open).toHaveBeenCalledWith('b', 'one')
        fireEvent.click(screen.getByRole('radio', { name: 'Task c' }))
        expect(update).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('Fold duplicates'))
        await waitFor(() => expect(update).toHaveBeenCalledWith('test', { action: 'collapse', primary: refOf(rows[2]) }))
        expect(client.getQueryData(['todo', 'suggestions', 'scope'])).toEqual({ suggestions: [] })
        expect(act).not.toHaveBeenCalled()
    })

    it('supports reversing a previous decision', async () => {
        const { update } = mount('duplicate', 'collapsed')
        fireEvent.click(screen.getByText('History'))
        fireEvent.click(screen.getByText('Restore suggestion'))
        await waitFor(() => expect(update).toHaveBeenCalledWith('test', { action: 'undo' }))
    })

    it('does not resubmit assigned tasks when selecting independent tasks to plan', async () => {
        const { act, rows } = mount('parallel')
        fireEvent.click(screen.getByText('View tasks'))
        expect(screen.getByRole('checkbox', { name: 'Task b' })).toBeDisabled()
        fireEvent.click(screen.getByRole('checkbox', { name: 'Task a' }))
        fireEvent.click(screen.getByText('Plan tasks (1)'))
        expect(act).toHaveBeenCalledWith('plan', [rows[2]], { suggestion: 'test' })
    })
})
