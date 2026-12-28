import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { PlusIcon } from '@/components/icons'
import { useTranslation } from '@/lib/use-translation'
import type { GoalDraft, GoalState, TodoKeyResult, TodoMetric, TodoObjective, TodoOkr } from '@/types/todo-workspace'
import {
    bucket, card, DeskDialog, errorClass, field, hint, link, ProgressBar, refKey, refOf, rowKey, SecretaryIcon, TaskPicker,
    type BoardAction, type OpenTask, type TaskRow,
} from './todo-board'

export function progressOf(metric: TodoMetric) {
    const ratio = (metric.current - metric.baseline) / (metric.target - metric.baseline)
    return Math.max(0, Math.min(100, Math.floor(100 * ratio)))
}

type Editor = { kind: 'objective'; initial?: TodoObjective } | { kind: 'keyResult'; objectiveId: string; initial?: TodoKeyResult }

function GoalForm({ api, editor, close }: { api: ApiClient; editor: Editor; close: () => void }) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const [numeric, setNumeric] = useState(editor.kind === 'keyResult' && Boolean(editor.initial?.metric))
    const metric = editor.kind === 'keyResult' ? editor.initial?.metric : undefined
    const [invalid, setInvalid] = useState(false)
    const save = useMutation({
        mutationFn: async (data: FormData) => {
            const read = (k: string) => String(data.get(k) ?? '').trim()
            if (editor.kind === 'objective') return await api.saveTodoObjective(read('title'), editor.initial?.id, read('period'))
            return await api.saveTodoKeyResult(editor.objectiveId, read('title'), editor.initial?.id, {
                verified: !numeric && data.has('verified'),
                metric: numeric ? {
                    baseline: Number(read('baseline')), target: Number(read('target')), current: Number(read('current')), unit: read('unit'),
                } : null,
            })
        },
        onSuccess: () => { void client.invalidateQueries({ queryKey: ['todo', 'workspace', 'okr'] }); close() },
    })
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const values = new FormData(event.currentTarget)
        if (numeric && Number(values.get('baseline')) === Number(values.get('target'))) return setInvalid(true)
        setInvalid(false)
        if (String(values.get('title')).trim()) save.mutate(values)
    }
    return <DeskDialog title={t('todo.' + editor.kind)} close={close}>
        <form className="app-scroll-y space-y-4 text-sm" onSubmit={submit}>
            <label className="block">{t('todo.' + editor.kind)}
                <input className={field} name="title" maxLength={200} required defaultValue={editor.initial?.title} />
            </label>
            {editor.kind === 'objective' ? <label className="block">{t('desk.period')}
                <input name="period" maxLength={80} className={field} defaultValue={editor.initial?.period} /></label> : <>
                <label className="flex items-center gap-2"><input type="checkbox" checked={numeric} onChange={(e) => setNumeric(e.target.checked)} />{t('desk.numeric')}</label>
                {numeric ? <div className="grid grid-cols-2 gap-3">
                    {(['baseline', 'target', 'current', 'unit'] as const).map((k) => <label key={k}>{t('desk.' + k)}
                        <input name={k} className={field} type={k === 'unit' ? 'text' : 'number'} step="any" maxLength={32} required={k !== 'unit'}
                            defaultValue={metric?.[k] ?? (k === 'baseline' ? 0 : '')} /></label>)}
                </div> : <label className="flex items-center gap-2"><input type="checkbox" name="verified" defaultChecked={editor.initial?.verified} />{t('desk.verified')}</label>}
            </>}
            {invalid && <p role="alert" className={errorClass}>{t('desk.metricError')}</p>}
            {save.isError && <p role="alert" className={errorClass}>{t('todo.actionFailed')}</p>}
            <Button type="submit" className="w-full" disabled={save.isPending}>{t('todo.save')}</Button>
        </form>
    </DeskDialog>
}

