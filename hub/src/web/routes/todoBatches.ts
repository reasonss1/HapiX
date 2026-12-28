import type { Hono } from 'hono'
import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { z } from 'zod'
import type { Store } from '../../store'
import type { TodoAssignmentRecord } from '../../store/todoAssignments'
import type { BatchItem, TodoTaskKey } from '../../store/todoBatches'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { TodoMcpError, type TodoMcp, type TodoSourceTask } from '../todoMcp'

export const externalId = z.string().min(1).max(512).regex(/^[A-Za-z0-9_=+.-]+$/)
export const assignmentTarget = z.object({
    machineId: z.string().min(1).max(128),
    path: z.string().trim().min(1).max(4096).refine((value) => !/[\u0000\r\n]/.test(value)).optional(),
})
const key = z.object({ listId: externalId, taskId: externalId }).strict()
const target = key.extend(assignmentTarget.shape)
const taskKey = (item: TodoTaskKey) => JSON.stringify([item.listId, item.taskId])
const distinct = (items: TodoTaskKey[]) => new Set(items.map(taskKey)).size === items.length
const preview = z.object({ items: z.array(target).min(1).max(50).refine(distinct) }).strict()
const submission = z.object({
    requestId: z.string().uuid(),
    items: z.array(target.extend({
        planId: z.string().uuid(),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        notes: z.string().trim().max(6000).optional(),
    })).min(1).max(50).refine(distinct),
    concurrency: z.number().int().min(1).max(10).default(3),
    conflictPolicy: z.enum(['parallel', 'queue']).optional(),
}).strict()
const acceptance = z.object({
    items: z.array(key.extend({ assignmentId: z.string().min(1).max(128) })).min(1).max(50).refine(distinct),
}).strict()

type Target = z.infer<typeof target>
type Resolved = Target & { path: string }
type Service = { start(): void; stop(): void }
type Options = {
    store: Store
    namespace: string
    scope: string
    storageNamespace: string
    getEngine(): SyncEngine | null
    connector: Pick<TodoMcp, 'getTask'>
    devicePath(engine: SyncEngine, machineId: string, requestedPath?: string): string
    busy(record: TodoAssignmentRecord): boolean
    completing(key: TodoTaskKey): boolean
    context(key: TodoTaskKey): string | undefined
    message(task: TodoSourceTask, item: BatchItem): string
    launch(engine: SyncEngine, assignment: TodoAssignmentRecord): Promise<void>
    complete(listId: string, taskId: string, assignmentId: string): Promise<unknown>
    onReady?: (service: Service) => void
}

export class TodoActionError extends Error {
    constructor(readonly code: string) { super(code) }
}

function errorCode(error: unknown) {
    return error instanceof TodoActionError || error instanceof TodoMcpError ? error.code : 'todo_unavailable'
}

function digest(value: unknown) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// Limit both outstanding Graph reads and writes. Preserve input order even on partial failure.
async function parallel<T, R>(items: T[], visit: (item: T) => Promise<R>) {
    const out: R[] = []
    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
        while (next < items.length) {
            const index = next++
            out[index] = await visit(items[index])
        }
    }))
    return out
}

