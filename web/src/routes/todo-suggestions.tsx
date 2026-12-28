import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'
import type { SuggestionAction, TodoOkr, TodoSuggestion } from '@/types/todo-workspace'
import {
    bucket, card, errorClass, hint, link, refKey, refOf, rowKey, SecretaryIcon,
    type BoardAction, type OpenTask, type TaskRow,
} from './todo-board'

type Props = {
    api: ApiClient
    rows: TaskRow[]
    open: OpenTask
    act: BoardAction
    suggestions: TodoSuggestion[]
    okr?: TodoOkr
}

const suggestionKey = (api: ApiClient) => ['todo', 'suggestions', api.getReadStateScope?.()] as const
const actionStyle = 'h-auto min-h-9 whitespace-normal break-words rounded-lg py-2'
const intervals = [1, 6, 12, 24] as const

function AnalysisPanel({ api }: Pick<Props, 'api'>) {
    const { locale, t } = useTranslation()
    const client = useQueryClient()
    const scope = api.getReadStateScope?.()
    const key = ['todo', 'analysis', scope] as const
    const status = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => api.todoDesk.analysis(signal),
        refetchInterval: q => q.state.data?.running ? 2000 : 60_000,
        retry: false,
    })
    const data = status.data
    const settings = useMutation({
        mutationFn: (change?: boolean | typeof intervals[number]) => typeof change === 'number'
            ? api.todoDesk.setAnalysisInterval(change)
            : api.todoDesk.configure(data?.deviceName ?? null, data?.machineId ?? null, change),
        onSuccess: async next => {
            await client.cancelQueries({ queryKey: key })
            client.setQueryData(key, next)
        },
        onError: () => { void status.refetch() },
    })
    // A background run may also have refreshed the source lists and OKR counts.
    const last = useRef(data)
    useEffect(() => {
        const previous = last.current
        last.current = data
        if (!data || !previous) return
        if (data.lastRunAt !== previous.lastRunAt || (previous.running && !data.running)) {
            void client.invalidateQueries({ queryKey: queryKeys.todoOverview(scope ?? null) })
            void client.invalidateQueries({ queryKey: ['todo', 'workspace', 'okr', scope] })
            void client.invalidateQueries({ queryKey: suggestionKey(api) })
        } else if (data.remaining !== previous.remaining) {
            void client.invalidateQueries({ queryKey: suggestionKey(api) })
        }
    }, [api, data, client, scope])
    if (!data) {
        return status.isError
            ? <button className={link} onClick={() => void status.refetch()}>{t('todo.retry')}</button>
            : <p role="status" className={hint}>{t('loading')}</p>
    }
    const time = (ms: number) => new Date(ms).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
    return <section className="space-y-2 rounded-2xl border border-indigo-500/20 bg-indigo-500/[.06] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <SecretaryIcon />
                {t('tips.automatic')}
                <span className="relative inline-flex h-5 w-9 shrink-0 items-center">
                    <input type="checkbox" role="switch" className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                        disabled={!data.machineId || settings.isPending} checked={data.enabled}
                        onChange={event => settings.mutate(event.target.checked)} />
                    <span className="absolute inset-0 rounded-full bg-slate-400 transition-colors peer-checked:bg-indigo-600 peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-disabled:opacity-50" />
                    <span className="absolute left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4" />
                </span>
            </label>
            {data.deviceName && <Button size="sm" variant="outline" className={actionStyle}
                disabled={!data.machineId || settings.isPending || (data.running && data.enabled)}
                onClick={() => settings.mutate(data.running ? false : undefined)}>
                {t(data.running ? (data.enabled ? 'tips.running' : 'tips.cancel') : 'tips.refresh')}
            </Button>}
        </div>
        <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
            {t('tips.schedule')}
            <select className="min-h-9 max-w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-2 py-1 text-base sm:text-sm"
                value={settings.isPending && typeof settings.variables === 'number' ? settings.variables : data.intervalHours ?? 24}
                disabled={settings.isPending}
                onChange={event => {
                    const hours = intervals.find(h => h === Number(event.target.value))
                    if (hours && hours !== data.intervalHours) settings.mutate(hours)
                }}>
                {intervals.map(hours => <option key={hours} value={hours}>{t('tips.interval.' + hours)}</option>)}
            </select>
        </label>
        <p className={`break-words ${hint}`}>
            {!data.deviceName ? t('tips.noDevice') : !data.machineId ? t('tips.noMatch', { device: data.deviceName })
                : t('tips.disclosure', { device: data.enabled ? data.deviceName : data.deviceName + ' · ' + data.machineId })}
        </p>
        <p role="status" className={hint}>
            {[
                data.running ? (data.remaining ? t('tips.processing', { n: data.remaining }) : t('todo.syncing'))
                    : data.lastRunAt && t('tips.last', { time: time(data.lastRunAt) }),
                data.enabled && data.nextRunAt && t('tips.next', { time: time(data.nextRunAt) }),
            ].filter(Boolean).join(' · ')}
        </p>
        {data.error && !data.running && <p role="alert" className={errorClass}>{t('tips.error.' + data.error)}</p>}
        {(settings.isError || status.isError) && <p role="alert" className={errorClass}>{t('todo.actionFailed')}</p>}
    </section>
}

