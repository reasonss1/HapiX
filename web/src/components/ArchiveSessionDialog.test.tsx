import { StrictMode, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { useSessionActions } from '@/hooks/mutations/useSessionActions'
import { I18nProvider } from '@/lib/i18n-context'
import { ToastProvider, useToast } from '@/lib/toast-context'
import { ArchiveSessionDialog, useBackgroundArchive } from './ArchiveSessionDialog'

afterEach(cleanup)

function Harness({ id, api }: { id: string; api: ApiClient }) {
    const [open, setOpen] = useState(true)
    const { toasts } = useToast()
    const { archiveSession, isPending } = useSessionActions(api, id)
    const archive = useBackgroundArchive(id, id, archiveSession)
    return <>
        {open ? <ArchiveSessionDialog isOpen onClose={() => setOpen(false)}
            sessionName={id} isPending={isPending} onConfirm={archive} /> : null}
        {toasts.map(toast => <div key={toast.id} role="alert">
            {toast.title} {toast.body}
            {toast.action && <button onClick={toast.action.onClick}>{toast.action.label}</button>}
        </div>)}
    </>
}

function setup() {
    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail })
    const archiveSession = vi.fn(async (_id: string) => {}).mockReturnValueOnce(promise)
    const api = { archiveSession } as unknown as ApiClient
    const client = new QueryClient()
    const view = (id: string) => <StrictMode><QueryClientProvider client={client}>
        <I18nProvider><ToastProvider><Harness id={id} api={api} /></ToastProvider></I18nProvider>
    </QueryClientProvider></StrictMode>
    const rendered = render(view('original'))
    return { resolve, reject, archiveSession, switchSession: () => rendered.rerender(view('another')) }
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
