import { useState, type ReactNode } from 'react'
import { ArrowRightIcon, CheckIcon, MessageIcon, TaskListIcon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'
import type { TodoList, TodoTask } from '@/types/todo'
import type { BatchItem, TaskRef, TodoBatch, TodoOkr, TodoSuggestion } from '@/types/todo-workspace'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

export type TaskRow = { task: TodoTask; list: TodoList; reservation?: BatchItem & { batchId: string } }
export const refOf = ({ task, list }: TaskRow): TaskRef => ({ listId: list.id, taskId: task.id })
export const refKey = (ref: TaskRef) => JSON.stringify([ref.listId, ref.taskId])
export const rowKey = (row: TaskRow) => refKey(refOf(row))
export const field = 'block min-w-0 w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-base sm:text-sm'
export const link = 'text-sm text-[var(--app-link)] hover:underline disabled:opacity-50'
export const hint = 'text-xs leading-relaxed text-[var(--app-hint)]'
export const card = 'rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] p-4'
export const errorClass = 'text-sm text-red-600 dark:text-red-400'
export type OpenTask = (listId: string, taskId: string, action?: 'assign' | 'complete') => void
export type BoardAction = (mode: 'plan' | 'goal' | 'link' | 'review', rows: TaskRow[], options?: { kr?: string; suggestion?: string; resume?: boolean }) => void

export function goalFor(row: TaskRow, okr?: TodoOkr) {
    const id = okr?.links.find((l) => refKey(l) === rowKey(row))?.keyResultId
    const kr = okr?.keyResults.find((k) => k.id === id)
    const objective = okr?.objectives.find((o) => o.id === kr?.objectiveId)
    return [objective?.title, kr?.title].filter(Boolean).join(' → ')
}

export function bucket({ task, reservation }: TaskRow) {
    if (task.status === 'completed') return 'completed'
    if (reservation) return reservation.status === 'failed' ? 'issues' : 'running'
    switch (task.assignment?.phase) {
        case 'ready': return 'ready'
        case 'waiting': case 'failed': case 'offline': case 'indeterminate': return 'issues'
        case 'assigned': case 'running': case 'queued': return 'running'
        default: return 'unassigned'
    }
}

export function SecretaryIcon() {
    return <svg className="h-5 w-5 shrink-0" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
        <rect x="3" y="6" width="18" height="14" rx="5" /><path d="M12 6V3M9 11v2m6-2v2m-5 3h4M1 12h2m18 0h2"/>
    </svg>
}

export function DeskDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
    return <Dialog open onOpenChange={(open) => { if (!open) close() }}>
        <DialogContent className="flex max-h-[calc(100dvh-24px)] max-w-xl flex-col gap-3 overflow-hidden">
            <DialogTitle className="pr-8">{title}</DialogTitle>
            {children}
        </DialogContent>
    </Dialog>
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
    return <span className="block h-1.5 overflow-hidden rounded-full bg-indigo-500/15" role="progressbar"
        aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
        <span className="block h-full rounded-full bg-indigo-500" style={{ width: value + '%' }} />
    </span>
}

export function BatchSummary({ batch, rows, open }: { batch: TodoBatch; rows: TaskRow[]; open: OpenTask }) {
    const { t } = useTranslation()
    const byId = new Map(rows.map((row) => [rowKey(row), row]))
    const items = batch.items.map((item) => {
        const row = byId.get(refKey(item))
        const assigned = row?.task.assignment
        const phase = assigned?.batchId === batch.id ? assigned.phase : undefined
        const label = item.status === 'cancelled' ? item.error ? 'todo.phase.failed' : 'desk.batchStopped'
            : item.status === 'failed' ? 'todo.phase.failed'
            : item.status === 'dispatched' ? phase ? 'todo.phase.' + phase : 'desk.batchAccepted' : 'todo.phase.queued'
        return { item, label, row, phase }
    })
    const done = items.filter(({ phase }) => phase === 'completed').length
    const attention = items.filter(({ label, phase }) => label === 'todo.phase.failed'
        || phase === 'waiting' || phase === 'ready' || phase === 'offline' || phase === 'indeterminate').length
    const active = items.some(({ item, phase }) => item.status !== 'cancelled' && (item.status !== 'dispatched'
        || (phase ? phase !== 'completed' && phase !== 'released' : Date.now() - batch.createdAt < 30_000)))
    if (!active) return null
    return <details className={`${card} text-sm`}>
        <summary className="cursor-pointer font-medium">{t('desk.batchSummary', { n: items.length, done, attention })}</summary>
        {items.map(({ item, label, row }) => <button key={refKey(item)}
            className="mt-2 flex min-h-10 w-full items-center justify-between gap-2 text-left"
            onClick={() => open(item.listId, item.taskId)}>
            <span className="break-words">{row?.task.title ?? t('desk.view')}</span>
            <span className={`shrink-0 ${hint}`}>{t(label)}</span>
        </button>)}
    </details>
}

