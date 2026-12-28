import type { Database } from 'bun:sqlite'

export type AnalysisState = {
    enabled: boolean
    intervalHours: 1 | 6 | 12 | 24
    deviceName: string | null
    machineId: string | null
    error: 'sync' | 'analysis' | 'destination' | null
    failures: number
    lastRunAt: number | null
    nextRunAt: number | null
}
export type TaskRef = { listId: string; taskId: string }
export type Suggestion = {
    id: string
    kind: 'duplicate' | 'parallel' | 'dependency' | 'group' | 'backlog'
    title: string
    reason: string
    difference: string
    tasks: TaskRef[]
    status: 'open' | 'ignored' | 'accepted' | 'collapsed'
    primary?: TaskRef
    keyResultId?: string
}
export type AnalysisVersion = { key: string; version: string; timing: string }

export const taskKey = (ref: TaskRef) => JSON.stringify([ref.listId, ref.taskId])

// Bodies live exclusively in the existing account-scoped snapshot. The queue
// records the version to process, so a restart can resume at a batch boundary.
export class TodoAnalysisStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS todo_analysis_state (
                scope TEXT PRIMARY KEY, state TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS todo_analysis_queue (
                scope TEXT NOT NULL, task_key TEXT NOT NULL, version TEXT NOT NULL,
                timing TEXT NOT NULL, pending INTEGER NOT NULL, PRIMARY KEY (scope, task_key)
            );
            CREATE TABLE IF NOT EXISTS todo_analysis_suggestions (
                scope TEXT NOT NULL, id TEXT NOT NULL, suggestion TEXT NOT NULL,
                PRIMARY KEY (scope, id)
            );
        `)
    }

    state(scope: string): AnalysisState | null {
        const row = this.db.query<{ state: string }, [string]>('SELECT state FROM todo_analysis_state WHERE scope = ?').get(scope)
        return row ? JSON.parse(row.state) as AnalysisState : null
    }

    saveState(scope: string, state: AnalysisState) {
        this.db.query(`
            INSERT INTO todo_analysis_state (scope, state) VALUES (?, ?)
            ON CONFLICT (scope) DO UPDATE SET state = excluded.state
        `).run(scope, JSON.stringify(state))
    }

    remaining(scope: string) {
        return this.db.query<{ n: number }, [string]>(
            'SELECT count(*) AS n FROM todo_analysis_queue WHERE scope = ? AND pending = 1'
        ).get(scope)!.n
    }

    suggestions(scope: string) {
        return this.db.query<{ suggestion: string }, [string]>(
            'SELECT suggestion FROM todo_analysis_suggestions WHERE scope = ? ORDER BY rowid DESC'
        ).all(scope).map(row => JSON.parse(row.suggestion) as Suggestion)
    }

    // A changed/deleted source invalidates only suggestions that used it,
    // including ignored ones. Never keep a second task hidden by stale evidence.
    private invalidate(scope: string, stale: Set<string>, aged = new Set<string>()) {
        if (!stale.size && !aged.size) return
        for (const suggestion of this.suggestions(scope)) {
            // A deadline passing should not undo folds or resurrect an ignored suggestion.
            const timeSensitive = suggestion.status === 'open' && suggestion.kind === 'backlog'
            if (suggestion.tasks.some(ref => stale.has(taskKey(ref)) || (timeSensitive && aged.has(taskKey(ref))))) {
                this.db.query('DELETE FROM todo_analysis_suggestions WHERE scope = ? AND id = ?').run(scope, suggestion.id)
            }
        }
    }

    removeTask(scope: string, ref: TaskRef) {
        const key = taskKey(ref)
        this.db.transaction(() => {
            const removed = this.db.query('DELETE FROM todo_analysis_queue WHERE scope = ? AND task_key = ?').run(scope, key)
            if (removed.changes) this.invalidate(scope, new Set([key]))
        }).immediate()
    }

    observe(scope: string, current: AnalysisVersion[]) {
        return this.db.transaction(() => {
            const previous = new Map(this.db.query<AnalysisVersion & { pending: number }, [string]>(
                'SELECT task_key AS key, version, timing, pending FROM todo_analysis_queue WHERE scope = ?'
            ).all(scope).map(row => [row.key, row]))
            const put = this.db.query(`
                INSERT INTO todo_analysis_queue (scope,task_key,version,timing,pending) VALUES (?, ?, ?, ?, 1)
                ON CONFLICT(scope, task_key) DO UPDATE SET version = excluded.version, timing = excluded.timing, pending = 1
            `)
            const pending = new Set<string>()
            const stale = new Set<string>()
            const aged = new Set<string>()
            for (const item of current) {
                const old = previous.get(item.key)
                if (old?.version !== item.version || old.timing !== item.timing) {
                    put.run(scope, item.key, item.version, item.timing)
                    if (old) (old.version === item.version ? aged : stale).add(item.key)
                    pending.add(item.key)
                } else if (old.pending) pending.add(item.key)
                previous.delete(item.key)
            }
            for (const key of previous.keys()) {
                this.db.query('DELETE FROM todo_analysis_queue WHERE scope = ? AND task_key = ?').run(scope, key)
                stale.add(key)
            }
            this.invalidate(scope, stale, aged)
            return pending
        }).immediate()
    }

    commitBatch(scope: string, tasks: AnalysisVersion[], suggestions: Suggestion[]) {
        return this.db.transaction(() => {
            const current = this.db.query<{ version: string; timing: string }, [string, string]>(
                'SELECT version, timing FROM todo_analysis_queue WHERE scope = ? AND task_key = ?'
            )
            for (const task of tasks) {
                const row = current.get(scope, task.key)
                if (row?.version !== task.version || row.timing !== task.timing) return false
            }
            for (const item of suggestions) {
                // Repeated analyses must never revive an ignored suggestion.
                this.db.query('INSERT OR IGNORE INTO todo_analysis_suggestions (scope,id,suggestion) VALUES (?,?,?)')
                    .run(scope, item.id, JSON.stringify(item))
            }
            const finish = this.db.query('UPDATE todo_analysis_queue SET pending = 0 WHERE scope = ? AND task_key = ?')
            for (const task of tasks) finish.run(scope, task.key)
            return true
        }).immediate()
    }

    act(scope: string, id: string, action: 'ignore' | 'accept' | 'collapse' | 'undo', primary?: TaskRef) {
        return this.db.transaction(() => {
            const suggestions = this.suggestions(scope)
            const item = suggestions.find(s => s.id === id)
            if (!item) return false
            if (action === 'collapse') {
                if (item.kind !== 'duplicate') return false
                const refs = new Set(item.tasks.map(taskKey))
                if (primary && !refs.has(taskKey(primary))) return false
                if (suggestions.some(s => s.id !== id && s.status === 'collapsed' && s.tasks.some(t => refs.has(taskKey(t))))) return false
                item.primary = primary ?? item.tasks[0]
                item.status = 'collapsed'
            } else {
                if (primary) return false
                delete item.primary
                item.status = action === 'ignore' ? 'ignored' : action === 'accept' ? 'accepted' : 'open'
            }
            this.db.query('UPDATE todo_analysis_suggestions SET suggestion = ? WHERE scope = ? AND id = ?')
                .run(JSON.stringify(item), scope, id)
            return true
        }).immediate()
    }
}
