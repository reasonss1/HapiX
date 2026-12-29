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

export function KnowledgeProject({ status, value, change }: {
    status: KnowledgeStatus; value: string; change: (next: string) => void
}) {
    const id = useId()
    const { t } = useTranslation()
    return <div className="mt-3 space-y-2 text-sm">
        <label className="block">{t('shared.project')}
            <input className="mt-1 block w-full rounded-lg border border-[var(--app-border)] bg-transparent px-3 py-2"
                value={value} list={id} maxLength={90} placeholder={t('shared.projectHint')} onChange={e => change(e.target.value)}/>
        </label>
        <datalist id={id}>{status.projects.map(name => <option key={name} value={name}/>)}</datalist>
        <p className="text-xs text-[var(--app-hint)]">{t('shared.process')}</p>
    </div>
}

export function KnowledgeDialog({ api, sessionId, onClose }: { api: ApiClient; sessionId: string; onClose: () => void }) {
    const { t } = useTranslation()
    const query = useKnowledge(api, sessionId, true)
    const [project, setProject] = useState<string>()
    const status = query.data
    const name = project ?? status?.project ?? ''
    const save = useMutation({
        mutationFn: (retryId?: string) => api.saveKnowledge(sessionId, name.trim(), retryId),
        onSuccess: () => { void query.refetch() }
    })
    const latest = status?.latest
    const working = latest && latest.state !== 'failed' && latest.state !== 'done'
    const retry = latest?.state === 'failed' && latest.project === name && latest.error !== 'empty'
    const label = !status?.available ? 'button.close' : retry ? 'button.retry' : 'shared.write'
    return <ConfirmDialog isOpen title={t('shared.archive')} onClose={onClose}
        description={t(query.isLoading ? 'loading' : query.isError ? 'shared.failed' : status?.available ? 'shared.keep' : 'shared.setup')}
        confirmLabel={t(label)} confirmingLabel={t('loading')}
        isPending={save.isPending} keepOpenAfterConfirm
        isConfirmDisabled={query.isLoading || Boolean(status?.available && (working || !ProjectName.safeParse(name).success))}
        onConfirm={async () => {
            if (!status?.available) return onClose()
            try { await save.mutateAsync(retry ? latest.id : undefined) }
            catch { throw new Error(t('shared.failed')) }
        }}>
        {status?.available ? <KnowledgeProject value={name} change={setProject} status={status}/> : null}
        {latest ? <div className="mt-3 space-y-2 text-sm" role="status">
            <p className="font-medium">{latest.project} · {t(`shared.${latest.state}`)}</p>
            {latest.error ? <p className="text-[var(--app-hint)]">{t(latest.error === 'conflict' ? 'shared.conflict'
                : latest.error === 'upgrade' ? 'shared.upgrade' : latest.error === 'empty' ? 'shared.empty'
                : latest.error.startsWith('model_') ? 'shared.model' : latest.error === 'rejected' ? 'shared.rejected'
                : 'shared.check')} ({latest.error})</p> : null}
            {latest.links.map(link => <a key={link.url} className="block break-all text-[var(--app-link)] underline"
                href={link.url} target="_blank" rel="noreferrer">{link.title} ↗</a>)}
        </div> : null}
    </ConfirmDialog>
}