function LegacyCleanup({ api }: Pick<Props, 'api'>) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const key = ['todo', 'legacy', api.getReadStateScope?.()] as const
    const legacy = useQuery({ queryKey: key, queryFn: ({ signal }) => api.todoDesk.legacy(signal), retry: false })
    const cleanup = useMutation({
        mutationFn: () => api.todoDesk.archive(),
        onSuccess: () => Promise.all([
            client.invalidateQueries({ queryKey: key }),
            client.invalidateQueries({ queryKey: queryKeys.sessions }),
        ]),
    })
    if (!legacy.data?.count && !cleanup.data) return null
    return <div className="space-y-2">
        {Boolean(legacy.data?.count) && <details className={card}>
            <summary className="cursor-pointer text-sm">{t('tips.legacy', { n: legacy.data!.count })}</summary>
            <p className={`my-2 ${hint}`}>{t('tips.legacyHelp')}</p>
            <Button variant="outline" className={actionStyle} disabled={cleanup.isPending} onClick={() => cleanup.mutate()}>
                {t('tips.archive')}
            </Button>
        </details>}
        {cleanup.data && <p className={hint} role="status">{t('tips.archived', cleanup.data)}</p>}
        {cleanup.isError && <p className={errorClass} role="alert">{t('todo.actionFailed')}</p>}
    </div>
}

