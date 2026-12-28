import { useQueryClient } from '@tanstack/react-query'
import { sessionArchiveMutationKey } from '@/hooks/mutations/useSessionActions'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useTranslation } from '@/lib/use-translation'
import { useAddToast, type Toast } from '@/lib/toast-context'

type ArchiveSessionDialogProps = {
    isOpen: boolean
    onClose: () => void
    sessionName: string
    onConfirm: () => Promise<void>
    isPending: boolean
}

export function useBackgroundArchive(
    sessionId: string,
    sessionName: string,
    archiveSession: (retry?: boolean) => Promise<void>,
    successAction?: Toast['action']
) {
    const { t } = useTranslation()
    const addToast = useAddToast()
    const client = useQueryClient()
    const run = async (retry = false) => {
        if (client.isMutating({ mutationKey: sessionArchiveMutationKey(sessionId), exact: true })) return
        const target = { sessionId, url: `/sessions/${sessionId}` }
        try {
            await archiveSession(retry)
            addToast({ ...target, title: t('session.archived.title'), body: sessionName, action: successAction })
        } catch (error) {
            const message = error instanceof Error ? error.message : t('dialog.error.default')
            addToast({
                ...target,
                title: t('dialog.archive.error'),
                body: `${sessionName} — ${message}`,
                action: { label: t('button.retry'), onClick: () => void run(true) }
            })
        }
    }
    return run
}

export function ArchiveSessionDialog(props: ArchiveSessionDialogProps) {
    const { t } = useTranslation()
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
                await props.onConfirm()
            }}
            keepOpenAfterConfirm
            isPending={props.isPending}
            destructive
            centerTitle
        />
    )
}