function TaskLine({ row, open, showList }: { row: TaskRow; open: OpenTask; showList: boolean }) {
    const { t } = useTranslation()
    const { task, list, reservation } = row
    const kind = bucket(row)
    const phase = reservation?.status === 'failed' ? 'failed' : reservation ? 'queued' : task.assignment?.phase
    const progress = task.assignment?.progress
    const done = kind === 'completed'
    const label = kind === 'ready' ? 'review' : phase === 'waiting' ? 'answer' : kind === 'issues' ? 'resolve' : 'view'
    const shade = kind === 'ready' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        : kind === 'issues' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
            : 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
    const info = phase && !done ? [t(`todo.phase.${phase}`), kind === 'ready' ? task.assignment?.result : task.assignment?.pendingReason ?? progress?.current].filter(Boolean) : []
    function select(action?: 'assign' | 'complete') { open(list.id, task.id, action) }
    return <li className="flex min-h-16 items-center gap-3 px-3 py-2 hover:bg-[var(--app-subtle-bg)] sm:px-4">
        {kind === 'unassigned' || done ? <input type="checkbox" checked={done} disabled={done}
            className="h-5 w-5 shrink-0 cursor-pointer appearance-none rounded-full border border-[var(--app-hint)] checked:bg-[var(--app-link)] checked:after:block checked:after:text-center checked:after:text-xs checked:after:text-white checked:after:content-['✓']"
            onChange={() => select('complete')} aria-label={t('todo.markComplete', { title: task.title })} />
            : <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${shade}`}>
                {kind === 'ready' ? <CheckIcon /> : kind === 'issues' ? <MessageIcon /> : <TaskListIcon />}
            </span>}
        <button className="min-w-0 flex-1 break-words py-1 text-left" onClick={() => select()}>
            <span className={`block text-sm font-medium ${done ? 'text-[var(--app-hint)] line-through' : ''}`}>{task.title}</span>
            <span className={`mt-0.5 line-clamp-2 ${hint}`}>{[
                ...info, showList ? list.displayName : '', task.dueDateTime ? t('todo.due', { date: task.dueDateTime.dateTime.slice(0, 10) }) : '',
            ].filter(Boolean).join(' · ')}</span>
            {kind === 'running' && progress?.total ? <span className="mt-1 flex items-center gap-2">
                <span className="w-20 max-w-[50%]"><ProgressBar value={Math.round(100 * progress.completed / progress.total)} label={task.title} /></span>
                <span className={hint}>{progress.completed}/{progress.total}</span></span> : null}
        </button>
        {!done && <button className={`rounded-lg px-2.5 py-2 text-xs font-medium ${shade}`}
            aria-label={kind === 'unassigned' ? t('todo.assignTask', { title: task.title }) : undefined}
            onClick={() => select(kind === 'unassigned' ? 'assign' : undefined)}>
            {t(kind === 'unassigned' ? 'desk.arrange' : `desk.${label}`)}
        </button>}
    </li>
}

export function RowGroup({ rows, title, action, open, showList = true, collapsed = false }: {
    rows: TaskRow[]; title: string; action?: ReactNode; open: OpenTask; showList?: boolean; collapsed?: boolean
}) {
    const { t } = useTranslation()
    const [limit, setLimit] = useState(50)
    const [expanded, setExpanded] = useState(!collapsed)
    if (!rows.length) return null
    return <section>
        <div className="mb-2 flex min-h-8 items-center justify-between gap-2">
            <button className="text-left font-semibold" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {title} <span className="ml-1 rounded-md bg-[var(--app-secondary-bg)] px-1.5 py-0.5 text-xs">{rows.length}</span>
                {!expanded && <span className="ml-2 text-xs">▸</span>}
            </button>
            {action}
        </div>
        {expanded && <ul className="divide-y divide-[var(--app-border)] overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]">
            {rows.slice(0, limit).map((row) => <TaskLine key={rowKey(row)} row={row} open={open} showList={showList} />)}
            {limit < rows.length && <li><button className={`w-full py-3 ${link}`} onClick={() => setLimit(limit + 50)}>{t('todo.loadMore')}</button></li>}
        </ul>}
    </section>
}

export function Board({ rows, attention, open, showList, act, suggestion, seeSuggestions, showCompleted }: {
    rows: TaskRow[]; attention: TaskRow[]; open: OpenTask; showList: boolean; act: BoardAction
    suggestion?: TodoSuggestion; seeSuggestions: () => void; showCompleted: boolean
}) {
    const { t } = useTranslation()
    const reviews = attention.filter((r) => bucket(r) === 'ready')
    return <>
        <RowGroup rows={attention} title={t('desk.attention')} open={open} action={reviews.length > 0 &&
            <button className={link} onClick={() => act('review', reviews)}>{t('desk.reviewBatch')}</button>} />
        {suggestion && <button onClick={seeSuggestions} className="flex w-full items-center gap-3 rounded-2xl border border-indigo-500/20 bg-indigo-500/[.07] px-3 py-4 text-left">
            <span className="rounded-xl bg-indigo-600 p-2 text-white"><SecretaryIcon /></span>
            <span className="min-w-0 flex-1"><span className="line-clamp-2 break-words text-sm font-semibold">{t('desk.secretary')} · {suggestion.title}</span>
            <span className={`line-clamp-2 break-words ${hint}`}>{suggestion.reason}</span></span><ArrowRightIcon />
        </button>}
        {(['running', 'unassigned', 'completed'] as const).map((key) =>
            <RowGroup key={key === 'completed' && showCompleted ? 'showCompleted' : key} title={t(key === 'unassigned' ? 'desk.unassigned' : 'todo.filter.' + key)}
                rows={rows.filter((r) => bucket(r) === key)} open={open} showList={showList}
                collapsed={key === 'completed' && !showCompleted} />)}
    </>
}

export function TaskPicker({ rows, selected, onChange, showResult = false }: {
    rows: TaskRow[]; selected: string[]; onChange: (ids: string[]) => void; showResult?: boolean
}) {
    const { t } = useTranslation()
    const [query, setQuery] = useState('')
    const [limit, setLimit] = useState(100)
    const visible = rows.filter(({ task, list }) => (task.title + ' ' + list.displayName).toLowerCase().includes(query.trim().toLowerCase()))
    return <div className="space-y-2">
        <input type="search" className={field} placeholder={t('desk.search')} aria-label={t('desk.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="flex items-center justify-between">
            <span className={hint}>{t('desk.selected', { n: selected.length })}</span>
            <Button size="sm" variant="outline" onClick={() => onChange(selected.length ? [] : visible.slice(0, 50).map(rowKey))}>
                {t(selected.length ? 'desk.clear' : 'desk.pickAll')}
            </Button>
        </div>
        {visible.slice(0, limit).map((r) => {
            const id = rowKey(r)
            return <label key={id} className="flex cursor-pointer items-center gap-3 border-t border-[var(--app-border)] py-2">
                <input type="checkbox" className="h-4 w-4 shrink-0" checked={selected.includes(id)}
                    disabled={!selected.includes(id) && selected.length >= 50}
                    onChange={(e) => onChange(e.target.checked ? [...selected, id] : selected.filter((i) => i !== id))} />
                <span className="min-w-0 break-words text-sm">{r.task.title}
                    <span className={`block ${hint}`}>{[r.list.displayName, r.task.dueDateTime?.dateTime.slice(0, 10)].filter(Boolean).join(' · ')}</span>
                    {showResult && <span className="mt-1 block whitespace-pre-wrap">{r.task.assignment?.result || t('desk.noReport')}</span>}
                </span>
            </label>
        })}
        {visible.length > limit && <button className={link} onClick={() => setLimit(limit + 100)}>{t('todo.loadMore')}</button>}
    </div>
}
