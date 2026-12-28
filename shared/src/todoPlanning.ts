import { z } from 'zod'

export const TODO_PLAN_FIELD_LIMIT = 2500
export const TODO_PLAN_CONTEXT_LIMIT = 6000
export const TODO_PLAN_MESSAGE_LIMIT = 2000

export const todoPlanSchema = z.object({
    scope: z.string().trim().max(TODO_PLAN_FIELD_LIMIT),
    steps: z.string().trim().max(TODO_PLAN_FIELD_LIMIT),
    acceptance: z.string().trim().max(TODO_PLAN_FIELD_LIMIT),
}).strict()

export type TodoPlan = z.infer<typeof todoPlanSchema>
export const emptyTodoPlan: TodoPlan = { scope: '', steps: '', acceptance: '' }

export type TodoConfirmedPlan = { id: string; revision: number; plan: TodoPlan }

export type TodoPlanningMessage = { role: 'user' | 'assistant'; content: string }

export type TodoPlanningState = {
    revision: number
    plan: TodoPlan
    confirmed: TodoConfirmedPlan | null
    messages: TodoPlanningMessage[]
    pending: boolean
    failed: boolean
    deviceName: string | null
}

export type TodoPlanChatRequest = {
    revision: number
    plan: TodoPlan
    requestId: string
    deviceName: string
    context: string
    text: string
    intent: 'clarify' | 'draft'
    priority?: 'batch'
}

export function isTodoPlanComplete(plan: TodoPlan): boolean {
    return Boolean(plan.scope.trim() && plan.steps.trim() && plan.acceptance.trim())
}

// The machine receives only text. No user-controlled workspace, shell, tools or provider settings.
export const TODO_ASSISTANT_TIMEOUT_MS = 120_000
export const TODO_ASSISTANT_PROMPT_LIMIT = 64_000
export const TODO_ASSISTANT_RESULT_LIMIT = 32_000

export const todoAssistantRequest = z.discriminatedUnion('type', [
    z.object({
        type: z.literal('plan'),
        id: z.string().uuid(),
        prompt: z.string().min(1).max(TODO_ASSISTANT_PROMPT_LIMIT),
    }).strict(),
    z.object({ type: z.literal('cancel'), id: z.string().uuid() }).strict(),
])
export type TodoAssistantRequest = z.infer<typeof todoAssistantRequest>

export const todoAssistantResponse = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), text: z.string().max(TODO_ASSISTANT_RESULT_LIMIT) }).strict(),
    z.object({ ok: z.literal(false), reason: z.enum(['unsupported', 'busy', 'unavailable', 'cancelled', 'timeout']) }).strict(),
])
export type TodoAssistantResponse = z.infer<typeof todoAssistantResponse>
