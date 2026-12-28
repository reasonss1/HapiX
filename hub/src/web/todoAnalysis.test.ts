import { describe, expect, it, mock } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TODO_ASSISTANT_PROMPT_LIMIT } from '@hapi/protocol/todoPlanning'
import { TodoAnalysisStore } from '../store/todoAnalysis'
import type { TodoSnapshot } from '../store/todoOverview'
import { TodoAnalysis } from './todoAnalysis'
import { batches, candidates, suggestionsFor } from './todoAnalysisModel'
import type { TodoSourceTask } from './todoMcp'

const scope = 'analysis-fixture'
const deviceName = 'Test assistant'
const empty = '{"suggestions":[]}'
const suggestion = {
    kind: 'duplicate', title: 'Compare tasks', tasks: [1, 2], reason: 'Similar titles', difference: 'Different lists',
}
const result = JSON.stringify({ suggestions: [suggestion] })
const okr = () => ({ objectives: [], keyResults: [], links: [] })
const task = (title: string, id: string): TodoSourceTask => ({
    id, title, body: 'Body of ' + title, status: 'notStarted', checklist: [], dueDateTime: null, importance: 'high',
})
const snapshot = (size = 0): TodoSnapshot => ({
    syncedAt: Date.now(),
    lists: [{ id: 'a', displayName: 'Team' }, { id: 'b', displayName: 'Household' }],
    tasks: {
        a: [task('Prepare receipts', 'private-source-id'), ...Array.from({ length: size }, (_, i) => task('Other task ' + i, String(i)))],
        b: [task('Check receipts', 'private-source-id'), { ...task('Never send', 'done'), status: 'completed' }],
    },
})

async function waitFor(isReady: () => boolean) {
    for (let step = 0; step < 200; step++) {
        if (isReady()) return
        await Bun.sleep(2)
    }
    throw new Error('Analysis did not settle')
}

function fixture(data: TodoSnapshot, analyze: (text: string, device: string, signal: AbortSignal) => Promise<string>, file = ':memory:') {
    const db = new Database(file)
    const store = new TodoAnalysisStore(db)
    const sync = mock(async () => data)
    const service = new TodoAnalysis({ scope, store, sync, okr, analyze, deviceName, enabledByDefault: true,
        resolveMachineId: () => 'machine',
    })
    return {
        service, store, sync,
        settle: () => waitFor(() => !service.status().running),
        close: () => { service.stop(); db.close() },
    }
}

