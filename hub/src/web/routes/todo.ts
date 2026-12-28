import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { classifyKind, isObject, MACHINE_CAPABILITIES } from '@hapi/protocol'
import { extractAssistantPlainText, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import { resolvePeerSpawnConfig } from '@hapi/protocol/peerSpawnDefaults'
import type { TodoPlan } from '@hapi/protocol/todoPlanning'
import { z } from 'zod'
import { readPeerSpawnDefaults } from '../../config/peerSpawnDefaults'
import type { Store } from '../../store'
import type { TodoAssignmentRecord } from '../../store/todoAssignments'
import { todoWorkspaceScope, type TodoRole } from '../../store/todoWorkspace'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { TodoMcp, TodoMcpError, type TodoSourceTask } from '../todoMcp'
import { assignmentTarget, externalId, registerTodoBatches, TodoActionError } from './todoBatches'
import { registerTodoOverviewRoutes } from './todoOverview'
import { registerTodoWorkspaceRoutes } from './todoWorkspace'
import { registerTodoPlanningRoutes } from './todoPlanning'

const delivery = z.object({
    requestId: z.string().uuid(),
    notes: z.string().trim().max(6000).optional(),
})
const roleId = z.string().uuid()
const assignBody = delivery.extend({
    ...assignmentTarget.shape,
    planId: z.string().uuid(),
    primaryRoleId: roleId.optional(),
    collaborators: z.array(assignmentTarget.extend({ roleId }).strict()).max(8).default([]),
}).strict()
const continueBody = delivery.extend({ notes: z.string().trim().min(1).max(6000) }).strict()
const resultBody = z.object({ messageId: z.string().min(1).max(128) }).strict()

type Phase = 'queued' | 'assigned' | 'running' | 'waiting' | 'ready' | 'offline' | 'indeterminate' | 'failed' | 'completed' | 'released'

function progressFrom(value: Record<string, unknown>, turn: string) {
    const input = isObject(value.input) ? value.input : null
    const plan = value.type === 'plan_update' ? value.plan : value.name === 'update_plan' ? input?.plan : null
    if (!Array.isArray(plan) || !plan.length ||
        value.turn_id !== turn && value.turnId !== turn && value.callId !== 'codex-plan-state:' + turn) return null
    const steps = plan.filter((step) => isObject(step) && typeof step.step === 'string')
    if (!steps.length) return null
    const current = steps.find((step) => step.status === 'in_progress')?.step
    return {
        completed: steps.filter((step) => step.status === 'completed').length,
        total: steps.length,
        current: typeof current === 'string' ? current.slice(0, 500) : null,
    }
}

function inspectAssignment(store: Store, namespace: string, engine: SyncEngine | null, assignment: TodoAssignmentRecord, includeResults = false) {
    const { sessionId, localId, updatedAt, completedAt, releasedAt, result, resultMessageId } = assignment
    const session = engine?.getSessionByNamespace(sessionId, namespace)
    const delivery = store.messages.lookupQueuedMessage(sessionId, localId)
    const message = delivery.status === 'invoked' ? delivery.message : null
    const invocation = message?.invokedAt
    const storedMetadata = session?.metadata ?? store.sessions.getSessionByNamespace(sessionId, namespace)?.metadata
    const turns = isObject(storedMetadata) ? storedMetadata.conversationHistoryTurns : null
    const turn = isObject(turns) && typeof turns[localId] === 'string' ? turns[localId] : undefined
    const results: Array<{ id: string; text: string; createdAt: number; selectable: boolean }> = []
    let latestProgress: ReturnType<typeof progressFrom> = null
    let progressAt = 0
    let replyAt = 0
    let successfulAt: number | null = null
    let failed = false
    let latestReply: ((typeof results)[number] & { final: boolean }) | null = null

    if (turn && message && invocation != null && (includeResults || (completedAt === null && releasedAt === null))) {
        const rows = store.messages.getMessagesAfterSeq(sessionId, message.seq)
        for (const row of rows) {
            if (row.seq <= message.seq) continue
            const envelope = unwrapRoleWrappedRecordEnvelope(row.content)
            if (envelope?.role !== 'agent' && envelope?.role !== 'assistant') continue
            const content = envelope.content
            if (!isObject(content) || content.type !== 'codex' || !isObject(content.data)) continue
            const data = content.data
            const progress = progressFrom(data, turn)
            if (progress && row.createdAt >= progressAt) {
                latestProgress = progress
                progressAt = row.createdAt
            }
            if (data.turn_id !== turn && data.turnId !== turn) continue
            // Both Codex launchers emit this only for a successfully completed live turn.
            if (data.type === 'turn_duration' && data.flavor === 'codex') {
                successfulAt = Math.max(successfulAt ?? 0, row.createdAt)
                failed = false
            } else if (data.type === 'task_failed' || data.type === 'turn_aborted') {
                failed = true
                successfulAt = null
            }
            const text = extractAssistantPlainText(content)?.trim()
            if (text) {
                replyAt = Math.max(replyAt, row.createdAt)
                const final = data.phase === 'final_answer'
                const interim = data.phase === 'commentary' || data.phase === 'partial_answer'
                const reply = { id: row.id, text: text.slice(0, 12_000), createdAt: row.createdAt, selectable: !interim }
                if (includeResults) results.push(reply)
                if (final || !interim && !latestReply?.final) latestReply = { ...reply, final }
            }
        }
    }

    let phase: Phase = 'assigned'
    let pendingReason: string | undefined
    if (completedAt !== null) phase = 'completed'
    else if (releasedAt !== null) phase = 'released'
    else if (successfulAt !== null) phase = 'ready'
    else if (assignment.spawnMachineId && delivery.status === 'absent' && !session?.active) {
        phase = assignment.spawnDispatchedAt == null ? 'failed' : session?.metadata?.hostPid ? 'offline' : 'indeterminate'
    }
    else if (!session?.active) phase = 'offline'
    else if (failed) phase = 'failed'
    else if (delivery.status === 'absent') phase = 'failed'
    else if (delivery.status === 'indeterminate' || delivery.status === 'dispatching') phase = 'indeterminate'
    else if (delivery.status === 'queued') phase = 'queued'
    else if (message && invocation != null) {
        const active = session.activeTurnStartedAt != null
            && session.activeTurnStartedAt >= message.createdAt && session.activeTurnStartedAt <= invocation
        const pending = Object.values(session.agentState?.requests ?? {}).find((request) =>
            request.createdAt == null ? active : request.createdAt >= invocation)
        if (pending) {
            phase = 'waiting'
            const args = isObject(pending.arguments) ? pending.arguments : {}
            const question = Array.isArray(args.questions) && isObject(args.questions[0]) ? args.questions[0] : args
            const detail = classifyKind(pending.tool) === 'input' ? question.question ?? question.prompt : args.description
            pendingReason = (typeof detail === 'string' && detail.trim() ? detail.trim() : pending.tool).slice(0, 500)
        } else if (session.thinking && active) phase = 'running'
    }

    return {
        view: {
            id: assignment.id,
            sessionId,
            phase,
            updatedAt: Math.max(updatedAt, progressAt, replyAt, invocation ?? 0, successfulAt ?? 0),
            progress: latestProgress,
            result: completedAt !== null || successfulAt !== null ? result : null,
            resultMessageId: completedAt !== null || successfulAt !== null ? resultMessageId : null,
            pendingReason,
        },
        results: results.sort((a, b) => b.createdAt - a.createdAt).slice(0, 10)
            .map((reply) => ({ ...reply, selectable: phase === 'ready' && reply.selectable })),
        successfulAt, failed,
        latestReply: successfulAt !== null ? latestReply : null,
        turn,
    }
}

function messageFor(task: TodoSourceTask, notes?: string, plan?: TodoPlan, goal?: string) {
    const checklist = task.checklist.map((item) => (item.isChecked ? '[x] ' : '[ ] ') + item.displayName)
    return [
        'Please work on the following Microsoft To Do task in this session and report the result here.',
        'Leave the Microsoft To Do completion state for me to confirm.',
        'Task: ' + task.title.slice(0, 1000),
        goal,
        task.body?.slice(0, 12_000),
        ...checklist.slice(0, 40).map((entry) => entry.slice(0, 500)),
        plan && `Confirmed work plan\n\nScope:\n${plan.scope}\n\nSteps:\n${plan.steps}\n\nAcceptance criteria:\n${plan.acceptance}`,
        notes && 'Additional instructions: ' + notes,
    ].filter(Boolean).join('\n\n')
}

export function createTodoRoutes(store: Store, getEngine: () => SyncEngine | null, config: {
    namespace: string
    connector: Pick<TodoMcp, 'listLists' | 'listTasks' | 'getTask' | 'completeTask'>
    accountKey?: string
    onAnalysisReady?: (service: { start(): void; stop(): void }) => void
    dataDir?: string
    onBatchReady?: (service: { start(): void; stop(): void }) => void
} | null) {
    const app = new Hono<WebAppEnv>()
    const assignments = store.todoAssignments
    const inFlight = new Map<string, Promise<void>>()
    const launching = new Map<string, Promise<void>>()
    const completing = new Set<string>()

    async function deliver(engine: SyncEngine, assignment: TodoAssignmentRecord) {
        const { id, sessionId, localId, text } = assignment
        const current = assignments.byId(storageNamespace, id)
        if (!current || current.completedAt !== null || current.releasedAt !== null || completing.has(id)) return
        if (store.messages.getLocalMessageStates(sessionId, [localId]).length) return
        let work = inFlight.get(id)
        if (!work) {
            work = engine.sendMessage(sessionId, { localId, text, deliveryMode: 'queue', sentFrom: 'webapp' })
                .finally(() => inFlight.delete(id))
            inFlight.set(id, work)
        }
        try {
            await work
        } catch (error) {
            if (!store.messages.getLocalMessageStates(sessionId, [localId]).length) throw error
        }
    }

    app.get('/status', (c) => {
        c.header('Cache-Control', 'no-store')
        return c.json({ available: config !== null && c.get('namespace') === config.namespace })
    })
    if (!config) return app
    const { connector, namespace, dataDir } = config
    const workspaceScope = todoWorkspaceScope(namespace, config.accountKey)
    // Scope persisted To Do records to the connector account. Sessions, RPCs and
    // permission checks continue to use the authenticated HapiX namespace.
    const storageNamespace = store.todoPlans.scope(namespace, config.accountKey)
    const normalLimit = bodyLimit({ maxSize: 49_152 })
    const batchLimit = bodyLimit({ maxSize: 1_048_576 })
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.get('namespace') !== namespace) return c.json({ error: 'Todo unavailable' }, 404)
        const limit = /\/(batches(?:\/preview)?|bulk-complete|assistant\/okr)$/.test(c.req.path) ? batchLimit : normalLimit
        return limit(c, next)
    })
    app.onError((error, c) => {
        if (error instanceof TodoActionError) return c.json({ error: error.code, code: error.code }, 409)
        if (error instanceof TodoMcpError) {
            return c.json({ error: error.code, code: error.code }, error.code === 'todo_missing' ? 404 : 503)
        }
        return c.json({ error: 'Todo request failed', code: 'todo_unavailable' }, 503)
    })

    const markOverviewCompleted = registerTodoOverviewRoutes(app, store.todoOverview, namespace, connector, config.accountKey ?? 'default',
        { getEngine, workspace: store.todoWorkspace, onReady: config.onAnalysisReady })

    const taskRoute = '/lists/:listId/tasks/:taskId'
    app.use('/lists/:listId/*', async (c, next) => {
        if (!externalId.safeParse(c.req.param('listId')).success) return c.json({ error: 'Invalid list ID' }, 400)
        return await next()
    })
    app.use(taskRoute, async (c, next) => {
        if (!externalId.safeParse(c.req.param('taskId')).success) return c.json({ error: 'Invalid task ID' }, 400)
        return await next()
    })
    app.use(taskRoute + '/*', async (c, next) => {
        if (c.req.method !== 'GET' && assignments.batches.pending(workspaceScope, {
            listId: c.req.param('listId')!, taskId: c.req.param('taskId')!,
        })) return c.json({ error: 'Batch dispatch pending', code: 'task_conflict' }, 409)
        if (!externalId.safeParse(c.req.param('taskId')).success) return c.json({ error: 'Invalid task ID' }, 400)
        return await next()
    })

    registerTodoPlanningRoutes(app, taskRoute, { store, namespace, getEngine, devicePath, accountKey: config.accountKey })

    registerTodoWorkspaceRoutes(app, taskRoute, { store, namespace, getEngine, accountKey: config.accountKey, connector })

    function goalFor({ listId, taskId }: { listId: string; taskId: string }) {
        const { objectives, keyResults, links } = store.todoWorkspace.okr(workspaceScope)
        const link = links.find((entry) => entry.listId === listId && entry.taskId === taskId)
        const result = link && keyResults.find((entry) => entry.id === link.keyResultId)
        const objective = result && objectives.find((entry) => entry.id === result.objectiveId)
        if (!result || !objective) return undefined
        return [
            'Objective: ' + objective.title,
            'Key result: ' + result.title,
            objective.period && 'Period: ' + objective.period,
            result.metric && 'Target: ' + result.metric.target + result.metric.unit,
        ].filter(Boolean).join('\n')
    }

    const requireBatchSlot = registerTodoBatches(app, {
        store, namespace, scope: workspaceScope, storageNamespace, getEngine, connector, devicePath,
        launch, complete: completeTask, onReady: config.onBatchReady, context: goalFor,
        completing: ({ listId, taskId }) => completing.has(JSON.stringify([listId, taskId])),
        busy: (record) => {
            if (inFlight.has(record.id) || launching.has(record.id)) return true
            const detail = inspectAssignment(store, namespace, getEngine(), record)
            // Losing a session heartbeat is not evidence that delivery or work stopped.
            return !detail.failed && !['ready', 'completed', 'released', 'failed'].includes(detail.view.phase)
        },
        message: (task, item) => {
            const plan = store.todoPlans.confirmedById([storageNamespace, item.listId, item.taskId], item.planId)
            if (!plan) throw new TodoActionError('todo_plan_required')
            return messageFor(task, item.notes, plan.plan, goalFor(item))
        },
    })

    function withAssignment(listId: string, task: TodoSourceTask) {
        return { ...task, assignment: inspectTaskAssignments(listId, task.id)?.view ?? null }
    }

    function inspectCurrentAssignment(record: TodoAssignmentRecord, includeResults = false) {
        const engine = getEngine()
        const detail = inspectAssignment(store, namespace, engine, record, includeResults)
        if (!detail.latestReply || record.resultMessageId || record.completedAt !== null || record.releasedAt !== null || completing.has(record.id)) {
            return detail
        }
        const reply = detail.latestReply
        const updated = assignments.linkResult(record, reply.id, reply.text)
        return updated ? { ...detail, view: { ...detail.view, result: reply.text, resultMessageId: reply.id, updatedAt: Math.max(detail.view.updatedAt, updated.updatedAt) } } : detail
    }

    function inspectParticipant(record: TodoAssignmentRecord, view = inspectCurrentAssignment(record).view) {
        return record.roleId && record.roleName ? {
            ...view, primary: record.primaryAssignment === 1,
            role: { id: record.roleId, name: record.roleName, description: record.roleDescription ?? '' },
        } : null
    }

    function inspectTaskAssignments(listId: string, taskId: string, includeResults = false) {
        const [primary, ...others] = assignments.listCurrentForTask(storageNamespace, listId, taskId)
        if (!primary) return null
        const detail = inspectCurrentAssignment(primary, includeResults)
        const participants = [inspectParticipant(primary, detail.view), ...others.map((record) => inspectParticipant(record))]
            .filter((participant) => participant !== null)
        const inProgress: Phase[] = ['waiting', 'failed', 'offline', 'indeterminate', 'running', 'queued', 'assigned']
        const phase = detail.view.phase === 'completed' || detail.view.phase === 'released'
            ? detail.view.phase
            : inProgress.find((status) => participants.some(({ phase }) => phase === status)) ?? detail.view.phase
        const actor = participants.find((item) => item.phase === phase)
        const attention = ['waiting', 'failed', 'offline', 'indeterminate'].includes(phase)
            ? actor?.sessionId ?? primary.sessionId
            : undefined
        return {
            ...detail, participants, planId: primary.planId,
            results: phase === 'ready' ? detail.results : detail.results.map((reply) => ({ ...reply, selectable: false })),
            view: {
                ...detail.view, phase, attentionSessionId: attention,
                result: phase === 'ready' || phase === 'completed' ? detail.view.result : null,
                resultMessageId: phase === 'ready' || phase === 'completed' ? detail.view.resultMessageId : null,
                pendingReason: actor?.pendingReason ?? detail.view.pendingReason,
                progress: actor ? actor.progress : detail.view.progress,
                batchId: assignments.batches.batchForSession(workspaceScope, primary.sessionId),
                updatedAt: Math.max(detail.view.updatedAt, ...participants.map(({ updatedAt }) => updatedAt)),
            },
        }
    }

    app.get('/lists', async (c) => c.json({ lists: await connector.listLists() }))
    app.get('/assignments', (c) => c.json({
        assignments: assignments.list(storageNamespace).map((record) => {
            const detail = inspectTaskAssignments(record.listId, record.taskId)
            return {
                listId: record.listId,
                taskId: record.taskId,
                ...(detail?.view ?? inspectCurrentAssignment(record).view),
                participantSessionIds: detail?.participants.map(({ sessionId }) => sessionId) ?? [],
            }
        }),
    }))
    app.get('/lists/:listId/tasks', async (c) => {
        const listId = c.req.param('listId')
        const cursor = c.req.query('cursor')
        if (cursor !== undefined && !/^(?:skip:\d{1,7}|token:.{1,3000})$/.test(cursor)) {
            return c.json({ error: 'Invalid cursor' }, 400)
        }
        const { tasks, nextCursor } = await connector.listTasks(listId, cursor)
        return c.json({ tasks: tasks.map((task) => withAssignment(listId, task)), nextCursor })
    })
    app.get(taskRoute, async (c) => {
        const { listId, taskId } = c.req.param()
        const task = await connector.getTask(listId, taskId)
        const detail = inspectTaskAssignments(listId, taskId, true)
        const confirmedPlan = detail?.planId
            ? store.todoPlans.confirmedById([storageNamespace, listId, taskId], detail.planId)?.plan ?? null
            : null
        return c.json({ task: { ...task, assignment: detail?.view ?? null }, results: detail?.results ?? [], participants: detail?.participants ?? [], confirmedPlan })
    })

    function getAvailableSession(engine: SyncEngine, sessionId: string, ignoreLocalId?: string) {
        const session = engine.getSessionByNamespace(sessionId, namespace)
        if (!session?.active || session.metadata?.flavor !== 'codex' || session.thinking
            || session.metadata.lifecycleState === 'archived' || session.metadata.supersededBySessionId
            || session.agentState?.controlledByUser === true
            || Object.keys(session.agentState?.requests ?? {}).length > 0) return null
        const queued = store.messages.getUninvokedLocalMessages(sessionId, { deliverableOnly: true })
        if (queued.some((message) => message.localId !== ignoreLocalId)) return null
        return session
    }

    function devicePath(engine: SyncEngine, machineId: string, requestedPath?: string): string {
        const machine = engine.getMachineByNamespace(machineId, namespace)
        if (!machine?.active || !machine.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.AgentAvailability)) {
            throw new TodoActionError('todo_device_unavailable')
        }
        const metadata = machine.metadata
        const folder = requestedPath ?? metadata.workspaceRoots?.[0] ?? metadata.homeDir
        const isAbsolute = metadata.platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
        if (!folder || !isAbsolute(folder) || /[\u0000\r\n]/.test(folder)) {
            throw new TodoActionError('todo_workspace_unavailable')
        }
        return folder
    }

    async function launch(engine: SyncEngine, assignment: TodoAssignmentRecord) {
        const current = assignments.byId(storageNamespace, assignment.id)
        if (current?.id !== assignment.id || current.releasedAt || current.completedAt || completing.has(current.id)) return
        const { id, sessionId, localId, spawnMachineId, spawnPath } = current
        if (!spawnMachineId || !spawnPath || store.messages.getLocalMessageStates(sessionId, [localId]).length) return
        const existing = launching.get(id)
        if (existing) return await existing

        const work = (async () => {
            const session = engine.getSessionByNamespace(sessionId, namespace)
            if (session?.active) {
                if (session.metadata?.machineId !== spawnMachineId || !getAvailableSession(engine, sessionId, localId)) {
                    throw new TodoActionError('todo_spawn_failed')
                }
                await deliver(engine, current)
                return
            }
            if (current.spawnDispatchedAt != null) return
            const defaults = dataDir ? await readPeerSpawnDefaults(dataDir) : null
            devicePath(engine, spawnMachineId, spawnPath)
            const resolved = resolvePeerSpawnConfig({ agent: 'codex' }, defaults)
            let claimed = false
            const result = await engine.spawnSession(
                spawnMachineId, spawnPath, 'codex', resolved.model, undefined, undefined, 'simple', undefined,
                undefined, resolved.effort, resolved.permissionMode, undefined, undefined, undefined, undefined,
                'remote', namespace, undefined, undefined, {
                    sessionId,
                    claim: () => {
                        if (completing.has(id)) return false
                        claimed = assignments.claimSpawn(current)
                        return claimed
                    },
                },
            )
            if (result.type === 'success') {
                await deliver(engine, current)
            } else if (result.childStarted === false) {
                if (claimed) assignments.resetSpawn(current)
                throw new TodoActionError(result.code === 'outside_workspace_roots' ? 'todo_workspace_unavailable' : 'todo_spawn_failed')
            }
        })().finally(() => launching.delete(id))
        launching.set(id, work)
        await work
    }

    async function launchParticipants(engine: SyncEngine, listId: string, taskId: string) {
        const participants = assignments.listCurrentForTask(storageNamespace, listId, taskId)
        if (participants.length === 1) {
            await launch(engine, participants[0])
        } else {
            await Promise.allSettled(participants.map((participant) => launch(engine, participant)))
        }
    }

    app.post(`${taskRoute}/assign`, async (c) => {
        const { listId, taskId } = c.req.param()
        const parsed = assignBody.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid assignment' }, 400)
        const engine = getEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        if (completing.has(JSON.stringify([listId, taskId]))) return c.json({ error: 'Completion in progress' }, 409)
        const { machineId, path, requestId, notes, planId, primaryRoleId, collaborators } = parsed.data
        const roleIds = [...(primaryRoleId ? [primaryRoleId] : []), ...collaborators.map((item) => item.roleId)]
        if ((collaborators.length && !primaryRoleId) || new Set(roleIds).size !== roleIds.length) {
            return c.json({ error: 'Select a primary role and distinct collaborators' }, 400)
        }
        const groupFingerprint = roleIds.length ? JSON.stringify([primaryRoleId, collaborators]) : null
        const plan = store.todoPlans.confirmedById([storageNamespace, listId, taskId], planId)
        if (!plan) return c.json({ error: 'Confirm a plan first', code: 'todo_plan_required' }, 409)
        const previous = assignments.byTask(storageNamespace, listId, taskId)
        if (previous?.requestId === requestId) {
            if (previous.spawnMachineId !== machineId || previous.planId !== planId || previous.groupFingerprint !== groupFingerprint ||
                (path && previous.spawnPath !== path)) {
                return c.json({ error: 'request_conflict', code: 'request_conflict' }, 409)
            }
            if (!previous.completedAt && !previous.releasedAt && assignments.listCurrentForTask(storageNamespace, listId, taskId).some(
                (entry) => !store.messages.getLocalMessageStates(entry.sessionId, [entry.localId]).length,
            )) {
                const source = await connector.getTask(listId, taskId, { fresh: true })
                if (source.status === 'completed') return c.json({ error: 'Task is complete' }, 409)
                await launchParticipants(engine, listId, taskId)
            }
            return c.json({ assignment: inspectTaskAssignments(listId, taskId)?.view ?? inspectAssignment(store, namespace, engine, previous).view })
        }
        const roles = new Map(store.todoWorkspace.roles(workspaceScope).map((role) => [role.id, role]))
        if (roleIds.some((id) => !roles.has(id))) return c.json({ error: 'Role unavailable' }, 409)
        const directory = devicePath(engine, machineId, path)
        const task = await connector.getTask(listId, taskId, { fresh: true })
        if (task.status === 'completed' || completing.has(JSON.stringify([listId, taskId]))) {
            return c.json({ error: 'Task is complete or syncing' }, 409)
        }
        devicePath(engine, machineId, directory)
        const primaryRole = primaryRoleId ? roles.get(primaryRoleId) : undefined
        if (assignments.batches.pending(workspaceScope, { listId, taskId })) {
            return c.json({ error: 'Batch dispatch pending', code: 'task_conflict' }, 409)
        }
        const assignmentText = messageFor(task, notes, plan.plan, goalFor({ listId, taskId }))
        const textForRole = (role: TodoRole | undefined, primary: boolean) => role
            ? assignmentText + '\n\n' + (primary ? 'Primary role: ' : 'Collaborator role: ') + role.name + '\n' + role.description
            : assignmentText
        const secondary = collaborators.map((entry) => {
            const role = roles.get(entry.roleId)
            return {
                namespace: storageNamespace, listId, taskId, sessionId: randomUUID(), requestId: randomUUID(), planId, role,
                text: textForRole(role, false), spawnMachineId: entry.machineId,
                spawnPath: devicePath(engine, entry.machineId, entry.path),
            }
        })
        const reserved = assignments.reserve({
            namespace: storageNamespace, listId, taskId, sessionId: randomUUID(), requestId, planId,
            text: textForRole(primaryRole, true),
            spawnMachineId: machineId, spawnPath: directory, groupFingerprint, role: primaryRole,
        }, secondary)
        if (reserved.status !== 'ok') return c.json({ error: reserved.status, code: reserved.status }, 409)
        await launchParticipants(engine, listId, taskId)
        return c.json({ assignment: inspectTaskAssignments(listId, taskId)?.view ?? inspectAssignment(store, namespace, engine, reserved.assignment).view })
    })

    app.post(`${taskRoute}/result`, async (c) => {
        const { listId, taskId } = c.req.param()
        const parsed = resultBody.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid result' }, 400)
        const detail = inspectTaskAssignments(listId, taskId, true)
        const assignment = assignments.byTask(storageNamespace, listId, taskId)
        if (!assignment) return c.json({ error: 'Assignment not found' }, 404)
        if (completing.has(assignment.id) || assignment.completedAt || assignment.releasedAt) return c.json({ error: 'Assignment unavailable' }, 409)
        const selected = detail?.results.find(({ id }) => id === parsed.data.messageId)
        if (!selected?.selectable) return c.json({ error: 'Select a result from a finished assignment' }, 409)
        const updated = assignments.linkResult(assignment, selected.id, selected.text)
        if (!updated) return c.json({ error: 'Assignment changed' }, 409)
        return c.json({ assignment: inspectTaskAssignments(listId, taskId)?.view })
    })

    app.post(`${taskRoute}/continue`, async (c) => {
        const { listId, taskId } = c.req.param()
        const parsed = continueBody.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid instructions' }, 400)
        const engine = getEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const assignment = assignments.byTask(storageNamespace, listId, taskId)
        if (!assignment) return c.json({ error: 'Assignment not found' }, 404)
        if (completing.has(assignment.id) || assignment.completedAt || assignment.releasedAt) return c.json({ error: 'Assignment unavailable' }, 409)
        if (assignment.requestId === parsed.data.requestId) {
            if (!store.messages.getLocalMessageStates(assignment.sessionId, [assignment.localId]).length
                && getAvailableSession(engine, assignment.sessionId, assignment.localId)) {
                requireBatchSlot(assignment)
                await deliver(engine, assignment)
            }
            return c.json({ assignment: inspectAssignment(store, namespace, engine, assignment).view })
        }
        const phase = inspectTaskAssignments(listId, taskId)!.view.phase
        if (!['assigned', 'ready'].includes(phase) || !getAvailableSession(engine, assignment.sessionId)) {
            return c.json({ error: 'Assignment is still running or unavailable' }, 409)
        }
        const task = await connector.getTask(listId, taskId, { fresh: true })
        const latest = assignments.byTask(storageNamespace, listId, taskId)
        if (task.status === 'completed' || latest?.id !== assignment.id || completing.has(assignment.id)
            || !getAvailableSession(engine, assignment.sessionId)) {
            return c.json({ error: 'Task or session no longer available' }, 409)
        }
        const plan = assignment.planId ? store.todoPlans.confirmedById([storageNamespace, listId, taskId], assignment.planId) : null
        requireBatchSlot(latest)
        const updated = assignments.continue(latest, parsed.data.requestId, messageFor(task, parsed.data.notes, plan?.plan, goalFor({ listId, taskId })))
        if (updated.status !== 'ok') return c.json({ error: updated.status, code: updated.status }, 409)
        await deliver(engine, updated.assignment)
        return c.json({ assignment: inspectAssignment(store, namespace, engine, updated.assignment).view })
    })

    async function retryFailed(engine: SyncEngine, assignment: TodoAssignmentRecord) {
        if (completing.has(assignment.id)) throw new TodoActionError('task_conflict')
        const current = inspectAssignment(store, namespace, engine, assignment)
        if (current.view.phase !== 'failed') throw new TodoActionError('task_conflict')
        requireBatchSlot(assignment)
        // Re-sending an already consumed local ID would silently do nothing. Keep the
        // session but reserve a fresh turn when the Agent actually reported failure.
        if (current.failed) {
            if (!getAvailableSession(engine, assignment.sessionId)) throw new TodoActionError('todo_session_unavailable')
            const update = assignments.continue(assignment, randomUUID(), assignment.text)
            if (update.status !== 'ok') throw new TodoActionError(update.status)
            await deliver(engine, update.assignment)
            return update.assignment
        }
        if (assignment.spawnMachineId) await launch(engine, assignment)
        else {
            if (!getAvailableSession(engine, assignment.sessionId)) throw new TodoActionError('todo_session_unavailable')
            await deliver(engine, assignment)
        }
        return assignment
    }

    app.post(`${taskRoute}/participants/:assignmentId/retry`, async (c) => {
        const { listId, taskId, assignmentId } = c.req.param()
        const participant = assignments.byId(storageNamespace, assignmentId)
        if (!participant || participant.listId !== listId || participant.taskId !== taskId || !participant.roleId) {
            return c.json({ error: 'Role assignment unavailable' }, 404)
        }
        const engine = getEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        if (completing.has(participant.id) || inspectAssignment(store, namespace, engine, participant).view.phase !== 'failed') {
            return c.json({ error: 'Assignment cannot be retried' }, 409)
        }
        const task = await connector.getTask(listId, taskId, { fresh: true })
        if (task.status === 'completed' || completing.has(participant.id)) {
            return c.json({ error: 'Assignment cannot be retried' }, 409)
        }
        const retried = await retryFailed(engine, participant)
        const current = assignments.byId(storageNamespace, retried.id)
        return current ? c.json({ participant: inspectParticipant(current) }) : c.json({ error: 'Assignment changed' }, 409)
    })

    app.post(`${taskRoute}/retry`, async (c) => {
        const { listId, taskId } = c.req.param()
        const assignment = assignments.byTask(storageNamespace, listId, taskId)
        if (!assignment) return c.json({ error: 'Assignment not found' }, 404)
        const engine = getEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        if (assignment.releasedAt || assignment.completedAt || completing.has(assignment.id)) {
            return c.json({ error: 'Assignment unavailable' }, 409)
        }
        const current = inspectAssignment(store, namespace, engine, assignment).view
        if (current.phase === 'failed') {
            const source = await connector.getTask(listId, taskId, { fresh: true })
            const latest = assignments.byTask(storageNamespace, listId, taskId)
            if (source.status === 'completed' || latest?.id !== assignment.id || latest.releasedAt || latest.completedAt) {
                return c.json({ error: 'Task or assignment changed' }, 409)
            }
            await retryFailed(engine, latest)
        } else if (current.phase === 'offline' || current.phase === 'indeterminate') {
            return c.json({ error: 'Assignment cannot be retried' }, 409)
        }
        return c.json({ assignment: inspectAssignment(store, namespace, engine, assignments.byTask(storageNamespace, listId, taskId) ?? assignment).view })
    })

    function lockTaskAssignments(listId: string, taskId: string) {
        const key = JSON.stringify([listId, taskId])
        if (completing.has(key)) return null
        const current = assignments.listCurrentForTask(storageNamespace, listId, taskId)
        completing.add(key)
        for (const assignment of current) completing.add(assignment.id)
        return { current, unlock: () => {
            for (const assignment of current) completing.delete(assignment.id)
            completing.delete(key)
        } }
    }

    app.post(`${taskRoute}/release`, async (c) => {
        const { listId, taskId } = c.req.param()
        const group = lockTaskAssignments(listId, taskId)
        if (!group) return c.json({ error: 'Assignment update in progress' }, 409)
        try {
            const [assignment] = group.current
            if (!assignment) return c.json({ error: 'Assignment not found' }, 404)
            const engine = getEngine()
            if (!engine) return c.json({ error: 'Not connected' }, 503)
            const current = inspectTaskAssignments(listId, taskId)!.view
            if (group.current.every((record) => record.releasedAt !== null)) return c.json({ assignment: current })
            if (assignment.completedAt !== null) return c.json({ error: 'Assignment unavailable' }, 409)
            const groupRelease = group.current.length > 1
            if (!groupRelease && (inFlight.has(assignment.id) || launching.has(assignment.id))) {
                return c.json({ error: 'Assignment unavailable' }, 409)
            }
            const terminalSource = await connector.getTask(listId, taskId, { fresh: true }).then((task) => task.status === 'completed', (error) => {
                if (error instanceof TodoMcpError && error.code === 'todo_missing') return true
                if (current.phase === 'failed' || current.phase === 'offline') return false
                throw error
            })
            const phase = inspectTaskAssignments(listId, taskId)!.view.phase
            if (!terminalSource && !['failed', 'offline'].includes(phase)
                && !(assignment.spawnMachineId && phase === 'indeterminate')) {
                return c.json({ error: 'Assignment unavailable' }, 409)
            }
            if (!(await Promise.all(group.current.map((record) => stopAssignment(record, 'release')))).every(Boolean)) {
                return c.json({ error: 'Could not confirm the Todo execution has stopped', code: 'todo_stop_unconfirmed' }, 409)
            }
            if (!assignments.finishGroup(storageNamespace, listId, taskId, group.current, 'release')) {
                return c.json({ error: 'Assignment changed' }, 409)
            }
            return c.json({ assignment: inspectTaskAssignments(listId, taskId)?.view })
        } finally {
            group.unlock()
        }
    })

    async function stopAssignment(assignment: TodoAssignmentRecord, mode: 'release' | 'complete') {
        if (assignment.completedAt !== null || assignment.releasedAt !== null) return true
        await inFlight.get(assignment.id)?.catch(() => {})
        const { sessionId, localId } = assignment
        const engine = getEngine()
        const detail = inspectAssignment(store, namespace, engine, assignment, true)
        if (detail.successfulAt !== null || detail.failed) return true
        const queued = store.messages.lookupQueuedMessage(sessionId, localId)
        if (queued.status === 'absent') return true
        if (!engine) return false
        // An offline Runner can still own a turn. Only a definitely queued
        // prompt can be withdrawn without an acknowledgement from that session.
        if (mode === 'release' && queued.status !== 'queued'
            && !engine.getSessionByNamespace(sessionId, namespace)?.active) return false
        try {
            if (queued.status !== 'invoked') {
                let cancelled = await engine.cancelQueuedMessage(sessionId, localId)
                if (mode === 'complete' && cancelled.status === 'busy' && queued.status === 'dispatching') {
                    cancelled = await engine.cancelQueuedMessage(sessionId, localId)
                }
                if (cancelled.status === 'cancelled') {
                    return mode === 'complete' || store.messages.lookupQueuedMessage(sessionId, localId).status === 'absent'
                }
                if (cancelled.status !== 'invoked') return false
            }
            return await engine.abortCodexTurn(sessionId, localId, detail.turn)
        } catch {
            return inspectAssignment(store, namespace, getEngine(), assignment, true).successfulAt !== null
        }
    }

    async function completeTask(listId: string, taskId: string, expectedId?: string) {
        if (assignments.batches.pending(workspaceScope, { listId, taskId })) throw new TodoActionError('task_conflict')
        const group = lockTaskAssignments(listId, taskId)
        if (!group) throw new TodoActionError('task_conflict')
        try {
            if (expectedId && group.current[0]?.id !== expectedId) throw new TodoActionError('task_conflict')
            const task = await connector.getTask(listId, taskId, { fresh: true })
            if (expectedId) {
                // Batch approval must never stop ongoing work or accept a newer follow-up turn.
                const detail = inspectTaskAssignments(listId, taskId)?.view
                if (detail?.id !== expectedId) throw new TodoActionError('task_conflict')
                if (detail.phase === 'completed' && task.status === 'completed') return task
                if (detail.phase !== 'ready') throw new TodoActionError('todo_not_ready')
            } else if (!(await Promise.all(group.current.map((record) => stopAssignment(record, 'complete')))).every(Boolean)) {
                throw new TodoActionError('todo_stop_unconfirmed')
            }
            const engine = getEngine()
            const current = group.current.map((record) => {
                if (record.resultMessageId || record.completedAt !== null || record.releasedAt !== null) return record
                const { latestReply } = inspectAssignment(store, namespace, engine, record, true)
                return latestReply ? assignments.linkResult(record, latestReply.id, latestReply.text) ?? record : record
            })
            if (task.status !== 'completed') await connector.completeTask(listId, taskId)
            const finished = assignments.finishGroup(storageNamespace, listId, taskId, current, 'complete')
            markOverviewCompleted(listId, taskId)
            store.todoWorkspace.updateTask(workspaceScope, listId, taskId, 'completed')
            if (!finished) throw new TodoActionError('task_conflict')
            return withAssignment(listId, { ...task, status: 'completed' })
        } finally {
            group.unlock()
        }
    }

    app.post(`${taskRoute}/complete`, async (c) => {
        const { listId, taskId } = c.req.param()
        return c.json({ task: await completeTask(listId, taskId) })
    })

    return app
}
