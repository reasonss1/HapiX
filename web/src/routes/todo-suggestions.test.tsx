import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import type { TodoSuggestion } from '@/types/todo-workspace'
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
    const analysis = {
        enabled: false, deviceName: 'Test planner', machineId: 'station', error: null,
        running: false, remaining: 0, lastRunAt: null, nextRunAt: null,
    }
    const configure = vi.fn(async (_device: string, _id: string, enabled?: boolean) => ({ ...analysis, enabled: Boolean(enabled) }))
    const update = vi.fn(async () => ({ suggestions: [] }))
    const archive = vi.fn(async () => ({ archived: 1, failed: 0 }))
    const api = {
        getReadStateScope: () => 'scope',
        todoDesk: { configure, update, archive, legacy: async () => ({ count: 1 }), analysis: async () => analysis },
    } as unknown as ApiClient
    const act = vi.fn()
    const open = vi.fn()
    render(<QueryClientProvider client={client}>
        <I18nProvider><Suggestions api={api} rows={rows} open={open} act={act} suggestions={[entry]} /></I18nProvider>
    </QueryClientProvider>)
    return { client, configure, update, archive, act, open, rows }
}

describe('To Do suggestion center', () => {
    beforeEach(() => localStorage.setItem('hapi-lang', 'en'))
    afterEach(cleanup)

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
