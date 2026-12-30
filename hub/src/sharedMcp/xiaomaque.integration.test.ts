import { test, expect } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Store } from '../store'
import { createCliRoutes } from '../web/routes/cli'
import type { Session, SyncEngine } from '../sync/syncEngine'
import { Registry } from './registry'
import { McpVault } from './vault'
import { connectWith } from './transport'
import { libraryCall, requiredTools } from './library'
import { KnowledgeArchive } from './archive'

// Opt-in interop check with an adjacent source checkout. All data, keys and listeners are ephemeral.
const checkout = process.env.HAPI_TEST_XMQ_CHECKOUT
test.skipIf(!checkout)('device CLI → Hub → private Xiaomaque instance → archive and retrieve', () => runLibraryTest(false), 45000)
test.skipIf(!checkout)('selects a different authorized book without modifying the first one', () => runLibraryTest(true), 45000)

async function runLibraryTest(multiple: boolean) {
    const root = await mkdtemp(join(tmpdir(), 'shared-mcp-'))
    const repo = resolve(import.meta.dir, '../../..')
    const store = new Store(':memory:')
    const processXmq = Bun.spawn(['node', '--input-type=module', '-e', `
        import { createInstance } from './tests/instance.mjs'
        const instance = await createInstance()
        try {
            const pass = instance.setup()
            await instance.start()
            const headers = {Origin:instance.origin, 'X-Library':'1','Content-Type':'application/json'}
            const login = await fetch(instance.root+'api/login',{method:'POST',headers,body:JSON.stringify({pass})})
            headers.Cookie = login.headers.get('set-cookie').split(';')[0]
            const res = await fetch(instance.root+'api/mcp/keys',{method:'POST',headers,body:JSON.stringify({
                name:'Integration',days:7,books:[],createBook:true,createDoc:true,editDoc:true,search:true,read:true
            })})
            if(!res.ok) throw Error('test grant failed')
            console.log(JSON.stringify([instance.root,(await res.json()).key]))
            for await (const _ of process.stdin) break
        } finally { await instance.dispose() }
    `], { cwd: checkout, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
    const client = new Client({ name: 'test-device', version: '1' })
    const cliApiToken = randomUUID()
    const config = () => ({ cliApiToken, dataDir: root, githubPrAwareness: false, sources: { githubPrAwareness: 'default' as const } })
    let stop = () => {}
    try {
        const data = await processXmq.stdout.getReader().read()
        const [url, key] = JSON.parse(new TextDecoder().decode(data.value)) as [string, string]
        const registry = new Registry(store.knowledge, new McpVault(root), input => connectWith(input, (_, init) => {
            const headers = new Headers(init.headers)
            headers.delete('Host')
            return fetch(url + 'mcp', { method: init.method, body: init.body, signal: init.signal, headers })
        }))
        // Numeric public test input avoids DNS. The injected fetch always addresses the loopback fixture.
        const input = { name: 'xiaomaque', url: 'https://1.1.1.1/library/mcp', auth: 'bearer' as const, key }
        await expect(registry.probe('default', { ...input, key: 'invalid-test-key' })).rejects.toThrow('rejected')
        const probe = await registry.createBook('default', input)
        expect(probe.fullText).toBe(true)
        expect(probe.books).toHaveLength(1)
        await registry.save('default', input, requiredTools, probe.books[0].book_id)
        const app = new Hono().route('/cli', createCliRoutes(() => null, null, config, registry))
        const hub = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
        stop = () => { hub.stop(true) }
        execFileSync('git', ['init', '--quiet'], { cwd: root })
        execFileSync('git', ['remote', 'add', 'origin', 'git@example.org:team/demo.git'], { cwd: root })
        const project = { name: 'demo', id: createHash('sha256').update('example.org/team/demo').digest('hex') }
        await client.connect(new StdioClientTransport({ command: process.execPath,
            args: [join(repo, 'cli/src/index.ts'), 'shared-mcp', 'xiaomaque'], cwd: root,
            env: { PATH: process.env.PATH!, HOME: root, HAPI_HOME: root, CLI_API_TOKEN: cliApiToken,
                HAPI_API_URL: 'http://127.0.0.1:' + hub.port }, stderr: 'pipe' }))
        const session = store.sessions.getOrCreateSession('trial', { machineId: 'source', path: '/repo', host: 'test', knowledgeProject: project }, null, 'default') as unknown as Session
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'HTTP 401' } })
        let summary = '通过中台共享 MCP'
        const engine = {
            getSessionByNamespace: () => session,
            getMachineByNamespace: () => ({ active: true, metadata: { capabilities: ['todo-assistant'] } }),
            todoAssistant: async () => ({ ok: true, text: JSON.stringify({ consensus: summary, topics: [
                { kind: '问题与解决方案', title: '连接报错', summary: '检查授权', body: 'HTTP 401 时核对 Bearer 认证。' }
            ] }) })
        } as unknown as SyncEngine
        const service = new KnowledgeArchive(store, registry, () => engine)
        const ticket = await service.enqueue(session, 'Example')
        for (let i = 0; i < 150 && (await service.status(session)).latest?.state === 'writing'; i++) await Bun.sleep(100)
        expect((await service.status(session)).latest).toMatchObject({ state: 'done' })
        expect((await service.status(session)).latest?.links).toHaveLength(2)
        expect((await service.enqueue(session, 'Example')).id).toBe(ticket.id)
        const context = await client.callTool({ name: 'project_context', arguments: {} })
        expect(context.structuredContent).toMatchObject({ found: true, title: '项目共识' })
        const overview = z.object({ text: z.string(), doc_id: z.number() })
        if (!multiple) {
            const catalog = await client.listTools()
            expect(catalog.tools.map(t => t.name)).toContain('create_draft')
            expect(catalog.tools.map(t => t.name)).not.toContain('library_update_doc')
            const created = (await client.callTool({ name: 'create_draft', arguments: {
                project: 'Example', title: '草稿', markdown: '初稿'
            } })).structuredContent as Record<string, unknown>
            expect(created.title).toBe('草稿')
            const updated = await client.callTool({ name: 'edit_draft', arguments: {
                doc_id: created.doc_id, version: created.version, old_text: '初稿', markdown: '修改稿'
            } })
            expect(updated.isError).not.toBe(true)
            const result = await client.callTool({ name: 'library_search', arguments: { query: 'HTTP 401' } })
            expect(result.structuredContent).toMatchObject({ items: [{ title: '连接报错' }] })
            const [item] = (result.structuredContent as { items: Record<string, unknown>[] }).items
            const blocked = await client.callTool({ name: 'edit_draft', arguments: {
                doc_id: item.doc_id, version: item.version, old_text: '检查授权', markdown: '覆盖'
            } })
            expect(blocked.isError).toBe(true)
            expect(JSON.stringify([catalog, result, created, registry.list('default')]).includes(key)).toBe(false)
            store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: '保留历史记录' } })
            summary = '追加记录保留历史'
            await service.enqueue(session, 'Example')
            for (let i = 0; i < 150 && (await service.status(session)).latest?.state === 'writing'; i++) await Bun.sleep(100)
            expect((await service.status(session)).latest?.state).toBe('done')
            const extended = await client.callTool({ name: 'project_context', arguments: {} })
            const current = overview.parse(extended.structuredContent)
            expect(current.text).toContain('通过中台共享 MCP')
            expect(current.text).toContain('追加记录保留历史')
            expect(current.doc_id).toBe(overview.parse(context.structuredContent).doc_id)
            service.stop()
            return
        }
        const current = overview.parse(context.structuredContent)
        // A former one-book selection was an access limit, not a user's choice of destination.
        const first = probe.books[0].book_id
        const previous = registry.current('default', 'xiaomaque')!
        const second = await registry.use('default', 'xiaomaque', async remote =>
            z.object({ book_id: z.string() }).parse(await libraryCall(remote, 'library_create_book', { name: 'Second' })))
        const books = async () => z.object({ books: z.array(z.object({ book_id: z.string() })) }).parse(
            (await client.callTool({ name: 'library_list_books', arguments: {} })).structuredContent).books
        expect(await books()).toHaveLength(1)
        expect((await service.status(session, true)).books).toHaveLength(2)
        await registry.save('default', input, requiredTools, undefined, previous.revision, { allBooks: true })
        expect(await books()).toHaveLength(2)
        const options = await service.status(session)
        expect(options.book).toBe(first)
        expect(options.latest?.book).toBe(first)
        await expect(service.enqueue(session, 'Example')).rejects.toThrow('book_required')
        await expect(service.enqueue(session, 'Example', undefined, 'unknown')).rejects.toThrow('book_required')
        await expect(service.enqueue(session, 'Example', undefined, first, previous.revision)).rejects.toThrow('changed')
        const other = await service.enqueue(session, 'Example', undefined, second.book_id, options.revision)
        expect(other.book).toBe(second.book_id)
        for (let i = 0; i < 150 && (await service.status(session)).latest?.state === 'writing'; i++) await Bun.sleep(100)
        expect((await service.status(session)).latest).toMatchObject({ state: 'done' })
        expect((await service.status(session)).book).toBe(second.book_id)
        const both = await client.callTool({ name: 'library_search', arguments: { query: 'HTTP 401' } })
        const docs = z.object({ items: z.array(z.object({ book_id: z.string() })) })
        expect(docs.parse(both.structuredContent).items.map(d => d.book_id)).toEqual([first, second.book_id])
        const one = await client.callTool({ name: 'library_search', arguments: { query: 'HTTP 401', book_id: first } })
        expect(docs.parse(one.structuredContent).items.map(d => d.book_id)).toEqual([first])
        const selected = await client.callTool({ name: 'project_context', arguments: {} })
        expect(selected.structuredContent).toMatchObject({ found: true, book_id: second.book_id })
        const original = await client.callTool({ name: 'project_context', arguments: { project: 'Example', book_id: first } })
        expect(overview.parse(original.structuredContent)).toEqual(current)
        service.stop()
    } finally {
        await client.close()
        stop()
        processXmq.stdin.end()
        await processXmq.exited
        store.close()
        await rm(root, { recursive: true, force: true })
    }
}
