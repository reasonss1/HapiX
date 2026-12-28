import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import { emptyTodoPlan, type TodoAssistantRequest, type TodoAssistantResponse, type TodoPlanChatRequest, type TodoPlanningState } from '@hapi/protocol/todoPlanning'
import { Hono } from 'hono'
import { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { runTodoAssistant } from '../todoAssistant'
import { createTodoRoutes } from './todo'

const namespace = 'owner'
const route = (taskId = 'task') => '/api/todo/lists/list/tasks/' + taskId + '/planning'
const legacy = '/api/todo/assistant/legacy'
const plannerMachineId = 'authorized-machine-fixture'
const exactName = 'Approved planning device fixture'
const preview = ' Fixture Todo title\n\nFixture Todo notes\n '
const manualPlan = { ...emptyTodoPlan, scope: 'Draft in progress' }
const revisedPlan = { scope: 'Retry flow', steps: 'Reproduce it', acceptance: 'Retry passes' }
const envKey = 'HAPI_TODO_PLANNING_DEVICE_NAME'
const prior = process.env[envKey]
const stores: Store[] = []

beforeEach(() => { process.env[envKey] = exactName })
afterEach(() => {
    if (prior === undefined) delete process.env[envKey]
    else process.env[envKey] = prior
    for (const store of stores.splice(0)) store.close()
})

function fixture() {
    const store = new Store(':memory:')
    stores.push(store)
    const machines = [
        { id: plannerMachineId, active: true, metadata: {
            displayName: exactName, capabilities: [MACHINE_CAPABILITIES.TodoAssistant] as string[],
        } },
        { id: 'other-device', active: true, metadata: {
            displayName: 'Another fixture device', capabilities: [MACHINE_CAPABILITIES.TodoAssistant] as string[],
        } },
    ]
    const replies = new Map<string, (response: TodoAssistantResponse) => void>()
    const run = mock(async (machine: string, owner: string, req: TodoAssistantRequest): Promise<TodoAssistantResponse> => {
        if (req.type === 'cancel') {
            replies.get(req.id)?.({ ok: false, reason: 'cancelled' })
            return { ok: true, text: '' }
        }
        return new Promise(resolve => { replies.set(req.id, resolve) })
    })
    const noSessions = mock(() => { throw new Error('Planning must not create a chat') })
    const archive = mock(async (_sessionId: string, _target: { machineId: string; namespace: string }) => {})
    const engine = {
        getMachinesByNamespace: (value: string) => value === namespace ? machines : [],
        getSessionByNamespace: (id: string, value: string) => store.sessions.getSessionByNamespace(id, value),
        todoAssistant: run,
        spawnSession: noSessions, sendMessage: noSessions, archiveSession: archive,
    } as unknown as SyncEngine
    const connector = {
        listLists: async () => [],
        listTasks: async () => ({ tasks: [], nextCursor: null }),
        getTask: async () => { throw new Error('Planning must not access the remote To Do API') },
        completeTask: async () => {},
    }
    function makeApp(authorNamespace = namespace) {
        const app = new Hono<WebAppEnv>()
        app.use('*', async (context, next) => { context.set('namespace', authorNamespace); await next() })
        app.route('/api/todo', createTodoRoutes(store, () => engine, { namespace, connector }))
        function post(url: string, body: unknown) {
            return app.request(url, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            })
        }
        return {
            get: (taskId?: string) => app.request(route(taskId)),
            chat: async (body: unknown, taskId?: string) => post(route(taskId) + '/chat', body),
            cancel: (revision: number, taskId?: string) => post(route(taskId) + '/cancel', { revision }),
            count: () => app.request(legacy),
            clean: () => post(legacy + '/archive', {}),
        }
    }
    function prompt(call: number) {
        const request = run.mock.calls[call]![2]
        if (request.type !== 'plan') throw new Error('Expected a plan')
        return request.prompt
    }
    async function reply(call: number, output: string) {
        replies.get(run.mock.calls[call]![2].id)!({ ok: true, text: output })
        await Bun.sleep(0)
    }
    return { store, machines, run, engine, makeApp, prompt, reply, archive, noSessions }
}

function message(revision = 0, fields: Partial<TodoPlanChatRequest> = {}): TodoPlanChatRequest {
    return { revision, context: preview, plan: manualPlan, deviceName: exactName, text: 'Clarify task.', intent: 'clarify', requestId: randomUUID(), ...fields }
}

