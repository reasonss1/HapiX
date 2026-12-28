import type { Hono } from 'hono'
import { z } from 'zod'
import type { TodoOverviewStore, TodoSnapshot } from '../../store/todoOverview'
import { todoWorkspaceScope, type TodoWorkspaceStore } from '../../store/todoWorkspace'
import type { SyncEngine } from '../../sync/syncEngine'
import { TodoAnalysis } from '../todoAnalysis'
import { runTodoAssistant } from '../todoAssistant'
import type { WebAppEnv } from '../middleware/auth'
import { TodoMcpError, type TodoMcp, type TodoSourceTask } from '../todoMcp'

type AnalysisOptions = {
    getEngine(): SyncEngine | null
    workspace: TodoWorkspaceStore
    onReady?: (service: { start(): void; stop(): void }) => void
}
const action = z.object({
    action: z.enum(['ignore', 'accept', 'collapse', 'undo']),
    primary: z.object({ listId: z.string().max(512), taskId: z.string().max(512) }).strict().optional(),
}).strict()
const target = z.object({
    deviceName: z.string().trim().min(1).max(256).optional(),
    machineId: z.string().min(1).max(512).optional(),
}).strict()
const interval = z.union([z.literal(1), z.literal(6), z.literal(12), z.literal(24)])
const settings = target.extend({ enabled: z.boolean().optional(), intervalHours: interval.optional() })
    .refine(value => value.enabled !== undefined || value.intervalHours !== undefined)

type Connector = Pick<TodoMcp, 'listLists' | 'listTasks'>
const groupName = z.object({ name: z.string().trim().min(1).max(100) }).strict()
const listGroup = z.object({ groupId: z.string().uuid().nullable() }).strict()

async function readList(connector: Connector, listId: string, stopped: () => boolean): Promise<TodoSourceTask[]> {
    const tasks = new Map<string, TodoSourceTask>()
    const seen = new Set<string>()
    let cursor: string | undefined
    do {
        if (stopped()) throw new TodoMcpError('todo_unavailable')
        const page = await connector.listTasks(listId, cursor, { fresh: true })
        for (const task of page.tasks) tasks.set(task.id, task)
        cursor = page.nextCursor ?? undefined
        if (cursor && seen.has(cursor)) throw new TodoMcpError('todo_unavailable')
        if (cursor) seen.add(cursor)
    } while (cursor)
    return [...tasks.values()]
}

