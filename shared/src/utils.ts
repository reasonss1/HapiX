export function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object'
}

export function asString(value: unknown): string | null {
    return typeof value === 'string' ? value : null
}

export function asNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Bun can strip the BOM from embedded files. Windows PowerShell 5.1 needs it
// to read UTF-8, and the install command verifies the original bytes.
export function withUtf8Bom(data: ArrayBuffer) {
    const bytes = new Uint8Array(data)
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes
    const result = new Uint8Array(bytes.length + 3)
    result.set([0xef, 0xbb, 0xbf])
    result.set(bytes, 3)
    return result
}

export function safeStringify(value: unknown): string {
    if (typeof value === 'string') return value
    try {
        const stringified = JSON.stringify(value, null, 2)
        return typeof stringified === 'string' ? stringified : String(value)
    } catch {
        return String(value)
    }
}
