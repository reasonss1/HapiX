import type { ChatBlock } from '@/chat/types'
import { toolDurationMs } from '@/components/ToolCard/toolDuration'
import { isQueuedForInvocation, isUserMessage } from '@/lib/messages'
import { getPendingRequestEntries, type PendingRequestEntry } from '@/lib/pendingRequests'
import { truncate } from '@/lib/toolInputUtils'
import type { DecryptedMessage, MessageStatus, Session } from '@/types/api'

export type SecretaryActivity = {
    id: string
    kind: 'tool' | 'reply' | 'error' | 'retry'
    title: string | null
    state: 'running' | 'completed' | 'error' | 'pending' | 'unknown'
    /** Last observed event for this row. For live tools, the start time. */
    at: number
    durationMs: number | null
}

export type SessionSecretary = {
    state: 'inactive' | 'waiting' | 'external' | 'working' | 'background' | 'idle'
    pending: PendingRequestEntry[]
    lastWorkAt: number | null
    lastReplyAt: number | null
    turnStartedAt: number | null
    delivery: MessageStatus | 'invoked' | 'scheduled' | 'indeterminate' | null
    timeline: SecretaryActivity[]
    runningTool: string | null
    backgroundCount: number
    isLive: boolean
}

function messageDelivery(message: DecryptedMessage | undefined): SessionSecretary['delivery'] {
    if (!message) return null
    // A late CLI acknowledgement wins over the optimistic row's status.
    if (message.invokedAt != null) return 'invoked'
    if (message.status === 'failed') return 'failed'
    if (message.deliveryPending || message.status === 'sending') return 'sending'
    if (message.deliveryState === 'indeterminate') return 'indeterminate'
    if (message.scheduledAt != null) return 'scheduled'
    if (isQueuedForInvocation(message)) return 'queued'
    return message.status ?? 'sent'
}

const TIMELINE_LIMIT = 6

/** Derive from the already loaded conversation. Never poll the agent or count heartbeats as work. */
export function buildSessionSecretary({ session, blocks, messages, isLive = true }: {
    session: Session
    blocks: readonly ChatBlock[]
    messages: readonly DecryptedMessage[]
    isLive?: boolean
}): SessionSecretary {
    const pending = session.active ? getPendingRequestEntries(session.agentState?.requests) : []
    const backgroundCount = session.active ? session.backgroundTaskCount ?? session.backgroundTasks?.length ?? 0 : 0
    const working = session.active && (session.thinking || session.derivedToolWork === true)
    const state = !session.active ? 'inactive'
        : pending.length ? 'waiting'
        : session.metadata?.waiting ? 'external'
        : working ? 'working'
        : backgroundCount ? 'background'
        : 'idle'
    const snapshot: SessionSecretary = {
        state, pending, backgroundCount, isLive,
        turnStartedAt: working ? session.activeTurnStartedAt ?? null : null,
        lastWorkAt: null, lastReplyAt: null, delivery: null, timeline: [], runningTool: null
    }
    // Search/history windows can end many turns before the current conversation.
    if (!isLive) return snapshot

    let latestUser: DecryptedMessage | undefined
    const messageTimes = new Map<string, number>()
    for (const message of messages) {
        messageTimes.set(message.id, message.createdAt)
        // Rows are ordered by invocation time, which can differ from send order.
        if (isUserMessage(message) && message.createdAt >= (latestUser?.createdAt ?? 0)) latestUser = message
    }
    snapshot.delivery = messageDelivery(latestUser)

    // Overlapping tools and child calls may finish well after their position in
    // the chat. Keep only the newest rows without sorting the full transcript.
    const { timeline } = snapshot
    function record(activity: SecretaryActivity) {
        if (activity.at <= 0) return
        const index = timeline.findIndex(other => other.at <= activity.at)
        if (index < 0) {
            if (timeline.length < TIMELINE_LIMIT) timeline.push(activity)
        } else {
            timeline.splice(index, 0, activity)
            if (timeline.length > TIMELINE_LIMIT) timeline.pop()
        }
    }

    let lastWorkAt = 0
    let lastReplyAt = 0
    let runningSince = 0
    const turnBoundary = snapshot.turnStartedAt ?? latestUser?.invokedAt ?? 0

    function visit(items: readonly ChatBlock[], live: boolean, nested = false) {
        for (const block of items) {
            if (block.kind === 'user-text' || (block.kind === 'cli-output' && block.source === 'user')) continue
            let at = block.createdAt
            if (block.kind === 'tool-call') {
                const { tool } = block
                at = tool.completedAt ?? tool.startedAt ?? at
                const title = truncate(tool.nativeTitle?.trim() || tool.description?.trim() || tool.name, 100)
                const open = tool.state === 'running' || tool.state === 'pending'
                const current = live && at >= turnBoundary && !tool.startUnavailable
                const toolState = open && !current ? 'unknown' : tool.state
                if (toolState === 'running' && at >= runningSince) {
                    runningSince = at
                    snapshot.runningTool = title
                }
                record({ id: block.id, at, title, kind: 'tool', state: toolState, durationMs: toolDurationMs(tool) })
                visit(block.children, current && open, true)
            } else if (block.kind === 'agent-event') {
                const type = block.event.type
                if (type !== 'error' && type !== 'api-error' && type !== 'limit-reached') continue
                const retry = type === 'api-error' && typeof block.event.retryAttempt === 'number'
                    && typeof block.event.maxRetries === 'number' && block.event.retryAttempt < block.event.maxRetries
                record({ id: block.id, at, title: null, kind: retry ? 'retry' : 'error', state: 'error', durationMs: null })
            } else if (block.kind === 'agent-text' || block.kind === 'agent-reasoning') {
                // A coalesced stream keeps the first chunk's createdAt.
                const tailId = block.sourceMessageIds?.at(-1)
                if (tailId) at = messageTimes.get(tailId) ?? at
                if (!nested && block.kind === 'agent-text' && block.text.trim()) {
                    lastReplyAt = Math.max(lastReplyAt, at)
                    record({ id: block.id, at, title: null, kind: 'reply', state: 'completed', durationMs: null })
                }
            }
            lastWorkAt = Math.max(lastWorkAt, at)
        }
    }
    visit(blocks, working || state === 'waiting')
    snapshot.lastWorkAt = lastWorkAt || null
    snapshot.lastReplyAt = lastReplyAt || null
    return snapshot
}

/** Cheap clock-only check. Silence is a lack of visible updates, never proof of failure. */
export function isSecretaryQuiet(snapshot: SessionSecretary, now: number): boolean {
    if (!snapshot.isLive || snapshot.state !== 'working' || snapshot.runningTool || snapshot.backgroundCount) return false
    if (!snapshot.turnStartedAt) return false
    return now - Math.max(snapshot.turnStartedAt, snapshot.lastWorkAt ?? 0) >= 3 * 60_000
}