describe('Todo automatic analysis', () => {
    it('migrates an old hourly deadline, respects queued edits on restart and persists changes while paused', async () => {
        const db = new Database(':memory:')
        const store = new TodoAnalysisStore(db)
        const lastRunAt = Date.now() - 1800_000
        db.query('INSERT INTO todo_analysis_state (scope, state) VALUES (?, ?)').run(scope, JSON.stringify({
            deviceName, machineId: 'machine', enabled: true, error: null, failures: 0,
            lastRunAt, nextRunAt: lastRunAt + 3600_000,
        }))
        const sync = mock(async () => snapshot())
        const analyze = mock(async () => empty)
        const init = () => new TodoAnalysis({ store, scope, deviceName, sync, okr, analyze,
            enabledByDefault: true, resolveMachineId: () => 'machine' })
        let service = init()
        try {
            service.start()
            expect(service.status()).toMatchObject({ intervalHours: 24, nextRunAt: lastRunAt + 24 * 3600_000 })
            service.observe(snapshot())
            expect(service.status().remaining).toBe(2)
            service.stop()
            service = init()
            service.start()
            await Bun.sleep(10)
            expect(sync).not.toHaveBeenCalled()
            expect(analyze).not.toHaveBeenCalled()
            service.setIntervalHours(6)
            expect(service.status()).toMatchObject({ intervalHours: 6, nextRunAt: lastRunAt + 6 * 3600_000 })
            service.enable(false)
            service.setIntervalHours(12)
            expect(store.state(scope)).toMatchObject({ enabled: false, intervalHours: 12, nextRunAt: null })
            expect(analyze).not.toHaveBeenCalled()
        } finally {
            service.stop()
            db.close()
        }
    })

    it('uses the selected interval even on failure and still permits an explicit retry', async () => {
        const f = fixture(snapshot(), async () => empty)
        try {
            f.service.setIntervalHours(12)
            f.sync.mockRejectedValueOnce(new Error('Offline'))
            const start = Date.now()
            f.service.refresh()
            await f.settle()
            expect(f.service.status().nextRunAt!).toBeGreaterThanOrEqual(start + 12 * 3600_000)
            f.service.setIntervalHours(24)
            f.service.refresh()
            await f.settle()
            const state = f.service.status()
            expect(state.error).toBe(null)
            expect(state.nextRunAt! - state.lastRunAt!).toBe(24 * 3600_000)
        } finally {
            f.close()
        }
    })

    it('pins a machine across restarts and stops a multi-batch run on display name reuse', async () => {
        const db = new Database(':memory:')
        const store = new TodoAnalysisStore(db)
        let id = 'original'
        const analyze = mock(async () => {
            id = 'replacement'
            return result
        })
        const service = () => new TodoAnalysis({
            scope, store, sync: async () => snapshot(38), okr, analyze, deviceName, enabledByDefault: true,
            resolveMachineId: () => id,
        })
        const first = service()
        first.start()
        try {
            expect(store.state(scope)?.machineId).toBe('original')
            await waitFor(() => analyze.mock.calls.length > 0)
            await waitFor(() => !first.status().running)
            expect(analyze).toHaveBeenCalledTimes(1)
            expect(store.suggestions(scope)).toEqual([])
            expect(store.state(scope)).toMatchObject({ machineId: null, enabled: false, error: 'destination' })
            first.stop()
            const second = service()
            second.start()
            expect(second.status()).toMatchObject({ machineId: 'replacement', enabled: false, error: 'destination' })
            expect(second.authorize(deviceName, 'original')).toBe(false)
            expect(second.authorize(deviceName, 'replacement')).toBe(true)
            second.enable(true)
            await waitFor(() => !second.status().running)
            second.stop()
            expect(store.state(scope)).toMatchObject({ machineId: 'replacement', enabled: true, error: null })
            id = 'third'
            const third = service()
            third.start()
            expect(third.status()).toMatchObject({ machineId: 'third', enabled: false, error: 'destination' })
            third.stop()
        } finally {
            first.stop()
            db.close()
        }
    })

    it('only revisits date thresholds and keeps dismissed recommendations and folds across them', () => {
        const db = new Database(':memory:')
        const store = new TodoAnalysisStore(db)
        const data = snapshot()
        data.tasks.a[0].dueDateTime = { dateTime: '2026-01-20', timeZone: 'UTC' }
        data.tasks.b[0].lastModifiedDateTime = '2026-01-03T18:00:00Z'
        const at = (date: string) => candidates(data, okr(), Date.parse(date))
        try {
            const initial = at('2026-01-16')
            const [batch] = batches(initial, store.observe(scope, initial))
            const [fold, first, second] = suggestionsFor(batch, JSON.stringify({ suggestions: [
                suggestion,
                { ...suggestion, kind: 'backlog', tasks: [1] },
                { ...suggestion, kind: 'backlog', tasks: [2] },
            ] }))
            expect(store.commitBatch(scope, initial, [fold, first, second])).toBe(true)
            store.act(scope, fold.id, 'collapse')
            store.act(scope, first.id, 'ignore')
            expect(store.observe(scope, at('2026-01-16T23:59Z')).size).toBe(0)
            const changed = at('2026-01-17')
            expect(changed.map(c => c.timing)).toEqual(['due soon', 'inactive'])
            expect(store.observe(scope, changed).size).toBe(2)
            expect(store.suggestions(scope).map(s => s.status).sort()).toEqual(['collapsed', 'ignored'])
            expect(store.commitBatch(scope, initial, [second])).toBe(false)
            expect(store.commitBatch(scope, changed, [fold, first])).toBe(true)
            expect(store.suggestions(scope).map(s => s.status).sort()).toEqual(['collapsed', 'ignored'])
            expect(store.observe(scope, at('2026-01-19')).size).toBe(0)
            for (const date of ['2026-01-20', '2026-01-21']) {
                const items = at(date)
                expect([...store.observe(scope, items)]).toEqual([initial[0].key])
                expect(store.commitBatch(scope, items, [])).toBe(true)
            }
            expect(store.observe(scope, at('2026-02-01')).size).toBe(0)
        } finally {
            db.close()
        }
    })

    it('retains a cross-list duplicate pair at the boundary between two batches', () => {
        const data = snapshot()
        data.tasks.a = [
            ...Array.from({ length: 27 }, (_, index) => ({
                ...task('A' + index, String(index)), body: '',
            })),
            task('Zoom receipts', 'first'),
        ]
        data.tasks.b = [task('Zoom receipts', 'second')]
        const items = candidates(data, okr())
        const chunks = [...batches(items, new Set(items.map(item => item.key)))]
        expect(chunks.map(batch => batch.focus.size)).toEqual([28, 1])
        expect(chunks[1].items.map(item => item.ref.listId)).toEqual(['b', 'a'])
    })

    it('covers 1,000 open tasks, skips unchanged snapshots and fetches cross-list context for a one-task change', async () => {
        const data = snapshot(998)
        const prompts: string[] = []
        const f = fixture(data, async (text, device) => {
            if (device !== deviceName) throw new Error('Wrong planning device')
            prompts.push(text)
            return empty
        })
        try {
            const now = Date.now()
            f.service.start()
            await waitFor(() => f.sync.mock.calls.length === 1)
            await f.settle()
            expect(f.service.status()).toMatchObject({ remaining: 0, enabled: true, error: null })
            expect(f.service.status().nextRunAt!).toBeGreaterThanOrEqual(now + 3600_000)
            expect(prompts.length).toBeLessThan(40)
            expect(prompts.every(p => p.length <= TODO_ASSISTANT_PROMPT_LIMIT)).toBe(true)
            expect(prompts.join('').match(/^\d+ new /gm)).toHaveLength(1000)
            expect(prompts.join('')).not.toContain('Never send')
            expect(prompts.join('')).not.toContain('private-source-id')
            prompts.length = 0
            f.service.refresh()
            f.service.refresh()
            await f.settle()
            expect(f.sync).toHaveBeenCalledTimes(2)
            expect(prompts).toHaveLength(0)

            data.tasks.a[0].body = 'Changed details'
            f.service.observe(data)
            await f.settle()
            expect(prompts).toHaveLength(0)
            expect(f.service.status().remaining).toBe(1)
            f.service.refresh()
            await f.settle()
            expect(prompts).toHaveLength(1)
            expect(prompts[0]).toContain('Changed details')
            expect(prompts[0]).toContain('Check receipts')
            expect(prompts[0].match(/^\d+ new /gm)).toHaveLength(1)
            expect(prompts[0]).not.toContain('Other task')
        } finally {
            f.close()
        }
    })

    it('persists checkpoints across a restart, pauses delivery and keeps old results when synchronization fails', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'todo-analysis-'))
        const file = join(directory, 'test.db')
        const data = snapshot(34)
        let calls = 0
        const analyze = async () => ++calls === 1 ? result : 'invalid output'
        let f = fixture(data, analyze, file)
        try {
            f.service.refresh()
            await f.settle()
            expect(f.service.status()).toMatchObject({ remaining: 8, error: 'analysis' })
            expect(f.store.suggestions(scope)).toHaveLength(1)
            expect(f.service.status().nextRunAt!).toBeGreaterThan(Date.now())
            f.close()
            const retry = mock(async () => empty)
            f = fixture(data, retry, file)
            expect(f.service.status().remaining).toBe(8)
            f.service.refresh()
            await f.settle()
            expect(f.service.status()).toMatchObject({ remaining: 0, error: null })
            expect(retry).toHaveBeenCalledTimes(1)
            f.sync.mockRejectedValueOnce(new Error('private connector error'))
            f.service.refresh()
            await f.settle()
            expect(f.service.status().error).toBe('sync')
            expect(JSON.stringify(f.service.status())).not.toContain('private connector error')
            expect(f.store.suggestions(scope)).toHaveLength(1)
            f.service.enable(false)
            f.close()
            f = fixture(data, retry, file)
            f.service.start()
            expect(f.service.status()).toMatchObject({ enabled: false, nextRunAt: null })
            f.service.observe(data)
            await f.settle()
            expect(retry).toHaveBeenCalledTimes(1)
            expect(f.sync).not.toHaveBeenCalled()
        } finally {
            f.close()
            rmSync(directory, { recursive: true, force: true })
        }
    })

    it('drops late responses after a completion, pause or shutdown', async () => {
        const data = snapshot()
        let reply!: (value: string) => void
        const signals: AbortSignal[] = []
        const f = fixture(data, (_text, _name, signal) => new Promise<string>(resolve => {
            signals.push(signal)
            reply = resolve
        }))
        try {
            f.service.start()
            await waitFor(() => signals.length === 1)
            data.tasks.b[0].status = 'completed'
            f.service.completed({ listId: 'b', taskId: data.tasks.b[0].id })
            reply(result)
            await waitFor(() => signals.length === 2)
            expect(f.store.suggestions(scope)).toHaveLength(0)
            f.service.enable(false)
            expect(signals[1].aborted).toBe(true)
            reply(result)
            await f.settle()
            expect(f.service.status().remaining).toBe(1)
            f.service.enable(true)
            await waitFor(() => signals.length === 3)
            f.service.stop()
            expect(signals[2].aborted).toBe(true)
            reply(result)
            await f.settle()
            expect(f.store.suggestions(scope)).toHaveLength(0)
        } finally {
            f.close()
        }
    })

    it('constrains the model to supplied task references and includes concrete differences and goal context', () => {
        const data = snapshot()
        data.tasks.a[0].recurring = true
        data.tasks.a[0].dueDateTime = { dateTime: '2026-01-01', timeZone: 'UTC' }
        data.tasks.b[0].body = '\n'.repeat(80_000)
        const items = candidates(data, {
            objectives: [{ id: 'o1', title: 'Accounting' }],
            keyResults: [{ id: 'k1', objectiveId: 'o1', title: 'Receipts verified' }],
            links: [{ listId: 'a', taskId: 'private-source-id', status: 'notStarted', title: 'Test', keyResultId: 'k1' }],
        })
        const [batch] = [...batches(items, new Set(items.map(t => t.key)))]
        expect(batch.prompt).toContain('Receipts verified')
        expect(batch.prompt).toContain('"truncated":true')
        expect(batch.prompt.length).toBeLessThanOrEqual(TODO_ASSISTANT_PROMPT_LIMIT)
        const suggestions = suggestionsFor(batch, JSON.stringify({ suggestions: [
            suggestion, { ...suggestion, tasks: [2, 2] }, { ...suggestion, tasks: [1, 3] },
            { ...suggestion, kind: 'group', keyResultFrom: batch.items.findIndex(x => x.keyResultId === 'k1') + 1 },
            { ...suggestion, kind: 'dependency', tasks: [2, 1] }, { ...suggestion, kind: 'parallel' },
            { ...suggestion, kind: 'backlog', tasks: [1] },
        ] }))
        expect(suggestions.map(s => s.kind)).toEqual(['duplicate', 'group', 'dependency', 'parallel', 'backlog'])
        expect(suggestions[0].difference).toContain('recurring')
        expect(suggestions[0].difference).toContain('due dates')
        expect(suggestions[1].keyResultId).toBe('k1')
        expect(suggestions[2].tasks).toEqual([...suggestions[0].tasks].reverse())
        expect(() => suggestionsFor(batch, JSON.stringify({ suggestions: [{ ...suggestion, kind: 'complete' }] }))).toThrow()
    })
})
