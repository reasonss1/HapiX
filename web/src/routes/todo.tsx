import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeftIcon, CloseIcon } from '@/components/icons'
import { BatchSummary, Board, bucket, card, goalFor, field, link, refKey, refOf, rowKey, type BoardAction, type TaskRow } from './todo-board'
import { Goals, ChooseGoal } from './todo-goals'
import { Dispatch, BulkReview } from './todo-dispatch'
import { Suggestions } from './todo-suggestions'
import { Button } from '@/components/ui/button'
import { useMachines } from '@/hooks/queries/useMachines'
import { useSessions } from '@/hooks/queries/useSessions'
import { useMachineLabels } from '@/hooks/useMachineLabels'
import { useAppContext } from '@/lib/app-context'
import { queryKeys } from '@/lib/query-keys'
import { getSessionTitle } from '@/lib/sessionTitle'
import { useTranslation } from '@/lib/use-translation'
import type { TodoList, TodoTask } from '@/types/todo'
import TodoDetail from './todo-detail'
import { TodoWorkspaceActions } from './todo-workspace'
import { TodoGroupEditor, TodoListNavigation, useTodoOverview } from './todo-overview'
import { filters, type Tab, type TodoFilter, type TodoSearch } from './todo-search'

type Operation = { mode: Parameters<BoardAction>[0]; initial: string[]; resume?: boolean; kr?: string; suggestion?: string; rows: TaskRow[] }
const emptyLists: TodoList[] = []
const taskKey = (listId: string, taskId: string) => JSON.stringify([listId, taskId])

