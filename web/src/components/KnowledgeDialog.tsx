import { useId, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ProjectName, type KnowledgeStatus } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'
import { ConfirmDialog } from './ui/ConfirmDialog'

export function useKnowledge(api: ApiClient | null | undefined, sessionId: string | undefined, open: boolean) {
    return useQuery({
        queryKey: ['session-knowledge', sessionId],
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
    const save = useMutation({
        mutationFn: (retryId?: string) => api.saveKnowledge(sessionId, name.trim(), retryId, destination.book, status?.revision),
        onSuccess: () => { void query.refetch() }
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
        isPending={save.isPending} keepOpenAfterConfirm
        isConfirmDisabled={query.isLoading || Boolean(status?.available && (working || !destination.valid || !ProjectName.safeParse(name).success))}
        onConfirm={async () => {
            if (!status?.available) return onClose()
            try { await save.mutateAsync(retry ? latest.id : undefined) }
            catch {
                void query.refetch()
                throw new Error(t('shared.check'))
            }
        }}>
        {status?.available ? <KnowledgeProject destination={destination} value={name} change={setProject} status={status}/> : null}
        {latest ? <div className="mt-3 space-y-2 break-words border-t border-[var(--app-border)] pt-3 text-sm" role="status">
            <p className="text-xs text-[var(--app-hint)]">{t('shared.latest')} · {t(`shared.${latest.state}`)}</p>
            <p className="font-medium">{previous && previous + ' → '}{latest.project}</p>
            {latest.error ? <p className="text-[var(--app-hint)]">{t(latest.error === 'conflict' ? 'shared.conflict'
                : latest.error === 'upgrade' ? 'shared.upgrade' : latest.error === 'empty' ? 'shared.empty'
                : latest.error === 'hub_unconfigured' ? 'shared.hubSetup' : latest.error === 'hub_upgrade' ? 'shared.hubUpgrade'
                : latest.error === 'interrupted' ? 'shared.interrupted' : latest.error === 'permissions' ? 'shared.permissions'
                : latest.error.startsWith('model_') ? 'shared.model' : latest.error === 'rejected' ? 'shared.rejected'
                : 'shared.check')} ({latest.error})</p> : null}
            {latest.links.map(link => <a key={link.url} className="block break-all text-[var(--app-link)] underline"
                href={link.url} target="_blank" rel="noreferrer">{link.title} ↗</a>)}
        </div> : null}
    </ConfirmDialog>
}
