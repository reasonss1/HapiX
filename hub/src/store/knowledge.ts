import type { Database } from 'bun:sqlite'
import type { KnowledgeReceipt, SharedConnection } from '@hapi/protocol'

export type SavedConnection = SharedConnection & { sealed?: string }
export type ArchiveJob = KnowledgeReceipt & {
    namespace: string
    session: string
    device: string
    project: string
    scope: string
    seq: number
    epoch: number
    fingerprint: string
    draft?: string
}

export class KnowledgeStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS shared_mcp (
                namespace TEXT NOT NULL, name TEXT NOT NULL, config TEXT NOT NULL,
                PRIMARY KEY(namespace,name)
            );
            CREATE TABLE IF NOT EXISTS knowledge_projects (
                scope TEXT NOT NULL, identity TEXT NOT NULL, project TEXT NOT NULL,
                PRIMARY KEY(scope,identity)
            );
            CREATE TABLE IF NOT EXISTS knowledge_jobs (
                id TEXT PRIMARY KEY, namespace TEXT NOT NULL, session TEXT NOT NULL,
                state TEXT NOT NULL, body TEXT NOT NULL,
                FOREIGN KEY (session) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS knowledge_session ON knowledge_jobs(namespace,session);
            CREATE INDEX IF NOT EXISTS knowledge_queue ON knowledge_jobs(state);
        `)
    }
    connections(ns: string): SavedConnection[] {
        return this.db.query<{ config: string }, [string]>('SELECT config FROM shared_mcp WHERE namespace=?')
            .all(ns).map(row => JSON.parse(row.config))
    }
    save(ns: string, value: SavedConnection) {
        this.db.query('INSERT OR REPLACE INTO shared_mcp VALUES(?,?,?)').run(ns, value.name, JSON.stringify(value))
    }
    remove(ns: string, name: string) {
        this.db.query('DELETE FROM shared_mcp WHERE namespace=? AND name=?').run(ns, name)
    }
    projects(scope: string) {
        return this.db.query<{ identity: string; project: string; position: number }, [string]>(
            'SELECT identity,project,rowid AS position FROM knowledge_projects WHERE scope=? ORDER BY project').all(scope)
    }
    bind(scope: string, identity: string, project: string) {
        this.db.query('INSERT OR REPLACE INTO knowledge_projects VALUES(?,?,?)').run(scope, identity, project)
    }
    jobs(ns: string, session: string): ArchiveJob[] {
        return this.db.query<{ body: string }, [string, string]>(
            'SELECT body FROM knowledge_jobs WHERE namespace=? AND session=? ORDER BY rowid DESC LIMIT 20'
        ).all(ns, session).map(row => JSON.parse(row.body))
    }
    pending(): ArchiveJob[] {
        return this.db.query<{ body: string }, []>(
            "SELECT body FROM knowledge_jobs WHERE state IN ('pending','offline','writing') ORDER BY rowid"
        ).all().map(row => JSON.parse(row.body))
    }
    // Submission order determines the latest receipt, even when a previous
    // job is reused. Background progress must not reorder the receipts.
    submit(job: ArchiveJob) {
        this.db.query('INSERT OR REPLACE INTO knowledge_jobs VALUES(?,?,?,?,?)')
            .run(job.id, job.namespace, job.session, job.state, JSON.stringify(job))
    }
    put(job: ArchiveJob) {
        this.db.query('UPDATE knowledge_jobs SET state=?,body=? WHERE id=?')
            .run(job.state, JSON.stringify(job), job.id)
    }
}
