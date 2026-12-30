import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import { TODO_ASSISTANT_PROMPT_LIMIT } from '@hapi/protocol/todoPlanning'
import type { SyncEngine } from '../sync/syncEngine'

type Priority = 'manual' | 'batch' | 'background'
type Work = {
    priority: Priority
    run: () => Promise<string>
    resolve: (reply: string) => void
    reject: (error: Error) => void
}

class AssistantQueue {
    private readonly waiting: Work[] = []
    private active = 0
    private nonInteractiveActive = false

    enqueue(priority: Priority, run: Work['run'], signal?: AbortSignal): Promise<string> {
        return new Promise((resolve, reject) => {
            const job = { priority, run, resolve, reject }
            const cancel = () => {
                const at = this.waiting.indexOf(job)
                if (at !== -1) {
                    this.waiting.splice(at, 1)
                    reject(new Error('Planning cancelled'))
                }
            }
            signal?.throwIfAborted()
            signal?.addEventListener('abort', cancel, { once: true })
            job.run = () => {
                signal?.removeEventListener('abort', cancel)
                return run()
            }
            this.waiting.push(job)
            this.dispatch()
        })
    }

    private dispatch(): void {
        // Runner capacity is two. Batch drafts and analysis share one slot so a question
        // can start immediately. The RPC deadline starts here, never while waiting behind
        // up to 49 other drafts. Preserve arrival order within each priority.
        while (this.active < 2 && this.waiting.length) {
            let index = this.waiting.findIndex(job => job.priority === 'manual')
            if (index < 0) {
                if (this.nonInteractiveActive) return
                index = this.waiting.findIndex(job => job.priority === 'batch')
            }
            const [job] = this.waiting.splice(Math.max(0, index), 1)
            this.active++
            if (job.priority !== 'manual') this.nonInteractiveActive = true
            void job.run().then(job.resolve, job.reject).finally(() => {
                this.active--
                if (job.priority !== 'manual') this.nonInteractiveActive = false
                this.dispatch()
            })
        }
    }
}

const queues = new WeakMap<SyncEngine, Map<string, AssistantQueue>>()

// The isolated Codex RPC has one shared capacity per Runner, including Hub archives.
export function enqueueAssistant(
    engine: SyncEngine, machineId: string, priority: Priority, run: Work['run'], signal?: AbortSignal,
): Promise<string> {
    const devices = queues.get(engine) ?? new Map<string, AssistantQueue>()
    queues.set(engine, devices)
    const queue = devices.get(machineId) ?? new AssistantQueue()
    devices.set(machineId, queue)
    return queue.enqueue(priority, run, signal)
}

export function todoAssistantDevice(engine: SyncEngine | null, namespace: string, expectedDevice?: string) {
    const device = process.env.HAPI_TODO_PLANNING_DEVICE_NAME?.trim()
    if (!engine || !device || (expectedDevice !== undefined && expectedDevice !== device)) return null
    const candidates = engine.getMachinesByNamespace(namespace)
        .filter(machine => machine.metadata?.displayName === device)
    const [machine] = candidates
    if (candidates.length !== 1 || !machine.active ||
        !machine.metadata?.capabilities?.includes(MACHINE_CAPABILITIES.TodoAssistant)) return null
    return machine
}

export async function runTodoAssistant(
    engine: SyncEngine | null, namespace: string, prompt: string, expectedDevice?: string,
    priority: Priority = 'manual', signal?: AbortSignal,
): Promise<string> {
    const machine = todoAssistantDevice(engine, namespace, expectedDevice)
    if (!engine || !machine) throw new Error('Planning device unavailable')
    if (!prompt.trim() || prompt.length > TODO_ASSISTANT_PROMPT_LIMIT) throw new Error('Invalid planning prompt')
    const machineId = machine.id
    return await enqueueAssistant(engine, machineId, priority, async () => {
        signal?.throwIfAborted()
        if (todoAssistantDevice(engine, namespace, expectedDevice)?.id !== machineId) {
            throw new Error('Planning device changed')
        }
        const id = randomUUID()
        const cancel = () => { void engine.todoAssistant(machineId, namespace, { type: 'cancel', id }).catch(() => {}) }
        signal?.addEventListener('abort', cancel, { once: true })
        try {
            const result = await engine.todoAssistant(machineId, namespace, { type: 'plan', id, prompt })
            signal?.throwIfAborted()
            if (!result.ok) throw new Error('Planning request failed: ' + result.reason)
            return result.text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, '').trim()
        } finally {
            signal?.removeEventListener('abort', cancel)
        }
    }, signal)
}
