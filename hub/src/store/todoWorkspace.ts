import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import type { TodoSnapshot } from './todoOverview'

export type TodoRole = { id: string; name: string; description: string }
export type TodoObjective = { id: string; title: string; period?: string }
export type TodoMetric = { baseline: number; current: number; target: number; unit: string }
export type TodoKeyResult = { id: string; objectiveId: string; title: string; metric?: TodoMetric | null; verified?: boolean }
type TodoKeyResultTask = {
    listId: string
    taskId: string
    keyResultId: string
    title: string
    status: string
}

export function todoWorkspaceScope(namespace: string, accountKey?: string): string {
    return JSON.stringify([namespace, accountKey ?? 'default'])
}

export function recordTodoTaskObservations(db: Database, scope: string, tasks: TodoSnapshot['tasks']): void {
    const links = db.query<Pick<TodoKeyResultTask, 'listId' | 'taskId' | 'title' | 'status'>, [string]>(`
        SELECT list_id AS listId, task_id AS taskId, title, status FROM todo_key_result_tasks WHERE scope = ?
    `).all(scope)
    if (!links.length) return
    const byList = new Map(Object.entries(tasks).map(([listId, entries]) => [
        listId, new Map(entries.map((task) => [task.id, task])),
    ]))
    const update = db.query(`
        UPDATE todo_key_result_tasks SET title = ?, status = ? WHERE scope = ? AND list_id = ? AND task_id = ?
    `)
    for (const link of links) {
        const task = byList.get(link.listId)?.get(link.taskId)
        if (!task || (task.title === link.title && task.status === link.status)) continue
        update.run(task.title, task.status, scope, link.listId, link.taskId)
    }
}

