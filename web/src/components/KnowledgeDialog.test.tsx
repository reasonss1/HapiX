import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { ToastProvider, useToast } from '@/lib/toast-context'
import { I18nProvider } from '@/lib/i18n-context'
import { ArchiveSessionDialog } from './ArchiveSessionDialog'
import { KnowledgeDialog, KnowledgeReviewContext } from './KnowledgeDialog'
import { SharedMcpSettings } from './settings/SharedMcpSettings'

afterEach(cleanup)
function show(view: React.ReactElement) {
    const client = new QueryClient()
    return render(<QueryClientProvider client={client}><I18nProvider><ToastProvider>{view}</ToastProvider></I18nProvider></QueryClientProvider>)
}
it('defaults to the bound project, permits opting out of the archive and never writes on opening', async () => {
    const api = { knowledgeStatus: async () => ({ available: true, project: 'Alpha', projects: [] }) } as unknown as ApiClient
    const confirm = vi.fn(async () => {})
    show(<ArchiveSessionDialog api={api} sessionId="1" isOpen isPending={false} onClose={() => {}} sessionName="Work" onConfirm={confirm}/>)
    expect(await screen.findByDisplayValue('Alpha')).toBeInTheDocument()
    expect(confirm).not.toHaveBeenCalled()
    const box = screen.getByRole('checkbox')
    expect(box).toBeChecked()
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(false, undefined))
})
it('writes a standalone note and links to the private original without stopping the session', async () => {
    const save = vi.fn(async () => {})
    const api = { saveKnowledge: save, knowledgeStatus: async () => ({
        available: true, project: 'Alpha', projects: [], latest: save.mock.calls.length ? {
            project: 'Alpha', state: 'done', links: [{ title: 'See note', url: 'https://example.org/library/#doc=1' }]
        } : undefined
    }) } as unknown as ApiClient
    show(<KnowledgeDialog api={api} sessionId="1" onClose={() => {}}/>)
    fireEvent.click(await screen.findByRole('button', { name: 'Generate and save' }))
    expect(await screen.findByRole('link', { name: /See note/ })).toHaveAttribute('href', 'https://example.org/library/#doc=1')
    expect(save).toHaveBeenCalledWith('1', 'Alpha', undefined, undefined, undefined)
})
it('tests the key, displays accessible books, and disables the original only after saving', async () => {
    const order: string[] = []
    const api = {
        sharedConnections: async () => [],
        testConnection: async () => ({ books: [{ name: 'Engineering', book_id: 'kb' }], tools: [
            { name: 'library_search', read: true }, { name: 'library_create_book', read: false }
        ] }),
        saveConnection: async () => { order.push('save'); return [] },
        managePlugins: async () => { order.push('disable'); return { ok: true } },
    } as unknown as ApiClient
    show(<SharedMcpSettings api={api} clear={() => {}} migration={{
        url: 'https://example.org/library/mcp', agent: 'codex', machineId: 'device'
    }}/>)
    const key = screen.getByLabelText('MCP Key')
    expect(key).toBeRequired()
    fireEvent.change(key, { target: { value: 'demo-key' } })
    fireEvent.click(screen.getByText('Test connection'))
    expect(await screen.findByText('Engineering')).toBeInTheDocument()
    expect(screen.queryByText('library_create_book')).toBeNull()
    expect(order).toEqual([])
    fireEvent.click(screen.getByText('Save and share'))
    await waitFor(() => expect(order).toEqual(['save', 'disable']))
    expect(screen.queryByDisplayValue('demo-key')).toBeNull()
})

it('keeps migration warnings visible after clearing the form and leaves the shared connection intact', async () => {
    const url = 'https://example.org/library/mcp'
    const api = {
        sharedConnections: async () => [],
        testConnection: async () => ({ books: [{ name: 'Engineering', book_id: 'kb' }], tools: [
            { name: 'library_search', read: true }
        ] }),
        saveConnection: async () => [{ name: 'xiaomaque', url, enabled: true, hasKey: true }],
        managePlugins: async () => ({ ok: false })
    } as unknown as ApiClient
    function Form() {
        const [migrating, setMigrating] = useState(true)
        return <SharedMcpSettings api={api} clear={() => setMigrating(false)}
            migration={migrating ? { agent: 'codex', machineId: 'device', url } : undefined}/>
    }
    show(<Form/>)
    fireEvent.change(screen.getByLabelText('MCP Key'), { target: { value: 'demo-key' } })
    fireEvent.click(screen.getByText('Test connection'))
    fireEvent.click(await screen.findByText('Save and share'))
    expect(await screen.findByText(/Check the device to disable/)).toBeInTheDocument()
    expect(screen.getByText('Configure and test')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('demo-key')).toBeNull()
})

