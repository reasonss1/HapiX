import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexSourceInputSchema } from '@hapi/protocol'
import type { Store } from '../store'
import { CodexSourceSync } from './codexSources'
import { discoverCodexModels, parseModelList, publicModelAddress } from './codexModelDiscovery'

const input = { name: 'test', baseUrl: 'https://provider.test/v1', apiKey: 'fixture-key', defaultModel: 'a' }

describe('Codex source model discovery', () => {
    it('reads IDs from compatible responses without exposing provider details', async () => {
        const response = Response.json({ data: [
            { id: 'b', created: 123 }, { id: 'a' }, { id: 'b' }, null, {}, { id: 'echo-fixture-key' },
            { id: 'auto' }, { id: 'odd\nname' }, { id: 'x'.repeat(201) }
        ] })
        expect(await parseModelList(response, input.apiKey)).toEqual(['a', 'b'])
        expect(await parseModelList(Response.json({ models: ['org/x', 'y'] }), input.apiKey)).toEqual(['org/x', 'y'])
    })

    it('rejects provider failures, empty lists and oversized responses', async () => {
        await expect(parseModelList(new Response('fixture-key', { status: 401 }), input.apiKey)).rejects.toThrow('rejected')
        for (const response of [Response.json({ data: [] }), new Response('<html>bad</html>'),
            new Response('x'.repeat(2 * 1024 * 1024 + 1))]) {
            await expect(parseModelList(response, input.apiKey)).rejects.toThrow('invalid_list')
        }
    })

    it('only requests public HTTPS providers', async () => {
        for (const addr of ['127.0.0.1', '172.16.0.2', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fc00::2', 'fe80::1', '224.2.2.2']) {
            expect(publicModelAddress(addr)).toBe(false)
        }
        expect(publicModelAddress('1.1.1.1')).toBe(true)
        expect(publicModelAddress('2606:4700:4700::1111')).toBe(true)
        await expect(discoverCodexModels('http://example.test', 'none')).rejects.toThrow('unsafe_url')
        await expect(discoverCodexModels('https://127.0.0.1/v1', 'none')).rejects.toThrow('unsafe_url')
    })

    it('requires a unique selection containing the default and accepts old sources', () => {
        expect(CodexSourceInputSchema.safeParse(input).success).toBe(true)
        expect(CodexSourceInputSchema.safeParse({ ...input, models: ['a', 'org/b'] }).success).toBe(true)
        for (const models of [[], ['b'], ['a', 'a'], ['a', 'auto'], ['a', 'bad id']]) {
            expect(CodexSourceInputSchema.safeParse({ ...input, models }).success).toBe(false)
        }
    })

    it('does not forward a saved key to a different URL or sync on save', async () => {
        const home = await mkdtemp(join(tmpdir(), 'codex-models-'))
        try {
            const sync = new CodexSourceSync(home, { getMachinesByNamespace: () => [] } as unknown as Store['machines'])
            expect(await sync.save(input)).toBe(true)
            const { sources: [source] } = await sync.view()
            expect(source).not.toHaveProperty('apiKey')
            const baseUrl = 'https://new.test/v1'
            await expect(sync.discover({ id: source.id, baseUrl })).rejects.toThrow('key_required')
            expect(await sync.save({ ...source, baseUrl }, source.id)).toBe(false)
            expect(await sync.save({ ...source, models: ['a', 'b'] }, source.id)).toBe(true)
            const view = await sync.view()
            expect(view.active).toBeNull()
            expect(view.sources[0].models).toEqual(['a', 'b'])
            const native = async () => ({ success: true, models: [{ id: 'native', displayName: 'N', isDefault: true }] })
            expect(await sync.catalog('offline', native)).toEqual(await native())
        } finally {
            await rm(home, { recursive: true, force: true })
        }
    })
})
