import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { CodexCatalogModelSchema } from '@hapi/protocol'

const maxBytes = 2 * 1024 * 1024
const excluded = new BlockList()
for (const cidr of [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
    '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
    '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
    '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'
]) {
    const [address, prefix] = cidr.split('/')
    excluded.addSubnet(address, Number(prefix), address.includes(':') ? 'ipv6' : 'ipv4')
}

export function publicModelAddress(address: string): boolean {
    const family = isIP(address)
    if (family === 4) return !excluded.check(address)
    // IPv6 global unicast only. Excludes mapped IPv4, link-local and local addresses.
    return family === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !excluded.check(address, 'ipv6')
}

export class ModelDiscoveryError extends Error {
    constructor(readonly code: 'unsafe_url' | 'key_required' | 'rejected' | 'unavailable' | 'invalid_list') {
        super(code)
    }
}

export async function parseModelList(response: Response, apiKey: string): Promise<string[]> {
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel()
        throw new ModelDiscoveryError([401, 403].includes(response.status) ? 'rejected' : 'unavailable')
    }
    const reader = response.body.getReader()
    let size = 0
    let text = ''
    const decoder = new TextDecoder()
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > maxBytes) throw new ModelDiscoveryError('invalid_list')
            text += decoder.decode(value, { stream: true })
        }
    } finally {
        await reader.cancel()
    }
    let payload
    try {
        payload = JSON.parse(text + decoder.decode())
    } catch {
        throw new ModelDiscoveryError('invalid_list')
    }
    const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.models
    if (!Array.isArray(rows)) throw new ModelDiscoveryError('invalid_list')
    const ids = new Set<string>()
    for (const row of rows) {
        const model = CodexCatalogModelSchema.safeParse(typeof row === 'string' ? row : row?.id)
        if (model.success && !model.data.includes(apiKey)) ids.add(model.data)
        if (ids.size > 2000) throw new ModelDiscoveryError('invalid_list')
    }
    if (!ids.size) throw new ModelDiscoveryError('invalid_list')
    return Array.from(ids).sort()
}

export async function discoverCodexModels(baseUrl: string, apiKey: string): Promise<string[]> {
    const url = new URL(baseUrl + '/models')
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new ModelDiscoveryError('unsafe_url')
    }
    const serverName = url.hostname.replace(/^\[|\]$/g, '')
    const host = url.host
    const signal = AbortSignal.timeout(10_000)
    const addresses = await Promise.race([
        lookup(serverName, { all: true }),
        new Promise<never>((_, reject) => signal.addEventListener('abort',
            () => reject(new ModelDiscoveryError('unavailable')), { once: true }))
    ])
    if (!addresses.length || addresses.some(({ address }) => !publicModelAddress(address))) {
        throw new ModelDiscoveryError('unsafe_url')
    }
    // Pin the checked address through the request. The provider's DNS name is
    // still required for both TLS verification and virtual hosting in Bun.
    const target = addresses.find(a => a.family === 4) ?? addresses[0]
    url.hostname = target.family === 6 ? '[' + target.address + ']' : target.address
    const response = await fetch(url, {
        headers: { Host: host, Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
        tls: { serverName, rejectUnauthorized: true },
        keepalive: false,
        redirect: 'error',
        signal
    })
    return parseModelList(response, apiKey)
}