const destinations = {
    available: true, project: 'Alpha', projects: [], revision: 'grant',
    books: [{ name: 'First', book_id: 'a' }, { name: 'Second', book_id: 'b' }]
}
it('requires a destination, shows the complete path and sends the selected library with the project', async () => {
    const save = vi.fn(async () => {})
    const api = { saveKnowledge: save, knowledgeStatus: async () => destinations } as unknown as ApiClient
    show(<KnowledgeDialog api={api} sessionId="1" onClose={() => {}}/>)
    const target = await screen.findByLabelText('Destination library')
    const submit = screen.getByRole('button', { name: 'Generate and save' })
    expect(submit).toBeDisabled()
    fireEvent.change(target, { target: { value: 'b' } })
    fireEvent.change(screen.getByDisplayValue('Alpha'), { target: { value: 'Project history' } })
    expect(screen.getByText('Second → Project history')).toBeInTheDocument()
    fireEvent.click(submit)
    await waitFor(() => expect(save).toHaveBeenCalledWith('1', 'Project history', undefined, 'b', 'grant'))
})
it('permits overriding the archive library from the close-session dialog', async () => {
    const api = { knowledgeStatus: async () => ({ ...destinations, book: 'a' }) } as unknown as ApiClient
    const confirm = vi.fn(async () => {})
    show(<ArchiveSessionDialog api={api} sessionId="1" isOpen isPending={false} onClose={() => {}} sessionName="Work" onConfirm={confirm}/>)
    const target = await screen.findByLabelText('Destination library')
    expect(target).toHaveValue('a')
    fireEvent.change(target, { target: { value: 'b' } })
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(false, 'Alpha', 'b', 'grant'))
})
it('connects a read-only multi-library Key without selecting any book', async () => {
    const save = vi.fn(async () => [])
    const api = {
        sharedConnections: async () => [], saveConnection: save,
        testConnection: async () => ({ books: destinations.books, tools: [{ name: 'library_search', read: true }] })
    } as unknown as ApiClient
    show(<SharedMcpSettings api={api} clear={() => {}} migration={{
        url: 'https://example.org/library/mcp', agent: 'codex', machineId: 'device', newEntry: true
    }}/>)
    fireEvent.change(screen.getByLabelText('MCP Key'), { target: { value: 'demo-key' } })
    fireEvent.click(screen.getByText('Test connection'))
    expect(await screen.findByText('First')).toBeVisible()
    expect(screen.getByText('Second')).toBeVisible()
    expect(screen.queryByLabelText('Default archive library (optional)')).toBeNull()
    fireEvent.click(screen.getByText('Save and share'))
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.anything(),
        { allBooks: true, followTools: true, book: undefined, tools: ['library_search'] }, undefined))
})

it('offers an explicit Hub retry for an old Runner failure without using the newer repository binding', async () => {
    const save = vi.fn(async () => {})
    const api = { saveKnowledge: save, knowledgeStatus: async () => ({
        ...destinations, book: 'b', project: 'New location',
        latest: { id: 'old', book: 'a', project: 'Original', state: 'failed', error: 'upgrade', links: [] }
    }) } as unknown as ApiClient
    show(<KnowledgeDialog api={api} sessionId="1" onClose={() => {}}/>)
    expect(await screen.findByText(/Retry on the Hub/)).toBeVisible()
    expect(screen.getByText(/The original device can be offline/)).toBeVisible()
    expect(screen.getByLabelText('Destination library')).toHaveValue('a')
    expect(screen.getByDisplayValue('Original')).toBeVisible()
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith('1', 'Original', 'old', 'a', 'grant'))
})

it('explains a Hub outage without asking the user to start the original device', async () => {
    const api = { knowledgeStatus: async () => ({
        ...destinations, book: 'a',
        latest: { id: 'job', book: 'a', project: 'Alpha', state: 'offline', links: [] }
    }) } as unknown as ApiClient
    show(<KnowledgeDialog api={api} sessionId="1" onClose={() => {}}/>)
    expect(await screen.findByText(/Waiting for the Hub Runner/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Generate and save' })).toBeDisabled()
})

it('dismisses the save dialog before the request completes and lets the user inspect a late failure', async () => {
    let reject!: (error: Error) => void
    const saveKnowledge = vi.fn(() => new Promise<never>((_, fail) => { reject = fail }))
    const api = { saveKnowledge, knowledgeStatus: async () => ({ ...destinations, book: 'a' }) } as unknown as ApiClient
    const review = vi.fn()
    function View() {
        const [open, setOpen] = useState(true)
        const { toasts } = useToast()
        return <KnowledgeReviewContext.Provider value={review}>
            {open && <KnowledgeDialog api={api} sessionId="original" onClose={() => setOpen(false)}/>}
            {toasts.map(toast => <div role="alert" key={toast.id}>
                {toast.title} {toast.body}
                {toast.action && <button onClick={toast.action.onClick}>{toast.action.label}</button>}
            </div>)}
        </KnowledgeReviewContext.Provider>
    }
    show(<View/>)
    await screen.findByDisplayValue('Alpha')
    fireEvent.click(screen.getByRole('button', { name: 'Generate and save' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(saveKnowledge).toHaveBeenCalledOnce())
    await act(async () => reject(new Error('unavailable')))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save to Xiaomaque Alpha')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(review).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'View details' }))
    expect(review).toHaveBeenCalledWith('original')
    expect(saveKnowledge).toHaveBeenCalledOnce()
})
