import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ApiError, type ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { TodoPlanDialog } from '@/components/TodoPlanDialog'
import { randomId } from '@/lib/randomId'
import { useTranslation } from '@/lib/use-translation'
import type { TodoAssignDelivery, TodoDelivery, TodoDetailResponse } from '@/types/todo'
import type { TodoRoleSelection } from '@/types/todo-workspace'
import { TodoOkrLink, TodoRolePicker, TodoRoleProgress } from './todo-workspace'
import type { TodoSearch } from './todo-search'
import { card, field, hint, link, SecretaryIcon } from './todo-board'

export type TodoDevice = { id: string; label: string }

type TodoAction =
    | { type: 'assign'; delivery: TodoAssignDelivery }
    | { type: 'continue'; delivery: TodoDelivery }
    | { type: 'result'; messageId: string }
    | { type: 'retry' }

type TodoConfirmation = 'complete' | 'release' | 'stop' | { approve: string }

function readPreference(key: string | null): string {
    if (!key) return ''
    try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

export default function TodoDetail(props: {
    api: ApiClient
    listId: string
    data: TodoDetailResponse
    devices: TodoDevice[]
    preview?: boolean
    search: TodoSearch
    assignee?: string
    goal?: string
    refresh: () => Promise<void>
}) {
    const { t, locale } = useTranslation()
    const { api, listId, data, search, devices, preview, refresh } = props
    const scope = api.getReadStateScope?.()
    const preferenceKey = scope ? `hapi:todo:lastDevice:${scope}` : null
    const { task, results } = data
    const assignment = task.assignment
    const [assigning, setAssigning] = useState(Boolean(search.assign))
    const [planningOpen, setPlanningOpen] = useState<boolean | null>(null)
    const [continuing, setContinuing] = useState(false)
    const [showRoles, setShowRoles] = useState(false)
    const [showGoals, setShowGoals] = useState(false)
    const [confirmation, setConfirmation] = useState<TodoConfirmation | null>(search.complete ? 'complete' : null)
    const [machineId, setMachineId] = useState<string | null>(null)
    const [path, setPath] = useState('')
    const [notes, setNotes] = useState('')
    const [roles, setRoles] = useState<TodoRoleSelection>({ collaborators: [] })
    const attempt = useRef<{ fingerprint: string; id: string } | null>(null)
    const inFlight = useRef(false)
    const completed = task.status === 'completed'
    const canAssign = !assignment || assignment.phase === 'released'
    const ready = !completed && assignment?.phase === 'ready'
    const stopping = !completed && !canAssign && !ready && assignment?.phase !== 'completed'
    const coordinator = data.participants?.find(({ sessionId }) => sessionId === assignment?.attentionSessionId)
    const planningNotes = [
        props.goal && t('todo.okr') + ' · ' + props.goal,
        task.body,
        ...task.checklist.map((step) => (step.isChecked ? '[x] ' : '[ ] ') + step.displayName),
    ].filter(Boolean).join('\n\n')
    const canContinue = !completed && (assignment?.phase === 'assigned' || assignment?.phase === 'ready')
    const canRelease = assignment && assignment.phase !== 'released' && assignment.phase !== 'completed'
        && (completed || assignment.phase === 'failed' || assignment.phase === 'offline')
    const preferredDevice = readPreference(preferenceKey)
    const device = machineId === null
        ? devices.find((item) => item.id === preferredDevice) ?? devices[0]
        : devices.find((item) => item.id === machineId)
    const assignTarget = device ? { machineId: device.id, path: path.trim() || undefined } : null
    const queryClient = useQueryClient()
    const planKey = ['todoPlanning', scope, listId, task.id] as const
    const planning = useQuery({
        queryKey: planKey,
        queryFn: ({ signal }) => api.getTodoPlanning(listId, task.id, signal),
        enabled: !preview && !completed && canAssign && assigning,
    })
    const confirmedPlan = planning.data?.confirmed
    const showPlan = assigning && (planningOpen ?? !confirmedPlan)

    const action = useMutation({
        mutationFn: async (operation: TodoAction) => {
            if (operation.type === 'result') return await api.selectTodoResult(listId, task.id, operation.messageId)
            if (operation.type === 'retry') return await api.retryTodoAssignment(listId, task.id)
            return operation.type === 'continue'
                ? await api.continueTodoTask(listId, task.id, operation.delivery)
                : await api.assignTodoTask(listId, task.id, operation.delivery)
        },
        onSuccess: (_, operation) => {
            if (operation.type === 'assign') {
                try { if (preferenceKey) localStorage.setItem(preferenceKey, operation.delivery.machineId) } catch { /* Storage can be disabled. */ }
            }
            if (operation.type === 'assign' || operation.type === 'continue') {
                setAssigning(false)
                setPlanningOpen(null)
                setContinuing(false)
                setNotes('')
                attempt.current = null
            }
            return refresh()
        },
        onSettled: () => { inFlight.current = false },
    })
    const confirm = useMutation({
        mutationFn: async (operation: TodoConfirmation) => {
            if (typeof operation === 'object') {
                const { items } = await api.todoDesk.complete([{ listId, taskId: task.id, assignmentId: operation.approve }])
                if (!items[0]?.ok) throw new Error(items[0]?.error)
            } else if (operation === 'release') await api.releaseTodoAssignment(listId, task.id)
            else await api.completeTodoTask(listId, task.id)
        },
        onSuccess: refresh,
    })

    function run(operation: TodoAction) {
        if (inFlight.current) return
        inFlight.current = true
        action.mutate(operation)
    }

    function send(type: 'assign' | 'continue') {
        if (preview) return
        const text = notes.trim()
        if ((type === 'assign' && (!assignTarget || !confirmedPlan)) || (type === 'continue' && !text)) return
        const target = type === 'assign' ? assignTarget : assignment?.sessionId
        const roleSelection = type === 'assign' ? {
            primaryRoleId: roles.primaryRoleId,
            collaborators: roles.collaborators.map((entry) => ({ ...entry, path: entry.path?.trim() || undefined })),
        } : undefined
        const fingerprint = JSON.stringify([type, target, text, type === 'assign' ? confirmedPlan?.id : null, roleSelection])
        if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, id: randomId() }
        const delivery = { requestId: attempt.current.id, notes: text || undefined }
        if (type === 'assign' && assignTarget && confirmedPlan) {
            run({ type, delivery: { ...delivery, ...assignTarget, ...roleSelection, planId: confirmedPlan.id } })
        }
        if (type === 'continue') run({ type, delivery })
    }

    const busy = action.isPending || confirm.isPending
    const releasing = confirmation === 'release'
    const approving = confirmation !== null && typeof confirmation === 'object'
    const confirmLabel = t(releasing ? 'todo.release' : approving ? 'desk.approve'
        : confirmation === 'stop' ? 'desk.stopAndComplete' : 'todo.confirm')
    const confirmDescription = releasing ? 'todo.releaseDescription'
        : confirmation === 'stop' ? 'todo.confirmAssignedDescription' : 'todo.confirmDescription'
    const confirmable = releasing ? canRelease : approving ? ready && confirmation.approve === assignment?.id
        : confirmation === 'stop' ? stopping : confirmation === 'complete' && canAssign && !completed
    const summary = 'cursor-pointer py-2 text-sm text-[var(--app-link)]'
    const text = 'whitespace-pre-wrap break-words text-sm leading-relaxed'
    const buttonClass = 'h-auto min-h-10 whitespace-normal rounded-xl px-3'
    const assignmentPlan = data.confirmedPlan
    const notesField = (
        <label className="block space-y-1 text-sm">
            <span>{t('todo.notes')}</span>
            <textarea className={field} value={notes} maxLength={4000} rows={3} onChange={(event) => setNotes(event.target.value)} />
        </label>
    )

    const source = <>
        {task.body && <p className={text}>{task.body}</p>}
        {task.checklist.length > 0 && <ul className="space-y-1 text-sm" aria-label={t('todo.checklist')}>
            {task.checklist.map((item) => (
                <li key={item.id} className="flex items-start gap-2">
                    <input type="checkbox" checked={item.isChecked} disabled aria-label={item.displayName} />
                    <span className="min-w-0 break-words">{item.displayName}</span>
                </li>
            ))}
        </ul>}
    </>
    const waiting = !completed && assignment?.phase === 'waiting'
    const review = (ready || (completed && assignment?.result)) && assignment
    const accept = assignmentPlan?.acceptance
    return (
        <article className="space-y-4 break-words p-4 sm:p-5">
            <div className="space-y-1 lg:pr-7">
                <p className="text-xs font-semibold text-[var(--app-link)]">
                    {t(completed ? 'todo.phase.completed' : assignment ? `todo.phase.${assignment.phase}` : 'desk.unassigned')}
                </p>
                <h2 className="text-xl font-semibold">{task.title}</h2>
                {task.dueDateTime && <p className={hint}>{t('todo.due', { date: task.dueDateTime.dateTime.slice(0, 10) })}</p>}
                {props.goal && <p className={hint}>{props.goal}</p>}
            </div>
            {canAssign && source}
            {assignment && waiting && (
                <section className="space-y-3 rounded-2xl border border-amber-400/20 bg-amber-500/10 p-4">
                    <h3 className="text-sm font-medium">{coordinator && coordinator.role.name + ' · '}{t('desk.awaitInput')}</h3>
                    {assignment.pendingReason && <p className={text}>{assignment.pendingReason}</p>}
                    <Button asChild className={buttonClass}>
                        <Link to="/sessions/$sessionId" params={{ sessionId: assignment.attentionSessionId ?? assignment.sessionId }}>
                            {t('desk.approval')}
                        </Link>
                    </Button>
                </section>
            )}
            {review && (
                <section className={`${card} space-y-3`}>
                    {accept && (
                        <div className="space-y-1 border-b border-[var(--app-border)] pb-3">
                            <h3 className="text-sm font-semibold">{t('todo.plan.field.acceptance')}</h3>
                            <p className={text}>{accept}</p>
                        </div>
                    )}
                    <h3 className="text-sm font-semibold">{t('desk.evidence')}</h3>
                    <p className={text}>{review.result || t('desk.noEvidence')}</p>
                    <Link to="/sessions/$sessionId" params={{ sessionId: review.sessionId }}
                        search={review.resultMessageId ? { messageId: review.resultMessageId } : {}}
                        className={link}>{t(review.resultMessageId ? 'desk.reviewOrigin' : 'todo.openSession')}</Link>
                </section>
            )}
            {assignment && !canAssign && !review && !waiting && (
                <section className={`${card} space-y-2`}>
                    {!completed && (assignment.phase === 'failed' || assignment.phase === 'offline' || assignment.phase === 'indeterminate') && (
                        <p className="text-sm">{t(`desk.${assignment.phase}Help`)}</p>
                    )}
                    {assignment.progress?.current && <h3 className="text-sm font-semibold">{assignment.progress.current}</h3>}
                    {assignment.progress && assignment.progress.total > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <progress className="h-2 w-24 accent-indigo-500" max={assignment.progress.total} value={assignment.progress.completed} />
                            <span>{t('todo.progress', { completed: assignment.progress.completed, total: assignment.progress.total })}</span>
                        </div>
                    )}
                    <p className={hint}>{coordinator?.role.name || props.assignee}</p>
                    <p className={hint}>{t('todo.updated', { time: new Date(assignment.updatedAt).toLocaleString(locale) })}</p>
                    <Link to="/sessions/$sessionId" params={{ sessionId: assignment.attentionSessionId ?? assignment.sessionId }}
                        className={link}>{t('todo.openSession')}</Link>
                </section>
            )}
            {!preview && !completed && canAssign && showPlan && planning.data && (
                <TodoPlanDialog api={api} listId={listId} taskId={task.id} title={task.title} notes={planningNotes}
                    initial={planning.data} onSaved={(state) => queryClient.setQueryData(planKey, state)}
                    onClose={() => setPlanningOpen(false)} />
            )}
            {!preview && !completed && canAssign && assigning && planning.isLoading &&
                <p role="status" className={hint}>{t('loading')}</p>}
            {!preview && !completed && canAssign && assigning && planning.isError && !planning.data && (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
                    <span>{t('todo.plan.loadFailed')}</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => void planning.refetch()}>{t('todo.retry')}</Button>
                </div>
            )}
            {!preview && !completed && canAssign && (!assigning || (planning.data && !confirmedPlan && !showPlan)) && (
                <Button type="button" className={`${buttonClass} w-full gap-2`} onClick={() => { setAssigning(true); setPlanningOpen(true) }}>
                    <SecretaryIcon />{t('todo.plan.title')}
                </Button>
            )}
            {!preview && !completed && canAssign && assigning && confirmedPlan && !showPlan && (
                <form className={`${card} space-y-3`} onSubmit={(event) => { event.preventDefault(); send('assign') }}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-sm font-semibold">{t('todo.plan.field.acceptance')}</h3>
                        <button type="button" className={link} disabled={busy} onClick={() => setPlanningOpen(true)}>
                            {t('todo.plan.review')}
                        </button>
                    </div>
                    <p className={text}>{confirmedPlan.plan.acceptance}</p>
                    <label className="block space-y-1 text-sm">
                        <span>{t('todo.device')}</span>
                        <select className={field} value={device?.id ?? ''} onChange={(event) => { setMachineId(event.target.value); setPath('') }}>
                            <option value="" disabled>{t(devices.length ? 'todo.selectDevice' : 'todo.noDevices')}</option>
                            {devices.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </select>
                    </label>
                    <details onToggle={(e) => { if (e.currentTarget.open) setShowRoles(true) }}>
                        <summary className={summary}>{t('desk.advancedDispatch')}</summary>
                        <div className="space-y-3">
                            {device && <label className="block space-y-1 text-sm">
                                <span>{t('todo.directory')}</span>
                                <input className={field} value={path} placeholder={t('todo.defaultDirectory')} onChange={(event) => setPath(event.target.value)} />
                            </label>}
                            {showRoles && <TodoRolePicker api={api} devices={devices} value={roles} onChange={setRoles} />}
                            {notesField}
                        </div>
                    </details>
                    {path && <p className={hint}>{path}</p>}
                    <p className={hint}>{t('todo.newDeviceSession')}</p>
                    <Button type="submit" className={`${buttonClass} w-full`} disabled={busy || !assignTarget}>
                        {t(busy ? 'todo.assigning' : 'todo.start')}
                    </Button>
                </form>
            )}
            {!preview && canContinue && continuing && (
                <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); send('continue') }}>
                    {notesField}
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" onClick={() => setContinuing(false)} disabled={busy}>{t('button.cancel')}</Button>
                        <Button type="submit" disabled={busy || !notes.trim()}>{t('todo.sendInstructions')}</Button>
                    </div>
                </form>
            )}
            {!preview && assignment && (
                <div className="flex flex-wrap gap-2 empty:hidden">
                    {canContinue && !continuing && (
                        <Button className={`${buttonClass} flex-1`} variant="outline" onClick={() => { setNotes(''); setContinuing(true) }} disabled={busy}>
                            {t(ready ? 'desk.revise' : 'todo.continue')}
                        </Button>
                    )}
                    {ready && !continuing && (
                        <Button className={`${buttonClass} flex-1`} disabled={busy} onClick={() => setConfirmation({ approve: assignment.id })}>
                            {t('desk.approve')}
                        </Button>
                    )}
                    {!completed && assignment.phase === 'failed' && !data.participants?.length &&
                        <Button onClick={() => run({ type: 'retry' })} disabled={busy}>{t('todo.retryDelivery')}</Button>}
                    {canRelease && <Button variant="outline" onClick={() => setConfirmation('release')} disabled={busy}>{t('todo.release')}</Button>}
                </div>
            )}
            {action.isError && (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
                    <span>{t(action.error instanceof ApiError && action.error.code === 'todo_workspace_unavailable'
                        ? 'todo.workspaceUnavailable'
                        : action.error instanceof ApiError && action.error.code === 'todo_batch_conflict' ? 'desk.retryFolder'
                            : action.error instanceof ApiError && action.error.code === 'todo_batch_busy' ? 'desk.retryBusy'
                                : 'todo.actionFailed')}</span>
                    {action.variables && <Button size="sm" variant="outline" onClick={() => run(action.variables!)}>{t('todo.retry')}</Button>}
                </div>
            )}
            {!preview && (
                <div className="divide-y divide-[var(--app-border)] text-sm">
                    {data.participants && data.participants.length > 0 && (
                        <details open={assignment?.phase === 'failed'}>
                            <summary className={summary}>{t('todo.roleProgress')} · {data.participants.length}</summary>
                            <TodoRoleProgress api={api} listId={listId} taskId={task.id} participants={data.participants} refresh={refresh} />
                        </details>
                    )}
                    {!canAssign && (task.body || task.checklist.length > 0) && (
                        <details><summary className={summary}>{t('desk.taskDetails')}</summary>{source}</details>
                    )}
                    {assignmentPlan && <details>
                        <summary className={summary}>{t('todo.plan.title')}</summary>
                        {(['scope', 'steps', 'acceptance'] as const).filter((k) => !review || k !== 'acceptance').map((k) => (
                            <div key={k} className="pb-2">
                                <h4 className={hint}>{t(`todo.plan.field.${k}`)}</h4>
                                <p className={text}>{assignmentPlan[k]}</p>
                            </div>
                        ))}
                    </details>}
                    {assignment && !!results?.length && !completed && !canAssign && (
                        <details>
                            <summary className={summary}>{t('todo.replies')} · {results.length}</summary>
                            <ul className="divide-y divide-[var(--app-border)]">
                                {results.map((result) => (
                                    <li key={result.id} className="space-y-1 py-2 text-sm">
                                        <Link to="/sessions/$sessionId" params={{ sessionId: assignment.sessionId }} search={{ messageId: result.id }}
                                            className={`line-clamp-4 whitespace-pre-wrap ${link}`}>{result.text}</Link>
                                        {ready && result.selectable && assignment.resultMessageId !== result.id && (
                                            <Button size="sm" variant="outline" disabled={busy}
                                                onClick={() => run({ type: 'result', messageId: result.id })}>{t('todo.useResult')}</Button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                    <details onToggle={(e) => { if (e.currentTarget.open) setShowGoals(true) }}>
                        <summary className={summary}>{t('todo.okr')}</summary>
                        {showGoals && <TodoOkrLink api={api} listId={listId} taskId={task.id} />}
                    </details>
                    {!completed && (stopping || canAssign) && <details>
                        <summary className={summary}>{t('desk.moreActions')}</summary>
                        <Button variant="outline" disabled={busy} onClick={() => setConfirmation(stopping ? 'stop' : 'complete')}>
                            {t(stopping ? 'desk.stopAndComplete' : 'todo.confirm')}
                        </Button>
                    </details>}
                </div>
            )}
            <ConfirmDialog isOpen={!preview && Boolean(confirmable)}
                onClose={() => setConfirmation(null)} title={confirmLabel}
                description={t(confirmDescription, { title: task.title })}
                confirmLabel={confirmLabel} confirmingLabel={t('todo.confirming')} destructive={confirmation === 'stop'}
                isPending={confirm.isPending} onConfirm={async () => {
                    try {
                        if (confirmation) await confirm.mutateAsync(confirmation)
                    } catch (error) {
                        if (error instanceof ApiError && error.code === 'todo_stop_unconfirmed') throw new Error(t('todo.stopUnconfirmed'))
                        if (error instanceof Error && ['task_conflict', 'todo_not_ready'].includes(error.message)) {
                            throw new Error(t('desk.approvalChanged'))
                        }
                        throw new Error(t(releasing ? 'todo.releaseFailed' : 'todo.completeFailed'))
                    }
                }} />
        </article>
    )
}
