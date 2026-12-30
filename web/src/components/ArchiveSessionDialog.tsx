import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { isOnSessionPage } from '@/lib/dictationSend'
import { PRESERVE_SESSION_SIDEBAR_SCROLL } from '@/lib/sessionNavigation'
import { ProjectName } from '@hapi/protocol'
import type { ApiClient, SessionArchiveOptions } from '@/api/client'
import { KnowledgeProject, useDestination, useKnowledge, useKnowledgeFailure } from './KnowledgeDialog'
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
    onConfirm: (retry?: boolean, project?: string, book?: string, revision?: string) => Promise<void>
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
    const reportFailure = useKnowledgeFailure()
    const client = useQueryClient()
    const run = async (retry = false, project?: string, book?: string, revision?: string) => {
        if (client.isMutating({ mutationKey: sessionArchiveMutationKey(sessionId), exact: true })) return
        const target = { sessionId, url: `/sessions/${sessionId}` }
        try {
            if (project) {
                await archiveSession(retry, {
                    project, book, revision,
                    onReceipt: receipt => {
                        if (!receipt || receipt.state === 'failed') {
                            reportFailure(sessionId, project, receipt?.error, true)
                        }
                    }
                })
                void client.invalidateQueries({ queryKey: ['session-knowledge', sessionId] })
                return
            }
            await archiveSession(retry)
            addToast({ ...target, title: t('session.archived.title'), body: sessionName, action: successAction })
        } catch (error) {
            const message = error instanceof Error ? error.message : t('dialog.error.default')
            addToast({
                ...target,
                title: t('dialog.archive.error'),
                body: `${sessionName} — ${message}`,
                action: { label: t('button.retry'), onClick: () => void run(true, project, book, revision) }
            })
        }
    }
    return run
}

export function ArchiveSessionDialog(props: ArchiveSessionDialogProps) {
    const { t } = useTranslation()
    const router = useRouter({ warn: false })
    const status = useKnowledge(props.api, props.sessionId, props.isOpen)
    const [selected, setSelected] = useState<boolean>()
    const [choice, setChoice] = useState<string>()
    const project = choice ?? status.data?.project ?? ''
    const destination = useDestination(status.data, project)
    const hasDestination = status.data?.book || !status.data?.books
    const include = status.data?.available && (selected ?? Boolean(status.data.project && hasDestination))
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
                if (!include) return props.onConfirm(false, undefined)
                void props.onConfirm(false, project.trim(), destination.book, status.data?.revision)
                // Navigate once at confirmation. A late response or retry must never move a different chat.
                if (router && props.sessionId && isOnSessionPage(router.state.location.pathname, props.sessionId, { chatBesideFiles: true })) {
                    void router.navigate({ to: '/sessions', replace: true, ...PRESERVE_SESSION_SIDEBAR_SCROLL })
                }
            }}
            keepOpenAfterConfirm
            isPending={props.isPending}
            destructive
            centerTitle
            isConfirmDisabled={status.isLoading || (include && (!destination.valid || !ProjectName.safeParse(project).success))}
        >
            {status.data?.available ? <div className="mt-4">
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!!include} onChange={e => setSelected(e.target.checked)}/>
                    {t('shared.also')}
                </label>
                {include ? <KnowledgeProject destination={destination} value={project} change={setChoice} status={status.data}/> : null}
            </div> : null}
        </ConfirmDialog>
    )
}
