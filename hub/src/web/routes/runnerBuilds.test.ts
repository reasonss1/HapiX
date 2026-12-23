import { describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_VERSION } from '@hapi/protocol/buildInfo'
import { Hono } from 'hono'
import { signWebJwt } from '../authTokens'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createRunnerBuildRoutes, resolveWindowsRunnerBuildPath } from './runnerBuilds'

const jwtSecret = new TextEncoder().encode('test-only-signing-secret')
const manifestPath = '/api/runner-builds/linux-x64'

function createApp(binary: string | null, windows: string | null = null) {
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', createAuthMiddleware(jwtSecret))
    app.route('/api', createRunnerBuildRoutes(binary, windows))
    return app
}

describe('custom Runner downloads', () => {
    it('requires authentication and serves only the binary matching the manifest hash', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-runner-build-test-'))
        try {
            const content = 'fixture binary'
            const binary = join(directory, 'hapi')
            await writeFile(binary, content)
            const app = createApp(binary)
            const sha256 = createHash('sha256').update(content).digest('hex')
            const url = manifestPath + '/' + sha256

            expect((await app.request(manifestPath)).status).toBe(401)
            expect((await app.request(url)).status).toBe(401)
            const jwt = await signWebJwt(jwtSecret, 1, 'default')
            const headers = { Authorization: 'Bearer ' + jwt }
            const manifest = await app.request(manifestPath, { headers })
            expect(await manifest.json()).toEqual({ version: APP_VERSION, sha256, bytes: content.length })
            expect((await app.request(manifestPath + '/' + '0'.repeat(64), { headers })).status).toBe(404)
            const download = await app.request(url, { headers })
            expect(download.status).toBe(200)
            expect(download.headers.get('Cache-Control')).toBe('private, no-store')
            expect(await download.text()).toBe(content)
        } finally {
            await rm(directory, { recursive: true, force: true })
        }
    })

    it('keeps the versioned Windows ZIP separate from the Linux binary and authenticates both requests', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'hapi-windows-build-test-'))
        try {
            const hub = join(dir, 'hapi')
            await writeFile(hub, 'linux')
            await writeFile(join(dir, 'hapi-0.0.1-win32-x64.zip'), 'old')
            expect(resolveWindowsRunnerBuildPath(hub)).toBeNull()
            const archive = join(dir, `hapi-${APP_VERSION}-win32-x64.zip`)
            await writeFile(archive, 'windows')
            const app = createApp(hub, resolveWindowsRunnerBuildPath(hub))
            const path = '/api/runner-builds/windows-x64'
            const sha256 = createHash('sha256').update('windows').digest('hex')
            const url = path + '/' + sha256
            const headers = { Authorization: 'Bearer ' + await signWebJwt(jwtSecret, 1, 'default') }
            expect((await app.request(path)).status).toBe(401)
            expect((await app.request(url)).status).toBe(401)
            expect(await (await app.request(path, { headers })).json()).toEqual({ version: APP_VERSION, sha256, bytes: 7 })
            expect((await app.request(manifestPath + '/' + sha256, { headers })).status).toBe(404)
            expect((await app.request(path + '/' + '0'.repeat(64), { headers })).status).toBe(404)
            expect((await createApp(hub).request(path, { headers })).status).toBe(404)
            const download = await app.request(url, { headers })
            expect(download.headers.get('Content-Disposition')).toContain('hapi-win32-x64.zip')
            expect(download.headers.get('Cache-Control')).toBe('private, no-store')
            expect(await download.text()).toBe('windows')
        } finally {
            await rm(dir, { recursive: true, force: true })
        }
    })

    it('has no build when running from source', async () => {
        const jwt = await signWebJwt(jwtSecret, 1, 'default')
        expect((await createApp(null).request(manifestPath, { headers: { Authorization: 'Bearer ' + jwt } })).status).toBe(404)
    })
})
