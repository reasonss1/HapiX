import { afterEach, describe, expect, it, mock } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import { Store } from '../../store'
import type { TodoTaskKey } from '../../store/todoBatches'
import { todoWorkspaceScope } from '../../store/todoWorkspace'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createTodoRoutes } from './todo'

const ns = 'workspace'
const plan = { scope: 'Fix import', steps: 'Reproduce, fix and test', acceptance: 'No duplicates' }
const ref = (taskId: string) => ({ listId: 'list', taskId })
const target = (taskId: string, path = '/app/' + taskId, machineId = 'work') => ({ ...ref(taskId), machineId, path })
const all = new Set<() => void>()
afterEach(() => {
    for (const cleanup of all) cleanup()
    all.clear()
})
type Target = ReturnType<typeof target>
type ResponseItem = Target & { conflict: boolean; fingerprint: string; status: string; error?: string; assignmentId?: string }
type Session = {
    active: boolean
    metadata: { machineId: string; path: string; flavor: string; conversationHistoryTurns: Record<string, string> }
}
function setup(accountKey?: string) {
    const store = new Store(':memory:')
    const sessions = new Map<string, Session>()
    const reject = new Set<string>()
    const offline = new Set(['offline'])
    const source = new Map<string, string>()
    const completed = new Set<string>()
    const failSync = new Set<string>()
    const completeTask = mock(async (_list: string, taskId: string) => {
        if (failSync.has(taskId)) throw new Error('Temporary provider failure')
        completed.add(taskId)
    })
    const connector = {
        listLists: async () => [],
        listTasks: async () => ({ tasks: [], nextCursor: null }),
        getTask: async (_list: string, id: string) => ({
            id, title: id, status: completed.has(id) ? 'completed' : 'notStarted',
            body: source.get(id) ?? null, dueDateTime: null, importance: null, checklist: [],
        }),
        completeTask,
    }
    const spawnSession = mock(async (...args: Parameters<SyncEngine['spawnSession']>) => {
        const reservation = args[19]!
        if (!reservation.claim()) throw new Error('Duplicate spawn claim')
        if (reject.has(args[1])) return { type: 'error', childStarted: false }
        const id = reservation.sessionId
        sessions.set(id, { active: true, metadata: {
            machineId: args[0], path: args[1], flavor: 'codex', conversationHistoryTurns: {},
        } })
        store.sessions.getOrCreateSession('exec:' + id, null, null, ns, undefined, undefined, undefined, id)
        return { type: 'success', sessionId: id }
    })
    const sendMessage = mock(async (id: string, { localId, text }: Parameters<SyncEngine['sendMessage']>[1]) => {
        store.messages.addMessage(id, { role: 'user', content: { type: 'text', text } }, localId!)
        sessions.get(id)!.metadata.conversationHistoryTurns[localId!] = 'turn:' + id
    })
    const cancelQueuedMessage = mock(async (id: string, localId: string) => store.messages.cancelQueuedMessage(id, localId))
    const abortCodexTurn = mock(async (_id: string, _localId: string, _turnId?: string) => true)
    const engine = {
        getSessionByNamespace: (id: string, namespace: string) => namespace === ns && sessions.get(id),
        getMachineByNamespace: (id: string, namespace: string) => namespace === ns && !offline.has(id) ? ({
            active: true, metadata: { platform: 'linux', homeDir: '/app', capabilities: [MACHINE_CAPABILITIES.AgentAvailability] },
        }) : null,
        spawnSession, sendMessage, cancelQueuedMessage, abortCodexTurn,
    } as unknown as SyncEngine
    let service: { start(): void; stop(): void }
    function makeApp(account?: string) {
        service?.stop()
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => { c.set('namespace', c.req.header('scope') ?? ns); await next() })
        app.route('/api/todo', createTodoRoutes(store, () => engine, {
            connector, namespace: ns, accountKey: account, onBatchReady: (value) => { service = value },
        }))
        return app
    }
    let app = makeApp(accountKey)
    all.add(() => { service.stop(); store.close() })
    async function call(path: string, data?: unknown, scope = ns) {
        return app.request('/api/todo' + path, {
            headers: { 'Content-Type': 'application/json', scope },
            method: data === undefined ? 'GET' : 'POST',
            body: JSON.stringify(data),
        })
    }
    async function json<T>(path: string, data?: unknown) {
        const response = await call(path, data)
        expect(response.status).toBe(200)
        return await response.json() as T
    }
    const assignment = (id: string) => store.todoAssignments.byTask(ns, 'list', id)!
    async function assign(id: string) {
        const path = '/lists/list/tasks/' + id
        const confirmed = await json<{ id: string }>(path + '/planning/confirm', { revision: 0, plan })
        await json(path + '/assign', { requestId: randomUUID(), machineId: 'work', planId: confirmed.id })
        return assignment(id)
    }
    function finish(id: string) {
        const { sessionId, localId } = assignment(id)
        store.messages.markMessagesInvoked(sessionId, [localId], Date.now())
        for (const data of [{ type: 'message', message: 'Result: ' + id, phase: 'final_answer' }, { type: 'turn_duration', flavor: 'codex' }]) {
            store.messages.addMessage(sessionId, { role: 'agent', content: { type: 'codex', data: { ...data, turn_id: 'turn:' + sessionId } } })
        }
    }
    async function preview(items: Target[]) {
        return (await json<{ items: ResponseItem[] }>('/batches/preview', { items })).items
    }
    async function submit(items: Target[]) {
        const checked = await preview(items)
        const entries = await Promise.all(items.map(async (item, i) => {
            const { id } = await json<{ id: string }>('/lists/list/tasks/' + item.taskId + '/planning/confirm', { revision: 0, plan })
            return { ...item, fingerprint: checked[i].fingerprint, planId: id }
        }))
        return { requestId: randomUUID(), items: entries }
    }
    async function list(id: string) {
        const data = await json<{ batches: { id: string; items: ResponseItem[] }[] }>('/batches')
        return data.batches.find((b) => b.id === id)!.items
    }
    async function settled(id: string) {
        for (let i = 0; i < 100; i++) {
            const items = await list(id)
            if (!items.some((row) => row.status === 'starting')) return items
            await Bun.sleep(5)
        }
        throw new Error('Dispatch did not settle')
    }
    const restart = (account?: string) => { app = makeApp(account); service.start() }
    const accept = async (items: (TodoTaskKey & { assignmentId: string })[]) =>
        (await json<{ items: { ok: boolean; error?: string }[] }>('/bulk-complete', { items })).items
    return { store, call, json, preview, submit, settled, restart, finish, assignment, accept,
        assign, cancelQueuedMessage, abortCodexTurn, source, reject, offline, sessions, spawnSession, sendMessage, completed, completeTask, failSync }
}

