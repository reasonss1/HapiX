import { createHash } from 'node:crypto'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { ProjectName, type SharedConnection } from '@hapi/protocol'
import { z } from 'zod'
import { BridgeError, type Remote } from './transport'

const book = z.object({ book_id: z.string(), name: z.string() })
const doc = z.object({
    doc_id: z.number().int().positive(), version: z.string(), book_id: z.string(), title: z.string(), folder: z.string()
})
export type Doc = z.infer<typeof doc>
const id = z.number().int().positive()
export const readTools = ['library_list_books', 'library_list_docs', 'library_search', 'library_get_doc',
    'library_get_doc_section', 'library_get_doc_outline']
export const requiredTools = [...readTools.slice(0, 4), 'library_create_doc', 'library_update_doc']

export function libraryScope(ns: string, config: SharedConnection, bookId = config.book) {
    return createHash('sha256').update(JSON.stringify([ns, config.url, bookId])).digest('hex')
}

// A legacy connection forced every directory into its single book. Those
// records do not prove that the owner chose that book for this repository.
export function bindingScope(ns: string, config: SharedConnection, bookId: string) {
    const scope = libraryScope(ns, config, bookId)
    return 'chosen:' + scope
}

export function documentLink(config: SharedConnection, result: Doc) {
    return { title: result.title, url: new URL('./#doc=' + result.doc_id, config.url).href }
}

export async function libraryCall(remote: Remote, name: string, args: Record<string, unknown>) {
    const reply = await remote.call(name, args)
    if (reply.isError || !reply.structuredContent) throw new BridgeError(
        name === 'library_update_doc' || name === 'library_create_doc' ? 'conflict' : 'library_error')
    return reply.structuredContent
}

export async function listBooks(remote: Remote) {
    return z.array(book).parse((await libraryCall(remote, 'library_list_books', {})).books)
}

export async function permittedBooks(remote: Remote, config: SharedConnection) {
    const granted = await listBooks(remote)
    return config.allBooks ? granted : granted.filter(b => b.book_id === config.book)
}

export async function readDocument(remote: Remote, bookId: string | undefined, docId: number, version?: string) {
    let text = ''
    let offset = 0
    for (;;) {
        const part = doc.extend({ text: z.string(), next_offset: id.nullable() }).parse(
            await libraryCall(remote, 'library_get_doc', { doc_id: docId, version, offset, limit: 24000 }))
        if ((bookId && part.book_id !== bookId) || part.doc_id !== docId || (version && part.version !== version)) throw new BridgeError('conflict')
        version = part.version
        text += part.text
        if (!part.next_offset) return { ...part, text }
        if (part.next_offset <= offset || text.length > 512000) throw new BridgeError('too_large')
        offset = part.next_offset
    }
}

export async function findProjectDocs(remote: Remote, bookId: string | undefined, project: string) {
    const docs: Doc[] = []
    let after = 0
    let pages = 0
    for (;;) {
        if (++pages > 40) throw new BridgeError('too_large')
        const page = z.object({ items: z.array(doc), next_after_id: id.nullable() }).parse(
            await libraryCall(remote, 'library_search', { query: project, book_id: bookId, after_id: after, limit: 50 }))
        docs.push(...page.items.filter(row => (!bookId || row.book_id === bookId) &&
            (row.folder === project || row.folder.startsWith(project + ' / '))))
        if (!page.next_after_id) return docs
        if (page.next_after_id <= after || docs.length > 2000) throw new BridgeError('too_large')
        after = page.next_after_id
    }
}

export function savedDoc(value: unknown, bookId: string) {
    const saved = doc.parse(value)
    if (saved.book_id !== bookId) throw new BridgeError('invalid_result')
    return saved
}

export function agentTools(tools: Tool[], config: SharedConnection): Tool[] {
    const enabled = config.name === 'xiaomaque' && config.followTools
        ? tools : tools.filter(t => config.tools.includes(t.name))
    if (config.name !== 'xiaomaque') return enabled
    const result = enabled.filter(t => readTools.includes(t.name))
    const field = { type: 'string' }
    if (result.some(t => t.name === 'library_search') && result.some(t => t.name === 'library_get_doc')) result.push({
        name: 'project_context', description: '读取项目共识。省略 project 时使用当前仓库在 HapiX 里绑定的目录，或直接指定项目名称。',
        inputSchema: { type: 'object', properties: { project: field, book_id: field }, additionalProperties: false },
        annotations: { readOnlyHint: true }
    })
    if (enabled.some(t => t.name === 'library_create_doc')) result.push({
        name: 'create_draft', description: '仅按用户明确要求，在项目的草稿目录新建 Markdown 文档。多个库时用 book_id 指定目标。',
        inputSchema: { type: 'object', properties: { project: field, book_id: field, title: field, markdown: field }, required: ['project','title','markdown'] }
    })
    if (enabled.some(t => t.name === 'library_update_doc')) result.push({
        name: 'edit_draft', description: '仅按用户明确要求，在已读的草稿中唯一替换 old_text。必须提供最新版本。',
        inputSchema: { type: 'object', properties: { doc_id: { type: 'integer' }, version: field, old_text: field, markdown: field },
            required: ['doc_id','version','old_text','markdown'] }
    })
    return result
}

