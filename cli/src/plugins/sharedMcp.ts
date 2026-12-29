import { knowledgeProject } from './project'
import { PluginNameSchema } from '@hapi/protocol'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { getHappyCliCommand, type HappyCliCommand } from '@/utils/spawnHappyCLI'
import { configuration } from '@/configuration'
import { logger } from '@/ui/logger'
import { createHubToolProxy, requestHubMcp } from './hubTodo'

export async function loadSharedServers(): Promise<Record<string, HappyCliCommand>> {
    if (!configuration.cliApiToken) return {}
    try {
        const response = await requestHubMcp('shared-mcp', undefined, 5000) as { servers?: unknown }
        const names = PluginNameSchema.array().max(24).parse(response.servers)
        return Object.fromEntries(names.map(name => ['hapi-shared-' + name, getHappyCliCommand(['shared-mcp', name])]))
    } catch {
        logger.debug('[Shared MCP] No bridge available')
        return {}
    }
}

export async function runSharedServer(raw: string) {
    const name = PluginNameSchema.parse(raw)
    const server = createHubToolProxy('hapi-shared-' + name, (path, body) => {
        const call = body as { name: string; arguments: Record<string, unknown> } | undefined
        if (name === 'xiaomaque' && call?.name === 'project_context') {
            call.arguments.repository = knowledgeProject(process.cwd())?.id
        }
        return requestHubMcp('shared-mcp/' + name + '/' + path, body)
    })
    await server.connect(new StdioServerTransport())
}
