import { createContext, useContext, useId, useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ProjectName, type KnowledgeStatus } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'
import { useAddToast } from '@/lib/toast-context'
import { ConfirmDialog } from './ui/ConfirmDialog'

export const KnowledgeReviewContext = createContext<((sessionId: string) => void) | null>(null)

function knowledgeErrorKey(error: string) {
    switch (error) {
        case 'conflict': return 'shared.conflict'
        case 'upgrade': return 'shared.upgrade'
        case 'empty': return 'shared.empty'
        case 'hub_unconfigured': return 'shared.hubSetup'
        case 'hub_upgrade': return 'shared.hubUpgrade'
        case 'interrupted': return 'shared.interrupted'
        case 'permissions': return 'shared.permissions'
        case 'rejected': return 'shared.rejected'
        case 'changed': return 'shared.changed'
        case 'rate_limit': return 'shared.rate'
        default: return error.startsWith('model_') || error === 'invalid_draft' ? 'shared.model' : 'shared.check'
    }
}

export function useKnowledgeFailure() {
    const { t } = useTranslation()
    const addToast = useAddToast()
    const review = useContext(KnowledgeReviewContext)
    return (sessionId: string, project: string, error?: string, archived = false) => {
        addToast({
            sessionId, url: '/sessions/' + encodeURIComponent(sessionId),
            title: t(archived ? 'shared.partial' : 'shared.saveFailed'),
            body: error ? project + ' — ' + t(knowledgeErrorKey(error)) : project,
            action: review ? { label: t('shared.viewResult'), onClick: () => review(sessionId) } : undefined
        })
    }
}

export function useKnowledge(api: ApiClient | null | undefined, sessionId: string | undefined, open: boolean) {
    return useQuery({
        queryKey: ['session-knowledge', sessionId],
        staleTime: 0,
        enabled: !!api?.knowledgeStatus && !!sessionId && open,
        queryFn: () => api!.knowledgeStatus(sessionId!),
        retry: false,
        refetchInterval: query => {
            const state = query.state.data?.latest?.state
            if (!open || !state || state === 'failed' || state === 'done') return false
            return state === 'offline' ? 10000 : 2500
        }
    })
}

export function useDestination(status: KnowledgeStatus | undefined, project: string) {
    const [selection, select] = useState<string>()
    const book = selection ?? (status?.books?.length === 1 || !status?.project || project === status.project
        ? status?.book : undefined)
    const valid = !status?.books || status.books.some(b => b.book_id === book)
    return { book, select, valid }
}

export function KnowledgeProject({ status, value, change, destination }: {
    status: KnowledgeStatus; value: string; change: (next: string) => void
    destination: ReturnType<typeof useDestination>
}) {
    const id = useId()
    const { t } = useTranslation()
    return <div className="mt-3 space-y-2 text-sm">
        {status.books ? <label className="block">{t('shared.destination')}
            <select className="mt-1 block w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2"
                value={destination.book ?? ''} onChange={e => destination.select(e.target.value)}>
                <option value="">{t('shared.pickBook')}</option>
                {status.books.map(b => <option key={b.book_id} value={b.book_id}>{b.name}</option>)}
            </select>
        </label> : null}
        <label className="block">{t('shared.project')}
            <input className="mt-1 block w-full rounded-lg border border-[var(--app-border)] bg-transparent px-3 py-2"
                value={value} list={id} maxLength={90} placeholder={t('shared.projectHint')} onChange={e => change(e.target.value)}/>
        </label>
        <datalist id={id}>{status.projects.map(name => <option key={name} value={name}/>)}</datalist>
        {destination.valid && destination.book && value.trim() ? <p className="break-all font-medium">
            {status.books?.find(b => b.book_id === destination.book)?.name} → {value.trim()}
        </p> : null}
        <p className="text-xs text-[var(--app-hint)]">{t('shared.process')}</p>
    </div>
}

export function KnowledgeDialog({ api, sessionId, onClose }: { api: ApiClient; sessionId: string; onClose: () => void }) {
    const { t } = useTranslation()
    const query = useKnowledge(api, sessionId, true)
    const [project, setProject] = useState<string>()
    const data = query.data
    // A failed receipt can predate a newer repository binding. Keep retries on the original path.
    const failed = data?.latest?.state === 'failed' && data.latest.error !== 'empty' ? data.latest : undefined
    const status = data && failed?.book ? { ...data, book: failed.book, project: failed.project } : data
    const name = project ?? status?.project ?? ''
    const destination = useDestination(status, name)
    const client = useQueryClient()
    const reportFailure = useKnowledgeFailure()
    const mutationKey = ['save-knowledge', sessionId]
    const submitting = useIsMutating({ mutationKey, exact: true }) > 0
    const save = useMutation({
        mutationKey,
        mutationFn: (retryId?: string) => api.saveKnowledge(sessionId, name.trim(), retryId, destination.book, status?.revision),
        // Mutation callbacks still run after the dialog unmounts.
        onSuccess: receipt => {
            if (!receipt || receipt.state === 'failed') reportFailure(sessionId, name.trim(), receipt?.error)
        },
        onError: () => reportFailure(sessionId, name.trim(), 'unavailable'),
        onSettled: () => { void client.invalidateQueries({ queryKey: ['session-knowledge', sessionId] }) }
    })
    const latest = status?.latest
    const working = latest && latest.state !== 'failed' && latest.state !== 'done'
    const retry = latest?.state === 'failed' && latest.project === name && latest.book === destination.book && latest.error !== 'empty'
    const previous = status?.books?.find(b => b.book_id === latest?.book)?.name
    const description = query.isLoading ? 'loading' : query.isError ? 'shared.failed'
        : status?.available ? 'shared.keep' : status?.readOnly ? 'shared.readOnly'
        : status?.books?.length === 0 ? 'shared.noBooks' : 'shared.setup'
    const label = !status?.available ? 'button.close' : retry ? 'button.retry' : 'shared.write'
    return <ConfirmDialog isOpen title={t('shared.archive')} onClose={onClose}
        description={t(description)}
        confirmLabel={t(label)} confirmingLabel={t('loading')}
        isPending={submitting} keepOpenAfterConfirm
        isConfirmDisabled={query.isLoading || Boolean(status?.available && (working || !destination.valid || !ProjectName.safeParse(name).success))}
        onConfirm={async () => {
            if (!status?.available) return onClose()
            if (client.isMutating({ mutationKey, exact: true })) return
            save.mutate(retry ? latest.id : undefined)
            onClose()
        }}>
        {status?.available ? <KnowledgeProject destination={destination} value={name} change={setProject} status={status}/> : null}
        {latest ? <div className="mt-3 space-y-2 break-words border-t border-[var(--app-border)] pt-3 text-sm" role="status">
            <p className="text-xs text-[var(--app-hint)]">{t('shared.latest')} · {t(`shared.${latest.state}`)}</p>
            <p className="font-medium">{previous && previous + ' → '}{latest.project}</p>
            {latest.error ? <p className="text-[var(--app-hint)]">{t(knowledgeErrorKey(latest.error))} ({latest.error})</p> : null}
            {latest.links.map(link => <a key={link.url} className="block break-all text-[var(--app-link)] underline"
                href={link.url} target="_blank" rel="noreferrer">{link.title} ↗</a>)}
        </div> : null}
    </ConfirmDialog>
}
