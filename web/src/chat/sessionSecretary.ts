import { extractSearchableMessageText } from '@hapi/protocol/messages'
import { inferGroupedSummaryIntent, safeGroupedLabelValue } from '@/components/ToolCard/groupedPresentation'
import type { AgentTextBlock, ChatBlock, ToolCallBlock, UserTextBlock } from '@/chat/types'
import { toolDurationMs } from '@/components/ToolCard/toolDuration'
import { isQueuedForInvocation, isUserMessage } from '@/lib/messages'
import { getPendingRequestEntries, type PendingRequestEntry } from '@/lib/pendingRequests'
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
    /** Text from the current request only. No reasoning, tool output or child replies. */
    reply: { text: string, id: string } | null
    task: string | null
    lastStep: SecretaryActivity | null
    requestAt: number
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

type Translate = (key: string) => string

// Classify common shell tasks locally. Never put a command, argument or output in the label.
function shellTitle(block: ToolCallBlock, t: Translate): string {
    const input = block.tool.input
    const raw = input && typeof input === 'object' && 'command' in input ? input.command : ''
    const command = (Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '').slice(0, 2048)
    const run = command.replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-[a-z]*c\s+['"]?/i, '').trim()
    const task = run.split(/\n|&&|;/).map(line => line.trim()).find(line => line && !/^(?:cd|export|set)\s/.test(line)) ?? ''
    if (/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?(?:test|vitest)|pytest|cargo test|go test|python3? -m (?:pytest|unittest)|(?:\S*\/)?playwright test)\b/i.test(task)) return t('session.secretary.tests')
    if (/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?typecheck|tsc)\b/i.test(task)) return t('session.secretary.types')
    if (/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?build|cargo build|go build|make)\b/i.test(task)) return t('session.secretary.build')
    if (/^git\s+(?:diff|log|show|status|branch|rev-parse)\b/.test(task)) return t('session.secretary.git')
    if (/^(?:rg|grep|find)\s/.test(task)) return t('toolGroup.friendly.searchContent')
    if (/^(?:cat|head|tail|ls|sed -n)\s/.test(task)) return t('toolGroup.friendly.inspectFiles')
    const intent = inferGroupedSummaryIntent(block)
    if (intent === 'inspect-files') return t('toolGroup.friendly.inspectFiles')
    if (intent === 'search-content') return t('toolGroup.friendly.searchContent')
    return t('toolGroup.friendly.genericCommand')
}

