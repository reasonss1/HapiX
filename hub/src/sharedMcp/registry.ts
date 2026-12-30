import { randomUUID } from 'node:crypto'
import { type ConnectionInput, type McpProbe, type SharedConnection, type SharedSelection, PLUGIN_MCP_LIMIT } from '@hapi/protocol'
import type { KnowledgeStore, SavedConnection } from '../store/knowledge'
import { agentTools, callLibrary, libraryCall, bindingScope, listBooks, projectContext, permittedBooks } from './library'
import { BridgeError, connect, type Dial, type Remote } from './transport'
import { McpVault } from './vault'

function context(namespace: string, item: Omit<ConnectionInput, 'key'>) {
    return JSON.stringify([namespace, item.name, item.url, item.auth, item.header])
}

export class Registry {
    constructor(readonly store: KnowledgeStore, private vault: McpVault, private dial: Dial = connect) {}

    list(ns: string): SharedConnection[] {
        return this.store.connections(ns).map(({ sealed: _, ...item }) => item)
    }

    current(ns: string, name: string) {
        return this.list(ns).find(row => row.name === name && row.enabled)
    }

    private input(ns: string, config: ConnectionInput) {
        if (config.auth === 'none') return { ...config, key: undefined }
        if (config.key) return config
        const old = this.store.connections(ns).find(item => item.name === config.name)
        if (!old?.sealed || context(ns, old) !== context(ns, config)) throw new BridgeError('key_required')
        return { ...config, key: this.vault.open(old.sealed, context(ns, config)) }
    }

    async probe(ns: string, config: ConnectionInput): Promise<McpProbe> {
        const remote = await this.dial(this.input(ns, config))
        try {
            const tools = await remote.tools()
            const library = config.name === 'xiaomaque'
            if (library && !tools.some(t => t.name === 'library_list_books')) throw new BridgeError('wrong_server')
            const search = tools.find(t => t.name === 'library_search')
            return {
                tools: tools.map(t => ({ name: t.name, read: t.annotations?.readOnlyHint === true })),
                books: library ? await listBooks(remote) : [],
                fullText: library ? !!search?.description?.includes('正文') : undefined
            }
        } finally { await remote.close() }
    }

    async createBook(ns: string, config: ConnectionInput) {
        if (config.name !== 'xiaomaque') throw new BridgeError('wrong_server')
        const remote = await this.dial(this.input(ns, config))
        try {
            const books = await listBooks(remote)
            const name = '工程知识库'
            if (!books.some(b => b.name === name)) await libraryCall(remote, 'library_create_book', { name })
        } finally { await remote.close() }
        return this.probe(ns, config)
    }

    async save(ns: string, config: ConnectionInput, tools: string[], book?: string, revision?: string, options?: Pick<SharedSelection, 'allBooks' | 'followTools'>) {
        const input = this.input(ns, config)
        const test = await this.probe(ns, input)
        const exists = this.list(ns).find(row => row.name === config.name)
        if (exists?.revision !== revision) throw new BridgeError('changed')
        if (!exists && this.list(ns).length >= PLUGIN_MCP_LIMIT) throw new BridgeError('limit')
        if (!tools.length || tools.some(name => !test.tools.some(t => t.name === name))) throw new BridgeError('tools_changed')
        const library = config.name === 'xiaomaque'
        const selected = test.books.find(b => b.book_id === book)
        if (library && book && !selected) throw new BridgeError('permissions')
        const allBooks = library && (options?.allBooks ?? !book)
        if (library && !allBooks && !selected) throw new BridgeError('permissions')
        const { key, ...publicFields } = input
        const row: SavedConnection = {
            ...publicFields, enabled: true, hasKey: !!key, revision: randomUUID(), tools,
            allBooks, followTools: library && options?.followTools === true,
            book: selected?.book_id, bookName: selected?.name,
            sealed: key ? this.vault.seal(key, context(ns, config)) : undefined
        }
        this.store.save(ns, row)
    }

    change(ns: string, name: string, revision: string, enabled?: boolean) {
        const row = this.store.connections(ns).find(item => item.name === name)
        if (!row || row.revision !== revision) throw new BridgeError('changed')
        if (enabled === undefined) this.store.remove(ns, name)
        else this.store.save(ns, { ...row, enabled, revision: randomUUID() })
    }

    async use<T>(ns: string, name: string, run: (remote: Remote, config: SharedConnection) => Promise<T>) {
        const config = this.current(ns, name)
        if (!config) throw new BridgeError('disabled')
        const remote = await this.dial(this.input(ns, config))
        const check = () => {
            if (this.current(ns, name)?.revision !== config.revision) throw new BridgeError('changed')
        }
        try {
            check()
            const result = await run({
                tools: () => remote.tools(), close: remote.close,
                call: (tool, args) => { check(); return remote.call(tool, args) }
            }, config)
            check()
            return result
        } finally { await remote.close() }
    }

    bindings(ns: string, config: SharedConnection, books: McpProbe['books']) {
        return books.flatMap(({ book_id }) =>
            this.store.projects(bindingScope(ns, config, book_id)).map(row => ({ ...row, book: book_id }))
        ).sort((a, b) => b.position - a.position)
    }

    tools(ns: string, name: string) {
        return this.use(ns, name, async (remote, config) => ({ tools: agentTools(await remote.tools(), config) }))
    }

    call(ns: string, name: string, tool: string, args: Record<string, unknown>) {
        return this.use(ns, name, async (remote, config) => {
            if (!agentTools(await remote.tools(), config).some(t => t.name === tool)) throw new BridgeError('denied')
            if (name === 'xiaomaque' && tool === 'project_context') {
                const books = await permittedBooks(remote, config)
                if (args.book_id !== undefined && !books.some(book => book.book_id === args.book_id)) {
                    throw new BridgeError('denied')
                }
                return projectContext(remote, config, args, this.bindings(ns, config, books))
            }
            return name === 'xiaomaque' ? callLibrary(remote, config, tool, args) : remote.call(tool, args)
        })
    }
}
