import { afterEach, beforeEach, expect, it } from 'bun:test'
import { join } from 'node:path'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Hono } from 'hono'
import { McpConnection } from '@hapi/protocol'
import { Store } from '../store'
import { createCliRoutes } from '../web/routes/cli'
import { sharedMcpSettings } from '../web/routes/sharedMcp'
import { createSessionsRoutes } from '../web/routes/sessions'
import type { WebAppEnv } from '../web/middleware/auth'
import type { Session, SyncEngine } from '../sync/syncEngine'
import { Registry } from './registry'
import { McpVault } from './vault'
import { connect, connectWith, type Remote } from './transport'
import { asResult, libraryScope, requiredTools } from './library'
import { KnowledgeArchive } from './archive'

let dir: string
let store: Store
let registry: Registry
let fake: Remote
let calls: string[]
const input = { name: 'xiaomaque', url: 'https://notes.example.org/library/mcp', auth: 'bearer' as const, key: 'test-private-credential' }
const selection = { tools: requiredTools, book: 'book' }
const article = { folder: 'Alpha', book_id: 'book', doc_id: 12, title: '项目共识', version: 'v1' }

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'hapix-bridge-'))
    store = new Store(':memory:')
    calls = []
    fake = {
        tools: async () => [...requiredTools, 'library_create_book', 'library_organize_doc'].map(name =>
            ({ name, inputSchema: { type: 'object' as const } })),
        call: async (name, args) => {
            calls.push(name)
            if (name === 'library_list_books') return asResult({ books: [{ book_id: 'book', name: '工程' }] })
            if (name === 'library_search') return asResult({ items: [], next_after_id: null })
            if (name === 'library_create_doc') return asResult({ ...article, title: args.title })
            return asResult(article)
        },
        close: async () => {}
    }
    registry = new Registry(store.knowledge, new McpVault(dir), async config => {
        if (config.key !== input.key) throw new Error('secret ' + config.key)
        return fake
    })
})
afterEach(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
})

function owner() {
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => { c.set('namespace', c.req.header('scope') || 'default'); await next() })
    return app.route('/api/shared-mcp', sharedMcpSettings(registry))
}

it('keeps private settings server-side, never reuses a key on another URL and rejects stale edits', async () => {
    const app = owner()
    const post = (path: string, data: unknown) => app.request('/api/shared-mcp' + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data)
    })
    expect((await app.request('/api/shared-mcp', { headers: { scope: 'other' } })).status).toBe(403)
    expect(await (await post('/test', { ...input, key: undefined })).json()).toEqual({ code: 'key_required' })
    expect(await (await post('/test', { ...input, key: 'bad-key' })).text()).not.toContain('bad-key')
    const saved = await post('', { config: input, selection })
    expect(saved.status).toBe(200)
    expect(saved.headers.get('cache-control')).toBe('no-store')
    expect(await saved.text()).not.toContain(input.key)
    expect(JSON.stringify(store.knowledge.connections('default'))).not.toContain(input.key)
    expect(statSync(join(dir, 'shared-mcp.key')).mode & 0o777).toBe(0o600)
    expect((await post('/test', { ...input, key: undefined })).status).toBe(200)
    expect(await (await post('/test', { ...input, key: undefined, url: 'https://other.example.org/' })).json()).toEqual({ code: 'key_required' })
    expect(await (await post('', { config: input, selection })).json()).toEqual({ code: 'changed' })
})

it('requires safe URLs and disallows redirect and authorization control headers', async () => {
    expect(McpConnection.safeParse({ ...input, url: 'https://host/?key=x' }).success).toBe(false)
    expect(McpConnection.safeParse({ ...input, auth: 'none' }).success).toBe(false)
    expect(McpConnection.safeParse({ ...input, name: 'custom', auth: 'header', header: 'X-Forwarded-Host' }).success).toBe(false)
    await expect(connect({ ...input, url: 'https://127.0.0.1/' })).rejects.toThrow('unsafe_url')
})