function preview(block: AgentTextBlock | UserTextBlock): string | null {
    // Use the same visible prose and notification-footer rules as message search.
    const text = block.text.trim()
    if (!text || /^(?:\{\s*"|\[\s*\{|<[^>]+>)/.test(text)) return null
    const role = block.kind === 'agent-text' ? 'agent' : 'user'
    const prose = extractSearchableMessageText({ role, content: text }, { maxSourceCharacters: 1200 })?.text
    if (!prose) return null
    const compact = prose.replace(/\s+/g, ' ').trim()
    const limit = role === 'agent' ? 180 : 64
    return compact.length > limit ? compact.slice(0, limit) + '…' : compact
}

/** Derive from the already loaded conversation. Never poll the agent or count heartbeats as work. */
export function buildSessionSecretary({ session, blocks, messages, isLive = true, t }: {
    session: Session
    blocks: readonly ChatBlock[]
    messages: readonly DecryptedMessage[]
    isLive?: boolean
    t?: Translate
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
        lastWorkAt: null, lastReplyAt: null, reply: null, task: null, lastStep: null, requestAt: 0,
        delivery: null, timeline: [], runningTool: null
    }
    // Search/history windows can end many turns before the current conversation.
    if (!isLive) return snapshot

    let latestUser: DecryptedMessage | undefined
    const byId = new Map<string, DecryptedMessage>()
    for (const message of messages) {
        byId.set(message.id, message)
        // Rows are ordered by invocation time, which can differ from send order.
        if (!isUserMessage(message)) continue
        if (message.createdAt >= (latestUser?.createdAt ?? 0)) latestUser = message
        if (!message.steered && message.invokedAt !== null && message.status !== 'failed' && message.status !== 'sending') {
            snapshot.requestAt = Math.max(snapshot.requestAt, message.invokedAt ?? message.createdAt)
        }
    }
    snapshot.delivery = messageDelivery(latestUser)
    // A queued follow-up must not make the running task disappear. Resolve the
    // boundary before visiting tools, whose results can arrive out of order.
    let prompt: UserTextBlock | undefined
    for (const block of blocks) {
        if (block.kind !== 'user-text' || block.steered) continue
        const row = byId.get(block.id)
        const status = row?.status ?? block.status
        if (row?.steered || row?.invokedAt === null || block.invokedAt === null || status === 'failed' || status === 'sending') continue
        const at = row?.invokedAt ?? block.invokedAt ?? block.createdAt
        if (at >= snapshot.requestAt) {
            snapshot.requestAt = at
            prompt = block
        }
    }
    if (prompt) snapshot.task = safeGroupedLabelValue(preview(prompt))
    const turnBoundary = Math.max(snapshot.turnStartedAt ?? 0, snapshot.requestAt)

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
    let latestReply: AgentTextBlock | undefined
    function step(activity: SecretaryActivity) {
        if (activity.at >= turnBoundary && activity.at >= (snapshot.lastStep?.at ?? 0)) snapshot.lastStep = activity
    }

    function visit(items: readonly ChatBlock[], live: boolean, nested = false) {
        for (const block of items) {
            if (block.kind === 'user-text' || (block.kind === 'cli-output' && block.source === 'user')) continue
            let at = block.createdAt
            if (block.kind === 'tool-call') {
                const { tool } = block
                at = tool.completedAt ?? tool.startedAt ?? at
                const label = safeGroupedLabelValue(tool.nativeTitle?.trim() || tool.description?.trim() || null)
                const isShell = /^(?:CodexBash|Bash|Shell|exec_command)$/i.test(tool.name)
                const title = t && isShell && (!label || label === tool.name)
                    ? shellTitle(block, t) : label ?? safeGroupedLabelValue(tool.name)
                const open = tool.state === 'running' || tool.state === 'pending'
                const current = live && at >= turnBoundary && !tool.startUnavailable
                const toolState = open && !current ? 'unknown' : tool.state
                if (toolState === 'running' && at >= runningSince) {
                    runningSince = at
                    snapshot.runningTool = title
                }
                const activity: SecretaryActivity = {
                    id: block.id, at, title, kind: 'tool', state: toolState, durationMs: toolDurationMs(tool)
                }
                record(activity)
                if (!nested && !open && (tool.startedAt ?? block.createdAt) >= turnBoundary) step(activity)
                visit(block.children, current && open, true)
            } else if (block.kind === 'agent-event') {
                const type = block.event.type
                if (type !== 'error' && type !== 'api-error' && type !== 'limit-reached') continue
                const retry = type === 'api-error' && typeof block.event.retryAttempt === 'number'
                    && typeof block.event.maxRetries === 'number' && block.event.retryAttempt < block.event.maxRetries
                const activity: SecretaryActivity = {
                    id: block.id, at, title: null, kind: retry ? 'retry' : 'error', state: 'error', durationMs: null
                }
                record(activity)
                if (!nested) step(activity)
            } else if (block.kind === 'agent-text' || block.kind === 'agent-reasoning') {
                // A coalesced stream keeps the first chunk's createdAt.
                const tailId = block.sourceMessageIds?.at(-1)
                if (tailId) at = byId.get(tailId)?.createdAt ?? at
                if (!nested && block.kind === 'agent-text' && block.text.trim()) {
                    if (at >= lastReplyAt && block.createdAt >= turnBoundary) latestReply = block
                    lastReplyAt = Math.max(lastReplyAt, at)
                    record({ id: block.id, at, title: null, kind: 'reply', state: 'completed', durationMs: null })
                }
            }
            lastWorkAt = Math.max(lastWorkAt, at)
        }
    }
    visit(blocks, working || state === 'waiting')
    if (latestReply) {
        // The primary chat renders normalized text. Ignore hidden source envelopes
        // even if an adapter left a fallback text block in the timeline.
        const source = byId.get(latestReply.sourceMessageIds?.at(-1) ?? latestReply.id)
        const visible = !source || extractSearchableMessageText(source.content, { maxSourceCharacters: 1200 })?.role === 'assistant'
        const text = visible ? preview(latestReply) : null
        if (text) snapshot.reply = { text, id: latestReply.sourceMessageIds?.[0] ?? latestReply.id }
    }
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
