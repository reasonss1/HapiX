import type {
    ApplyGoal, BatchPreview, BatchRequest, GoalRequest, GoalState, ReviewOutcome, SuggestionAction, TaskRef, TaskTarget,
    TodoAnalysis, TodoBatch, TodoSuggestion,
} from '@/types/todo-workspace'

export function createTodoDesk(request: <T>(path: string, init?: RequestInit) => Promise<T>) {
    const get = <T>(path: string, signal?: AbortSignal) => request<T>('/api/todo/' + path, { signal })
    const post = <T>(path: string, input: unknown, method = 'POST') =>
        request<T>('/api/todo/' + path, { method, body: JSON.stringify(input) })
    return {
        analysis: (signal?: AbortSignal) => get<TodoAnalysis>('analysis', signal),
        setAnalysisInterval: (intervalHours: TodoAnalysis['intervalHours']) =>
            post<TodoAnalysis>('analysis', { intervalHours }, 'PATCH'),
        configure: (deviceName: string | null, machineId: string | null, enabled?: boolean) => post<TodoAnalysis>(
            enabled === undefined ? 'analysis/refresh' : 'analysis',
            { enabled, deviceName: deviceName || undefined, machineId: machineId || undefined }, enabled === undefined ? 'POST' : 'PATCH',
        ),
        suggestions: (signal?: AbortSignal) => get<{ suggestions: TodoSuggestion[] }>('suggestions', signal),
        update: (id: string, input: SuggestionAction) =>
            post<{ suggestions: TodoSuggestion[] }>('suggestions/' + encodeURIComponent(id), input),
        legacy: (signal?: AbortSignal) => get<{ count: number }>('assistant/legacy', signal),
        archive: () => post<{ archived: number; failed: number }>('assistant/legacy/archive', {}),
        goalHistory: (id: string, signal?: AbortSignal) =>
            get<Pick<GoalState, 'draft' | 'messages'>>('assistant/okr/' + encodeURIComponent(id), signal),
        goalDraft: (input: GoalRequest) => post<GoalState>('assistant/okr', input),
        applyGoal: (input: ApplyGoal) => post<{ keyResultId: string }>('assistant/okr', input),
        batches: (signal?: AbortSignal) => get<{ batches: TodoBatch[] }>('batches', signal),
        preview: (items: TaskTarget[]) => post<{ items: BatchPreview[] }>('batches/preview', { items }),
        dispatch: (input: BatchRequest) => post<{ batch: TodoBatch }>('batches', input),
        change: (id: string, action: 'retry' | 'cancel', item: TaskRef) =>
            post<{ batch: TodoBatch }>(`batches/${encodeURIComponent(id)}/${action}`, item),
        complete: (items: (TaskRef & { assignmentId: string })[]) =>
            post<{ items: ReviewOutcome[] }>('bulk-complete', { items }),
    }
}