it('checks authentication, namespace, exact tools and enabled state for every call', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const app = new Hono().route('/cli', createCliRoutes(() => null, null, () => ({
        cliApiToken: 'mock', dataDir: dir, githubPrAwareness: false, sources: { githubPrAwareness: 'default' }
    }), registry))
    const req = (path: string, token: string, name?: string) => app.request('/cli/shared-mcp' + path, {
        method: name ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token },
        body: name ? JSON.stringify({ name, arguments: {} }) : undefined
    })
    expect((await req('', 'wrong')).status).toBe(401)
    expect(await (await req('', 'mock:other')).json()).toEqual({ servers: [] })
    expect(await (await req('', 'mock')).json()).toEqual({ servers: ['xiaomaque'] })
    expect((await req('/xiaomaque/tools', 'mock:other')).status).toBe(404)
    expect((await req('/xiaomaque/call', 'mock', 'library_update_doc')).status).toBe(400)
    expect(calls).not.toContain('library_update_doc')
    registry.change('default', 'xiaomaque', registry.list('default')[0].revision, false)
    expect((await req('/xiaomaque/call', 'mock', 'library_search')).status).toBe(404)
})

const host = { machineId: async () => 'hub' }

function fixture() {
    const session = store.sessions.getOrCreateSession('archive-test', {
        machineId: 'original', path: '/repo', host: 'host', knowledgeProject: { id: 'a'.repeat(64), name: 'Alpha' }
    }, null, 'default') as unknown as Session
    const machine = { active: false, metadata: { capabilities: ['todo-assistant'] } }
    const requests: string[] = []
    const engine = {
        getSessionByNamespace: () => store.sessions.getSessionByNamespace(session.id, session.namespace) && session,
        getMachineByNamespace: (id: string, ns: string) => id === 'hub' && ns === 'default' ? machine : undefined,
        resolveSessionAccess: () => ({ ok: true, sessionId: session.id, session }),
        archiveSession: async () => {},
        todoAssistant: async (id: string, ns: string, request: { prompt: string }) => {
            requests.push(id, ns, request.prompt)
            return { ok: true, text: JSON.stringify({ consensus: '项目目标', topics: [] }) }
        }
    } as unknown as SyncEngine
    store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'symptom\nAPI_KEY=opaque-secret' } })
    store.messages.addMessage(session.id, { role: 'agent', content: { type: 'codex', data: { type: 'tool-call', input: 'raw output' } } })
    return { machine, engine, session, requests }
}

it('only archives on request and resumes on the Hub after a restart without the source device', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine, requests } = fixture()
    session.active = true
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
    app.route('/api', createSessionsRoutes(() => engine, { knowledge: service }))
    const request = (body: unknown) => app.request('/api/sessions/' + session.id + '/archive', { method: 'POST', body: JSON.stringify(body) })
    expect(await (await request({})).json()).toEqual({ ok: true })
    expect((await service.status(session)).latest).toBeUndefined()
    expect((await request({ knowledge: { project: 'Alpha' } })).status).toBe(200)
    await service.tick()
    expect((await service.status(session)).latest?.state).toBe('offline')
    expect(requests).toHaveLength(0)
    service.stop()
    machine.active = true
    const resume = new KnowledgeArchive(store, registry, () => engine, host)
    await resume.tick()
    expect(requests.slice(0, 2)).toEqual(['hub', 'default'])
    expect(requests[2]).toContain('symptom')
    expect(requests[2]).not.toContain('opaque-secret')
    expect(requests[2]).not.toContain('raw output')
    expect((await resume.status(session)).latest?.state).toBe('done')
    await resume.enqueue(session, 'Alpha')
    expect(calls.filter(name => name === 'library_create_doc')).toHaveLength(1)
})

