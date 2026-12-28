import { afterEach, describe, expect, it, vi } from 'vitest'
import { managedPlatform, newerRelease, releaseQueue } from './releaseSync'

describe('managed Runner release delivery', () => {
    afterEach(() => { vi.useRealTimers() })

    it('accepts only strictly newer numeric releases', () => {
        expect(newerRelease('0.37.10', '0.37.9')).toBe(true)
        for (const value of ['0.37.9', '0.36.20', '0.37.11-beta', 'https://example.com', '', null, {}]) {
            expect(newerRelease(value, '0.37.9')).toBe(false)
        }
    })

    it('matches only managed binary layouts', () => {
        const root = 'C:/Profile/Local/HAPI-Runner'
        const windows = (version: string) => managedPlatform('win32', root + '/data', root + '/v1.2.3/hapi.exe', 'C:/Profile/Local', version)
        expect(windows('1.2.3')).toBe('windows')
        expect(windows('1.2.2')).toBeNull()
        const linux = (p: string) => managedPlatform('linux', '/profile', p, undefined, '1.2.3')
        expect(linux('/profile/runner-cli/builds/' + 'a'.repeat(64) + '/hapi')).toBe('linux')
        for (const p of ['/usr/local/bin/hapi', '/profile/releases/v1/hapi', '/profile/runner-cli/builds/../hapi']) {
            expect(linux(p)).toBeNull()
        }
    })

    it('coalesces notifications, waits for idle and reserves only for the current download', async () => {
        vi.useFakeTimers()
        let busy = true
        const launch = vi.fn(async (_version: string, _ticket: string) => new Promise<void>(() => {}))
        const queue = releaseQueue({ current: '1.1.1', busy: () => busy, disabled: () => false, launch, nextAttempt: () => 0 })
        queue.notify('1.2.0')
        queue.notify('1.2.0')
        await vi.advanceTimersByTimeAsync(50_000)
        expect(launch).not.toHaveBeenCalled()
        busy = false
        await vi.advanceTimersByTimeAsync(60_000)
        queue.notify('1.2.0')
        await vi.advanceTimersByTimeAsync(60_000)
        expect(launch).toHaveBeenCalledTimes(1)
        const [, ticket] = launch.mock.calls[0]
        expect(queue.reserve('unrelated')).toBe(false)
        busy = true
        expect(queue.reserve(ticket)).toBe(false)
        busy = false
        expect(queue.reserve(ticket)).toBe(true)
        expect(queue.reserve(ticket)).toBe(false)
        expect(queue.switching()).toBe(true)
        await vi.advanceTimersByTimeAsync(61_000)
        expect(queue.switching()).toBe(false)
    })

    it('rechecks the offer, connection and local opt-out before handing off', async () => {
        vi.useFakeTimers()
        let disabled = false
        const launch = vi.fn(async (_version: string, _ticket: string) => new Promise<void>(() => {}))
        const earliest = Date.now() + 180_000
        const queue = releaseQueue({
            current: '1.0.0', busy: () => false, disabled: () => disabled, launch, nextAttempt: () => earliest,
        })
        queue.notify('1.0.1')
        await vi.advanceTimersByTimeAsync(179_999)
        expect(launch).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        const [, ticket] = launch.mock.calls[0]
        disabled = true
        expect(queue.reserve(ticket)).toBe(false)
        disabled = false
        queue.notify(null)
        expect(queue.reserve(ticket)).toBe(false)
        queue.notify('1.0.2')
        expect(queue.reserve(ticket)).toBe(false)
        expect(queue.switching()).toBe(false)
    })

    it('ignores cancelled pushes and backs off on failures across reconnects', async () => {
        vi.useFakeTimers()
        const launch = vi.fn(async () => { throw new Error('offline') })
        const queue = releaseQueue({ current: '1.0.0', busy: () => false, disabled: () => false, launch, nextAttempt: () => 0 })
        queue.notify('2.0.0')
        queue.notify(null)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(launch).not.toHaveBeenCalled()
        queue.notify('2.0.0')
        await vi.advanceTimersByTimeAsync(60_000)
        queue.notify(null)
        queue.notify('2.0.0')
        await vi.advanceTimersByTimeAsync(120_000)
        expect(launch).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(600_000)
        expect(launch).toHaveBeenCalledTimes(2)
        queue.notify(null)
    })
})
