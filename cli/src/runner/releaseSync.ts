import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { APP_VERSION } from '@hapi/protocol/buildInfo'
import { configuration } from '@/configuration'
import { isBunCompiled, runtimePath } from '@/projectPath'
import { logger } from '@/ui/logger'

export function newerRelease(version: unknown, current: string): version is string {
    if (typeof version !== 'string' || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(version)) return false
    const installed = current.split('.').map(Number)
    for (const [i, part] of version.split('.').entries()) {
        if (Number(part) !== installed[i]) return Number(part) > installed[i]
    }
    return false
}

// Never replace an operator-managed service, a development CLI or the Hub.
// The installer independently verifies the live PID and service ownership.
export function managedPlatform(platform: string, home: string, executable: string, localAppData: string | undefined, version: string) {
    if (platform === 'win32' && localAppData && win32.isAbsolute(localAppData)) {
        const root = win32.join(localAppData, 'HAPI-Runner')
        if (!win32.relative(home, win32.join(root, 'data')) &&
            !win32.relative(executable, win32.join(root, 'v' + version, 'hapi.exe'))) return 'windows'
    }
    if (platform === 'linux') {
        const base = join(home, 'runner-cli', 'builds') + '/'
        if (executable.startsWith(base) && /^[a-f0-9]{64}\/hapi$/.test(executable.slice(base.length))) return 'linux'
    }
    return null
}

type Options = {
    current: string
    busy: () => boolean
    disabled: () => boolean
    launch: (version: string, ticket: string) => Promise<void>
    nextAttempt: (version: string) => number
}

export function releaseQueue(options: Options) {
    let target: string | null = null
    let pending: { version: string; ticket: string } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let reservedUntil = 0
    let retryAfter = 0

    function schedule(delay: number) {
        if (!target || pending || timer) return
        timer = setTimeout(() => {
            timer = undefined
            void attempt()
        }, delay)
        timer.unref()
    }

    async function attempt() {
        if (!target || pending) return
        if (options.disabled() || options.busy()) return schedule(60_000)
        const version = target
        const wait = Math.max(retryAfter, options.nextAttempt(version)) - Date.now()
        if (wait > 0) return schedule(Math.min(wait, 600_000))
        pending = { version, ticket: randomUUID() }
        try {
            logger.debug('[RUNNER] Starting managed update', { version })
            await options.launch(version, pending.ticket)
        } catch {
            logger.warn('[RUNNER] Update deferred or failed. Will retry when idle.', { version })
        } finally {
            // A successful installation replaces this process. Never start a
            // second installer while a download or rollback is in progress.
            pending = undefined
            reservedUntil = 0
            retryAfter = Date.now() + 600_000
            schedule(60_000)
        }
    }

    return {
        notify(version: string | null) {
            target = newerRelease(version, options.current) ? version : null
            if (!target && timer) { clearTimeout(timer); timer = undefined }
            schedule(15_000 + Math.floor(Math.random() * 30_000))
        },
        reserve(ticket: string) {
            if (!pending || pending.ticket !== ticket || target !== pending.version ||
                options.disabled() || options.busy() || reservedUntil) return false
            reservedUntil = Date.now() + 60_000
            return true
        },
        switching: () => Date.now() < reservedUntil,
    }
}

export function managedReleaseSync(busy: () => boolean) {
    if (!isBunCompiled() || process.env.HAPI_RUNNER_SUPERVISED !== '1' ||
        process.env.HAPI_RUNNER_AUTO_UPDATE === '0' || process.arch !== 'x64') return
    const home = configuration.happyHomeDir
    const platform = managedPlatform(process.platform, home, process.execPath, process.env.LOCALAPPDATA, APP_VERSION)
    if (!platform) return
    const windows = platform === 'windows'
    const installer = join(runtimePath(), 'tools', windows ? 'runner-upgrade.ps1' : 'runner-upgrade.cjs')
    const marker = join(home, 'runner-update-attempt.json')
    const disabled = () => existsSync(join(home, 'disable-runner-auto-update'))
    if (disabled()) return
    return releaseQueue({
        current: APP_VERSION, busy, disabled,
        nextAttempt(version) {
            try {
                const prior = JSON.parse(readFileSync(marker, 'utf8'))
                if (prior.version === version && Number.isSafeInteger(prior.at) && prior.at <= Date.now()) {
                    return prior.at + 600_000
                }
            } catch { /* First attempt, or an interrupted marker write. */ }
            return 0
        },
        async launch(version, ticket) {
            // Only run the installer embedded in the local executable. The
            // socket cannot supply a command, URL, path or credential.
            const program = windows
                ? join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
                : 'node'
            const args = windows
                ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', installer, '-Action', 'Upgrade']
                : [installer, '--auto-upgrade']
            const env: NodeJS.ProcessEnv = { ...process.env, HAPI_HOME: home, HAPI_UPDATE_TARGET: version,
                HAPI_UPDATE_PID: String(process.pid), HAPI_UPDATE_TICKET: ticket }
            for (const key of ['CLI_API_TOKEN', 'HAPI_API_URL', 'HAPI_CLI_EXECUTABLE', 'HAPI_RUNNER_HANDOFF_FROM_PID', 'HAPI_ENROLLMENT_CODE']) {
                delete env[key]
            }
            writeFileSync(marker, JSON.stringify({ version, at: Date.now() }), { mode: 0o600 })
            await new Promise<void>((resolve, reject) => {
                const child = spawn(program, args, { env, cwd: home, detached: true, stdio: 'ignore' })
                child.once('error', reject)
                child.once('exit', code => code === 0 ? resolve() : reject(new Error('Upgrade did not complete')))
                child.unref()
            })
        },
    })
}
