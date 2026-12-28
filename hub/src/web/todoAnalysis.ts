import { taskKey, type AnalysisState, type TaskRef, type TodoAnalysisStore } from '../store/todoAnalysis'
import type { TodoSnapshot } from '../store/todoOverview'
import type { TodoWorkspaceStore } from '../store/todoWorkspace'
import { batches, candidates, suggestionsFor } from './todoAnalysisModel'

const hour = 60 * 60 * 1000

type Input = {
    scope: string
    store: TodoAnalysisStore
    sync(): Promise<TodoSnapshot>
    okr(): ReturnType<TodoWorkspaceStore['okr']>
    analyze(prompt: string, deviceName: string, signal: AbortSignal): Promise<string>
    deviceName: string | null
    resolveMachineId(): string | null
    enabledByDefault: boolean
}

export class TodoAnalysis {
    private readonly state: AnalysisState
    private timer?: ReturnType<typeof setTimeout>
    private abort = new AbortController()
    private started = false
    private stopped = false
    private syncing = false
    private analyzing = false
    private queue?: ReturnType<typeof candidates>
    private processing?: ReturnType<typeof candidates>

    constructor(private readonly input: Input) {
        const saved = input.store.state(input.scope)
        this.state = saved ?? {
            enabled: input.enabledByDefault && Boolean(input.deviceName),
            deviceName: input.deviceName, error: null, failures: 0, lastRunAt: null, nextRunAt: null,
            machineId: input.enabledByDefault && input.deviceName ? input.resolveMachineId() : null,
        }
        if (this.state.deviceName !== input.deviceName) {
            this.state.deviceName = input.deviceName
            this.pauseForDestination()
        }
    }

    private pauseForDestination() {
        this.interrupt()
        this.state.enabled = false
        this.state.machineId = null
        this.state.error = 'destination'
        this.state.failures = 0
        this.schedule(null)
    }

    // Names can be reassigned. Never transfer permission to a new machine, even
    // if this happens after a sync started or between two batches.
    private destination() {
        const id = this.state.deviceName ? this.input.resolveMachineId() : null
        if ((this.state.machineId || this.state.enabled) && (!id || this.state.machineId !== id)) {
            this.pauseForDestination()
        }
        return id
    }

    private authorized(signal: AbortSignal) {
        return !signal.aborted && Boolean(this.destination() && this.state.machineId)
    }

    authorize(name?: string, id?: string) {
        const destination = this.destination()
        if (!name || name !== this.state.deviceName || !id || id !== destination) return false
        this.state.machineId = id
        if (this.state.error === 'destination') this.state.error = null
        this.input.store.saveState(this.input.scope, this.state)
        return true
    }

    status() {
        const machineId = this.destination()
        const { enabled, deviceName, lastRunAt, nextRunAt, error } = this.state
        return {
            enabled, deviceName, machineId, lastRunAt, nextRunAt, error,
            running: this.syncing || this.analyzing,
            remaining: this.input.store.remaining(this.input.scope),
        }
    }

    start() {
        if (this.started || this.stopped) return
        this.started = true
        this.destination()
        if (!this.state.enabled) return
        const resume = !this.state.error && this.input.store.remaining(this.input.scope) > 0
        this.schedule(resume ? Date.now() : this.state.nextRunAt ?? Date.now())
    }

    stop() {
        this.stopped = true
        this.interrupt()
    }

    private interrupt() {
        this.abort.abort()
        this.abort = new AbortController()
        clearTimeout(this.timer)
        this.queue = undefined
        this.processing = undefined
        this.syncing = false
        this.analyzing = false
    }

    enable(enabled: boolean) {
        if (enabled === this.state.enabled && (enabled || (!this.syncing && !this.analyzing))) return
        this.interrupt()
        this.state.enabled = enabled
        this.state.error = null
        this.state.failures = 0
        this.schedule(null)
        if (enabled) this.refresh()
    }

    private schedule(when: number | null) {
        clearTimeout(this.timer)
        this.state.nextRunAt = this.state.enabled ? when : null
        this.input.store.saveState(this.input.scope, this.state)
        if (!this.started || !this.state.nextRunAt || this.stopped) return
        const delay = Math.max(0, Math.min(hour, this.state.nextRunAt - Date.now()))
        this.timer = setTimeout(() => this.refresh(), delay)
        this.timer.unref()
    }

    private failure(error: 'sync' | 'analysis') {
        this.state.error = error
        this.state.failures++
        this.schedule(Date.now() + Math.min(hour, 60_000 * 2 ** Math.min(this.state.failures - 1, 6)))
    }

    // Return to HTTP callers immediately. Both page and scheduler fetches use
    // one shared overview sync; a long analysis can span another hourly sync.
    refresh() {
        if (this.syncing || this.stopped || !this.state.deviceName) return
        if (!this.authorized(this.abort.signal)) return
        this.syncing = true
        const { signal } = this.abort
        void this.input.sync().then(snapshot => {
            if (signal.aborted) return
            this.syncing = false
            if (this.state.error === 'sync') this.state.error = null
            this.schedule(Date.now() + hour)
            this.observe(snapshot, true)
        }).catch(() => {
            if (signal.aborted) return
            this.syncing = false
            this.failure('sync')
        })
    }

    completed(ref: TaskRef) {
        // Bulk review should not trigger a full pass over every task after each
        // write. The in-flight batch will fail its version check if affected.
        this.input.store.removeTask(this.input.scope, ref)
        const current = this.queue ?? this.processing
        if (current) this.queue = current.filter(item => item.key !== taskKey(ref))
    }

    observe(snapshot: TodoSnapshot, force = false) {
        if (this.stopped) return
        const { store, scope, deviceName } = this.input
        this.destination()
        const shouldRun = this.state.machineId && (force || (this.started && this.state.enabled && !this.state.error))
        if (!shouldRun && !store.remaining(scope) && !store.suggestions(scope).length && !this.analyzing) return
        const data = candidates(snapshot, this.input.okr())
        const pending = store.observe(scope, data)
        if (!deviceName || !shouldRun || (!force && !pending.size && !this.analyzing)) return
        this.queue = data
        if (this.analyzing) return
        this.analyzing = true
        const { signal } = this.abort
        void this.drain(signal, deviceName).catch(() => {
            if (!this.authorized(signal)) return
            this.analyzing = false
            this.queue = undefined
            this.processing = undefined
            this.failure('analysis')
        })
    }

    private async drain(signal: AbortSignal, deviceName: string) {
        const { store, scope } = this.input
        while (this.queue) {
            const data = this.queue
            this.processing = data
            this.queue = undefined
            // A refresh could have arrived while a previous batch was in flight.
            const pending = store.observe(scope, data)
            if (!pending.size) break
            for (const batch of batches(data, pending)) {
                if (!this.authorized(signal)) return
                const raw = await this.input.analyze(batch.prompt, deviceName, signal)
                if (!this.authorized(signal)) return
                store.commitBatch(scope, batch.items, suggestionsFor(batch, raw))
                if (this.queue) break
            }
        }
        this.analyzing = false
        this.processing = undefined
        if (this.state.error !== 'sync') {
            this.state.error = null
            this.state.failures = 0
        }
        this.state.lastRunAt = Date.now()
        this.input.store.saveState(scope, this.state)
    }
}
