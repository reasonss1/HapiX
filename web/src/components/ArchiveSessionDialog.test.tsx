import { StrictMode, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient, SessionArchiveOptions } from '@/api/client'
import { useSessionActions } from '@/hooks/mutations/useSessionActions'
import { I18nProvider } from '@/lib/i18n-context'
import { ToastProvider, useToast } from '@/lib/toast-context'
import { ArchiveSessionDialog, useBackgroundArchive } from './ArchiveSessionDialog'

const router = vi.hoisted(() => ({
    state: { location: { pathname: '/sessions/original' } }, navigate: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({ useRouter: () => router }))

afterEach(() => {
    cleanup()
    router.state.location.pathname = '/sessions/original'
    router.navigate.mockClear()
})

function Harness({ id, api }: { id: string; api: ApiClient }) {
    const [open, setOpen] = useState(true)
    const { toasts } = useToast()
    const { archiveSession, isPending } = useSessionActions(api, id)
    const archive = useBackgroundArchive(id, id, archiveSession)
    return <>
        {open ? <ArchiveSessionDialog api={api} sessionId={id} isOpen onClose={() => setOpen(false)}
            sessionName={id} isPending={isPending} onConfirm={archive} /> : null}
        {toasts.map(toast => <div key={toast.id} role="alert">
            {toast.title} {toast.body}
            {toast.action && <button onClick={toast.action.onClick}>{toast.action.label}</button>}
        </div>)}
    </>
}

function setup(knowledge = false) {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    const archiveSession = vi.fn(async (_id: string, _options?: SessionArchiveOptions) => {}).mockReturnValueOnce(promise)
    const api = { archiveSession, knowledgeStatus: knowledge ? async () => ({
        available: true, project: 'Folder', projects: [], revision: 'rev', book: 'lib',
        books: [{ book_id: 'lib', name: 'Library' }]
    }) : undefined } as unknown as ApiClient
    const client = new QueryClient()
    const view = (id: string) => <StrictMode><QueryClientProvider client={client}>
        <I18nProvider><ToastProvider><Harness id={id} api={api} /></ToastProvider></I18nProvider>
    </QueryClientProvider></StrictMode>
    const rendered = render(view('original'))
    return { client, resolve, reject, archiveSession, switchSession: () => rendered.rerender(view('another')) }
}

describe('ArchiveSessionDialog', () => {
    it('closes immediately but only announces success after the response', async () => {
        const archive = setup()
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledOnce())
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        await act(async () => archive.resolve())
        expect(await screen.findByRole('alert')).toHaveTextContent('Session archived original')
        expect(router.navigate).not.toHaveBeenCalled()
    })

    it('retries the original session after a switch, even after the dialog unmounts', async () => {
        const archive = setup()
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledOnce())
        archive.switchSession()
        await act(async () => archive.reject(new Error('Runner offline')))
        expect(await screen.findByRole('alert')).toHaveTextContent('original — Runner offline')
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        await screen.findByText(/Session archived original/)
        expect(archive.archiveSession.mock.calls).toEqual([['original'], ['original']])
    })

    it('cancels without sending a request', () => {
        const archive = setup()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(archive.archiveSession).not.toHaveBeenCalled()
    })
})

describe('background Xiaomaque archive', () => {
    it.each(['pending', 'writing', 'offline', 'done'] as const)('immediately leaves the current session and stays silent on %s', async state => {
        const archive = setup(true)
        await screen.findByDisplayValue('Folder')
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(router.navigate).toHaveBeenCalledWith({ to: '/sessions', replace: true, resetScroll: false })
        archive.switchSession()
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledOnce())
        const [id, options] = archive.archiveSession.mock.calls[0]
        expect(id).toBe('original')
        expect(options).toMatchObject({ project: 'Folder', book: 'lib', revision: 'rev' })
        await act(async () => {
            options!.onReceipt({ id: 'job', state, links: [], project: 'Folder' })
            archive.resolve()
        })
        await waitFor(() => expect(archive.client.isMutating()).toBe(0))
        expect(router.navigate).toHaveBeenCalledOnce()
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('keeps another chat open and reports an immediate failure without offering Reopen', async () => {
        router.state.location.pathname = '/sessions/other'
        const archive = setup(true)
        await screen.findByDisplayValue('Folder')
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledOnce())
        await act(async () => {
            archive.archiveSession.mock.calls[0][1]!.onReceipt({
                id: 'job', state: 'failed', project: 'Folder', links: [], error: 'empty'
            })
            archive.resolve()
        })
        expect(await screen.findByRole('alert')).toHaveTextContent(/Session archived.*Folder.*No visible messages/)
        expect(router.navigate).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull()
    })

    it('preserves the target for an explicit network retry without leaving the next chat', async () => {
        const archive = setup(true)
        await screen.findByDisplayValue('Folder')
        fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledOnce())
        archive.switchSession()
        await act(async () => archive.reject(new Error('Connection interrupted')))
        expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted')
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        await waitFor(() => expect(archive.archiveSession).toHaveBeenCalledTimes(2))
        expect(archive.archiveSession.mock.calls[1]).toMatchObject(['original', { project: 'Folder', book: 'lib', revision: 'rev' }])
        expect(router.navigate).toHaveBeenCalledOnce()
    })
})
