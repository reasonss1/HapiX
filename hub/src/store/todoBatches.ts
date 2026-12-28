import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

export type TodoTaskKey = { listId: string; taskId: string }
export type BatchItemInput = TodoTaskKey & {
    machineId: string
    path: string
    fingerprint: string
    planId: string
    notes?: string
    error?: string
}
export type BatchStatus = 'queued' | 'starting' | 'failed' | 'dispatched' | 'cancelled'
export type BatchOptions = {
    concurrency: number
    conflictPolicy?: 'queue' | 'parallel'
}

export type BatchItem = BatchItemInput & {
    id: string
    batchId: string
    status: BatchStatus
    assignmentId?: string
    sessionId: string
}
type BatchHeader = BatchOptions & { id: string; digest: string; createdAt: number }

const columns = `id, batch_id AS batchId, list_id AS listId, task_id AS taskId,
    machine_id AS machineId, path, plan_id AS planId, fingerprint, notes, status,
    assignment_id AS assignmentId, session_id AS sessionId, error`

type Row = Omit<BatchItem, 'assignmentId' | 'notes' | 'error'> & {
    assignmentId: string | null; notes: string | null; error: string | null
}
function decode(row: Row): BatchItem {
    return { ...row, assignmentId: row.assignmentId ?? undefined, error: row.error ?? undefined, notes: row.notes ?? undefined }
}

