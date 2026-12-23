import { createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { APP_VERSION } from '@hapi/protocol/buildInfo'
import { Hono } from 'hono'
import { isBunCompiled } from '../../utils/bunCompiled'
import type { WebAppEnv } from '../middleware/auth'

export function resolveRunnerBuildPath(): string | null {
    return process.platform === 'linux' && process.arch === 'x64' && isBunCompiled() ? process.execPath : null
}

// A release may ship a Windows archive alongside the compiled Hub.
export function resolveWindowsRunnerBuildPath(hubPath: string = process.execPath): string | null {
    const archive = join(dirname(hubPath), `hapi-${APP_VERSION}-win32-x64.zip`)
    const info = statSync(archive, { throwIfNoEntry: false })
    return info?.isFile() && info.size > 0 ? archive : null
}

async function describeBinary(path: string) {
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk)
        bytes += chunk.length
    }
    return { version: APP_VERSION, sha256: hash.digest('hex'), bytes }
}

function registerBuild(app: Hono<WebAppEnv>, platform: string, path: string | null, filename: string) {
    if (!path) return
    let description: ReturnType<typeof describeBinary> | undefined

    function describe(path: string) {
        description ??= describeBinary(path).catch((error) => {
            description = undefined
            throw error
        })
        return description
    }

    app.get(`/runner-builds/${platform}`, async (c) => {
        c.header('Cache-Control', 'no-store')
        return c.json(await describe(path))
    })

    app.get(`/runner-builds/${platform}/:sha256`, async (c) => {
        if (!/^[a-f0-9]{64}$/.test(c.req.param('sha256'))) return c.notFound()
        const { sha256, bytes } = await describe(path)
        if (c.req.param('sha256') !== sha256) return c.notFound()

        return new Response(Bun.file(path), {
            headers: {
                'Cache-Control': 'private, no-store',
                'Content-Disposition': `attachment; filename="${filename}"`,
                'Content-Length': String(bytes),
                'Content-Type': 'application/octet-stream',
                'X-Content-Type-Options': 'nosniff'
            }
        })
    })
}

export function createRunnerBuildRoutes(linuxPath: string | null, windowsPath: string | null = null) {
    const app = new Hono<WebAppEnv>()
    registerBuild(app, 'linux-x64', linuxPath, 'hapi-linux-x64')
    registerBuild(app, 'windows-x64', windowsPath, 'hapi-win32-x64.zip')
    return app
}