describe('Releasing a single task', () => {
    it('withdraws only its queued message when the session goes offline', async () => {
        const f = setup()
        const { sessionId, localId } = await f.assign('a')
        f.store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: 'Unrelated' } }, 'other')
        f.sessions.get(sessionId)!.active = false
        expect((await f.call('/lists/list/tasks/a/release', {})).status).toBe(200)
        expect(f.cancelQueuedMessage).toHaveBeenCalledWith(sessionId, localId)
        expect(f.store.messages.lookupQueuedMessage(sessionId, localId).status).toBe('absent')
        expect(f.store.messages.lookupQueuedMessage(sessionId, 'other').status).toBe('queued')
        expect(f.assignment('a').releasedAt).not.toBeNull()
    })

    for (const state of ['dispatching', 'indeterminate', 'invoked'] as const) {
        it('preserves an offline ' + state + ' delivery until its stop can be confirmed', async () => {
            const f = setup()
            const { sessionId, localId } = await f.assign('a')
            if (state === 'invoked') f.store.messages.markMessagesInvoked(sessionId, [localId], Date.now())
            else f.store.messages.setMessagesDeliveryState(sessionId, [localId], state)
            const session = f.sessions.get(sessionId)!
            session.active = false
            const response = await f.call('/lists/list/tasks/a/release', {})
            expect(response.status).toBe(409)
            expect(await response.json()).toMatchObject({ code: 'todo_stop_unconfirmed' })
            expect(f.cancelQueuedMessage).not.toHaveBeenCalled()
            expect(f.abortCodexTurn).not.toHaveBeenCalled()
            expect(f.assignment('a').releasedAt).toBeNull()
            expect(f.store.messages.lookupQueuedMessage(sessionId, localId).status).toBe(state)
            session.active = true
            f.completed.add('a')
            if (state === 'dispatching') {
                f.cancelQueuedMessage.mockResolvedValueOnce({ status: 'busy', localId })
                expect((await f.call('/lists/list/tasks/a/release', {})).status).toBe(409)
                expect(f.cancelQueuedMessage).toHaveBeenCalledTimes(1)
            }
            expect((await f.call('/lists/list/tasks/a/release', {})).status).toBe(200)
            if (state === 'invoked') expect(f.abortCodexTurn).toHaveBeenCalledWith(sessionId, localId, 'turn:' + sessionId)
            else expect(f.store.messages.lookupQueuedMessage(sessionId, localId).status).toBe('absent')
        })
    }
})