export function asResult(data: Record<string, unknown>): CallToolResult {
    return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
}

export async function projectContext(remote: Remote, config: SharedConnection, args: Record<string, unknown>,
    bindings: { identity: string; project: string; book: string }[]) {
    const request = z.strictObject({ project: ProjectName.optional(), book_id: book.shape.book_id.optional(),
        repository: z.string().regex(/^[a-f0-9]{64}$/).optional() }).parse(args)
    const binding = bindings.find(row => row.identity === request.repository &&
        (!request.book_id || row.book === request.book_id) && (!request.project || request.project === row.project))
    const project = request.project ?? binding?.project
    if (!project) return asResult({ found: false, reason: '请指定项目名称' })
    const target = config.allBooks ? request.book_id ?? binding?.book : config.book
    const docs = await findProjectDocs(remote, target, project)
    const pages = docs.filter(d => d.folder === project && d.title === '项目共识')
    if (!pages.length) return asResult({ found: false, project })
    if (pages.length > 1) return asResult({ found: false, project, reason: '多个知识库有同名项目，请指定 book_id',
        books: pages.map(d => d.book_id) })
    const page = pages[0]
    const content = await readDocument(remote, page.book_id, page.doc_id, page.version)
    return asResult({ found: true, project, ...page, ...documentLink(config, page),
        text: content.text.slice(-8000), truncated: content.text.length > 8000 })
}

// Existing single-book connections remain restricted until their owner opts in.
// In all-books mode Xiaomaque enforces the current Key grant on every request.
export async function callLibrary(remote: Remote, config: SharedConnection, name: string, args: Record<string, unknown>) {
    const limit = config.allBooks ? undefined : config.book
    if (!config.allBooks && !limit) throw new BridgeError('not_configured')
    if (limit && args.book_id !== undefined && args.book_id !== limit) throw new BridgeError('denied')
    const markdown = z.string().trim().min(1).max(200000)
    if (name === 'create_draft') {
        const input = z.strictObject({ project: ProjectName, book_id: z.string().min(1).optional(),
            title: z.string().min(1).max(256), markdown }).parse(args)
        const books = await permittedBooks(remote, config)
        const target = input.book_id ?? config.book ?? (books.length === 1 ? books[0].book_id : undefined)
        if (!target) throw new BridgeError('book_required')
        if (!books.some(b => b.book_id === target)) throw new BridgeError('denied')
        const saved = savedDoc(await libraryCall(remote, 'library_create_doc', { book_id: target,
            folders: [input.project, '草稿'], title: input.title, markdown: input.markdown }), target)
        return asResult({ ...saved, ...documentLink(config, saved) })
    }
    if (name === 'edit_draft') {
        const input = z.strictObject({ doc_id: id, version: z.string().min(1), old_text: z.string().min(1), markdown }).parse(args)
        const current = await readDocument(remote, limit, input.doc_id, input.version)
        const path = current.folder.split(' / ')
        if (path.length !== 2 || path[1] !== '草稿') throw new BridgeError('denied')
        const saved = savedDoc(await libraryCall(remote, 'library_update_doc', { ...input, mode: 'replace_text' }), current.book_id)
        return asResult({ ...saved, ...documentLink(config, saved) })
    }
    if (name === 'library_list_books') {
        if (config.allBooks) return remote.call(name, args)
        return asResult({ books: await permittedBooks(remote, config) })
    }
    if (name === 'library_list_docs' || name === 'library_search') {
        const page = await libraryCall(remote, name, limit ? { ...args, book_id: limit } : args)
        const items = z.array(doc.passthrough()).parse(page.items).filter(d => !limit || d.book_id === limit)
        return asResult({ ...page, items: items.map(d => ({ ...d, ...documentLink(config, d) })) })
    }
    if (!readTools.includes(name)) throw new BridgeError('denied')
    const data = await libraryCall(remote, name, args)
    return asResult({ ...data, ...documentLink(config, limit ? savedDoc(data, limit) : doc.parse(data)) })
}