function GoalHistory({ api, id }: { api: ApiClient; id: string }) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const history = useQuery({
        queryKey: ['todo', 'goalHistory', api.getReadStateScope?.(), id],
        queryFn: ({ signal }) => api.todoDesk.goalHistory(id, signal), enabled: expanded,
    })
    return <details className="mt-2 space-y-2 text-sm" onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary className={`cursor-pointer ${link}`}>{t('desk.history')}</summary>
        {history.isError && <button className={link} onClick={() => void history.refetch()}>{t('todo.retry')}</button>}
        {history.isLoading && <p role="status">{t('loading')}</p>}
        {history.data?.messages.map((m, i) => <p key={i} className="whitespace-pre-wrap break-words">
            <b>{t(m.role === 'user' ? 'todo.plan.you' : 'desk.secretary')}</b>　{m.text}
        </p>)}
    </details>
}

export function Goals({ api, okr, rows, open, act }: {
    api: ApiClient; okr: TodoOkr; rows: TaskRow[]; open: OpenTask; act: BoardAction
}) {
    const { t } = useTranslation()
    const [editor, setEditor] = useState<Editor | null>(null)
    const byId = new Map(rows.map((row) => [rowKey(row), row]))
    return <>
        <div className="flex flex-wrap gap-2">
            <Button className="gap-1.5" onClick={() => act('goal', [])}><SecretaryIcon /> {t('desk.draftGoal')}</Button>
            <Button variant="outline" onClick={() => setEditor({ kind: 'objective' })}><PlusIcon /> {t('todo.newObjective')}</Button>
        </div>
        {okr.drafts?.map(({ title, items }) => {
            const tasks = items.map((item) => byId.get(refKey(item))).filter((r): r is TaskRow => !!r)
            const missing = tasks.length !== items.length
            return <button className={`block w-full break-words text-left ${link}`} disabled={missing} key={JSON.stringify(items)}
                onClick={() => act('goal', tasks, { resume: true })}>
                {t(missing ? 'desk.missingDraft' : 'desk.resume')} · {title || tasks[0]?.task.title}
            </button>
        })}
        {!okr.objectives.length && <p className={hint}>{t('desk.noGoals')}</p>}
        {okr.objectives.map((objective) => <section key={objective.id} className={card}>
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 break-words">
                    {objective.period && <span className={hint}>{objective.period}</span>}
                    <h2 className="font-semibold">{objective.title}</h2>
                </div>
                <button className={`shrink-0 ${link}`} onClick={() => setEditor({ kind: 'objective', initial: objective })}>{t('todo.edit')}</button>
            </div>
            {okr.history?.includes(objective.id) && <GoalHistory api={api} id={objective.id} />}
            {okr.keyResults.filter((kr) => kr.objectiveId === objective.id).map((kr, index) => {
                const links = okr.links.filter((l) => l.keyResultId === kr.id).map((l) => {
                    const task = byId.get(refKey(l))?.task
                    return task ? { ...l, title: task.title, status: task.status } : l
                })
                const free = links.map((l) => byId.get(refKey(l))).filter((r): r is TaskRow => !!r && bucket(r) === 'unassigned')
                const metric = kr.metric
                const attained = metric ? progressOf(metric) === 100 : kr.verified
                return <div key={kr.id} className="mt-4 space-y-2 border-t border-[var(--app-border)] pt-4 text-sm">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[var(--app-link)]">KR {index + 1}</span>
                        <button className={link} onClick={() => setEditor({ kind: 'keyResult', objectiveId: objective.id, initial: kr })}>{t('todo.edit')}</button>
                    </div>
                    <h3 className="break-words font-semibold">{kr.title}</h3>
                    {metric && <div>
                        <div className="flex justify-between gap-2 text-xs">
                            <span>{metric.current}{metric.unit} → {metric.target}{metric.unit}</span>
                            <span>{progressOf(metric)}%</span>
                        </div>
                        <div className="mt-2"><ProgressBar value={progressOf(metric)} label={kr.title} /></div>
                    </div>}
                    <div className="flex flex-wrap gap-2">
                        <span className={attained ? 'text-xs text-emerald-600' : hint}>{t(attained ? 'desk.verified' : metric ? 'desk.notMet' : 'desk.unverified')}</span>
                        <span className={hint}>{t('todo.okrTaskCount', { total: links.length, completed: links.filter((l) => l.status === 'completed').length })}</span>
                    </div>
                    <ul>{links.map((l) => {
                        const row = byId.get(refKey(l))
                        const phase = row?.reservation?.status === 'failed' ? 'failed' : row?.reservation ? 'queued' : row?.task.assignment?.phase
                        return <li key={refKey(l)}><button className="flex min-h-10 w-full items-center justify-between gap-2 py-1 text-left"
                            onClick={() => open(l.listId, l.taskId)}>
                            <span className="min-w-0 break-words">{l.title}</span>
                            <span className={`shrink-0 ${hint}`}>{t(l.status === 'completed' ? 'todo.phase.completed' : phase ? 'todo.phase.' + phase : 'desk.unassigned')}</span>
                        </button></li>
                    })}</ul>
                    <div className="flex flex-wrap gap-2">
                        {free.length > 0 && <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => act('plan', free)}><SecretaryIcon /> {t('todo.plan.draft')}</Button>}
                        <Button variant="outline" size="sm" onClick={() => act('link', [], { kr: kr.id })}>{t('desk.linkTasks')}</Button>
                    </div>
                </div>
            })}
            <button className={`mt-4 flex items-center gap-1 ${link}`} onClick={() => setEditor({ kind: 'keyResult', objectiveId: objective.id })}>
                <PlusIcon /> {t('todo.newKeyResult')}
            </button>
        </section>)}
        {editor && <GoalForm api={api} editor={editor} close={() => setEditor(null)} />}
    </>
}

