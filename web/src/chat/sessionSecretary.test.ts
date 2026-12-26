import { describe, expect, it } from 'vitest'
import type { AgentTextBlock, ChatToolCall, ToolCallBlock } from '@/chat/types'
import type { DecryptedMessage, Session } from '@/types/api'
import { buildSessionSecretary, isSecretaryQuiet } from './sessionSecretary'

const session: Session = {
    id: 's', namespace: 'default', seq: 1, createdAt: 1, updatedAt: 500_000,
    active: true, activeAt: 500_000, thinking: true, thinkingAt: 500_000, activeTurnStartedAt: 1_000,
    metadata: null, metadataVersion: 0, agentState: null, agentStateVersion: 0,
    model: null, modelReasoningEffort: null, effort: null, serviceTier: null
}
const user: DecryptedMessage = {
    id: 'u', seq: 1, localId: null, createdAt: 1_000, content: { role: 'user' }
}
const reply: AgentTextBlock = {
    kind: 'agent-text', id: 'r', localId: null, createdAt: 2_000, text: 'Reply'
}
function tool(id: string, overrides: Partial<ChatToolCall> = {}): ToolCallBlock {
    return {
        kind: 'tool-call', id, localId: null, createdAt: 3_000, children: [],
        tool: {
            id, name: id, state: 'running', input: {}, createdAt: 3_000, startedAt: 3_000,
            completedAt: null, execStartedAt: null, execCompletedAt: null, description: null, ...overrides
        }
    }
}

