import { z } from 'zod'
import { PluginNameSchema } from './plugins'

export const ProjectName = z.string().trim().min(1).max(90)
    .regex(/^[^/\\\p{Cc}\p{Cf}\p{Cs}]+$/u).refine(v => v !== '.' && v !== '..')
export const McpConnection = z.strictObject({
    name: PluginNameSchema,
    url: z.string().trim().max(512).refine(s => {
        try {
            const u = new URL(s)
            return u.protocol === 'https:' && !u.username && !u.password && !/[?#]/.test(s)
        } catch { return false }
    }),
    auth: z.enum(['none', 'bearer', 'header']),
    header: z.string().regex(/^X-[a-z0-9-]{1,60}$/i).optional(),
    key: z.string().trim().min(1).max(4096).regex(/^[\x21-\x7e]+$/).optional()
}).refine(v => (v.auth === 'header') === !!v.header && !/^x-(forwarded|real-ip|http-method|original|rewrite)/i.test(v.header ?? '')
    && (v.name !== 'xiaomaque' || v.auth === 'bearer'))
export const McpSelection = z.strictObject({
    tools: z.array(z.string().min(1).max(128)).max(256),
    // For new connections book only suggests a destination for explicit writes.
    book: z.string().min(1).max(128).optional(),
    allBooks: z.boolean().optional(),
    followTools: z.boolean().optional()
})
export type SharedSelection = z.infer<typeof McpSelection>
export type ConnectionInput = z.infer<typeof McpConnection>
export type SharedConnection = Omit<ConnectionInput, 'key'> & z.infer<typeof McpSelection> & {
    enabled: boolean
    hasKey: boolean
    bookName?: string
    revision: string
}
export type McpProbe = {
    tools: { name: string; read: boolean }[]
    books: { book_id: string; name: string }[]
    fullText?: boolean
}
export const KnowledgeRequest = z.strictObject({ project: ProjectName, book: McpSelection.shape.book, revision: z.string().uuid().optional(), retryId: z.string().uuid().optional() })
export type KnowledgeLink = { title: string; url: string }
export type KnowledgeReceipt = {
    id: string
    book?: string
    state: 'pending' | 'offline' | 'writing' | 'done' | 'failed'
    links: KnowledgeLink[]
    project: string
    error?: string
}
export type KnowledgeStatus = {
    available: boolean
    readOnly?: boolean
    books?: McpProbe['books']
    book?: string
    revision?: string
    project?: string
    projects: string[]
    latest?: KnowledgeReceipt
}