it('stops on concurrent manual edits without issuing a write', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine } = fixture()
    let version = 0
    fake.call = async name => {
        calls.push(name)
        if (name === 'library_list_books') return asResult({ books: [{ book_id: 'book', name: '工程' }] })
        if (name === 'library_search') return asResult({ items: [{ ...article, version: String(++version) }], next_after_id: null })
        return asResult({ ...article, version: String(version), text: '手工内容', next_offset: null })
    }
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    machine.active = true
    await service.enqueue(session, 'Alpha')
    await service.tick()
    expect((await service.status(session)).latest).toMatchObject({ state: 'failed', error: 'conflict' })
    expect(calls).not.toContain('library_update_doc')
})

it('uses the selected authentication scheme on each Streamable HTTP request and exposes only approved tools', async () => {
    for (const auth of ['none', 'header', 'bearer'] as const) {
        const config = { name: 'manual', url: 'https://1.1.1.1/mcp', auth,
            key: auth === 'none' ? undefined : input.key, header: auth === 'header' ? 'X-Project-Key' : undefined }
        const requests: Headers[] = []
        const service = new Registry(store.knowledge, new McpVault(dir), connection => connectWith(connection, async (url, init) => {
            if (url.href !== config.url || init.redirect !== 'error') throw new Error('unexpected target')
            requests.push(new Headers(init.headers))
            if (init.method === 'GET') return new Response(null, { status: 405 })
            const { method, id, params } = JSON.parse(String(init.body))
            if (id === undefined) return new Response(null, { status: 202 })
            const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
                serverInfo: { name: 'manual', version: '1' } }
                : method === 'tools/list' ? { tools: ['approved', 'other'].map(name => ({ name, inputSchema: { type: 'object' } })) }
                : asResult({ value: params.arguments.value })
            return Response.json({ jsonrpc: '2.0', id, result })
        }))
        await service.save(auth, config, ['approved'])
        expect((await service.tools(auth, 'manual')).tools.map(t => t.name)).toEqual(['approved'])
        expect((await service.call(auth, 'manual', 'approved', { value: 42 })).structuredContent).toEqual({ value: 42 })
        await expect(service.call(auth, 'manual', 'other', {})).rejects.toThrow('denied')
        expect(requests.length).toBeGreaterThan(3)
        expect(requests.every(h => h.get('Authorization') === (auth === 'bearer' ? 'Bearer ' + input.key : null)
            && h.get('X-Project-Key') === (auth === 'header' ? input.key : null))).toBe(true)
    }
})

it('forgets queued work when its source session is deleted', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine, requests } = fixture()
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    await service.enqueue(session, 'Alpha')
    expect(store.knowledge.pending()).toHaveLength(1)
    expect(store.sessions.deleteSession(session.id, session.namespace)).toBe(true)
    machine.active = true
    await service.tick()
    expect(store.knowledge.pending()).toHaveLength(0)
    expect(requests).toHaveLength(0)
})

it('accepts read-only grants with no destination and follows the live Key grant', async () => {
    const enabled = requiredTools.slice(0, 4)
    fake.tools = async () => enabled.map(name => ({ name, inputSchema: { type: 'object' } }))
    const granted = [{ book_id: 'first', name: 'First' }, { book_id: 'second', name: 'Second' }]
    fake.call = async (name, args) => {
        if (name === 'library_list_books') return asResult({ books: granted })
        if (name === 'library_search') {
            expect(args.book_id).toBeUndefined()
            return asResult({ items: granted.map(b => ({ ...article, book_id: b.book_id })) })
        }
        throw new Error('unexpected call')
    }
    await registry.save('default', input, enabled, undefined, undefined, { followTools: true })
    const { session, engine, requests } = fixture()
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    expect(await service.status(session)).toMatchObject({ available: false, readOnly: true, books: granted })
    await expect(service.enqueue(session, 'Alpha', undefined, 'first')).rejects.toThrow('disabled')
    expect(requests.length).toBe(0)
    const search = () => registry.call('default', 'xiaomaque', 'library_search', { query: 'Alpha' })
    expect((await search()).structuredContent?.items).toHaveLength(2)
    granted.shift()
    expect((await search()).structuredContent?.items).toHaveLength(1)
    await expect(registry.call('default', 'xiaomaque', 'create_draft', {})).rejects.toThrow('denied')
    enabled.push('library_create_doc', 'library_update_doc')
    expect((await service.status(session, true)).available).toBe(true)
    expect((await registry.tools('default', 'xiaomaque')).tools.map(t => t.name)).toContain('create_draft')
})