describe('session secretary', () => {
    it('prioritizes live requests and ignores stale transient state on a stopped session', () => {
        const busy = {
            ...session, backgroundTaskCount: 1, agentState: { requests: {
                approval: { tool: 'Bash', arguments: {}, createdAt: 33 },
                ask: { tool: 'request_user_input', arguments: {}, createdAt: 22 }
            } }
        }
        const input = { session: busy, messages: [], blocks: [tool('Bash')] }
        const waiting = buildSessionSecretary(input)
        expect(waiting.state).toBe('waiting')
        expect(waiting.pending.map(entry => entry.kind)).toEqual(['input', 'permission'])
        expect(buildSessionSecretary({ ...input, session: { ...busy, active: false } })).toMatchObject({
            state: 'inactive', pending: [], backgroundCount: 0, turnStartedAt: null, runningTool: null
        })
    })

    it('distinguishes autonomous tools, background work, explicit external waits and idle sessions', () => {
        const read = (changes: Partial<Session>) => buildSessionSecretary({
            session: { ...session, thinking: false, ...changes }, blocks: [], messages: []
        }).state
        expect(read({ derivedToolWork: true })).toBe('working')
        expect(read({ backgroundTaskCount: 2 })).toBe('background')
        expect(read({ metadata: { host: 'test', path: '/', waiting: { since: 300 } } })).toBe('external')
        expect(read({})).toBe('idle')
    })

    it('counts stream updates and nested work separately from the last visible reply', () => {
        const result = buildSessionSecretary({
            session,
            messages: [{ ...user, content: { role: 'assistant', content: 'Reply' }, id: 'chunk2', createdAt: 2_500 }],
            blocks: [
                { ...reply, sourceMessageIds: ['chunk1', 'chunk2'] },
                { ...tool('Agent'), children: [{ ...reply, createdAt: 4_000 }, tool('Read', {
                    state: 'completed', completedAt: 5_000, executionDurationMs: 222
                })] },
                { ...reply, kind: 'agent-reasoning', text: 'private', createdAt: 6_000 }
            ]
        })
        expect(result).toMatchObject({ lastWorkAt: 6_000, lastReplyAt: 2_500, runningTool: 'Agent' })
        expect(result.reply?.text).toBe('Reply')
        expect(result.timeline).toMatchObject([
            { title: 'Read', at: 5_000, durationMs: 222 },
            { title: 'Agent', at: 3_000, state: 'running' },
            { kind: 'reply', at: 2_500, title: null }
        ])
    })

    it('only quotes this turn, ignoring child messages, reasoning, tool logs and the notification footer', () => {
        const input = { session, messages: [user], blocks: [
            { ...reply, text: 'Visible text.\nAGENT_NOTIFY_SUMMARY {"summary":"hidden"}' },
            { ...tool('Test'), children: [{ ...reply, createdAt: 4_000, text: 'child log' }] },
            { ...reply, kind: 'agent-reasoning' as const, createdAt: 5_000, text: 'private' },
        ] }
        expect(buildSessionSecretary(input).reply).toEqual({ id: 'r', text: 'Visible text.' })
        expect(buildSessionSecretary({ ...input, isLive: false }).reply).toBeNull()
        const hidden = { ...user, id: 'r', content: { role: 'agent', content: {
            type: 'output', data: { isSidechain: true }
        } } }
        expect(buildSessionSecretary({ ...input, messages: [hidden] }).reply).toBeNull()
        const later = { ...user, createdAt: 6_000, invokedAt: 7_000 }
        expect(buildSessionSecretary({ ...input, messages: [later] }).reply).toBeNull()
        expect(buildSessionSecretary({ ...input, messages: [{ ...later, invokedAt: null }] }).reply?.text).toBe('Visible text.')
        expect(buildSessionSecretary({ ...input, messages: [{ ...later, steered: true }] }).reply?.text).toBe('Visible text.')
    })

    it('never reports a late tool from the previous turn as progress on the new task', () => {
        const result = buildSessionSecretary({ session, messages: [], blocks: [
            reply, tool('old', { state: 'completed', completedAt: 8_000 }),
            { kind: 'user-text', text: 'Check another file', localId: null, id: 'new', createdAt: 5_000 }
        ] })
        expect(result.task).toBe('Check another file')
        expect(result.reply).toBeNull()
        expect(result.lastStep).toBeNull()
    })

    it('keeps six recent events by activity time, including late results and explicit errors', () => {
        const result = buildSessionSecretary({ session, messages: [], blocks: [
            tool('Bash', { state: 'completed', completedAt: 10_000, startUnavailable: true }),
            ...Array.from({ length: 10 }, (_, i) => ({ ...reply, id: String(i), createdAt: 4_000 + i })),
            { kind: 'agent-event', id: 'a', createdAt: 5_000, event: { type: 'api-error', retryAttempt: 1, maxRetries: 3, error: {} } },
            { kind: 'agent-event', id: 'b', createdAt: 6_000, event: { type: 'error', message: 'failed' } }
        ] })
        expect(result.timeline.map(row => row.id)).toEqual(['Bash', 'b', 'a', '9', '8', '7'])
        expect(result.timeline[0].durationMs).toBeNull()
        expect(result.timeline[2].kind).toBe('retry')
        expect(result.lastWorkAt).toBe(10_000)
    })

    it('ignores heartbeat changes, user input and stale open calls when checking for silence', () => {
        const snapshot = buildSessionSecretary({ session, messages: [], blocks: [
            tool('old', { startedAt: 500 }),
            { kind: 'user-text', id: 'u', createdAt: 180_000, text: 'hello', localId: null }
        ] })
        expect(snapshot.runningTool).toBeNull()
        expect(snapshot.timeline[0].state).toBe('unknown')
        expect(isSecretaryQuiet(snapshot, 180_999)).toBe(false)
        expect(isSecretaryQuiet(snapshot, 181_000)).toBe(true)
        expect(isSecretaryQuiet({ ...snapshot, runningTool: 'Bash' }, 500_000)).toBe(false)
        expect(isSecretaryQuiet({ ...snapshot, backgroundCount: 1 }, 500_000)).toBe(false)
        expect(isSecretaryQuiet({ ...snapshot, state: 'waiting' }, 500_000)).toBe(false)
    })

    it('does not present an old search window as the live tail', () => {
        const result = buildSessionSecretary({ session, isLive: false, blocks: [reply, tool('Edit')], messages: [user] })
        expect(result).toMatchObject({ state: 'working', timeline: [], lastReplyAt: null, runningTool: null, delivery: null })
        expect(isSecretaryQuiet(result, 500_000)).toBe(false)
    })

    it.each<[Partial<DecryptedMessage>, string]>([
        [{}, 'sent'],
        [{ invokedAt: null, status: 'sent' }, 'queued'],
        [{ invokedAt: null, status: 'failed' }, 'failed'],
        [{ invokedAt: null, scheduledAt: 99_000 }, 'scheduled'],
        [{ invokedAt: null, deliveryState: 'indeterminate' }, 'indeterminate'],
        [{ invokedAt: null, deliveryState: 'indeterminate', deliveryPending: true }, 'sending'],
        [{ invokedAt: 5_000, status: 'queued' }, 'invoked']
    ])('checks the latest send even when an earlier prompt was acknowledged later (%o)', (fields, status) => {
        const messages = [{ ...user, ...fields }, { ...user, id: 'earlier', createdAt: 900, invokedAt: 9_000 }]
        expect(buildSessionSecretary({ session, blocks: [], messages }).delivery).toBe(status)
    })
})
