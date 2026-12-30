import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { McpConnection, McpSelection, PluginNameSchema } from '@hapi/protocol'
import type { WebAppEnv } from '../middleware/auth'
import { BridgeError } from '../../sharedMcp/transport'
import type { Registry } from '../../sharedMcp/registry'

const save = z.strictObject({ config: McpConnection, selection: McpSelection, revision: z.string().uuid().optional() })
const toggle = z.strictObject({ revision: z.string().uuid(), enabled: z.boolean().optional() })
const call = z.strictObject({ name: z.string().min(1).max(128), arguments: z.record(z.string(), z.unknown()) })
const limit = bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ code: 'too_large' }, 413) })

function failure(e: Error) {
    return { code: e instanceof BridgeError ? e.code : e instanceof z.ZodError ? 'invalid' : 'unavailable' }
}

export function sharedMcpSettings(registry: Registry) {
    const app = new Hono<WebAppEnv>()
    app.use('*', limit, async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.get('namespace') !== 'default') return c.json({ code: 'denied' }, 403)
        return await next()
    })
    app.onError((e, c) => c.json(failure(e), 400))
    app.get('/', c => c.json(registry.list(c.get('namespace'))))
    app.post('/create-book', async c => c.json(await registry.createBook(c.get('namespace'), McpConnection.parse(await c.req.json()))))
    app.post('/test', async c => c.json(await registry.probe(c.get('namespace'), McpConnection.parse(await c.req.json()))))
    app.post('/', async c => {
        const { config, selection, revision } = save.parse(await c.req.json())
        const ns = c.get('namespace')
        await registry.save(ns, config, selection.tools, selection.book, revision, selection)
        return c.json(registry.list(ns))
    })
    app.patch('/:name', async c => {
        const { revision, enabled } = toggle.parse(await c.req.json())
        if (enabled === undefined) throw new BridgeError('invalid')
        registry.change(c.get('namespace'), PluginNameSchema.parse(c.req.param('name')), revision, enabled)
        return c.json(registry.list(c.get('namespace')))
    })
    app.delete('/:name', async c => {
        const { revision } = toggle.parse(await c.req.json())
        registry.change(c.get('namespace'), PluginNameSchema.parse(c.req.param('name')), revision)
        return c.json(registry.list(c.get('namespace')))
    })
    return app
}

export function sharedMcpAgent(registry: Registry) {
    const app = new Hono<{ Variables: { namespace: string } }>()
    app.use('*', limit, async (c, next) => {
        c.header('Cache-Control', 'no-store')
        return await next()
    })
    app.onError((e, c) => c.json(failure(e), e instanceof BridgeError && e.code === 'disabled' ? 404 : 400))
    app.get('/', c => c.json({ servers: registry.list(c.get('namespace')).filter(t => t.enabled).map(t => t.name) }))
    app.get('/:name/tools', async c => c.json(await registry.tools(c.get('namespace'), c.req.param('name'))))
    app.post('/:name/call', async c => {
        const data = call.parse(await c.req.json())
        return c.json(await registry.call(c.get('namespace'), c.req.param('name'), data.name, data.arguments))
    })
    return app
}
