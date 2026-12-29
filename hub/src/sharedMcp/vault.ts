import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The private master key lives outside the database and is never synchronized with Runners.
export class McpVault {
    constructor(private readonly dataDir: string) {}

    private master(create: boolean) {
        const file = join(this.dataDir, 'shared-mcp.key')
        if (create) {
            try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }) }
            catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
        }
        return readFileSync(file)
    }

    seal(value: string, context: string): string {
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', this.master(true), iv)
        cipher.setAAD(Buffer.from(context))
        const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
        return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
    }

    open(value: string, context: string): string {
        const data = Buffer.from(value, 'base64')
        const decipher = createDecipheriv('aes-256-gcm', this.master(false), data.subarray(0, 12))
        decipher.setAAD(Buffer.from(context))
        decipher.setAuthTag(data.subarray(12, 28))
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
    }
}