export function registerTodoBatches(app: Hono<WebAppEnv>, options: Options) {
    const { store, namespace, scope, storageNamespace, getEngine, connector, devicePath } = options
    const assignments = store.todoAssignments
    const batches = assignments.batches
    const workers = new Set<string>()
    let timer: ReturnType<typeof setInterval> | undefined
    let stopped = false
    // Restored reservations must not fail while Runners reconnect to a restarted Hub.
    const restored = new Set<string>()
    let reconnectUntil = 0

    function resolve(item: Target): Resolved {
        const engine = getEngine()
        if (!engine) throw new TodoActionError('todo_device_unavailable')
        const { listId, taskId, machineId } = item
        return { listId, taskId, machineId, path: devicePath(engine, machineId, item.path) }
    }

    function folder(item: { machineId: string; path: string }) {
        const windows = getEngine()?.getMachineByNamespace(item.machineId, namespace)?.metadata?.platform === 'win32'
        const path = windows ? win32.resolve(item.path).toLowerCase() : posix.resolve(item.path)
        return JSON.stringify([item.machineId, path])
    }

    function fingerprint(item: Resolved, source: TodoSourceTask) {
        return digest([item.listId, item.taskId, folder(item), source, options.context(item)])
    }

    function conflict(item: TodoTaskKey) {
        if (options.completing(item) || batches.pending(scope, item)) return true
        return assignments.listCurrentForTask(storageNamespace, item.listId, item.taskId)
            .some((record) => record.completedAt === null && record.releasedAt === null)
    }

    // Count active sessions, not spawn requests. A launch consumes its slot before its first await.
    function occupancy(work: BatchItem[], excludeSession?: string) {
        const devices = new Map<string, number>()
        const folders = new Set<string>()
        const counted = new Set<string>()
        function add(item: { machineId: string; path: string; sessionId: string }) {
            if (counted.has(item.sessionId)) return
            counted.add(item.sessionId)
            devices.set(item.machineId, (devices.get(item.machineId) ?? 0) + 1)
            folders.add(folder(item))
        }
        for (const item of work) {
            if (item.status === 'starting') add(item)
            // A retry awaiting its slot has an old reservation, but has not yet delivered work.
            else if (item.assignmentId) counted.add(item.sessionId)
        }
        for (const record of assignments.active(storageNamespace)) {
            if (counted.has(record.sessionId) || record.sessionId === excludeSession) continue
            // Follow-up turns have no spawn target. Keep their reservations
            // even when the Runner reconnects before its sessions do.
            const fallback = record.spawnMachineId && record.spawnPath ? null
                : batches.destination(scope, record.sessionId)
                    ?? getEngine()?.getSessionByNamespace(record.sessionId, namespace)?.metadata
            const machineId = record.spawnMachineId ?? fallback?.machineId
            const path = record.spawnPath ?? fallback?.path
            if (machineId && path && options.busy(record)) add({ machineId, path, sessionId: record.sessionId })
        }
        for (const item of work) if (item.status === 'queued') counted.delete(item.sessionId)
        return { devices, folders, add }
    }

    function conflictingFolders(targets: Resolved[]) {
        const work = batches.work(scope)
        const { folders } = occupancy(work)
        for (const item of work) folders.add(folder(item))
        const conflicts = new Set<string>()
        for (const target of targets) {
            const path = folder(target)
            if (folders.has(path)) conflicts.add(path)
            folders.add(path)
        }
        return conflicts
    }

    app.post('/batches/preview', async (c) => {
        const parsed = preview.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid batch' }, 400)
        const items = await parallel(parsed.data.items, async (item) => {
            const { listId, taskId } = item
            try {
                if (conflict(item)) throw new TodoActionError('task_conflict')
                const resolved = resolve(item)
                const source = await connector.getTask(listId, taskId, { fresh: true })
                if (source.status === 'completed') throw new TodoActionError('todo_task_completed')
                return { ...resolved, fingerprint: fingerprint(resolved, source) }
            } catch (error) {
                return { listId, taskId, error: errorCode(error) }
            }
        })
        const conflicts = conflictingFolders(items.flatMap((item) => 'path' in item ? [item] : []))
        return c.json({ items: items.map((item) => ({ ...item, conflict: 'path' in item && conflicts.has(folder(item)) })) })
    })

    async function launchItem(engine: SyncEngine, item: BatchItem) {
        const { listId, taskId, machineId, path, sessionId, planId } = item
        const existing = assignments.byTask(storageNamespace, listId, taskId)
        let record = existing?.requestId === item.id ? existing : null
        // On restart, the stable item ID doubles as the assignment idempotency key.
        if (record) {
            item.assignmentId = record.id
            if (record.completedAt !== null || record.releasedAt !== null) throw new TodoActionError('task_conflict')
            if (store.messages.getLocalMessageStates(sessionId, [record.localId]).length) return
        }
        devicePath(engine, machineId, path)
        const task = await connector.getTask(listId, taskId, { fresh: true })
        if (stopped) return
        if (task.status === 'completed') throw new TodoActionError('todo_task_completed')
        if (fingerprint(item, task) !== item.fingerprint) throw new TodoActionError('todo_task_changed')
        devicePath(engine, machineId, path)
        if (!record) {
            const outcome = assignments.reserve({
                namespace: storageNamespace, listId, taskId, sessionId, requestId: item.id,
                text: options.message(task, item), planId, spawnMachineId: machineId, spawnPath: path,
            })
            if (outcome.status !== 'ok') throw new TodoActionError(outcome.status)
            record = outcome.assignment
            item.assignmentId = record.id
        }
        await options.launch(engine, record)
        if (!stopped && !store.messages.getLocalMessageStates(sessionId, [record.localId]).length) {
            throw new TodoActionError('todo_delivery_unconfirmed')
        }
    }

    function dispatch(engine: SyncEngine, item: BatchItem) {
        workers.add(item.id)
        void launchItem(engine, item).then(() => {
            if (!stopped) batches.transition(scope, item, 'dispatched')
        }, (error) => {
            if (!stopped) batches.transition(scope, item, 'failed', errorCode(error))
        }).finally(() => {
            workers.delete(item.id)
            if (!stopped) tick()
        })
    }

    function tick() {
        if (stopped) return
        const engine = getEngine()
        if (!engine) return
        const work = batches.work(scope)
        if (!work.length) return
        const { devices, folders, add } = occupancy(work)
        for (const item of work) {
            if (workers.has(item.id)) continue
            if (restored.has(item.id)) {
                if (Date.now() < reconnectUntil && !engine.getMachineByNamespace(item.machineId, namespace)?.active) continue
                restored.delete(item.id)
            }
            if (item.status === 'queued') {
                if ((devices.get(item.machineId) ?? 0) >= item.concurrency) continue
                if (item.conflictPolicy !== 'parallel' && folders.has(folder(item))) continue
                if (!batches.transition(scope, item, 'starting')) continue
                item.status = 'starting'
                add(item)
            }
            dispatch(engine, item)
        }
    }

    options.onReady?.({
        start() {
            if (timer) return
            stopped = false
            reconnectUntil = Date.now() + 30_000
            restored.clear()
            for (const item of batches.work(scope)) restored.add(item.id)
            timer = setInterval(tick, 3_000)
            tick()
        },
        stop() {
            stopped = true
            clearInterval(timer)
            timer = undefined
        },
    })

    app.get('/batches', (c) => c.json({ batches: batches.list(scope) }))
    app.post('/batches', async (c) => {
        const parsed = submission.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid batch' }, 400)
        const { requestId: id, items, concurrency, conflictPolicy } = parsed.data
        const signature = digest(parsed.data)
        const existing = batches.header(scope, id)
        if (existing) {
            if (existing.digest !== signature) return c.json({ error: 'Request changed', code: 'request_conflict' }, 409)
            return c.json({ batch: batches.view(scope, existing) })
        }
        const ready = items.map((item) => {
            try {
                if (conflict(item)) throw new TodoActionError('task_conflict')
                if (!store.todoPlans.confirmedById([storageNamespace, item.listId, item.taskId], item.planId)) {
                    throw new TodoActionError('todo_plan_required')
                }
                // The preview contains an absolute path. If its Runner went offline,
                // retain the reservation so this item alone can be retried.
                if (item.path) return { ...item, path: item.path }
                return { ...item, ...resolve(item) }
            } catch (error) {
                return { ...item, path: item.path ?? '', error: errorCode(error) }
            }
        })
        if (!conflictPolicy && conflictingFolders(ready.filter((item) => !('error' in item))).size) {
            return c.json({ error: 'Confirm shared workspace policy', code: 'todo_batch_conflict' }, 409)
        }
        const header = { id, createdAt: Date.now(), digest: signature, conflictPolicy, concurrency }
        batches.insert(scope, header, ready)
        tick()
        return c.json({ batch: batches.view(scope, header) })
    })

    for (const operation of ['retry', 'cancel'] as const) {
        app.post('/batches/:id/' + operation, async (c) => {
            const parsed = key.safeParse(await c.req.json().catch(() => null))
            if (!parsed.success) return c.json({ error: 'Invalid task' }, 400)
            const header = batches.header(scope, c.req.param('id')!)
            const item = header && batches.item(scope, header.id, parsed.data)
            if (!header || !item) return c.json({ error: 'Batch item not found' }, 404)
            if (item.status !== 'failed' && !(operation === 'cancel' && item.status === 'queued')) {
                return c.json({ error: 'Item already claimed', code: 'task_conflict' }, 409)
            }
            if (operation === 'cancel' && item.assignmentId) {
                const record = assignments.byId(storageNamespace, item.assignmentId)
                if (record && store.messages.getLocalMessageStates(record.sessionId, [record.localId]).length) {
                    return c.json({ error: 'Message already delivered', code: 'task_conflict' }, 409)
                }
                if (record && !assignments.release(record)) return c.json({ error: 'Assignment changed' }, 409)
            }
            if (!batches.transition(scope, item, operation === 'retry' ? 'queued' : 'cancelled')) {
                return c.json({ error: 'Dispatch changed', code: 'task_conflict' }, 409)
            }
            tick()
            return c.json({ batch: batches.view(scope, header) })
        })
    }

    app.post('/bulk-complete', async (c) => {
        const parsed = acceptance.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid tasks' }, 400)
        const items = await parallel(parsed.data.items, async ({ listId, taskId, assignmentId }) => {
            try {
                await options.complete(listId, taskId, assignmentId)
                return { listId, taskId, ok: true }
            } catch (error) {
                return { listId, taskId, ok: false, error: errorCode(error) }
            }
        })
        return c.json({ items })
    })

    // Retries and changes resume a dispatched session directly. Check its
    // policy synchronously immediately before reserving the next turn.
    return function requireBatchSlot(record: TodoAssignmentRecord) {
        const target = batches.destination(scope, record.sessionId)
        if (!target) return
        const { devices, folders } = occupancy(batches.work(scope), record.sessionId)
        if (target.conflictPolicy !== 'parallel' && folders.has(folder(target))) {
            throw new TodoActionError('todo_batch_conflict')
        }
        if ((devices.get(target.machineId) ?? 0) >= target.concurrency) throw new TodoActionError('todo_batch_busy')
    }
}