async function state(response: Response): Promise<TodoPlanningState> {
    expect(response.status).toBe(200)
    return await response.json() as TodoPlanningState
}

describe('Todo AI planning', () => {
    it('deduplicates clicks and persists replies and edits while the page is closed, without a single new session', async () => {
        const f = fixture()
        const app = f.makeApp()
        const first = message()
        expect(await state(await app.get())).toMatchObject({ pending: false, messages: [], deviceName: exactName })
        expect(f.run).not.toHaveBeenCalled()
        const duplicate = await Promise.all([app.chat(first).then(state), app.chat(first).then(state)])
        expect(duplicate.map(result => result.pending)).toEqual([true, true])
        expect(f.run).toHaveBeenCalledTimes(1)
        expect(f.run.mock.calls[0]!.slice(0, 2)).toEqual([plannerMachineId, namespace])
        expect(JSON.parse(f.prompt(0).split('\n').at(-1)!)).toEqual({
            approvedTodoContext: preview, plan: manualPlan, recentConversation: [], message: first.text, intent: first.intent,
        })
        await f.reply(0, '{"reply":"Which test should pass?","plan":null}')
        const clarified = await state(await app.get())
        expect(clarified.messages).toEqual([
            { role: 'user', content: first.text }, { role: 'assistant', content: 'Which test should pass?' },
        ])
        expect(clarified.plan).toEqual(first.plan)
        expect((await state(await app.chat(first))).revision).toBe(clarified.revision)
        const second = message(clarified.revision, { intent: 'draft', text: 'Test retries' })
        await state(await app.chat(second))
        expect(f.run).toHaveBeenCalledTimes(2)
        expect(f.prompt(1)).toContain('Which test should pass?')
        await f.reply(1, JSON.stringify({ reply: 'Updated.', plan: revisedPlan }))
        const draft = await state(await f.makeApp().get())
        expect(draft).toMatchObject({ pending: false, failed: false, confirmed: null, plan: revisedPlan })
        for (let i = 2; i < 10; i++) {
            const response = await state(await app.get())
            await state(await app.chat(message(response.revision)))
            await f.reply(i, JSON.stringify({ reply: 'Revision ' + i, plan: null }))
        }
        expect(f.noSessions).not.toHaveBeenCalled()
        expect(f.store.sessions.getSessions()).toEqual([])
        expect((await state(await app.get())).messages.at(-1)?.content).toBe('Revision 9')
    })

    it('fails closed for a duplicate name, offline or old target, spoofed device, or foreign namespace', async () => {
        const f = fixture()
        const app = f.makeApp()
        const body = message()
        expect((await app.chat({ ...body, machineId: 'other-device' })).status).toBe(400)
        const changed = await app.chat({ ...body, deviceName: 'Another fixture device' })
        expect(changed.status).toBe(409)
        expect(await changed.json()).toMatchObject({ code: 'todo_plan_device_changed' })
        expect((await f.makeApp('neighbor').chat(body)).status).toBe(404)
        f.machines[1].metadata.displayName = exactName
        expect((await app.chat(body)).status).toBe(503)
        f.machines[1].metadata.displayName = 'Another fixture device'
        f.machines[0].active = false
        expect((await app.chat(body)).status).toBe(503)
        f.machines[0].active = true
        f.machines[0].metadata.capabilities = [MACHINE_CAPABILITIES.AgentAvailability]
        expect((await app.chat(body)).status).toBe(503)
        delete process.env[envKey]
        const unconfigured = f.makeApp()
        expect((await state(await unconfigured.get())).deviceName).toBeNull()
        expect((await unconfigured.chat(body)).status).toBe(503)
        expect(f.noSessions).not.toHaveBeenCalled()
        expect(f.run).not.toHaveBeenCalled()
    })

    it('keeps drafts after cancellation, malformed responses and restarts, without resending', async () => {
        const f = fixture(), app = f.makeApp()
        const pending = await state(await app.chat(message()))
        expect((await app.cancel(0)).status).toBe(409)
        const cancelled = await state(await app.cancel(pending.revision))
        expect(cancelled).toMatchObject({ plan: manualPlan, failed: false, pending: false })
        expect(f.run.mock.calls[1]?.[2]).toEqual({ type: 'cancel', id: f.run.mock.calls[0]?.[2].id })
        await state(await app.chat(message(cancelled.revision)))
        await f.reply(2, '{"reply":"No complete plan","plan":{}}')
        const bad = await state(await app.get())
        expect(bad).toMatchObject({ failed: true, plan: manualPlan, pending: false })
        f.store.todoPlans.startTurn([namespace, 'list', 'task'], bad.revision, manualPlan, 'Previous request', {
            sessionId: 'unknown-session', machineId: plannerMachineId, localId: 'stale-prompt',
            startedAt: Date.now() - 6 * 60 * 1000,
        })
        expect(await state(await app.get())).toMatchObject({ pending: false, failed: true, plan: manualPlan })
        expect(f.run).toHaveBeenCalledTimes(3)
    })

    it('keeps interactive questions and individual drafts responsive during a full 50-task batch', async () => {
        const f = fixture(), app = f.makeApp()
        expect((await app.chat(message(0, { priority: 'batch' }))).status).toBe(400)
        expect((await app.chat({ ...message(), priority: 'background' })).status).toBe(400)
        const tasks = Array.from({ length: 50 }, (_, i) => 'draft-' + i)
        for (const task of tasks) {
            const request = message(0, { context: task, priority: 'batch', intent: 'draft' })
            expect((await state(await app.chat(request, task))).pending).toBe(true)
        }
        expect(f.run).toHaveBeenCalledTimes(1)
        const question = message(0, { text: 'Can I keep my current steps?' })
        await state(await app.chat(question))
        await state(await app.chat(message(0, { context: 'individual', intent: 'draft' }), 'individual'))
        expect(f.run).toHaveBeenCalledTimes(2)
        expect(f.prompt(1)).toContain(question.text)
        const answer = JSON.stringify({ reply: 'Draft ready', plan: revisedPlan })
        await f.reply(0, answer)
        expect(f.prompt(2)).toContain('individual')
        await f.reply(2, answer)
        expect((await state(await app.get('individual'))).plan).toEqual(revisedPlan)
        await f.reply(1, '{"reply":"Yes, keep them.","plan":null}')
        expect((await state(await app.get())).messages.at(-1)?.content).toBe('Yes, keep them.')
        for (let i = 1; i < tasks.length; i++) {
            expect(f.run).toHaveBeenCalledTimes(i + 3)
            expect(JSON.parse(f.prompt(i + 2).split('\n').at(-1)!).approvedTodoContext).toBe(tasks[i])
            await f.reply(i + 2, answer)
        }
        expect(f.run).toHaveBeenCalledTimes(52)
        for (const task of tasks) {
            expect(await state(await app.get(task))).toMatchObject({ plan: revisedPlan, failed: false, pending: false })
        }
        expect(f.noSessions).not.toHaveBeenCalled()
    })

    it('cancels a queued draft locally and preserves a replacement manual edit ahead of hourly scans', async () => {
        const f = fixture(), app = f.makeApp()
        const scan = runTodoAssistant(f.engine, namespace, 'scan', exactName, 'background')
        const next = runTodoAssistant(f.engine, namespace, 'next scan', exactName, 'background')
        const batch = message(0, { priority: 'batch', intent: 'draft', text: 'Build a plan' })
        const queued = await state(await app.chat(batch))
        await state(await app.chat({ ...batch, requestId: randomUUID(), context: 'second draft' }, 'second'))
        expect(f.run).toHaveBeenCalledTimes(1)
        const cancelled = await state(await app.cancel(queued.revision))
        expect(cancelled).toMatchObject({ plan: manualPlan, pending: false, failed: false })
        expect(f.run).toHaveBeenCalledTimes(1)
        const manual = message(cancelled.revision, { text: 'Use my revised steps' })
        await state(await app.chat(manual))
        expect(f.prompt(1)).toContain(manual.text)
        await f.reply(0, '{}')
        expect(await scan).toBe('{}')
        expect(f.prompt(2)).toContain('second draft')
        await f.reply(1, JSON.stringify({ reply: 'Revised', plan: revisedPlan }))
        expect(f.run).toHaveBeenCalledTimes(3)
        await f.reply(2, JSON.stringify({ reply: 'Created', plan: revisedPlan }))
        expect(f.prompt(3)).toBe('next scan')
        await f.reply(3, '{}')
        expect(await next).toBe('{}')
        expect(f.run).toHaveBeenCalledTimes(4)
        expect(await state(await app.get())).toMatchObject({ pending: false, failed: false, plan: revisedPlan })
    })

    it('allows manual work through while background scans wait and checks the device again before starting', async () => {
        const f = fixture()
        const scan = runTodoAssistant(f.engine, namespace, 'scan', exactName, 'background')
        const next = runTodoAssistant(f.engine, namespace, 'another', exactName, 'background').catch(() => 'blocked')
        const manual = runTodoAssistant(f.engine, namespace, 'manual')
        expect(f.run).toHaveBeenCalledTimes(2)
        expect(f.prompt(1)).toBe('manual')
        await f.reply(1, '{}')
        expect(await manual).toBe('{}')
        f.machines[0].active = false
        await f.reply(0, '{}')
        expect(await scan).toBe('{}')
        expect(await next).toBe('blocked')
        expect(f.run).toHaveBeenCalledTimes(2)
    })

    it('never sends queued drafts to a replacement device reusing the planning name', async () => {
        const f = fixture(), app = f.makeApp()
        const scan = runTodoAssistant(f.engine, namespace, 'scan', exactName, 'background')
        const queued = message(0, { intent: 'draft', priority: 'batch', text: 'Preserve this request' })
        expect((await state(await app.chat(queued))).pending).toBe(true)
        f.machines[0].id = 'replacement'
        await f.reply(0, '{}')
        expect(await scan).toBe('{}')
        expect(f.run).toHaveBeenCalledTimes(1)
        expect(await state(await app.get())).toMatchObject({
            pending: false, failed: true, plan: manualPlan, messages: [{ role: 'user', content: queued.text }],
        })
    })

    it('only archives linked, idle legacy planning sessions with no unrelated user work', async () => {
        const f = fixture()
        for (const id of ['legacy', 'same-name', 'repurposed']) {
            f.store.sessions.getOrCreateSession('stub-' + id, { name: 'Todo planning', flavor: 'codex', machineId: plannerMachineId }, null,
                namespace, undefined, undefined, undefined, id)
            const localId = 'todo-plan:' + randomUUID()
            f.store.messages.addMessage(id, { role: 'user', content: { type: 'text', text: 'Planning' } }, localId)
            f.store.messages.markMessagesInvoked(id, [localId], Date.now())
            if (id === 'same-name') continue
            const key: [string, string, string] = [namespace, 'list', id]
            f.store.todoPlans.startTurn(key, 0, manualPlan, 'legacy', {
                sessionId: id, machineId: plannerMachineId, localId, startedAt: Date.now(),
            })
            f.store.todoPlans.finishTurn(key, localId, { reply: 'Drafted', plan: null })
            if (id === 'repurposed') f.store.messages.addMessage(id, { role: 'user', content: { type: 'text', text: 'Other' } })
        }
        const app = f.makeApp()
        expect(await (await app.count()).json()).toEqual({ count: 1 })
        expect((await f.makeApp('other').clean()).status).toBe(404)
        expect(await (await app.clean()).json()).toEqual({ archived: 1, failed: 0 })
        expect(f.archive.mock.calls).toEqual([['legacy', { machineId: plannerMachineId, namespace }]])
    })

    it('preserves previously confirmed plans for the original account alone', () => {
        const { store } = fixture()
        store.todoOverview.saveSnapshot(namespace, 'first', { lists: [], tasks: {}, syncedAt: 1 })
        const confirmed = store.todoPlans.confirm([namespace, 'list', 'task'], 0, revisedPlan)!
        store.todoAssignments.reserve({
            namespace, listId: 'list', taskId: 'task', requestId: randomUUID(), sessionId: randomUUID(),
            text: 'Fixture assignment', planId: confirmed.id,
        })
        const scope1 = store.todoPlans.scope(namespace, 'first')
        const scope2 = store.todoPlans.scope(namespace, 'second')
        expect(store.todoPlans.confirmedById([scope1, 'list', 'task'], confirmed.id)).toEqual(confirmed)
        expect(store.todoPlans.confirmedById([scope2, 'list', 'task'], confirmed.id)).toBeNull()
        expect(store.todoPlans.draft([scope2, 'list', 'task']).revision).toBe(0)
        expect(store.todoAssignments.byTask(scope1, 'list', 'task')?.planId).toBe(confirmed.id)
        expect(store.todoAssignments.byTask(scope2, 'list', 'task')).toBeNull()
    })
})
