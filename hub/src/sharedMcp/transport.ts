import { lookup } from 'node:dns/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema, type Tool, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ConnectionInput } from '@hapi/protocol'
import { publicModelAddress } from '../config/codexModelDiscovery'

export class BridgeError extends Error {
    constructor(readonly code: string) { super(code) }
}
export interface Remote {
    tools(): Promise<Tool[]>
    call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
    close(): Promise<void>
}
export type Dial = (config: ConnectionInput) => Promise<Remote>

export const connect: Dial = config => connectWith(config, fetch)

export async function connectWith(config: ConnectionInput, request: (url: URL, init: RequestInit & { tls: { serverName: string; rejectUnauthorized: boolean } }) => Promise<Response>): Promise<Remote> {
    const url = new URL(config.url)
    const serverName = url.hostname.replace(/^\[|\]$/g, '')
    const timeout = AbortSignal.timeout(12000)
    const addresses = await Promise.race([lookup(serverName, { all: true }),
        new Promise<never>((_, reject) => timeout.addEventListener('abort', () => reject(new BridgeError('timeout')), { once: true }))])
    if (url.protocol !== 'https:' || !addresses.length || addresses.some(a => !publicModelAddress(a.address))) {
        throw new BridgeError('unsafe_url')
    }
    const target = new URL(url)
    const ip = addresses.find(a => a.family === 4) ?? addresses[0]
    target.hostname = ip.family === 6 ? '[' + ip.address + ']' : ip.address
    // Pin the vetted address for the whole MCP exchange, including SSE and session setup.
    const transport = new StreamableHTTPClientTransport(url, {
        fetch: async (input, init) => {
            if (String(input) !== url.href) throw new BridgeError('unsafe_url')
            const headers = new Headers(init?.headers)
            headers.set('Host', url.host)
            if (config.key) {
                if (config.auth === 'bearer') headers.set('Authorization', 'Bearer ' + config.key)
                if (config.auth === 'header' && config.header) headers.set(config.header, config.key)
            }
            const response = await request(target, {
                ...init, headers, redirect: 'error', keepalive: false,
                tls: { serverName, rejectUnauthorized: true },
                signal: AbortSignal.any([AbortSignal.timeout(20000), ...(init?.signal ? [init.signal] : [])])
            })
            if ([401, 403, 429].includes(response.status)) {
                await response.body?.cancel()
                throw new BridgeError(response.status === 429 ? 'rate_limit' : 'rejected')
            }
            if (!response.body) return response
            let bytes = 0
            const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                    bytes += chunk.length
                    if (bytes > 4 * 1024 * 1024) throw new BridgeError('too_large')
                    controller.enqueue(chunk)
                }
            }))
            return new Response(body, { status: response.status, headers: response.headers })
        }
    })
    const client = new Client({ name: 'hapix-shared', version: '1' })
    const close = () => client.close().catch(() => {})
    function safe<T>(value: T): T {
        if (config.key && JSON.stringify(value).includes(config.key)) throw new BridgeError('invalid_result')
        return value
    }
    try {
        await client.connect(transport, { timeout: 12000 })
        if (config.name !== 'xiaomaque' && client.getServerVersion()?.name === 'xiaomaque') {
            throw new BridgeError('use_preset')
        }
    } catch (e) {
        await close()
        throw e
    }
    return {
        close,
        async tools() {
            const tools: Tool[] = []
            let cursor: string | undefined
            do {
                const page = await client.listTools({ cursor }, { timeout: 12000 })
                tools.push(...page.tools)
                if (tools.length > 256 || (page.nextCursor && !page.tools.length)) throw new BridgeError('too_large')
                cursor = page.nextCursor
            } while (cursor)
            return safe(tools)
        },
        async call(name, args) {
            const result = await client.callTool({ name, arguments: args }, CallToolResultSchema, { timeout: 20000 })
            return safe(CallToolResultSchema.parse(result))
        }
    }
}