export default function TodoPage({ search }: { search: TodoSearch }) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const queryClient = useQueryClient()
    const [navOpen, setNavOpen] = useState(false)
    const [operation, setOperation] = useState<Operation | null>(null)
    const [query, setQuery] = useState('')
    const [byDate, setByDate] = useState(false)
    const [showTools, setShowTools] = useState(false)
    const tab = search.tab ?? 'tasks'
    const filter = search.filter ?? 'open'
    const status = useQuery({ queryKey: queryKeys.todoStatus, queryFn: ({ signal }) => api.getTodoStatus(signal), retry: false })
    const canRead = status.data?.available !== false
    const scope = api.getReadStateScope?.()
    const listPreferenceKey = scope ? `hapi:todo:lastList:${scope}` : null
    let preferredList: string | undefined
    try { if (listPreferenceKey) preferredList = localStorage.getItem(listPreferenceKey) ?? undefined } catch { /* Storage can be disabled. */ }
    const { overview, groups, sync } = useTodoOverview(api, scope ?? null, canRead)
    const snapshot = canRead ? overview.data?.snapshot : null
    const lists = snapshot?.lists ?? emptyLists
    const listView = search.origin ?? (search.view === 'all' ? undefined : search.list ?? (lists.some((list) => list.id === preferredList) ? preferredList : undefined))
    const listId = search.list ?? listView
    useEffect(() => {
        if (!listPreferenceKey || search.task) return
        try {
            if (search.view === 'all') localStorage.removeItem(listPreferenceKey)
            else if (search.list && lists.some((list) => list.id === search.list)) localStorage.setItem(listPreferenceKey, search.list)
        } catch { /* Storage can be disabled. */ }
    }, [listPreferenceKey, lists, search.list, search.view, search.task])
    const taskId = search.task
    const enabled = status.data?.available === true
    const okr = useQuery({
        queryKey: ['todo', 'workspace', 'okr', scope], queryFn: ({ signal }) => api.getTodoOkr(signal),
        enabled: enabled && !!api.getTodoOkr, retry: false,
    })
    const suggestions = useQuery({
        queryKey: ['todo', 'suggestions', scope], queryFn: ({ signal }) => api.todoDesk.suggestions(signal),
        enabled: enabled && !!api.todoDesk, refetchInterval: 30_000, retry: false,
    })
    const batches = useQuery({
        queryKey: ['todo', 'batches', scope], queryFn: ({ signal }) => api.todoDesk.batches(signal),
        enabled: enabled && !!api.todoDesk, refetchInterval: (q) => q.state.data?.batches.some((b) =>
            b.items.some((i) => i.status === 'queued' || i.status === 'starting')) ? 3000 : 15_000, retry: false,
    })
    const { sessions } = useSessions(api, { enabled })
    const { machines } = useMachines(api, enabled)
    const machineLabels = useMachineLabels(machines)
    const assignments = useQuery({
        queryKey: queryKeys.todoAssignments, queryFn: ({ signal }) => api.getTodoAssignments(signal),
        enabled, refetchInterval: 10_000, retry: false,
    })
    const detail = useQuery({
        queryKey: queryKeys.todoTask(listId ?? '', taskId ?? ''),
        queryFn: ({ signal }) => api.getTodoTask(listId!, taskId!, signal),
        enabled: Boolean(canRead && listId && taskId),
        staleTime: 15_000,
        retry: false,
    })
    const byTask = useMemo(() => new Map(assignments.data?.assignments
        .map((item) => [taskKey(item.listId, item.taskId), item])), [assignments.data])
    const sessionLabels = new Map(sessions.map((session) => {
        const machineId = session.metadata?.machineId
        const machine = machineId ? machineLabels[machineId] : undefined
        return [session.id, [getSessionTitle(session), machine, session.metadata?.path].filter(Boolean).join(' · ')]
    }))
    const devices = machines.filter((machine) => machine.active).map((machine) => ({
        id: machine.id,
        label: machineLabels[machine.id] ?? machine.id,
    }))
    const withAssignment = (taskListId: string, task: Omit<TodoTask, 'assignment'> & Partial<Pick<TodoTask, 'assignment'>>): TodoTask => ({
        ...task,
        assignment: byTask.get(taskKey(taskListId, task.id)) ?? task.assignment ?? null,
    })
    const reservations = new Map((batches.data?.batches ?? []).flatMap((batch) =>
        batch.items.filter((i) => i.status !== 'dispatched' && i.status !== 'cancelled')
            .map((i) => [refKey(i), { ...i, batchId: batch.id }] as const)))
    const rows: TaskRow[] = lists.flatMap((list) => (snapshot?.tasks[list.id] ?? []).map((raw) => ({
        list, task: withAssignment(list.id, raw), reservation: reservations.get(taskKey(list.id, raw.id)),
    })))
    const advice = suggestions.data?.suggestions ?? []
    const openAdvice = advice.filter((s) => s.status === 'open')
    const hidden = new Set(advice.flatMap((s) => s.status === 'collapsed' && s.primary
        ? s.tasks.filter((x) => refKey(x) !== refKey(s.primary!)).map(refKey) : []))
    const term = query.toLowerCase().trim()
    const accessible = rows.filter((r) => bucket(r) !== 'unassigned' || !hidden.has(rowKey(r)))
    const filtered = (term ? rows : accessible).filter((r) => {
        if (term && ![r.list.displayName, r.task.title, r.task.body].some((v) => v?.toLowerCase().includes(term))) return false
        return filter === 'open' || bucket(r) === filter
    })
    if (byDate) filtered.sort((a, b) => (a.task.dueDateTime?.dateTime ?? 'z').localeCompare(b.task.dueDateTime?.dateTime ?? 'z'))
    const visibleTasks = filtered.filter((r) => !listView || r.list.id === listView)
    const attention = filtered.filter((r) => bucket(r) === 'issues' || bucket(r) === 'ready')
    const selectedRow = rows.find((row) => row.list.id === listId && row.task.id === taskId)
    const selected = detail.data && listId
        ? { ...detail.data, task: withAssignment(listId, detail.data.task) }
        : selectedRow ? { task: selectedRow.task } : null
    const assignedSessionIds = new Set(assignments.data?.assignments.flatMap((item) => [item.sessionId, ...(item.participantSessionIds ?? [])]))
    const sessionWatermark = sessions.filter((session) => assignedSessionIds.has(session.id))
        .map((session) => [session.id, session.active, session.thinking, session.agentStateVersion, session.todosUpdatedAt, session.contentRevision].join(':')).join('|')
    const selectedAssignment = taskId && listId ? byTask.get(taskKey(listId, taskId)) : undefined
    const selectedUpdatedAt = selectedAssignment?.updatedAt
    const selectedPhase = selectedAssignment?.phase
    useEffect(() => {
        if (!enabled || !sessionWatermark) return
        const timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: queryKeys.todoAssignments }), 800)
        return () => clearTimeout(timer)
    }, [enabled, queryClient, sessionWatermark])
    useEffect(() => {
        if (!listId || !taskId || selectedUpdatedAt === undefined) return
        void queryClient.invalidateQueries({ queryKey: queryKeys.todoTask(listId, taskId) })
    }, [listId, queryClient, selectedPhase, selectedUpdatedAt, taskId])

    async function refresh() {
        if (!listId || !taskId) return
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.todoAssignments }),
            queryClient.invalidateQueries({ queryKey: queryKeys.todoTask(listId, taskId) }),
            queryClient.invalidateQueries({ queryKey: queryKeys.todoOverview(scope ?? null) }),
            queryClient.invalidateQueries({ queryKey: ['todo', 'workspace', 'okr'] }),
        ])
    }
    const batchAction = useMutation({
        mutationFn: async (type: 'cancel' | 'retry') => {
            if (selectedRow?.reservation) await api.todoDesk.change(selectedRow.reservation.batchId, type, refOf(selectedRow))
        },
        onSuccess: async () => { await batches.refetch(); await refresh() },
    })
    const act: BoardAction = (mode, items, options = {}) => {
        const pool = mode === 'review' || options.resume ? items : mode === 'plan' ? accessible.filter((r) => bucket(r) === 'unassigned')
            : mode === 'link' ? rows : rows.filter((r) => r.task.status !== 'completed')
        const allowed = new Set(pool.map(rowKey))
        const initial = mode === 'review' || items.length > 50 ? [] : items.map(rowKey).filter((id) => allowed.has(id))
        if (items.length > 50 && mode !== 'review') {
            setOperation({ mode, rows: items.filter((r) => allowed.has(rowKey(r))), initial, ...options })
            return
        }
        if (mode === 'plan' && !items.length && tab === 'tasks') {
            setOperation({ mode, rows: pool.filter((r) => visibleTasks.includes(r)), initial, ...options })
        } else setOperation({ mode, rows: pool, initial, ...options })
    }
    function done() {
        const id = operation?.suggestion
        setOperation(null)
        if (id) void api.todoDesk.update(id, { action: 'accept' }).catch(() => {}).finally(() => void suggestions.refetch())
        void queryClient.invalidateQueries({ queryKey: ['todo'] })
    }
    const changeSearch = (next: TodoSearch) => navigate({ to: '/todos', search: next })
    const view: TodoSearch = { ...(listView === undefined ? { view: 'all' } : { list: listView }), ...(search.tab && { tab: search.tab }) }
    const showList = (nextListId?: string) => {
        setNavOpen(false)
        void changeSearch(nextListId ? { list: nextListId, filter } : { view: 'all', filter })
    }
    const openTask = (taskListId: string, id: string, action?: 'assign' | 'complete') => {
        void changeSearch({
            ...view, list: taskListId, task: id, filter, ...(listView && listView !== taskListId ? { origin: listView } : {}),
            ...(action === 'assign' && { assign: true }),
            ...(action === 'complete' && { complete: true }),
        })
    }
    const switchTab = (value: Tab) => void changeSearch({ ...view, tab: value === 'tasks' ? undefined : value, filter })
    const error = status.error ?? (canRead ? sync.error ?? overview.error : null)
    const selectedList = lists.find((list) => list.id === listView)
    const viewName = selectedList?.displayName ?? t('todo.allTasks')

    const back = () => void changeSearch({ ...view, filter })
    const showMenu = enabled && tab === 'tasks'
    const pending = selectedRow?.reservation
    const modal = operation && { api, rows: operation.rows, initial: operation.initial, done, close: () => setOperation(null) }

    return (
        <div className="flex h-full min-h-0 flex-col bg-[var(--app-bg)] pt-[env(safe-area-inset-top)]">
            <header className="shrink-0 border-b border-[var(--app-border)] px-3 sm:px-5">
                <div className="flex min-h-14 items-center gap-2">
                    {search.task && <button onClick={back} aria-label={t('todo.backToTasks')} className="flex h-9 w-9 items-center justify-center lg:hidden">
                        <ArrowLeftIcon />
                    </button>}
                    <Link to="/sessions" aria-label={t('common.back')} className={`${search.task ? 'hidden lg:flex' : 'flex'} h-9 w-9 items-center justify-center`}>
                        <ArrowLeftIcon />
                    </Link>
                    <h1 className="text-lg font-semibold">{t('todo.title')}</h1>
                    <div className={`relative ml-auto ${search.task ? 'hidden lg:flex' : 'flex'} items-center gap-3`}>
                        {showMenu && <button className={link} onClick={() => setShowTools(!showTools)} aria-expanded={showTools}>
                            <svg className="h-5 w-5" aria-label={t('desk.search')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
                            </svg>
                        </button>}
                        {enabled && <details className="relative">
                            <summary className="flex h-9 w-9 cursor-pointer list-none items-center justify-center tracking-widest" aria-label={t('desk.settings')}>•••</summary>
                            <div className="absolute right-0 z-20 flex w-max flex-col items-start gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-3 shadow-lg">
                                <TodoWorkspaceActions api={api} rolesOnly />
                                {groups.isSuccess && <TodoGroupEditor api={api} scope={scope ?? null} groups={groups.data.groups} lists={lists} />}
                                <Button variant="outline" size="sm" disabled={sync.isPending} onClick={() => sync.retry()}>{t('desk.sync')}</Button>
                            </div>
                        </details>}
                    </div>
                </div>
                {enabled && <div className={`${search.task ? 'hidden lg:flex' : 'flex'} gap-4 overflow-x-auto px-1 sm:gap-7 lg:px-3`}>
                    {(['tasks', 'goals', 'secretary'] as const).map((value) => <button key={value} aria-pressed={tab === value}
                        onClick={() => switchTab(value)}
                        className="flex min-h-11 shrink-0 items-center gap-1.5 border-b-[3px] border-transparent text-sm font-medium text-[var(--app-hint)] aria-pressed:border-indigo-500 aria-pressed:text-indigo-600 dark:aria-pressed:text-indigo-300">
                        {t('desk.' + value)}
                        {value === 'secretary' && openAdvice.length > 0 && <span className="rounded-md bg-indigo-500/10 px-1.5 text-xs">{openAdvice.length}</span>}
                    </button>)}
                </div>}
            </header>
            <div className="relative flex min-h-0 flex-1">
                {tab === 'tasks' && <nav id="todo-lists" aria-label={t('todo.list')}
                    className={`app-scroll-y w-52 shrink-0 border-r border-[var(--app-border)] bg-[var(--app-bg)] px-2 py-4 lg:static lg:block xl:w-56 ${navOpen ? 'absolute inset-y-0 left-0 z-10 shadow-lg lg:shadow-none' : 'hidden'}`}>
                    <div className="flex justify-end lg:hidden">
                        <button className="flex h-9 w-9 items-center justify-center" aria-label={t('button.close')} onClick={() => setNavOpen(false)}><CloseIcon /></button>
                    </div>
                    <TodoListNavigation lists={lists} groups={groups.data?.groups ?? []} listId={listView} onSelect={showList} />
                </nav>}
                <main className={`app-scroll-y min-w-0 flex-1 bg-[var(--app-subtle-bg)] ${search.task ? 'hidden lg:block' : ''}`}>
                    <div className="mx-auto max-w-3xl space-y-4 px-3 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-3 sm:px-6 sm:pt-5">
                        {error && <div className="flex items-center gap-3 p-3 text-sm" role="alert">
                            <span>{t(snapshot ? 'todo.syncFailedUsingSnapshot' : 'todo.loadFailed')}</span>
                            <Button size="sm" variant="outline" disabled={sync.isPending} onClick={() => status.error ? void status.refetch() : sync.retry()}>{t('todo.retry')}</Button>
                        </div>}
                        {status.data?.available === false && <p className="p-5 text-sm text-[var(--app-hint)]">{t('todo.unavailable')}</p>}
                        {!snapshot && (status.isLoading || overview.isLoading || sync.isPending) && <p role="status">{t('loading')}</p>}
                        {batches.data?.batches[0] && !term && filter === 'open' &&
                            <BatchSummary batch={batches.data.batches[0]} rows={rows} open={openTask} />}
                        {tab === 'tasks' && <>
                            <div className="flex flex-wrap items-center gap-2">
                                <button className="max-w-[48%] truncate text-sm font-medium lg:hidden" aria-expanded={navOpen} aria-controls="todo-lists"
                                    onClick={() => setNavOpen(!navOpen)}>{viewName} ▾</button>
                                <span className="hidden max-w-[45%] truncate font-medium lg:block">{viewName}</span>
                                {sync.isPending && snapshot && <span className="text-xs text-[var(--app-hint)]" role="status">{t('todo.syncing')}</span>}
                                <button className={`ml-auto min-h-8 ${link}`} disabled={!visibleTasks.some((r) => bucket(r) === 'unassigned')}
                                    onClick={() => act('plan', [])}>{t('desk.parallel')}</button>
                            </div>
                            {(showTools || filter !== 'open' || query || byDate) && <div className="space-y-2">
                                <input type="search" className={field} placeholder={t('desk.search')} aria-label={t('desk.search')}
                                    value={query} onChange={(e) => setQuery(e.target.value)} />
                                <div className="flex flex-wrap items-center gap-2">
                                    <select className={`max-w-48 flex-1 ${field}`} aria-label={t('todo.filter')} value={filter}
                                        onChange={(e) => void changeSearch({ ...view, filter: e.target.value as TodoFilter })}>
                                        {filters.map((value) => <option key={value} value={value}>{t('todo.filter.' + value)}</option>)}
                                    </select>
                                    <button aria-pressed={byDate} className={link} onClick={() => setByDate(!byDate)}>
                                        {t('desk.dueSort')}{byDate ? ' ↑' : ''}
                                    </button>
                                </div>
                            </div>}
                            {snapshot && !lists.length && <p className="p-4 text-sm">{t('todo.noLists')}</p>}
                            {lists.length > 0 && !visibleTasks.length && !attention.length && <p className="p-4 text-sm">{t('todo.empty')}</p>}
                            <Board rows={visibleTasks} attention={attention} showList={!listView} open={openTask} act={act}
                                suggestion={filter === 'open' && !term ? openAdvice[0] : undefined}
                                seeSuggestions={() => switchTab('secretary')} showCompleted={filter === 'completed' || !!term} />
                        </>}
                        {tab === 'goals' && (okr.data
                            ? <Goals api={api} rows={rows} okr={okr.data} act={act} open={openTask} />
                            : okr.isError ? <Button onClick={() => void okr.refetch()}>{t('todo.retry')}</Button> : <p>{t('loading')}</p>)}
                        {tab === 'secretary' && enabled && <Suggestions api={api} open={openTask} rows={rows} suggestions={advice} act={act} okr={okr.data} />}
                        {(suggestions.isError || batches.isError) && <button className={link} onClick={() => { void suggestions.refetch(); void batches.refetch() }}>
                            {t('todo.loadFailed')} {t('todo.retry')}
                        </button>}
                    </div>
                </main>
                {search.task && <aside className="app-scroll-y relative min-w-0 flex-1 bg-[var(--app-bg)] lg:w-96 lg:flex-none lg:border-l lg:border-[var(--app-border)] xl:w-[28rem]">
                    <button aria-label={t('todo.backToTasks')} className="absolute right-2 top-3 hidden h-9 w-9 items-center justify-center lg:flex"
                        onClick={back}><CloseIcon /></button>
                    {pending ? <section className={`m-4 space-y-3 ${card}`}>
                        <h2 className="break-words font-semibold">{selectedRow?.task.title}</h2>
                        <p className="break-all text-sm">{machineLabels[pending.machineId]} · {pending.path}</p>
                        <p>{t(pending.status === 'failed' ? 'todo.phase.failed' : 'todo.phase.queued')}</p>
                        {pending.error && <p className="break-words text-sm">{t('desk.previewFailed')} ({pending.error})</p>}
                        {pending.status === 'failed' && <Button disabled={batchAction.isPending} onClick={() => batchAction.mutate('retry')}>{t('todo.retry')}</Button>}
                        {pending.status !== 'starting' && <Button variant="outline" disabled={batchAction.isPending} onClick={() => batchAction.mutate('cancel')}>{t('desk.cancelQueue')}</Button>}
                        {batchAction.isError && <p role="alert">{t('todo.actionFailed')}</p>}
                    </section> : selected && listId && canRead ? <TodoDetail
                        key={JSON.stringify([listId, taskId, search.assign, search.complete])} api={api} listId={listId} data={selected}
                        goal={selectedRow && goalFor(selectedRow, okr.data)} devices={devices} search={search} refresh={refresh} preview={!detail.data}
                        assignee={selected.task.assignment ? sessionLabels.get(selected.task.assignment.sessionId) : undefined} /> : null}
                    {detail.isError && canRead ? <div role="alert" className="space-y-2 px-5 pb-4 text-sm">
                        <p>{t('todo.loadFailed')}</p>
                        <Button size="sm" variant="outline" onClick={() => void detail.refetch()}>{t('todo.retry')}</Button>
                    </div> : !detail.data && !pending && <p role="status" className="p-5 text-sm">{t(canRead ? 'loading' : 'todo.unavailable')}</p>}
                </aside>}
            </div>
            {modal && operation && (operation.mode === 'review' ? <BulkReview {...modal} />
                : operation.mode === 'plan' ? <Dispatch {...modal} devices={devices} okr={okr.data} />
                    : okr.data && <ChooseGoal {...modal} mode={operation.mode} kr={operation.kr} resume={operation.resume} okr={okr.data} />)}
        </div>
    )
}
