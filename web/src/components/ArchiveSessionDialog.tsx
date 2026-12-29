import { useState } from 'react'
import { ProjectName } from '@hapi/protocol'
import type { ApiClient, SessionArchiveOptions } from '@/api/client'
import { KnowledgeProject, useKnowledge } from './KnowledgeDialog'
import { useQueryClient } from '@tanstack/react-query'
import { sessionArchiveMutationKey } from '@/hooks/mutations/useSessionActions'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useTranslation } from '@/lib/use-translation'
import { useAddToast, type Toast } from '@/lib/toast-context'

type ArchiveSessionDialogProps = {
    isOpen: boolean
    onClose: () => void
    sessionName: string
    api?: ApiClient | null
    sessionId?: string
    onConfirm: (retry?: boolean, project?: string) => Promise<void>
    isPending: boolean
}

export function useBackgroundArchive(
    sessionId: string,
    sessionName: string,
    archiveSession: (retry?: boolean, options?: SessionArchiveOptions) => Promise<void>,
    successAction?: Toast['action']
) {
    const { t } = useTranslation()
    const addToast = useAddToast()
    const client = useQueryClient()
    const run = async (retry = false, project?: string) => {
        if (client.isMutating({ mutationKey: sessionArchiveMutationKey(sessionId), exact: true })) return
        const target = { sessionId, url: `/sessions/${sessionId}` }
        try {
            let title = 'session.archived.title'
            await archiveSession(retry, project ? {
                project,
                onReceipt: receipt => {
                    title = !receipt || receipt.state === 'failed' ? 'shared.partial'
                        : receipt.state === 'done' ? 'shared.recorded' : 'shared.queued'
                }
            } : undefined)
            if (project) void client.invalidateQueries({ queryKey: ['session-knowledge', sessionId] })
            addToast({ ...target, title: t(title), body: sessionName, action: successAction })
        } catch (error) {
            const message = error instanceof Error ? error.message : t('dialog.error.default')
            addToast({
                ...target,
                title: t('dialog.archive.error'),
                body: `${sessionName} — ${message}`,
                action: { label: t('button.retry'), onClick: () => void run(true, project) }
            })
        }
    }
    return run
}

export function ArchiveSessionDialog(props: ArchiveSessionDialogProps) {
    const { t } = useTranslation()
    const status = useKnowledge(props.api, props.sessionId, props.isOpen)
    const [selected, setSelected] = useState<boolean>()
    const [choice, setChoice] = useState<string>()
    const project = choice ?? status.data?.project ?? ''
    const include = status.data?.available && (selected ?? Boolean(project))
    return (
        <ConfirmDialog
            isOpen={props.isOpen}
            onClose={props.onClose}
            title={t('dialog.archive.title')}
            description={t('dialog.archive.description', { name: props.sessionName })}
            confirmLabel={t('dialog.archive.confirm')}
            confirmingLabel={t('dialog.archive.confirming')}
            onConfirm={async () => {
                props.onClose()
                await props.onConfirm(false, include ? project.trim() : undefined)
            }}
            keepOpenAfterConfirm
            isPending={props.isPending}
            destructive
            centerTitle
            isConfirmDisabled={status.isLoading || (include && !ProjectName.safeParse(project).success)}
        >
            {status.data?.available ? <div className="mt-4">
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!include} onChange={e => setSelected(e.target.checked)}/>
                    {t('shared.also')}
                </label>
                {include ? <KnowledgeProject value={project} change={setChoice} status={status.data}/> : null}
            </div> : null}
        </ConfirmDialog>
    )
}