it('restores the matching receipt and repository destination when reusing an earlier archive', async () => {
    const books = [{ book_id: 'book', name: 'First' }, { book_id: 'target', name: 'Second' }]
    const original = fake.call
    fake.call = async (name, args) => {
        if (name === 'library_list_books') return asResult({ books })
        if (name === 'library_create_doc') return asResult({ ...article, book_id: args.book_id })
        return original(name, args)
    }
    await registry.save('default', input, selection.tools)
    const { session, engine, machine, requests } = fixture()
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    const submit = (book: string) => service.enqueue(session, 'Alpha', undefined, book)
    const first = await submit('book')
    await submit('target')
    await service.tick()
    machine.active = true
    await service.tick()
    expect((await service.status(session)).book).toBe('target')
    const count = requests.length
    expect(await submit('book')).toMatchObject({ id: first.id, state: 'done' })
    expect(await service.status(session)).toMatchObject({ book: 'book', latest: { id: first.id, book: 'book', state: 'done' } })
    expect(requests).toHaveLength(count)
    expect(store.knowledge.jobs('default', session.id)).toHaveLength(2)
})

it('does not preselect a legacy forced location or redirect writes when the grant changes', async () => {
    const books = [{ book_id: 'book', name: 'First' }, { book_id: 'target', name: 'Second' }]
    const original = fake.call
    fake.call = async (name, args) => name === 'library_list_books' ? asResult({ books }) : original(name, args)
    await registry.save('default', input, selection.tools, 'book')
    const { session, engine, requests, machine } = fixture()
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    const config = registry.current('default', 'xiaomaque')!
    store.knowledge.bind(libraryScope('default', config), 'a'.repeat(64), 'Alpha')
    const options = await service.status(session)
    expect(options.book).toBeUndefined()
    expect(options.books).toHaveLength(2)
    expect((await registry.call('default', 'xiaomaque', 'library_list_books', {})).structuredContent?.books).toHaveLength(1)
    await expect(registry.call('default', 'xiaomaque', 'project_context', {
        project: 'Alpha', book_id: 'target'
    })).rejects.toThrow('denied')
    expect(calls).not.toContain('library_search')
    await expect(service.enqueue(session, 'Alpha')).rejects.toThrow('book_required')
    await service.enqueue(session, 'Alpha', undefined, 'target')
    await service.tick()
    books.pop()
    machine.active = true
    await service.tick()
    expect((await service.status(session, true)).latest).toBeUndefined()
    expect(store.knowledge.jobs(session.namespace, session.id)[0].error).toBe('permissions')
    expect(requests).toHaveLength(0)
    expect(calls).not.toContain('library_create_doc')
    await expect(service.enqueue(session, 'Alpha', undefined, 'target')).rejects.toThrow('book_required')
    books[0] = { book_id: 'other', name: 'Other' }
    await expect(service.enqueue(session, 'Alpha')).rejects.toThrow('book_required')
})