describe('Todo batch scheduling', () => {
    for (const followup of [false, true]) {
        it('holds the original ' + (followup ? 'follow-up' : 'dispatch') + ' directory while its session reconnects', async () => {
            const f = setup()
            const request = await f.submit([target('a', '/app'), target('b', '/app')])
            await f.json('/batches', { ...request, conflictPolicy: 'queue' })
            expect((await f.settled(request.requestId))[1].status).toBe('queued')
            if (followup) {
                f.finish('a')
                await f.json('/lists/list/tasks/a/continue', { requestId: randomUUID(), notes: 'Check another case' })
                expect(f.assignment('a').spawnMachineId).toBeNull()
            }
            const { sessionId } = f.assignment('a')
            const session = f.sessions.get(sessionId)!
            f.sessions.delete(sessionId)
            f.restart()
            expect((await f.settled(request.requestId))[1].status).toBe('queued')
            expect(f.spawnSession).toHaveBeenCalledTimes(1)
            f.sessions.set(sessionId, session)
            f.finish('a')
            f.restart()
            expect((await f.settled(request.requestId))[1].status).toBe('dispatched')
        })
    }

    for (const action of ['continue', 'retry'] as const) {
        for (const shared of [true, false]) {
            it('checks the batch ' + (shared ? 'directory' : 'limit') + ' before ' + action, async () => {
                const f = setup()
                const request = await f.submit([target('a'), target('b', shared ? '/app/a' : '/app/b')])
                await f.json('/batches', { ...request, conflictPolicy: 'queue', concurrency: shared ? 3 : 1 })
                expect((await f.settled(request.requestId))[1].status).toBe('queued')
                const { sessionId, localId } = f.assignment('a')
                if (action === 'continue') f.finish('a')
                else {
                    f.store.messages.markMessagesInvoked(sessionId, [localId], Date.now())
                    f.store.messages.addMessage(sessionId, {
                        role: 'agent', content: { type: 'codex', data: { type: 'task_failed', turn_id: 'turn:' + sessionId } },
                    })
                }
                f.restart()
                expect((await f.settled(request.requestId))[1].status).toBe('dispatched')
                const path = '/lists/list/tasks/a/' + action
                const payload = { requestId: randomUUID(), notes: 'Check another case' }
                const conflict = await f.call(path, payload)
                expect(conflict.status).toBe(409)
                expect(await conflict.json()).toMatchObject({ code: shared ? 'todo_batch_conflict' : 'todo_batch_busy' })
                expect(f.assignment('a').localId).toBe(localId)
                expect(f.sendMessage).toHaveBeenCalledTimes(2)
                f.finish('b')
                expect((await f.call(path, payload)).status).toBe(200)
                expect(f.assignment('a').localId).not.toBe(localId)
                expect(f.sendMessage).toHaveBeenCalledTimes(3)
            })
        }
    }

    it('still permits explicitly parallel same-directory follow-ups and idempotent delivery', async () => {
        const f = setup()
        const request = await f.submit([target('a', '/app'), target('b', '/app')])
        await f.json('/batches', { ...request, conflictPolicy: 'parallel', concurrency: 2 })
        await f.settled(request.requestId)
        f.finish('a')
        const payload = { requestId: randomUUID(), notes: 'Check another case' }
        await f.json('/lists/list/tasks/a/continue', payload)
        await f.json('/lists/list/tasks/a/continue', payload)
        expect(f.sendMessage).toHaveBeenCalledTimes(3)
    })

    it('keeps a device dropout after preview independently retryable', async () => {
        const f = setup()
        const request = await f.submit([target('a'), target('b', '/app/b', 'other')])
        f.offline.add('work')
        await f.json('/batches', request)
        expect(await f.settled(request.requestId)).toMatchObject([
            { status: 'failed', error: 'todo_device_unavailable' }, { status: 'dispatched' },
        ])
        f.offline.clear()
        await f.json('/batches/' + request.requestId + '/retry', ref('a'))
        expect((await f.settled(request.requestId))[0].status).toBe('dispatched')
        expect(f.spawnSession).toHaveBeenCalledTimes(2)
    })

    it('recovers after delivery but before the batch acknowledgement without a second message', async () => {
        const f = setup()
        const request = await f.submit([target('a')])
        await f.json('/batches', request)
        await f.settled(request.requestId)
        // Reproduce a process exit after committing the assignment and local prompt
        // but before persisting the final transition of the dispatch reservation.
        const batches = f.store.todoAssignments.batches
        const scope = todoWorkspaceScope(ns)
        const item = batches.item(scope, request.requestId, ref('a'))!
        expect(batches.transition(scope, { ...item, assignmentId: undefined }, 'starting')).toBe(true)
        f.restart()
        expect((await f.settled(request.requestId))[0]).toMatchObject({
            status: 'dispatched', assignmentId: f.assignment('a').id,
        })
        expect(f.spawnSession).toHaveBeenCalledTimes(1)
        expect(f.sendMessage).toHaveBeenCalledTimes(1)
    })

    it('gives the Runner time to reconnect after a Hub restart', async () => {
        const f = setup()
        const request = await f.submit([target('a'), target('b')])
        await f.json('/batches', { ...request, concurrency: 1 })
        expect((await f.settled(request.requestId))[1].status).toBe('queued')
        f.finish('a')
        f.offline.add('work')
        f.restart()
        expect((await f.settled(request.requestId))[1].status).toBe('queued')
        f.offline.clear()
        f.restart()
        expect((await f.settled(request.requestId))[1].status).toBe('dispatched')
        expect(f.spawnSession).toHaveBeenCalledTimes(2)
    })

    it('retries a consumed failed turn in the same session with a fresh delivery ID', async () => {
        const f = setup()
        const request = await f.submit([target('a')])
        await f.json('/batches', request)
        await f.settled(request.requestId)
        const previous = f.assignment('a')
        f.store.messages.markMessagesInvoked(previous.sessionId, [previous.localId], Date.now())
        f.store.messages.addMessage(previous.sessionId, {
            role: 'agent', content: { type: 'codex', data: { type: 'task_failed', turn_id: 'turn:' + previous.sessionId } },
        })
        expect(await f.json('/lists/list/tasks/a/retry', {})).toMatchObject({
            assignment: { phase: 'queued', sessionId: previous.sessionId },
        })
        expect(f.assignment('a').localId).not.toBe(previous.localId)
        expect(f.spawnSession).toHaveBeenCalledTimes(1)
        expect(f.sendMessage).toHaveBeenCalledTimes(2)
    })

    it('launches five independent tasks across machines once, requiring explicit same-directory approval', async () => {
        const f = setup()
        const entries = [target('a', '/app'), target('b', '/app/src/..'), target('c'), target('d', '/app', 'other'), target('e', '/tests', 'other')]
        const preview = await f.preview(entries)
        expect(preview.map((x) => x.conflict)).toEqual([true, true, false, false, false])
        const request = await f.submit(entries)
        expect((await f.call('/batches', request)).status).toBe(409)
        expect(f.sessions.size).toBe(0)
        const body = { ...request, conflictPolicy: 'parallel' }
        await Promise.all([f.json('/batches', body), f.json('/batches', body)])
        const items = await f.settled(request.requestId)
        expect(items.map((x) => x.status)).toEqual(Array(5).fill('dispatched'))
        expect(new Set(items.map((x) => x.assignmentId)).size).toBe(5)
        expect(f.sessions.size).toBe(5)
        expect(f.spawnSession).toHaveBeenCalledTimes(5)
        expect(f.sendMessage).toHaveBeenCalledTimes(5)
        expect((await f.call('/batches', { ...body, concurrency: 8 })).status).toBe(409)
        expect((await f.call('/batches', undefined, 'other')).status).toBe(404)
        expect(await f.json('/lists/list/tasks/b')).toMatchObject({ task: { assignment: { batchId: request.requestId } }, confirmedPlan: plan })
        expect((await f.preview([target('b')]))[0].error).toBe('task_conflict')
    })

    it('keeps pending tasks locked across restarts and honors the per-machine cap across batches', async () => {
        const f = setup()
        const r1 = await f.submit(['a', 'b', 'c', 'd'].map((id) => target(id)))
        await f.json('/batches', r1)
        expect((await f.settled(r1.requestId)).map((x) => x.status)).toEqual(['dispatched', 'dispatched', 'dispatched', 'queued'])
        const r2 = await f.submit([target('e')])
        await f.json('/batches', r2)
        expect((await f.settled(r2.requestId))[0].status).toBe('queued')
        for (const action of ['assign', 'complete', 'retry']) {
            expect((await f.call('/lists/list/tasks/d/' + action, {})).status).toBe(409)
        }
        f.finish('a')
        f.restart()
        expect((await f.settled(r1.requestId))[3].status).toBe('dispatched')
        expect(f.spawnSession).toHaveBeenCalledTimes(4)
        await f.json('/batches/' + r2.requestId + '/cancel', ref('e'))
        expect((await f.settled(r2.requestId))[0].status).toBe('cancelled')
        expect((await f.call('/lists/list/tasks/e/complete', {})).status).toBe(200)
    })

    it('allows serializing shared directories, rejects edited tasks and delivers linked goals', async () => {
        const f = setup()
        const scope = todoWorkspaceScope(ns)
        const objective = f.store.todoWorkspace.createObjective(scope, 'Reliability')
        const result = f.store.todoWorkspace.createKeyResult(scope, objective.id, 'No repeat writes')!
        f.store.todoWorkspace.linkTask(scope, { ...ref('a'), title: 'a', status: 'notStarted', keyResultId: result.id })
        const request = await f.submit([target('a', '/same'), target('b', '/same')])
        await f.json('/batches', { ...request, conflictPolicy: 'queue' })
        expect((await f.settled(request.requestId)).map((x) => x.status)).toEqual(['dispatched', 'queued'])
        expect(f.sendMessage.mock.calls[0][1].text).toContain('Key result: No repeat writes')
        f.source.set('b', 'A different task')
        f.finish('a')
        f.restart()
        expect((await f.settled(request.requestId))[1]).toMatchObject({ status: 'failed', error: 'todo_task_changed' })
        expect(f.spawnSession).toHaveBeenCalledTimes(1)
    })

    it('retries an individual launch without duplicating its siblings and accepts selected results independently', async () => {
        const f = setup()
        const request = await f.submit([target('a'), target('b'), target('c')])
        const id = request.requestId
        f.reject.add('/app/b')
        await f.json('/batches', request)
        const initial = await f.settled(id)
        expect(initial.map((x) => x.status)).toEqual(['dispatched', 'failed', 'dispatched'])
        const b = f.assignment('b')
        f.reject.clear()
        await f.json('/batches/' + id + '/retry', ref('b'))
        expect((await f.settled(id))[1]).toMatchObject({ status: 'dispatched', assignmentId: b.id })
        expect(f.sendMessage).toHaveBeenCalledTimes(3)
        expect(f.spawnSession).toHaveBeenCalledTimes(4)
        f.finish('a')
        f.finish('b')
        f.failSync.add('b')
        const items = ['a', 'b', 'c'].map((taskId) => ({ ...ref(taskId), assignmentId: f.assignment(taskId).id }))
        expect(await f.accept(items)).toMatchObject([{ ok: true }, { ok: false }, { ok: false, error: 'todo_not_ready' }])
        expect(f.completed).toEqual(new Set(['a']))
        f.failSync.clear()
        expect(await f.accept(items.slice(0, 2))).toEqual([
            { ...ref('a'), ok: true }, { ...ref('b'), ok: true },
        ])
        expect(f.completeTask).toHaveBeenCalledTimes(3)
        expect(f.completed).toEqual(new Set(['a', 'b']))
        expect(f.assignment('c').completedAt).toBeNull()
        expect((await f.accept([{ ...ref('c'), assignmentId: b.id }]))[0].error).toBe('task_conflict')
    })

    it('rejects duplicates and keeps batch history isolated by account', async () => {
        const f = setup('work')
        expect((await f.call('/batches/preview', { items: [target('dup'), target('dup')] })).status).toBe(400)
        const request = await f.submit([target('a')])
        await f.json('/batches', request)
        await f.settled(request.requestId)
        f.restart('personal')
        expect(await f.json<{batches: unknown[]}>('/batches')).toEqual({ batches: [] })
        expect(await f.json<{assignments: unknown[]}>('/assignments')).toEqual({ assignments: [] })
        expect(await f.json('/lists/list/tasks/a')).toMatchObject({ task: { assignment: null }, confirmedPlan: null })
        f.restart('work')
        expect(await f.json('/lists/list/tasks/a')).toMatchObject({ task: { assignment: { phase: 'queued' } }, confirmedPlan: plan })
    })
})