export class TodoWorkspaceStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS todo_goal_drafts (
                scope TEXT NOT NULL,
                selection TEXT NOT NULL,
                revision INTEGER NOT NULL,
                content TEXT NOT NULL,
                PRIMARY KEY (scope, selection)
            );
            CREATE TABLE IF NOT EXISTS todo_roles (
                scope TEXT NOT NULL,
                id TEXT NOT NULL,
                name TEXT NOT NULL COLLATE NOCASE,
                description TEXT NOT NULL,
                PRIMARY KEY (scope, id),
                UNIQUE (scope, name)
            );
            CREATE TABLE IF NOT EXISTS todo_objectives (
                scope TEXT NOT NULL,
                id TEXT NOT NULL,
                title TEXT NOT NULL,
                PRIMARY KEY (scope, id)
            );
            CREATE TABLE IF NOT EXISTS todo_key_results (
                scope TEXT NOT NULL,
                id TEXT NOT NULL,
                objective_id TEXT NOT NULL,
                title TEXT NOT NULL,
                PRIMARY KEY (scope, id),
                FOREIGN KEY (scope, objective_id) REFERENCES todo_objectives(scope, id)
            );
            CREATE TABLE IF NOT EXISTS todo_key_result_tasks (
                scope TEXT NOT NULL,
                list_id TEXT NOT NULL,
                task_id TEXT NOT NULL,
                key_result_id TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                PRIMARY KEY (scope, list_id, task_id),
                FOREIGN KEY (scope, key_result_id) REFERENCES todo_key_results(scope, id)
            );
        `)
        for (const table of ['todo_objectives', 'todo_key_results']) {
            const fields = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all()
            if (!fields.some((field) => field.name === 'details')) {
                db.exec(`ALTER TABLE ${table} ADD COLUMN details TEXT NOT NULL DEFAULT '{}'`)
            }
        }
    }

    atomic<T>(operation: () => T): T {
        return this.db.transaction(operation).immediate()
    }

    draft(scope: string, selection: string) {
        const row = this.db.query<{ revision: number; content: string }, [string, string]>(
            'SELECT revision, content FROM todo_goal_drafts WHERE scope = ? AND selection = ?'
        ).get(scope, selection)
        return { revision: row?.revision ?? 0, content: row ? JSON.parse(row.content) as unknown : null }
    }

    goalSummaries(scope: string) {
        const rows = this.db.query<{ selection: string; title: string }, [string]>(`
            SELECT selection, json_extract(content, '$.draft.objective') AS title
            FROM todo_goal_drafts WHERE scope = ? AND content != 'null'
            ORDER BY rowid DESC
        `).all(scope)
        const drafts = []
        const history = []
        for (const row of rows) {
            if (row.selection.startsWith('objective:')) {
                history.push(row.selection.slice('objective:'.length))
            } else {
                const items = (JSON.parse(row.selection) as string[]).map((entry) => {
                    const [listId, taskId] = JSON.parse(entry) as [string, string]
                    return { listId, taskId }
                })
                drafts.push({ title: row.title, items })
            }
        }
        return { ...(drafts.length && { drafts }), ...(history.length && { history }) }
    }

    writeDraft(scope: string, selection: string, revision: number, content: unknown) {
        return this.atomic(() => {
            if (this.draft(scope, selection).revision !== revision) return false
            this.db.query(`
                INSERT INTO todo_goal_drafts (scope, selection, revision, content) VALUES (?, ?, ?, ?)
                ON CONFLICT(scope, selection) DO UPDATE SET revision = excluded.revision, content = excluded.content
            `).run(scope, selection, revision + 1, JSON.stringify(content))
            return true
        })
    }

    roles(scope: string): TodoRole[] {
        return this.db.query<TodoRole, [string]>(`
            SELECT id, name, description FROM todo_roles WHERE scope = ? ORDER BY name, id
        `).all(scope)
    }

    createRole(scope: string, input: Omit<TodoRole, 'id'>): TodoRole | null {
        const role = { id: randomUUID(), ...input }
        const result = this.db.query(`
            INSERT INTO todo_roles (scope, id, name, description) VALUES (?, ?, ?, ?)
            ON CONFLICT (scope, name) DO NOTHING
        `).run(scope, role.id, role.name, role.description)
        return result.changes ? role : null
    }

    okr(scope: string) {
        const objectives = this.db.query<TodoObjective & { details: string }, [string]>(`
            SELECT id, title, details FROM todo_objectives WHERE scope = ? ORDER BY title, id
        `).all(scope).map(({ details, ...row }): TodoObjective => ({ ...row, ...JSON.parse(details) }))
        const keyResults = this.db.query<TodoKeyResult & { details: string }, [string]>(`
            SELECT id, objective_id AS objectiveId, title, details FROM todo_key_results WHERE scope = ? ORDER BY title, id
        `).all(scope).map(({ details, ...row }): TodoKeyResult => ({ ...row, ...JSON.parse(details) }))
        const links = this.db.query<TodoKeyResultTask, [string]>(`
            SELECT list_id AS listId, task_id AS taskId, key_result_id AS keyResultId, title, status
            FROM todo_key_result_tasks WHERE scope = ? ORDER BY title, list_id, task_id
        `).all(scope)
        return { objectives, keyResults, links }
    }

    createObjective(scope: string, title: string, details: Pick<TodoObjective, 'period'> = {}): TodoObjective {
        const id = randomUUID()
        this.db.query('INSERT INTO todo_objectives (scope, id, title, details) VALUES (?, ?, ?, ?)').run(scope, id, title, JSON.stringify(details))
        return { id, title, ...details }
    }

    renameObjective(scope: string, id: string, title: string, period?: string): boolean {
        return Boolean(this.db.query('UPDATE todo_objectives SET title = ?, details = json_patch(details, ?) WHERE scope = ? AND id = ?').run(title, JSON.stringify({ period }), scope, id).changes)
    }

    createKeyResult(scope: string, objectiveId: string, title: string, details: Pick<TodoKeyResult, 'metric' | 'verified'> = {}): TodoKeyResult | null {
        const id = randomUUID()
        const inserted = this.db.query(`
            INSERT INTO todo_key_results (scope, id, objective_id, title, details)
            SELECT scope, ?, id, ?, ? FROM todo_objectives WHERE scope = ? AND id = ?
        `).run(id, title, JSON.stringify(details), scope, objectiveId)
        return inserted.changes ? { id, objectiveId, title, ...details } : null
    }

    renameKeyResult(scope: string, id: string, title: string, details: Pick<TodoKeyResult, 'metric' | 'verified'> = {}): boolean {
        return Boolean(this.db.query('UPDATE todo_key_results SET title = ?, details = json_patch(details, ?) WHERE scope = ? AND id = ?').run(title, JSON.stringify(details), scope, id).changes)
    }

    linkTask(scope: string, task: TodoKeyResultTask): boolean {
        const { listId, taskId, keyResultId, title, status } = task
        return Boolean(this.db.query(`
            INSERT INTO todo_key_result_tasks (scope, list_id, task_id, key_result_id, title, status)
            SELECT scope, ?, ?, id, ?, ? FROM todo_key_results WHERE scope = ? AND id = ?
            ON CONFLICT (scope, list_id, task_id) DO UPDATE SET
                key_result_id = excluded.key_result_id, title = excluded.title, status = excluded.status
        `).run(listId, taskId, title, status, scope, keyResultId).changes)
    }

    unlinkTask(scope: string, listId: string, taskId: string): void {
        this.db.query('DELETE FROM todo_key_result_tasks WHERE scope = ? AND list_id = ? AND task_id = ?').run(scope, listId, taskId)
    }

    updateTask(scope: string, listId: string, taskId: string, status: string): void {
        this.db.query('UPDATE todo_key_result_tasks SET status = ? WHERE scope = ? AND list_id = ? AND task_id = ?')
            .run(status, scope, listId, taskId)
    }
}
