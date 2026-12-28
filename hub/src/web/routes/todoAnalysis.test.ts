import { describe, expect, it, mock } from 'bun:test'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import { Hono } from 'hono'
import { Store } from '../../store'
import type { Suggestion } from '../../store/todoAnalysis'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createTodoRoutes } from './todo'

const deviceName = 'Planning device'
const send = (body: object, method = 'POST') => ({
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})
const task = (id: string) => ({ id, title: id, status: 'notStarted', body: 'Example task', checklist: [], importance: null, dueDateTime: null })

describe('Todo suggestion endpoints', () => {
    it('requires a matching destination, shares page sync, isolates accounts and reversibly folds duplicates', async () => {
        const saved = process.env.HAPI_TODO_PLANNING_DEVICE_NAME
        const auto = process.env.HAPI_TODO_AUTO_ANALYSIS
        process.env.HAPI_TODO_PLANNING_DEVICE_NAME = deviceName
        delete process.env.HAPI_TODO_AUTO_ANALYSIS
        const store = new Store(':memory:')
        const tasks = [task('first'), task('second'), task('third')]
        const connector = {
            listLists: mock(async () => [{ id: 'work', displayName: 'Work' }]),
            listTasks: async () => {
                await Bun.sleep(10)
                return { tasks, nextCursor: null }
            },
            getTask: mock(async () => tasks[0]),
            completeTask: mock(async () => {}),
        }
        const assistant = mock(async () => ({
            ok: true, text: JSON.stringify({ suggestions: [[1, 2], [2, 3]].map(ids => ({
                kind: 'duplicate', tasks: ids, title: 'Compare tasks', reason: 'Same scope',
            })) }),
        }))
        let machineId = 'device'
        const engine = {
            getMachinesByNamespace: () => [{ id: machineId, active: true, metadata: {
                displayName: deviceName, capabilities: [MACHINE_CAPABILITIES.TodoAssistant],
            } }],
            todoAssistant: assistant,
        } as unknown as SyncEngine
        const services: { stop(): void }[] = []
        function makeApp(accountKey: string) {
            const app = new Hono<WebAppEnv>()
            app.use('*', async (c, next) => {
                c.set('namespace', c.req.header('X-Owner') ?? 'owner')
                await next()
            })
            return app.route('/api/todo', createTodoRoutes(store, () => engine, {
                namespace: 'owner', accountKey, connector,
                onAnalysisReady(service) { services.push(service); service.start() },
            }))
        }
        const app = makeApp('personal')
        const other = makeApp('second')
        const route = '/api/todo/analysis'
        const path = '/api/todo/suggestions'
        const suggestions = async () => (await (await app.request(path)).json() as { suggestions: Suggestion[] }).suggestions
        const configure = (enabled: boolean) => app.request(route, send({ deviceName, enabled, machineId }, 'PATCH'))
        try {
            expect(await (await app.request(route)).json()).toMatchObject({ enabled: false, machineId, intervalHours: 24 })
            for (const body of [{}, { intervalHours: 0 }, { intervalHours: 2.5 }, { intervalHours: '24' }, { intervalHours: 25 }]) {
                expect((await app.request(route, send(body, 'PATCH'))).status).toBe(400)
            }
            expect(await (await app.request(route, send({ intervalHours: 6 }, 'PATCH'))).json())
                .toMatchObject({ enabled: false, intervalHours: 6, nextRunAt: null })
            expect(await (await other.request(route)).json()).toMatchObject({ intervalHours: 24 })
            expect((await app.request(route + '/refresh', send({}))).status).toBe(409)
            expect((await app.request(route + '/refresh', send({ deviceName }))).status).toBe(409)
            expect((await app.request(route, send({ deviceName: 'another', machineId, enabled: true }, 'PATCH'))).status).toBe(409)
            expect(connector.listLists).not.toHaveBeenCalled()
            await Promise.all([configure(true), app.request('/api/todo/overview/sync', send({}))])
            expect(connector.listLists).toHaveBeenCalledTimes(1)
            expect(assistant).toHaveBeenCalledTimes(1)
            const saved = await (await app.request(route, send({ intervalHours: 24 }, 'PATCH'))).json() as {
                enabled: boolean; intervalHours: number; nextRunAt: number; lastRunAt: number
            }
            expect(saved).toMatchObject({ enabled: true, intervalHours: 24 })
            expect(saved.nextRunAt - saved.lastRunAt).toBe(86400_000)
            expect(assistant).toHaveBeenCalledTimes(1)
            const [one, two] = await suggestions()
            const update = (id: string, body: object) => app.request(path + '/' + id, send(body))
            expect((await update(one.id, { action: 'collapse', primary: { listId: 'other', taskId: 'first' } })).status).toBe(409)
            expect((await update(one.id, { action: 'collapse', primary: one.tasks[1] })).status).toBe(200)
            expect((await update(two.id, { action: 'collapse' })).status).toBe(409)
            expect((await suggestions())[0]).toMatchObject({ status: 'collapsed', primary: one.tasks[1] })
            await update(one.id, { action: 'undo' })
            expect((await suggestions())[0].status).toBe('open')
            await update(one.id, { action: 'ignore' })
            await update(two.id, { action: 'accept' })
            await app.request('/api/todo/overview/sync', send({}))
            expect(assistant).toHaveBeenCalledTimes(1)
            expect((await suggestions()).map(s => s.status)).toEqual(['ignored', 'accepted'])
            expect(await (await other.request(path)).json()).toEqual({ suggestions: [] })
            expect((await app.request(path, { headers: { 'X-Owner': 'stranger' } })).status).toBe(404)
            expect((await other.request(path + '/' + one.id, send({ action: 'undo' }))).status).toBe(409)
            await configure(false)
            tasks[1].status = 'completed'
            await app.request('/api/todo/overview/sync', send({}))
            expect(await suggestions()).toEqual([])
            expect(connector.completeTask).not.toHaveBeenCalled()
            await configure(true)
            machineId = 'replacement'
            tasks[0].body = 'This should not be forwarded to the replacement'
            await app.request('/api/todo/overview/sync', send({}))
            expect(await (await app.request(route)).json()).toMatchObject({
                enabled: false, machineId, error: 'destination', running: false, nextRunAt: null,
            })
            const stale = { deviceName, machineId: 'device' }
            expect((await app.request(route + '/refresh', send(stale))).status).toBe(409)
            expect((await app.request(route, send({ ...stale, enabled: true }, 'PATCH'))).status).toBe(409)
            expect(assistant).toHaveBeenCalledTimes(1)
            await Promise.all([configure(true), app.request('/api/todo/overview/sync', send({}))])
            expect(assistant).toHaveBeenCalledTimes(2)
        } finally {
            for (const service of services) service.stop()
            store.close()
            if (saved === undefined) delete process.env.HAPI_TODO_PLANNING_DEVICE_NAME
            else process.env.HAPI_TODO_PLANNING_DEVICE_NAME = saved
            if (auto === undefined) delete process.env.HAPI_TODO_AUTO_ANALYSIS
            else process.env.HAPI_TODO_AUTO_ANALYSIS = auto
        }
    })
})