/** A batch owns dispatch reservations only. Each task still uses its own ordinary assignment and session. */
export class TodoBatchStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS todo_batches (
                scope TEXT NOT NULL, id TEXT NOT NULL, created_at INTEGER NOT NULL,
                digest TEXT NOT NULL, concurrency INTEGER NOT NULL, conflict_policy TEXT,
                PRIMARY KEY (scope, id)
            );
            CREATE TABLE IF NOT EXISTS todo_batch_items (
                scope TEXT NOT NULL, id TEXT PRIMARY KEY, batch_id TEXT NOT NULL,
                list_id TEXT NOT NULL, task_id TEXT NOT NULL, machine_id TEXT NOT NULL, path TEXT NOT NULL,
                plan_id TEXT NOT NULL, fingerprint TEXT NOT NULL, notes TEXT, status TEXT NOT NULL,
                assignment_id TEXT, session_id TEXT NOT NULL, error TEXT,
                UNIQUE(scope, batch_id, list_id, task_id),
                FOREIGN KEY(scope, batch_id) REFERENCES todo_batches(scope, id)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS todo_batch_session ON todo_batch_items(scope, session_id);
            CREATE UNIQUE INDEX IF NOT EXISTS todo_batch_pending ON todo_batch_items(scope, list_id, task_id)
                WHERE status IN ('queued', 'starting', 'failed');
            CREATE INDEX IF NOT EXISTS todo_batch_states ON todo_batch_items(scope, status);
        `)
    }

    header(scope: string, id: string) {
        return this.db.query<BatchHeader, [string, string]>(`
            SELECT id, created_at AS createdAt, digest, concurrency, conflict_policy AS conflictPolicy
            FROM todo_batches WHERE scope = ? AND id = ?
        `).get(scope, id)
    }

    batchForSession(scope: string, sessionId: string) {
        return this.db.query<{ id: string }, [string, string]>(
            'SELECT batch_id AS id FROM todo_batch_items WHERE scope = ? AND session_id = ?'
        ).get(scope, sessionId)?.id
    }

    // A request for changes creates a new assignment in the same execution
    // session. Its original device, directory and dispatch policy still apply.
    destination(scope: string, sessionId: string) {
        return this.db.query<{
            machineId: string; path: string; concurrency: number; conflictPolicy: 'queue' | 'parallel' | null
        }, [string, string]>(`
            SELECT i.machine_id AS machineId, i.path, b.concurrency, b.conflict_policy AS conflictPolicy
            FROM todo_batch_items i
            JOIN todo_batches b ON b.scope = i.scope AND b.id = i.batch_id
            WHERE i.scope = ? AND i.session_id = ? AND i.status = 'dispatched'
        `).get(scope, sessionId)
    }

    pending(scope: string, key: TodoTaskKey): boolean {
        return !!this.db.query(`
            SELECT 1 FROM todo_batch_items WHERE scope = ? AND list_id = ? AND task_id = ?
                AND status IN ('queued', 'starting', 'failed')
        `).get(scope, key.listId, key.taskId)
    }

    item(scope: string, batchId: string, key: TodoTaskKey): BatchItem | null {
        const row = this.db.query<Row, [string, string, string, string]>(`
            SELECT ${columns} FROM todo_batch_items WHERE scope = ? AND batch_id = ? AND list_id = ? AND task_id = ?
        `).get(scope, batchId, key.listId, key.taskId)
        return row ? decode(row) : null
    }

    work(scope: string) {
        return this.db.query<Row & BatchOptions, [string]>(`
            SELECT i.*, b.concurrency, b.conflict_policy AS conflictPolicy
            FROM (SELECT ${columns}, rowid AS position FROM todo_batch_items
                  WHERE scope = ?1 AND status IN ('queued', 'starting')) i
            JOIN todo_batches b ON b.scope = ?1 AND b.id = i.batchId ORDER BY i.position
        `).all(scope).map((row) => ({ ...decode(row), concurrency: row.concurrency, conflictPolicy: row.conflictPolicy }))
    }

    insert(scope: string, header: BatchHeader, items: BatchItemInput[]) {
        this.db.transaction(() => {
            this.db.query('INSERT INTO todo_batches (scope, id, created_at, digest, concurrency, conflict_policy) VALUES (?, ?, ?, ?, ?, ?)')
                .run(scope, header.id, header.createdAt, header.digest, header.concurrency, header.conflictPolicy ?? null)
            const insert = this.db.query(`
                INSERT INTO todo_batch_items (scope, id, batch_id, list_id, task_id, machine_id, path,
                    plan_id, fingerprint, notes, status, session_id, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            for (const item of items) {
                insert.run(scope, randomUUID(), header.id, item.listId, item.taskId, item.machineId, item.path, item.planId,
                    item.fingerprint, item.notes ?? null, item.error ? 'cancelled' : 'queued', randomUUID(), item.error ?? null)
            }
        }).immediate()
    }

    transition(scope: string, item: BatchItem, status: BatchStatus, error?: string): boolean {
        return this.db.query(`
            UPDATE todo_batch_items SET status = ?, error = ?, assignment_id = ?
            WHERE scope = ? AND id = ? AND status = ?
        `).run(status, error ?? null, item.assignmentId ?? null, scope, item.id, item.status).changes === 1
    }

    view(scope: string, header: BatchHeader) {
        const items = this.db.query<Row, [string, string]>(`
            SELECT ${columns} FROM todo_batch_items WHERE scope = ? AND batch_id = ? ORDER BY rowid
        `).all(scope, header.id).map((row) => ({
            listId: row.listId, taskId: row.taskId, machineId: row.machineId, path: row.path, status: row.status,
            error: row.error ?? undefined, assignmentId: row.assignmentId ?? undefined,
        }))
        return { id: header.id, createdAt: header.createdAt, concurrency: header.concurrency, items }
    }

    list(scope: string) {
        // Include all outstanding reservations even when they predate the recent batch history.
        const headers = this.db.query<BatchHeader, [string]>(`
            SELECT id, created_at AS createdAt, digest, concurrency, conflict_policy AS conflictPolicy
            FROM todo_batches WHERE scope = ?1 AND (
                id IN (SELECT batch_id FROM todo_batch_items WHERE scope = ?1 AND status IN ('queued', 'starting', 'failed'))
                OR id IN (SELECT id FROM todo_batches WHERE scope = ?1 ORDER BY rowid DESC LIMIT 30)
            ) ORDER BY rowid DESC
        `).all(scope)
        return headers.map((header) => this.view(scope, header))
    }
}