function Recommendation({ item, rows, act, open, okr, busy, update }: Omit<Props, 'api' | 'suggestions'> & {
    item: TodoSuggestion
    busy: boolean
    update: (action: SuggestionAction) => void
}) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const [chosen, setChosen] = useState<string>()
    const [excluded, setExcluded] = useState<string[]>([])
    const { kind, tasks, id } = item
    const active = item.status === 'open'
    const duplicate = kind === 'duplicate'
    const primary = rows.find(r => rowKey(r) === chosen) ?? rows[0]
    const selected = rows.filter(r => !excluded.includes(rowKey(r)))
    const planning = selected.filter(r => bucket(r) === 'unassigned')
    const target = okr?.keyResults.find(k => k.id === item.keyResultId)
    const stale = rows.length !== tasks.length
    const select = active && (kind === 'parallel' || kind === 'group')
    return <article className={`space-y-2 break-words ${card}`}>
        <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-md px-2 py-1 text-xs font-medium ${duplicate
                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : kind === 'dependency' ? 'bg-teal-500/10 text-teal-700 dark:text-teal-300'
                    : 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'}`}>
                {t('tips.' + kind)} · {tasks.length}
            </span>
            {!active && <span className={hint}>{t('tips.' + item.status)}</span>}
            <button className={`ml-auto min-h-8 ${link}`} disabled={busy}
                onClick={() => update({ action: active ? 'ignore' : 'undo' })}>
                {t(active ? 'tips.ignore' : 'tips.undo')}
            </button>
        </div>
        <button className="block w-full text-left" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <span className="block font-semibold">{item.title}</span>
            <span className="mt-1 block text-sm">{item.reason}</span>
            {item.difference && <span className={`mt-1 block ${hint}`}>{item.difference}</span>}
            <span className="mt-2 block text-sm font-medium text-indigo-600 dark:text-indigo-300">{t(expanded ? 'tips.less' : duplicate ? 'tips.compare' : 'tips.view')}</span>
        </button>
        {expanded && <>
            {duplicate && active && <p className={hint}>{t('tips.primary')}</p>}
            {kind === 'parallel' && <p className={hint}>{t('tips.independent')}</p>}
            {target && <p className={hint}>{t('todo.keyResult')} · {target.title}</p>}
            <ol className="divide-y divide-[var(--app-border)]">
                {rows.map((row, index) => {
                    const key = rowKey(row)
                    const { task, list } = row
                    const locked = kind === 'parallel' && bucket(row) !== 'unassigned'
                    return <li key={key} className="flex items-center gap-3 py-2">
                        {kind === 'dependency' && <span className={hint}>{index + 1}</span>}
                        {duplicate && active && <input type="radio" name={id} aria-label={task.title}
                            className="h-5 w-5 shrink-0 accent-indigo-600" checked={primary === row} onChange={() => setChosen(key)} />}
                        {select && <input type="checkbox" className="h-5 w-5 shrink-0 accent-indigo-600"
                            aria-label={task.title} disabled={locked} checked={!locked && !excluded.includes(key)}
                            onChange={e => setExcluded(e.target.checked ? excluded.filter(k => k !== key) : [...excluded, key])} />}
                        <button className="min-w-0 flex-1 py-1 text-left text-sm" onClick={() => open(list.id, task.id)}>
                            <span className="block font-medium">{task.title}</span>
                            <span className={`block ${hint}`}>{[
                                list.displayName, task.dueDateTime && t('todo.due', { date: task.dueDateTime.dateTime.slice(0, 10) }),
                                locked && t('tips.already'), item.primary && refKey(item.primary) === key && t('tips.main'),
                            ].filter(Boolean).join(' · ')}</span>
                            {duplicate && task.body && <span className={`line-clamp-3 whitespace-pre-wrap ${hint}`}>{task.body}</span>}
                        </button>
                    </li>
                })}
            </ol>
            {stale && <p className={hint}>{t('tips.outdated')}</p>}
            {active && !stale && <div className="flex flex-wrap gap-2">
                {duplicate && <Button className={actionStyle} disabled={busy} onClick={() => update({ action: 'collapse', primary: refOf(primary) })}>
                    {t('tips.collapse')}
                </Button>}
                {kind === 'group' && <>
                    {Boolean(okr?.keyResults.length) && <Button className={actionStyle} disabled={!selected.length || busy}
                        onClick={() => act('link', selected, { kr: target?.id, suggestion: id })}>
                        {t('tips.link')}
                    </Button>}
                    <Button variant="outline" className={actionStyle} disabled={!selected.length || busy}
                        onClick={() => act('goal', selected, { suggestion: id })}>{t('tips.draft')}</Button>
                </>}
                {(kind === 'parallel' || kind === 'backlog') && <Button className={actionStyle}
                    disabled={!planning.length || busy} onClick={() => act('plan', planning, { suggestion: id })}>
                    {t('tips.arrange', { n: planning.length })}
                </Button>}
                {kind === 'dependency' && <Button className={actionStyle} disabled={busy || bucket(rows[0]) !== 'unassigned'}
                    onClick={() => act('plan', [rows[0]], { suggestion: id })}>{t('tips.first')}</Button>}
            </div>}
        </>}
    </article>
}

export function Suggestions({ api, rows, open, act, suggestions, okr }: Props) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const [history, setHistory] = useState(false)
    const [limit, setLimit] = useState(20)
    const key = suggestionKey(api)
    const mutation = useMutation({
        mutationFn: ({ id, input }: { id: string; input: SuggestionAction }) => api.todoDesk.update(id, input),
        onSuccess: async next => {
            await client.cancelQueries({ queryKey: key })
            client.setQueryData(key, next)
        },
        onError: () => { void client.invalidateQueries({ queryKey: key }) },
    })
    const byKey = new Map(rows.map(row => [rowKey(row), row]))
    const visible = suggestions.filter(item => history ? item.status !== 'open' : item.status === 'open')
    return <div className="space-y-3">
        <AnalysisPanel api={api} />
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t(history ? 'tips.history' : 'tips.title')} · {visible.length}</h2>
            <button className={`min-h-9 ${link}`} onClick={() => { setHistory(!history); setLimit(20) }}>
                {t(history ? 'tips.title' : 'tips.history')}
            </button>
        </div>
        {mutation.isError && <p role="alert" className={errorClass}>{t('todo.actionFailed')}</p>}
        {!visible.length && <p className={`py-3 text-center ${hint}`}>{t(history ? 'tips.noHistory' : 'tips.empty')}</p>}
        {visible.slice(0, limit).map(item => <Recommendation key={item.id} open={open} act={act} item={item} okr={okr}
            rows={item.tasks.flatMap(r => byKey.get(refKey(r)) ?? [])} busy={mutation.isPending}
            update={input => mutation.mutate({ id: item.id, input })} />)}
        {limit < visible.length && <button className={`w-full py-3 ${link}`} onClick={() => setLimit(limit + 20)}>{t('todo.loadMore')}</button>}
        <LegacyCleanup api={api} />
    </div>
}