export function registerTodoOverviewRoutes(
    app: Hono<WebAppEnv>,
    store: TodoOverviewStore,
    namespace: string,
    connector: Connector,
    accountKey: string,
    options: AnalysisOptions
) {
    let inFlight: Promise<TodoSnapshot> | undefined
    let revision = 0
    let stopped = false
    const getSnapshot = () => store.getSnapshot(namespace, accountKey)
    const getGroups = () => store.listGroups(namespace, accountKey)

    async function collectSnapshot(): Promise<TodoSnapshot> {
        const lists = [...new Map((await connector.listLists({ fresh: true })).map((list) => [list.id, list])).values()]
        const entries: Array<[string, TodoSourceTask[]]> = []
        for (let index = 0; index < lists.length; index += 4) {
            const batch = await Promise.allSettled(lists.slice(index, index + 4)
                .map(async ({ id }) => [id, await readList(connector, id, () => stopped)] as const))
            for (const result of batch) {
                if (result.status === 'rejected') throw result.reason
                const [id, tasks] = result.value
                entries.push([id, tasks])
            }
        }
        return { lists, tasks: Object.fromEntries(entries), syncedAt: Date.now() }
    }

    async function syncSnapshot() {
        let snapshot: TodoSnapshot
        let readRevision: number
        do {
            readRevision = revision
            snapshot = await collectSnapshot()
        } while (readRevision !== revision)
        if (stopped) throw new TodoMcpError('todo_unavailable')
        store.saveSnapshot(namespace, accountKey, snapshot)
        return snapshot
    }

    function sync() {
        inFlight ??= syncSnapshot().finally(() => { inFlight = undefined })
        return inFlight
    }

    const scope = todoWorkspaceScope(namespace, accountKey)
    const deviceName = process.env.HAPI_TODO_PLANNING_DEVICE_NAME?.trim() || null
    const analysis = new TodoAnalysis({
        scope, store: store.analysis, sync, deviceName,
        enabledByDefault: process.env.HAPI_TODO_AUTO_ANALYSIS === '1',
        resolveMachineId: () => {
            // Retain the identity of a known offline device for scheduled retry.
            const matches = options.getEngine()?.getMachinesByNamespace(namespace)
                .filter(machine => machine.metadata?.displayName === deviceName)
            return matches?.length === 1 ? matches[0].id : null
        },
        okr: () => options.workspace.okr(scope),
        analyze: (prompt, device, signal) => runTodoAssistant(options.getEngine(), namespace, prompt, device, 'background', signal),
    })
    options.onReady?.({
        start: () => analysis.start(),
        stop: () => { stopped = true; analysis.stop() },
    })
    app.get('/analysis', c => c.json(analysis.status()))
    app.patch('/analysis', async c => {
        const body = settings.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid settings' }, 400)
        if (body.data.enabled && !analysis.authorize(body.data.deviceName, body.data.machineId)) {
            return c.json({ error: 'Check the planning device', code: 'todo_plan_device_changed' }, 409)
        }
        if (body.data.intervalHours !== undefined) analysis.setIntervalHours(body.data.intervalHours)
        if (body.data.enabled !== undefined) analysis.enable(body.data.enabled)
        return c.json(analysis.status())
    })
    app.post('/analysis/refresh', async c => {
        const body = target.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid request' }, 400)
        if (!analysis.authorize(body.data.deviceName, body.data.machineId)) {
            return c.json({ error: 'Check the planning device', code: 'todo_plan_device_changed' }, 409)
        }
        analysis.refresh()
        return c.json(analysis.status(), 202)
    })

    const list = () => ({ suggestions: store.analysis.suggestions(scope) })
    app.get('/suggestions', c => c.json(list()))
    app.post('/suggestions/:id', async c => {
        const body = action.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid action' }, 400)
        if (!store.analysis.act(scope, c.req.param('id'), body.data.action, body.data.primary)) {
            return c.json({ error: 'Suggestion unavailable' }, 409)
        }
        return c.json(list())
    })

    app.get('/overview', c => c.json({ snapshot: getSnapshot() }))
    app.post('/overview/sync', async c => {
        const snapshot = await sync()
        analysis.observe(snapshot)
        return c.json({ snapshot })
    })
    app.get('/overview/groups', (c) => c.json({ groups: getGroups() }))
    app.post('/overview/groups', async (c) => {
        const body = groupName.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid group name' }, 400)
        store.createGroup(namespace, accountKey, body.data.name)
        return c.json({ groups: getGroups() }, 201)
    })
    app.patch('/overview/groups/:groupId', async (c) => {
        const body = groupName.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid group name' }, 400)
        if (!store.renameGroup(namespace, accountKey, c.req.param('groupId'), body.data.name)) {
            return c.json({ error: 'Group not found' }, 404)
        }
        return c.json({ groups: getGroups() })
    })
    app.delete('/overview/groups/:groupId', (c) => {
        if (!store.deleteGroup(namespace, accountKey, c.req.param('groupId'))) return c.json({ error: 'Group not found' }, 404)
        return c.json({ groups: getGroups() })
    })
    app.put('/overview/groups/lists/:listId', async (c) => {
        const body = listGroup.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid group' }, 400)
        const listId = c.req.param('listId')
        if (!getSnapshot()?.lists.some((list) => list.id === listId)) return c.json({ error: 'List not found' }, 404)
        if (!store.moveList(namespace, accountKey, listId, body.data.groupId)) return c.json({ error: 'Group not found' }, 404)
        return c.json({ groups: getGroups() })
    })

    return (listId: string, taskId: string) => {
        revision += 1
        store.markTaskCompleted(namespace, accountKey, listId, taskId)
        analysis.completed({ listId, taskId })
    }
}
