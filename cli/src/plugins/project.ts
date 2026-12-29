import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { ProjectName } from '@hapi/protocol'

export function repositoryIdentity(origin: string) {
    try {
        const ssh = /^([^@/]+@)?([\w.-]+):([^/].*)$/.exec(origin)
        const url = new URL(ssh ? 'ssh://' + ssh[2] + '/' + ssh[3] : origin)
        if (!['ssh:', 'https:', 'http:', 'git:'].includes(url.protocol)) return
        const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
        if (path.split('/').length < 3) return
        const name = ProjectName.parse(decodeURIComponent(path.split('/').at(-1)!))
        const key = url.host.toLowerCase() + (url.hostname === 'github.com' ? path.toLowerCase() : path)
        return { id: createHash('sha256').update(key).digest('hex'), name }
    } catch { return undefined }
}

export function knowledgeProject(cwd: string) {
    try {
        return repositoryIdentity(execFileSync('git', ['config', '--get', 'remote.origin.url'], {
            cwd, timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
        }).trim())
    } catch { return undefined }
}
