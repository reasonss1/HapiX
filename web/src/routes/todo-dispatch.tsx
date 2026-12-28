import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { isTodoPlanComplete, TODO_PLAN_CONTEXT_LIMIT, TODO_PLAN_FIELD_LIMIT, type TodoPlan, type TodoPlanningState } from '@hapi/protocol/todoPlanning'
import { ApiError, type ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { randomId } from '@/lib/randomId'
import { useTranslation } from '@/lib/use-translation'
import type { BatchItem, BatchPreview, BatchRequest, ReviewOutcome, TaskTarget, TodoBatch, TodoOkr } from '@/types/todo-workspace'
import type { TodoDevice } from './todo-detail'
import {
    card, DeskDialog, errorClass, field, goalFor, hint, link, refKey, refOf, rowKey, SecretaryIcon, TaskPicker, type TaskRow,
} from './todo-board'

type Props = { api: ApiClient; rows: TaskRow[]; initial: string[]; close: () => void; done: () => void }

export function BulkReview({ api, rows, close, done }: Props) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const [selected, setSelected] = useState<string[]>([])
    const [outcome, setOutcome] = useState<ReviewOutcome[]>([])
    const [confirm, setConfirm] = useState(false)
    const chosen = rows.filter((r) => selected.includes(rowKey(r)))
    const submit = useMutation({
        mutationFn: () => api.todoDesk.complete(chosen.map((row) => ({ ...refOf(row), assignmentId: row.task.assignment!.id }))),
        onSuccess: ({ items }) => {
            setOutcome((prev) => [...prev.filter((p) => !items.some((i) => refKey(i) === refKey(p))), ...items])
            setSelected(items.filter((i) => !i.ok).map(refKey))
            setConfirm(false)
            void client.invalidateQueries({ queryKey: ['todo'] })
        },
    })
    const ok = outcome.filter((i) => i.ok).map(refKey)
    const failed = outcome.filter((i) => !i.ok)
    return <DeskDialog title={t('desk.reviewBatch')} close={() => { if (!submit.isPending) close() }}>
        <div className="app-scroll-y min-h-0 space-y-2">
            {outcome.length > 0 && <p role="status" className="text-sm">{t('desk.reviewed', { ok: ok.length, n: failed.length })}</p>}
            {failed.map((item) => <p className={errorClass} key={refKey(item)}>
                {rows.find((r) => rowKey(r) === refKey(item))?.task.title} · {t('todo.completeFailed')}
            </p>)}
            {confirm ? <div className="space-y-2 text-sm">
                <p>{t('desk.writeBack', { n: chosen.length })}</p>
                {chosen.map((r) => <p key={rowKey(r)} className="break-words">• {r.task.title}</p>)}
            </div> : <TaskPicker rows={rows.filter((r) => !ok.includes(rowKey(r)))} selected={selected} onChange={setSelected} showResult />}
        </div>
        {submit.isError && <p role="alert" className={errorClass}>{t('todo.completeFailed')}</p>}
        {ok.length === rows.length ? <Button onClick={done}>{t('button.close')}</Button>
            : <div className="flex flex-wrap justify-end gap-2">
                {confirm && <Button variant="outline" disabled={submit.isPending} onClick={() => setConfirm(false)}>{t('common.back')}</Button>}
                <Button disabled={!chosen.length || submit.isPending} onClick={() => confirm ? submit.mutate() : setConfirm(true)}>
                    {t(confirm ? 'desk.approve' : 'desk.approveN', { n: chosen.length })}
                </Button>
            </div>}
    </DeskDialog>
}

export function Dispatch({ api, rows, initial, devices, okr, close, done }: Props & { devices: TodoDevice[]; okr?: TodoOkr }) {
    const { t } = useTranslation()
    const [selected, setSelected] = useState(initial)
    const [plan, setPlan] = useState(initial.length > 0)
    const chosen = rows.filter((r) => selected.includes(rowKey(r)))
    if (plan && chosen.length) return <Planning api={api} rows={chosen} okr={okr} devices={devices} close={close} done={done} back={() => setPlan(false)} />
    return <DeskDialog title={t('desk.parallel')} close={close}>
        <div className="app-scroll-y min-h-0"><TaskPicker rows={rows} selected={selected} onChange={setSelected} /></div>
        <Button disabled={!chosen.length} onClick={() => setPlan(true)}>{t('desk.next')}</Button>
    </DeskDialog>
}