export function ChooseGoal({ api, mode, rows, initial, kr, okr, resume, close, done }: {
    api: ApiClient; mode: 'goal' | 'link'; rows: TaskRow[]; initial: string[]; kr?: string; okr: TodoOkr; resume?: boolean
    close: () => void; done: () => void
}) {
    const { t } = useTranslation()
    const [selected, setSelected] = useState(initial)
    const [target, setTarget] = useState(kr || '')
    const [compose, setCompose] = useState(!!resume)
    const [changes, setChanges] = useState<GoalDraft>()
    const [text, setText] = useState('')
    const items = rows.filter((r) => selected.includes(rowKey(r))).map(refOf)
    const queryClient = useQueryClient()
    const key = ['todo', 'goalDraft', api.getReadStateScope?.(), items.map(refKey).sort()] as const
    const saved = useQuery({
        queryKey: key, queryFn: () => api.todoDesk.goalDraft({ items, action: 'load' }),
        enabled: compose && items.length > 0, retry: false,
        refetchInterval: (query) => query.state.data?.pending ? 1200 : false,
        refetchOnWindowFocus: false,
    })
    const state = saved.data
    const draft = changes ?? state?.draft
    const old = new Map(okr.links.map((l) => [refKey(l), l.keyResultId]))
    const previous = items.map((i) => old.get(refKey(i)) ?? null)
    const moving = previous.filter((id) => id && (mode === 'goal' || id !== target)).length
    const submit = useMutation({
        mutationFn: async (action: 'apply' | 'generate' | 'save' | 'link'): Promise<GoalState | null> => {
            if (action === 'link' || action === 'apply') {
                if (action === 'link') await api.todoDesk.applyGoal({ items, action, previous, keyResultId: target })
                else await api.todoDesk.applyGoal({ items, action, previous, revision: state!.revision, draft: draft! })
                return null
            }
            return api.todoDesk.goalDraft({ items, action, draft, revision: state!.revision, text, deviceName: state?.deviceName ?? undefined })
        },
        onSuccess: (next, action) => {
            if (!next) { queryClient.removeQueries({ queryKey: key }); done(); return }
            void queryClient.invalidateQueries({ queryKey: ['todo', 'workspace', 'okr'] })
            queryClient.setQueryData(key, next)
            setChanges(undefined)
            if (action === 'generate') setText('')
        },
    })
    const busy = submit.isPending || !!state?.pending || saved.isFetching
    const targets = new Map(okr.objectives.map((o) => [o.id, o.title]))
    const action = () => mode === 'link' ? submit.mutate('link') : compose ? submit.mutate('apply') : setCompose(true)
    return <DeskDialog title={t(mode === 'goal' ? 'desk.draftGoal' : 'desk.linkTasks')} close={close}>
        <div className="app-scroll-y min-h-0 space-y-3 text-sm">
            {!compose ? <>
                {mode === 'link' && <select aria-label={t('todo.keyResult')} className={field} value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">{t('todo.keyResult')}</option>
                    {okr.keyResults.map((k) => <option key={k.id} value={k.id}>{targets.get(k.objectiveId)} → {k.title}</option>)}
                </select>}
                <TaskPicker rows={rows} selected={selected} onChange={setSelected} />
            </> : state && draft ? <>
                <p className={hint}>{t('desk.privatePlan')} · {t('desk.selected', { n: items.length })}</p>
                {state.messages.map((m, i) => <p key={i} className="whitespace-pre-wrap break-words"><b>{t(m.role === 'user' ? 'todo.plan.you' : 'desk.secretary')}</b>　{m.text}</p>)}
                {(['objective', 'keyResult', 'period'] as const).map((k) =>
                    <label className="block" key={k}>{t(k === 'period' ? 'desk.period' : 'todo.' + k)}
                        <input disabled={busy} className={field} maxLength={k === 'period' ? 80 : 200} value={draft[k]}
                            onChange={(e) => setChanges({ ...draft, [k]: e.target.value })} />
                    </label>)}
                {state.deviceName ? <>
                    <p className={hint}>{t('desk.goalPreview', { device: state.deviceName })}</p>
                    <textarea className={field} value={text} maxLength={2000} placeholder={t('desk.request')} disabled={busy} onChange={(e) => setText(e.target.value)} />
                    <Button className="w-full" variant="secondary" disabled={busy} onClick={() => submit.mutate('generate')}>
                        <SecretaryIcon /> {t(busy ? 'desk.planning' : 'desk.draftGoal')}
                    </Button>
                </> : <p className={hint}>{t('todo.plan.deviceUnconfigured')}</p>}
                {state.failed && <p role="alert" className={errorClass}>{t('todo.plan.chatFailed')}</p>}
            </> : !saved.isError && <p>{t('loading')}</p>}
        </div>
        {(submit.isError || saved.isError) && <p role="alert" className={errorClass}>{t('todo.actionFailed')}
            <button className={link} onClick={() => { submit.reset(); if (compose) { setChanges(undefined); void saved.refetch() } void queryClient.invalidateQueries({ queryKey: ['todo','workspace','okr'] }) }}>{t('todo.plan.reload')}</button></p>}
        {moving > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{t('desk.moveWarning', { n: moving })}</p>}
        <div className="flex flex-wrap justify-end gap-2">
            {compose && <Button disabled={busy || !draft} variant="outline" onClick={() => submit.mutate('save')}>{t(submit.data && !changes ? 'desk.saved' : 'todo.plan.save')}</Button>}
            <Button onClick={action} disabled={!items.length || busy || (mode === 'link' ? !target : compose && (!draft?.objective.trim() || !draft.keyResult.trim()))}>
                {t(mode === 'link' ? 'desk.linkTasks' : compose ? 'desk.useGoal' : 'desk.next')}
            </Button>
        </div>
    </DeskDialog>
}
