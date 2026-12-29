import { describe, expect, it, vi } from 'vitest'
import { repositoryIdentity } from './project'
import { loadClaudePluginServers, loadCodexPluginServers } from './agentConfig'
import { getSystemPrompt } from '@/claude/utils/systemPrompt'
import { getCodexSystemPrompt } from '@/codex/utils/systemPrompt'

vi.mock('axios', () => ({ default: { request: vi.fn(async ({ url }) => ({
    status: 200, data: url.endsWith('shared-mcp') ? { servers: ['xiaomaque'] } : { available: false }
})) } }))
vi.mock('@/utils/spawnHappyCLI', () => ({ getHappyCliCommand: (args: string[]) => ({ command: 'device', args }) }))
vi.mock('./manager', () => ({ pluginsEnabled: () => false }))

describe('shared HTTP MCP', () => {
    it('identifies the same repository across worktrees, transports and credentials', () => {
        const project = repositoryIdentity('git@example.org:team/product.git')
        expect(project?.name).toBe('product')
        const remote = new URL('https://example.org/team/product.git?source=test')
        remote.username = 'test-user'
        remote.password = 'fixture'
        expect(repositoryIdentity(remote.href)).toEqual(project)
        expect(repositoryIdentity('https://example.org/other/product')?.id).not.toBe(project?.id)
        expect(repositoryIdentity('/local/product')).toBeUndefined()
    })
    it('injects the proxy without local plugin management and scopes reading instructions to enabled sessions', async () => {
        for (const cfg of [await loadClaudePluginServers(), await loadCodexPluginServers()]) {
            expect(cfg['hapi-shared-xiaomaque']).toMatchObject({ command: 'device', args: ['shared-mcp','xiaomaque'] })
        }
        expect(getSystemPrompt()).not.toContain('xiaomaque')
        expect(getSystemPrompt(true)).toContain('项目共识')
        expect(getCodexSystemPrompt(process.env, true)).not.toContain('xiaomaque')
        expect(getCodexSystemPrompt(process.env, true, true)).toContain('项目共识')
    })
})
