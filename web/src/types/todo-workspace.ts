import type { TodoAssignment } from './todo'

export type TodoRole = { id: string; name: string; description: string }
export type TodoRoleTarget = { roleId: string; machineId: string; path?: string }
export type TodoRoleSelection = { primaryRoleId?: string; collaborators: TodoRoleTarget[] }
export type TodoRoleAssignment = TodoAssignment & { role: TodoRole; primary: boolean }
export type TodoObjective = { id: string; title: string; period?: string }
export type TodoMetric = { baseline: number; current: number; target: number; unit: string }
export type TodoKeyResult = { id: string; objectiveId: string; title: string; metric?: TodoMetric | null; verified?: boolean }
export type TodoOkrTask = { listId: string; taskId: string; keyResultId: string; title: string; status: string }
export type TodoOkr = { objectives: TodoObjective[]; keyResults: TodoKeyResult[]; links: TodoOkrTask[]
    drafts?: { items: TaskRef[]; title: string }[]
    history?: string[]
}

export type TaskRef = { listId: string; taskId: string }
export type GoalDraft = { objective: string; keyResult: string; period: string }
export type GoalState = {
    draft: GoalDraft
    revision: number
    pending: boolean
    failed: boolean
    deviceName: string | null
    messages: { role: 'user' | 'assistant'; text: string }[]
}
export type GoalRequest = {
    action: 'load' | 'save' | 'generate'
    items: TaskRef[]
    draft?: GoalDraft
    revision?: number
    deviceName?: string
    text?: string
}
export type ApplyGoal = {
    items: TaskRef[]
    previous: (string | null)[]
} & ({ action: 'link'; keyResultId: string } | { action: 'apply'; draft: GoalDraft; revision: number })
export type TodoAnalysis = {
    intervalHours: 1 | 6 | 12 | 24
    enabled: boolean; running: boolean; lastRunAt: number | null; nextRunAt: number | null
    error: 'sync' | 'analysis' | 'destination' | null; remaining: number; deviceName: string | null; machineId: string | null
}
export type TodoSuggestion = {
    id: string
    kind: 'duplicate' | 'parallel' | 'dependency' | 'group' | 'backlog'
    title: string; reason: string; difference: string
    tasks: TaskRef[]
    status: 'open' | 'collapsed' | 'ignored' | 'accepted'
    primary?: TaskRef
    keyResultId?: string
}
export type SuggestionAction = { action: 'ignore' | 'accept' | 'collapse' | 'undo'; primary?: TaskRef }
export type TaskTarget = TaskRef & { machineId: string; path?: string }
export type BatchPreview = TaskRef & { path?: string; conflict: boolean; error?: string; fingerprint?: string }
export type BatchRequest = {
    requestId: string
    items: (TaskTarget & { planId: string; fingerprint: string; notes?: string })[]
    conflictPolicy?: 'parallel' | 'queue'
    concurrency: number
}
export type BatchItem = TaskRef & {
    machineId: string; path: string; status: 'queued' | 'starting' | 'dispatched' | 'failed' | 'cancelled'
    error?: string; assignmentId?: string
}
export type TodoBatch = { id: string; createdAt: number; concurrency: number; items: BatchItem[] }
export type ReviewOutcome = TaskRef & { ok: boolean; error?: string }
