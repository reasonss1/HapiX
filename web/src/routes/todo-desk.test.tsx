import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import type { BatchPreview, TaskRef, TaskTarget } from '@/types/todo-workspace'
import { bucket, rowKey, type TaskRow } from './todo-board'
import { BulkReview, Dispatch } from './todo-dispatch'
import { progressOf } from './todo-goals'

const row = (id: string): TaskRow => ({
    list: { id, displayName: id },
    task: {
        id: 'shared', title: 'Task ' + id, status: 'notStarted', body: null,
        importance: null, checklist: [], dueDateTime: null,
        assignment: { id: 'review-' + id, sessionId: id, phase: 'ready', updatedAt: 1, result: 'OK' },
    },
})

function mount(component: React.ReactNode) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><I18nProvider>{component}</I18nProvider></QueryClientProvider>)
}

describe('To Do workspace', () => {
    beforeEach(() => localStorage.setItem('hapi-lang', 'en'))
    afterEach(cleanup)

    it('tracks decreasing and increasing metrics separately from task status', () => {
        const metric = { baseline: 8, current: 2, target: 0, unit: 'errors' }
        expect(progressOf(metric)).toBe(75)
        expect(progressOf({ ...metric, current: 9 })).toBe(0)
        expect(progressOf({ ...metric, current: -1 })).toBe(100)
        expect(progressOf({ ...metric, current: 9, target: 12 })).toBe(25)
    })

    it('separates tasks needing intervention from tasks that can be reviewed', () => {
        const task = row('a')
        expect(bucket(task)).toBe('ready')
        for (const phase of ['waiting', 'indeterminate', 'failed', 'offline'] as const) {
            task.task.assignment!.phase = phase
            expect(bucket(task)).toBe('issues')
        }
        task.task.status = 'completed'
        expect(bucket(task)).toBe('completed')
    })

    it('keeps only failed items checked for a retry across lists sharing a task ID', async () => {
        const complete = vi.fn(async (items: TaskRef[]) => ({
            items: items.map((item, i) => ({ ...item, ok: i === 0 })),
        }))
        const api = { todoDesk: { complete } } as unknown as ApiClient
        mount(<BulkReview rows={[row('a'), row('b')]} api={api} initial={[]} close={vi.fn()} done={vi.fn()} />)
        for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box)
        fireEvent.click(screen.getByText('Approve selected (2)'))
        expect(complete).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('Approve and sync'))
        expect(await screen.findByText('1 approved, 1 failed')).toBeVisible()
        expect(screen.getByRole('checkbox')).toBeChecked()
        fireEvent.click(screen.getByText('Approve selected (1)'))
        fireEvent.click(screen.getByText('Approve and sync'))
        expect(await screen.findByText('2 approved, 0 failed')).toBeVisible()
        expect(complete).toHaveBeenLastCalledWith([{ listId: 'b', taskId: 'shared', assignmentId: 'review-b' }])
    })

    it('keeps individual paths and freezes the preview until all checks return', async () => {
        const rows = [row('a'), row('b')]
        let finish!: (result: { items: BatchPreview[] }) => void
        const preview = vi.fn((_items: TaskTarget[]) => new Promise<{ items: BatchPreview[] }>((resolve) => { finish = resolve }))
        const api = {
            getReadStateScope: () => 'scope',
            getTodoPlanning: async () => ({ plan: { scope: 'scope', steps: 'steps', acceptance: 'ok' }, messages: [], revision: 1 }),
            todoDesk: { preview },
        } as unknown as ApiClient
        mount(<Dispatch rows={rows} initial={rows.map(rowKey)} devices={[{ id: 'one', label: 'Runner' }]}
            api={api} close={vi.fn()} done={vi.fn()} />)
        const check = screen.getByText('Preview dispatch')
        await waitFor(() => expect(check).toBeEnabled())
        const [defaultPath, firstPath] = screen.getAllByLabelText('Working directory (optional)')
        fireEvent.change(firstPath, { target: { value: '/first' } })
        fireEvent.change(defaultPath, { target: { value: '/default' } })
        fireEvent.click(check)
        await waitFor(() => expect(defaultPath).toBeDisabled())
        expect(firstPath).toBeDisabled()
        expect(preview.mock.calls[0][0].map((task) => task.path)).toEqual(['/first', '/default'])
        finish({ items: preview.mock.calls[0][0].map((item) => ({ ...item, conflict: false })) })
        expect(await screen.findByText(/Runner · \/first/)).toBeVisible()
    })
})