it('retries an old source Runner failure only on request, keeping the original book and job', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine, requests } = fixture()
    const service = new KnowledgeArchive(store, registry, () => engine, host)
    const ticket = await service.enqueue(session, 'Alpha')
    await service.tick()
    const [old] = store.knowledge.jobs(session.namespace, session.id)
    store.knowledge.put({ ...old, state: 'failed', error: 'upgrade' })
    machine.active = true
    const events: string[][] = []
    const upgraded = new KnowledgeArchive(store, registry, () => engine, {
        ...host, notify: async (ns, sid, result) => {
            events.push([ns, sid, result.project, result.state])
        }
    })
    await upgraded.tick()
    expect(requests).toHaveLength(0)
    expect((await upgraded.status(session)).latest).toMatchObject({ error: 'upgrade', book: 'book' })
    await upgraded.enqueue(session, 'Alpha', ticket.id, 'book')
    await upgraded.tick()
    expect(requests.slice(0, 2)).toEqual(['hub', session.namespace])
    expect(events).toEqual([])
    expect((await upgraded.status(session)).latest).toMatchObject({ state: 'done', id: ticket.id, book: 'book' })
    await expect(upgraded.enqueue(session, 'Alpha', ticket.id, 'book')).rejects.toThrow('changed')
    expect(calls.filter(name => name === 'library_create_doc')).toHaveLength(1)
})

it('silently waits for the Hub and saves without a source device', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine, requests } = fixture()
    delete session.metadata!.machineId
    const events: string[] = []
    const service = new KnowledgeArchive(store, registry, () => engine, {
        ...host, notify: async (_, __, result) => { events.push(result.state) }
    })
    expect((await service.status(session)).available).toBe(true)
    await service.enqueue(session, 'Alpha')
    await service.tick()
    await service.tick()
    expect(events).toEqual([])
    expect(requests).toHaveLength(0)
    machine.active = true
    await service.tick()
    expect(events).toEqual([])
    expect((await service.status(session)).latest?.state).toBe('done')
    expect(requests.slice(0, 2)).toEqual(['hub', 'default'])
})

it('never falls back to a source device if the Hub Runner is missing, outdated or replaced', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine, requests } = fixture()
    machine.active = true
    const lookups: string[] = []
    const events: string[] = []
    const available = engine.getMachineByNamespace
    engine.getMachineByNamespace = (id, ns) => {
        lookups.push(id)
        return available(id, ns)
    }
    let hubId: string | undefined
    const service = new KnowledgeArchive(store, registry, () => engine, {
        machineId: async () => hubId, notify: async (_, __, result) => { events.push(result.error!) }
    })
    const ticket = await service.enqueue(session, 'Alpha')
    await service.tick()
    hubId = 'hub'
    machine.metadata.capabilities = []
    await service.enqueue(session, 'Alpha', ticket.id, 'book')
    await service.tick()
    machine.metadata.capabilities = ['todo-assistant']
    const call = fake.call
    fake.call = async (name, args) => {
        if (name === 'library_search') hubId = 'replacement'
        return call(name, args)
    }
    await service.enqueue(session, 'Alpha', ticket.id, 'book')
    await service.tick()
    expect(events).toEqual(['hub_unconfigured', 'hub_upgrade', 'changed'])
    expect(new Set(lookups)).toEqual(new Set(['hub']))
    expect(requests).toHaveLength(0)
    expect(calls).not.toContain('library_create_doc')
})

it('reports a background failure once without resubmitting when the browser disconnects', async () => {
    await registry.save('default', input, selection.tools, selection.book)
    const { session, machine, engine } = fixture()
    machine.active = true
    engine.todoAssistant = async () => ({ ok: false, reason: 'timeout' })
    const events: string[][] = []
    const service = new KnowledgeArchive(store, registry, () => engine, {
        ...host, notify: async (ns, sid, result) => {
            events.push([ns, sid, result.project, result.state, result.error!])
            throw new Error('browser disconnected')
        }
    })
    await service.enqueue(session, 'Alpha')
    await service.tick()
    await service.tick()
    expect(events).toEqual([[session.namespace, session.id, 'Alpha', 'failed', 'model_timeout']])
    expect((await service.status(session)).latest).toMatchObject({ state: 'failed', error: 'model_timeout' })
    expect(calls).not.toContain('library_create_doc')
})
