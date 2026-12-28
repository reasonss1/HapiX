export const filters = ['open', 'running', 'ready', 'completed'] as const
export type Tab = 'tasks' | 'goals' | 'secretary'
export type TodoFilter = typeof filters[number]
export type TodoSearch = { tab?: Tab; origin?: string; list?: string; task?: string; filter?: TodoFilter; view?: 'all'; assign?: boolean; complete?: boolean }

export function parseTodoSearch(search: Record<string, unknown>): TodoSearch {
    const id = (value: unknown) => typeof value === 'string' && value ? value : undefined
    const filter = filters.find((value) => value === search.filter)
    return {
        tab: search.tab === 'goals' || search.tab === 'secretary' ? search.tab : undefined,
        origin: id(search.origin),
        list: id(search.list),
        task: id(search.task),
        filter,
        view: search.view === 'all' ? 'all' : undefined,
        assign: search.assign === true || search.assign === 'true' ? true : undefined,
        complete: search.complete === true || search.complete === 'true' ? true : undefined,
    }
}
