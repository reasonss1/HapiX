import { initializeToken } from '@/ui/tokenInit'
import { runSharedServer } from '@/plugins/sharedMcp'
import type { CommandDefinition } from './types'

export const sharedMcpCommand: CommandDefinition = {
    name: 'shared-mcp',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        await initializeToken()
        await runSharedServer(commandArgs[0])
    }
}