type Target = Pick<TaskTarget, 'machineId' | 'path'>
function Device({ devices, target, change, disabled }: { disabled: boolean; devices: TodoDevice[]; target: Target; change: (value: Target) => void }) {
    const { t } = useTranslation()
    return <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <select disabled={disabled} className={field} aria-label={t('todo.device')} value={devices.some((d) => d.id === target.machineId) ? target.machineId : ''}
            onChange={(e) => change({ machineId: e.target.value })}>
            <option disabled value="">{t(devices.length ? 'todo.selectDevice' : 'todo.noDevices')}</option>
            {devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
        <input disabled={disabled} className={field} maxLength={4096} placeholder={t('todo.defaultDirectory')} aria-label={t('todo.directory')}
            value={target.path || ''} onChange={(e) => change({ ...target, path: e.target.value })} />
    </div>
}

function Planning({ api, rows, devices, okr, back, close, done }: Omit<Props, 'initial'> & {
    devices: TodoDevice[]; okr?: TodoOkr; back: () => void
}) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const scope = api.getReadStateScope()
    const preference = scope ? 'hapi:todo:lastDevice:' + scope : null
    const [target, setTarget] = useState<Target>(() => {
        let preferred: string | null = null
        try { preferred = preference && localStorage.getItem(preference) } catch { /* optional */ }
        return { machineId: devices.find((d) => d.id === preferred)?.id ?? devices[0]?.id ?? '' }
    })
    const [overrides, setOverrides] = useState<Record<string, Target>>({})
    const [edited, setEdited] = useState<Record<string, TodoPlan>>({})
    const [failed, setFailed] = useState<string[]>([])
    const [failedDrafts, setFailedDrafts] = useState<string[]>([])
    const [concurrency, setConcurrency] = useState(3)
    const [text, setText] = useState('')
    const [preview, setPreview] = useState<BatchPreview[]>()
    const [policy, setPolicy] = useState<'parallel' | 'queue'>()
    const [rejected, setRejected] = useState<BatchItem[]>([])
    const attempt = useRef<BatchRequest | null>(null)
    const active = useRef(true)
    useEffect(() => { active.current = true; return () => { active.current = false } }, [])
    const planKey = (r: TaskRow) => ['todoPlanning', scope, r.list.id, r.task.id] as const
    const plans = useQueries({ queries: rows.map((r) => ({
        queryKey: planKey(r),
        queryFn: ({ signal }: { signal: AbortSignal }) => api.getTodoPlanning(r.list.id, r.task.id, signal),
        retry: false, refetchOnWindowFocus: false, staleTime: 5000,
        refetchInterval: (q: { state: { data?: TodoPlanningState } }) => q.state.data?.pending ? 1500 : false as const,
    })) })
    const planAt = (i: number) => edited[rowKey(rows[i])] ?? plans[i].data?.plan
    const awaiting = plans.some((q) => q.data?.pending || q.isLoading)
    const deviceName = plans[0]?.data?.deviceName
    const destinations = rows.map((r) => {
        const value = overrides[rowKey(r)] ?? target
        return { ...refOf(r), machineId: value.machineId, path: value.path?.trim() || undefined }
    })
    const canPreview = rows.every((_, i) => {
        const plan = planAt(i)
        return plan && isTodoPlanComplete(plan) && devices.some((d) => d.id === destinations[i].machineId)
    })
    const failedPlans = rows.filter((r, i) => plans[i].data?.failed || failedDrafts.includes(rowKey(r))).map(rowKey)
    async function dispatch(request: BatchRequest) {
        const { batch } = await api.todoDesk.dispatch(request)
        client.setQueryData<{ batches: TodoBatch[] }>(['todo', 'batches', scope], (current) =>
            ({ batches: [batch, ...(current?.batches ?? []).filter((item) => item.id !== batch.id)] }))
        void client.invalidateQueries({ queryKey: ['todo'] })
        return batch.items.filter((i) => i.status === 'failed' || i.status === 'cancelled')
    }
    const action = useMutation({
        mutationFn: async (mode: 'generate' | 'retry' | 'save' | 'preview' | 'send') => {
            if (mode === 'preview') {
                const result = await api.todoDesk.preview(destinations)
                setPreview(result.items)
                setPolicy(undefined)
                return
            }
            if (mode === 'send' && attempt.current) {
                return dispatch(attempt.current)
            }
            const missing: string[] = []
            const items: BatchRequest['items'] = []
            setFailed([])
            for (let i = 0; i < rows.length; i++) {
                const r = rows[i]
                const { listId, taskId } = refOf(r)
                const plan = planAt(i)
                const state = plans[i].data
                const key = rowKey(r)
                if (mode === 'retry' && !failedPlans.includes(key)) continue
                if (!state || !plan || state.pending) { missing.push(key); continue }
                try {
                    if (mode === 'generate' || mode === 'retry') {
                        const context = [goalFor(r, okr), r.task.title, r.task.body].filter(Boolean).join('\n\n').slice(0, TODO_PLAN_CONTEXT_LIMIT)
                        const next = await api.chatTodoPlan(listId, taskId, { revision: state.revision, requestId: randomId(),
                            context, deviceName: deviceName!, intent: 'draft', priority: rows.length > 1 ? 'batch' : undefined, text, plan })
                        client.setQueryData(planKey(r), next)
                    } else if (mode === 'save') {
                        if (!edited[key]) continue
                        client.setQueryData(planKey(r), await api.saveTodoPlan(listId, taskId, state.revision, plan))
                    } else {
                        const confirmed = await api.confirmTodoPlan(listId, taskId, state.revision, plan)
                        client.setQueryData(planKey(r), { ...state, ...confirmed, confirmed })
                        const check = preview?.find((item) => refKey(item) === key)
                        if (!check?.fingerprint) throw new Error('Preview required')
                        items.push({ ...destinations[i], path: check.path, fingerprint: check.fingerprint, planId: confirmed.id })
                    }
                    setEdited((old) => { const next = { ...old }; delete next[key]; return next })
                } catch { missing.push(key) }
            }
            if (mode === 'generate' || mode === 'retry') setFailedDrafts(missing)
            setFailed(missing)
            if (missing.length) { setPreview(undefined); return }
            if (mode === 'send') {
                attempt.current = { items, concurrency, conflictPolicy: policy, requestId: randomId() }
                return dispatch(attempt.current)
            }
            return undefined
        },
        onError: (e) => {
            if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) { attempt.current = null; setPreview(undefined) }
        },
        onSuccess: (errors, mode) => {
            if (mode === 'generate' || mode === 'retry') setText('')
            if (mode === 'send' && attempt.current && active.current) {
                try { if (preference) localStorage.setItem(preference, target.machineId) } catch { /* optional */ }
                if (errors?.length) setRejected(errors)
                else done()
            }
        },
    })
    if (rejected.length) return <DeskDialog title={t('desk.parallel')} close={close}>
        <div className="app-scroll-y min-h-0 space-y-2 text-sm">
            <p role="alert" className={errorClass}>{t('desk.batchErrors', { n: rejected.length })}</p>
            {rejected.map((item) => <p className="break-words" key={refKey(item)}>
                {rows.find((r) => rowKey(r) === refKey(item))?.task.title} · {item.error}
            </p>)}
        </div>
        <Button onClick={close}>{t('button.close')}</Button>
    </DeskDialog>
    const conflict = preview?.some((item) => item.conflict)
    const busy = awaiting || action.isPending
    return <DeskDialog title={t('desk.parallel')} close={() => { if (!action.isPending) close() }}>
        <div className="app-scroll-y min-h-0 space-y-3 text-sm">
            <p className={hint}>{t('desk.separate', { n: rows.length })}</p>
            {preview ? <>
                {preview.map((check, index) => <div key={refKey(check)} className={card}>
                    <b className="break-words">{rows[index].task.title}</b>
                    <p className="break-all">{devices.find((d) => d.id === destinations[index].machineId)?.label} · {check.path}</p>
                    <p className={`whitespace-pre-wrap break-words ${hint}`}>{planAt(index)?.acceptance}</p>
                    {check.conflict && <p className="text-amber-700 dark:text-amber-300">{t('desk.conflicting')}</p>}
                    {check.error && <p className={errorClass}>{t('desk.previewFailed')} ({check.error})</p>}
                </div>)}
                {conflict && <fieldset disabled={busy || !!attempt.current} className="space-y-2">
                    <legend className="font-medium">{t('desk.conflict')}</legend>
                    {(['queue', 'parallel'] as const).map((value) => <label className="flex items-center gap-2" key={value}>
                        <input type="radio" name="policy" checked={policy === value} onChange={() => setPolicy(value)} />{t('desk.policy.' + value)}
                    </label>)}
                </fieldset>}
            </> : <>
                <h3 className="font-medium">{t('desk.defaultTarget')}</h3>
                <Device disabled={action.isPending} target={target} change={setTarget} devices={devices} />
                <label className="flex items-center justify-between gap-2">{t('desk.limit')}
                    <select disabled={action.isPending} className="rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2" value={concurrency}
                        onChange={(e) => setConcurrency(Number(e.target.value))}>
                        {Array.from({ length: 10 }, (_, i) => <option key={i}>{i + 1}</option>)}
                    </select>
                </label>
                {deviceName ? <div className="space-y-2 rounded-xl bg-indigo-500/[.07] p-3">
                    <p className={hint}>{t('desk.sendContext', { device: deviceName })}</p>
                    <textarea className={field} rows={2} value={text} onChange={(e) => setText(e.target.value)}
                        disabled={busy} maxLength={2000} placeholder={t('desk.request')} />
                    <Button variant="secondary" className="w-full" disabled={busy} onClick={() => action.mutate('generate')}>
                        <SecretaryIcon /> {t(awaiting ? 'desk.planning' : 'desk.draftEach')}
                    </Button>
                    {failedPlans.length > 0 && <Button variant="outline" className="w-full" disabled={busy} onClick={() => action.mutate('retry')}>
                        {t('desk.retryPlans', { n: failedPlans.length })}
                    </Button>}
                </div> : !awaiting && <p className={hint}>{t('todo.plan.deviceUnconfigured')}</p>}
                {rows.map((row, index) => {
                    const k = rowKey(row)
                    const plan = planAt(index)
                    const query = plans[index]
                    const state = query.data
                    return <details className={card} key={k} open={rows.length === 1 || undefined}>
                        <summary className="cursor-pointer break-words font-medium">{row.task.title}
                            <span className={`mt-1 block ${hint}`}>{goalFor(row, okr)}</span>
                            <span className={state?.failed || query.isError || failed.includes(k) ? errorClass : hint}>
                                {t(state?.pending ? 'desk.planning' : state?.failed || query.isError || failed.includes(k) ? 'todo.plan.chatFailed'
                                    : plan && isTodoPlanComplete(plan) ? 'desk.reviewPlan' : 'desk.editPlan')}
                            </span>
                        </summary>
                        {(query.isError || failed.includes(k)) && <button className={link} onClick={() => void query.refetch()}>{t('todo.plan.reload')}</button>}
                        {state && plan && <div className="mt-3 space-y-2">
                            <Device disabled={action.isPending} target={overrides[k] ?? target} change={(v) => setOverrides({ ...overrides, [k]: v })} devices={devices} />
                            {overrides[k] && <button className={link} disabled={action.isPending}
                                onClick={() => { const next = { ...overrides }; delete next[k]; setOverrides(next) }}>{t('desk.resetTarget')}</button>}
                            <p className={`whitespace-pre-wrap break-words ${hint}`}>{row.task.body}</p>
                            {state.messages.slice(-4).map((m, i) => <p key={i} className="whitespace-pre-wrap break-words">
                                <b>{t(m.role === 'user' ? 'todo.plan.you' : 'desk.secretary')}</b>　{m.content}
                            </p>)}
                            {(['scope','steps','acceptance'] as const).map((f) => <label key={f} className="block">{t('todo.plan.field.' + f)}
                                <textarea className={field} value={plan[f]} rows={3} disabled={action.isPending || state.pending}
                                    maxLength={TODO_PLAN_FIELD_LIMIT} onChange={(e) => setEdited({ ...edited, [k]: { ...plan, [f]: e.target.value } })} />
                            </label>)}
                        </div>}
                    </details>
                })}
            </>}
        </div>
        {(action.isError || failed.length > 0) && <p role="alert" className={errorClass}>
            {t(action.error instanceof ApiError && action.error.code === 'todo_batch_conflict' ? 'desk.conflict' : 'todo.actionFailed')}
        </p>}
        {action.isSuccess && action.variables === 'save' && !failed.length && <p role="status" className={hint}>{t('desk.saved')}</p>}
        <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" disabled={action.isPending || !!attempt.current}
                onClick={() => preview ? setPreview(undefined) : back()}>{t(preview ? 'desk.reviseTarget' : 'common.back')}</Button>
            {preview ? <Button size="sm" onClick={() => action.mutate('send')} disabled={busy || preview.some((v) => v.error) || (conflict && !policy)}>
                {t(attempt.current && action.isError ? 'todo.retry' : 'desk.confirmDispatch')}
            </Button> : <>
                <Button size="sm" disabled={busy || !Object.keys(edited).length} onClick={() => action.mutate('save')} variant="outline">{t('todo.plan.save')}</Button>
                <Button size="sm" onClick={() => action.mutate('preview')} disabled={busy || !canPreview}>{t('desk.preview')}</Button>
            </>}
        </div>
    </DeskDialog>
}
