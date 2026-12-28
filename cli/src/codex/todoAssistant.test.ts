import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAppServerClient } from './codexAppServerClient'
import { handleTodoAssistant } from './todoAssistant'

vi.mock('./shared/managedSource', async importOriginal => ({
    ...await importOriginal<typeof import('./shared/managedSource')>(),
    readManagedCodexSource: async () => undefined,
}))

const request = () => ({ type: 'plan', id: randomUUID(), prompt: 'Draft plan' })
function fakeClient() {
    const p = CodexAppServerClient.prototype
    vi.spyOn(p, 'connect').mockResolvedValue()
    vi.spyOn(p, 'initialize').mockResolvedValue({})
    vi.spyOn(p, 'readConfig').mockResolvedValue({ config: { mcp_servers: { plugin: { command: 'fixture' } } } })
    const start = vi.spyOn(p, 'startThread').mockResolvedValue({
        thread: { id: 'test', ephemeral: true, environments: [] },
        model: 'mock', approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false },
    })
    const launch = vi.spyOn(p, 'startTurn').mockResolvedValue({ turn: { id: 'turn' } })
    const notify = vi.spyOn(p, 'setNotificationHandler')
    const stop = vi.spyOn(p, 'disconnect').mockResolvedValue()
    const send = (method: string, params: object) => notify.mock.calls[0]![0]!(method, { threadId: 'test', ...params })
    return { start, launch, send, stop }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

describe('Todo planning only RPC', () => {
    it('uses an isolated ephemeral thread, ignores commentary and releases the worker on success', async () => {
        const f = fakeClient()
        const work = handleTodoAssistant(request())
        await vi.waitFor(() => expect(f.launch).toHaveBeenCalled())
        const thread = f.start.mock.calls[0]![0]
        expect(thread).toMatchObject({
            ephemeral: true, environments: [], sandbox: 'read-only', approvalPolicy: 'never',
            config: { mcp_servers: { plugin: { enabled: false } } },
        })
        expect(f.launch.mock.calls[0]![0]).toMatchObject({
            threadId: 'test', input: [{ type: 'text', text: 'Draft plan' }], sandboxPolicy: { type: 'readOnly' },
        })
        f.send('item/completed', { item: { type: 'agentMessage', text: '{"plan":null}' } })
        f.send('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'Late progress' } })
        f.send('turn/completed', { turn: { status: 'completed' } })
        expect(await work).toEqual({ ok: true, text: '{"plan":null}' })
        expect(f.stop).toHaveBeenCalledOnce()
        expect(existsSync(thread.cwd!)).toBe(false)
    })

    it('rejects tool attempts, unknown settings and incompatible thread responses', async () => {
        const f = fakeClient()
        expect((await handleTodoAssistant({ ...request(), path: '/example' })).ok).toBe(false)
        expect(f.start).not.toHaveBeenCalled()
        f.start.mockResolvedValueOnce({ thread: { id: 'test' }, model: 'unsupported' })
        expect(await handleTodoAssistant(request())).toEqual({ ok: false, reason: 'unsupported' })
        expect(f.launch).not.toHaveBeenCalled()
        const work = handleTodoAssistant(request())
        await vi.waitFor(() => expect(f.launch).toHaveBeenCalled())
        f.send('item/started', { item: { type: 'commandExecution' } })
        expect((await work).ok).toBe(false)
        expect(f.stop).toHaveBeenCalledTimes(2)
    })

    it('cancels the right turn and never forwards internal error text', async () => {
        const f = fakeClient()
        const cmd = request()
        const work = handleTodoAssistant(cmd)
        await vi.waitFor(() => expect(f.launch).toHaveBeenCalled())
        await handleTodoAssistant({ type: 'cancel', id: cmd.id })
        expect(await work).toEqual({ ok: false, reason: 'cancelled' })
        f.start.mockRejectedValueOnce(new Error('Private provider diagnostics'))
        expect(await handleTodoAssistant(request())).toEqual({ ok: false, reason: 'unavailable' })
        expect(f.stop).toHaveBeenCalledTimes(2)
    })
})

// Real Codex binary, fixture-only home and localhost fake Responses endpoint.
it.skipIf(process.env.HAPI_RUN_SHARED_CODEX_TESTS !== '1' || process.platform === 'win32')(
    'does not launch user MCP servers, invoke shell tools, or write a Codex transcript', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'todo-model-test-'))
        const marker = join(dir, 'started')
        const requests: string[][] = []
        const server = createServer(async (req, res) => {
            if (req.url !== '/v1/responses') { res.writeHead(404).end(); return }
            const chunks: Buffer[] = []
            for await (const chunk of req) chunks.push(Buffer.from(chunk))
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            requests.push(body.tools.map((tool: { name: string }) => tool.name))
            const item = { type: 'message', id: 'msg_test', role: 'assistant', phase: 'final_answer',
                content: [{ type: 'output_text', text: '{"reply":"ok"}' }] }
            const events = [
                { type: 'response.created', response: { id: 'fixture' } },
                { type: 'response.output_item.done', output_index: 0, item },
                { type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [item] } },
            ]
            res.writeHead(200, { 'Content-Type': 'text/event-stream' })
            res.end(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''))
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        try {
            vi.stubEnv('HOME', dir)
            vi.stubEnv('CODEX_HOME', dir)
            vi.stubEnv('HAPI_CODEX_MODEL_CATALOG_JSON', '')
            const port = (server.address() as { port: number }).port
            await writeFile(join(dir, 'config.toml'), [
                'model="gpt-5.4"', 'model_provider="todo_test"', 'check_for_update_on_startup=false',
                `notify=["touch",${JSON.stringify(join(dir, 'notified'))}]`,
                '[model_providers.todo_test]', 'name="Fixture"', `base_url="http://127.0.0.1:${port}/v1"`,
                'wire_api="responses"', 'request_max_retries=0', 'stream_max_retries=0',
                '[mcp_servers.unwanted]', 'command="touch"', `args=[${JSON.stringify(marker)}]`,
            ].join('\n'))
            expect(await handleTodoAssistant(request())).toEqual({ ok: true, text: '{"reply":"ok"}' })
            expect(requests).toHaveLength(1)
            expect(requests[0]!.filter(name => name !== 'request_user_input')).toEqual([])
            expect(existsSync(marker)).toBe(false)
            expect(existsSync(join(dir, 'notified'))).toBe(false)
            const files = await readdir(dir, { recursive: true })
            expect(files.some(name => name.endsWith('.jsonl'))).toBe(false)
        } finally {
            server.closeAllConnections()
            server.close()
            await rm(dir, { recursive: true, force: true })
        }
    }, 25_000,
)
