import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

// An upstream merge can restore the delayed mobile sheet without affecting
// first-visit UI tests. Check the shipped UI sources across all locales.
it('keeps upstream promotions out of the custom Hub UI', () => {
    const web = resolve(__dirname, '../..')
    const files = ['index.html']
    for (const dir of ['src', 'public']) {
        for (const path of readdirSync(join(web, dir), { recursive: true, encoding: 'utf8' })) {
            if (/(^|[\\/])(?:test|__tests__)[\\/]|\.test\.|\.spec\./.test(path)) continue
            if (/\.(?:[jt]sx?|html|css|json|webmanifest)$/.test(path)) files.push(join(dir, path))
        }
    }

    const markers = [
        /native[-_]?app[-_]?promo|NativeAppStoreLinks|settings\.about\.nativeApp/i,
        /apps\.apple\.com|play\.google\.com\/store\/apps|apple-itunes-app|market:\/\/details/i,
        /https?:\/\/(?:www\.)?hapi\.run(?:\/?#apps|\/apps\b|\/?['"])/i,
        /github\.com\/sponsors\/tiann|Support HAPI\b|支持\s*HAPI\b|HAPI を応援|Поддержите HAPI/i,
    ]
    const matches: string[] = []
    for (const path of files) {
        const source = readFileSync(join(web, path), 'utf8')
        for (const marker of markers) {
            const match = source.match(marker)
            if (match) matches.push(path + ' — ' + match[0])
        }
    }
    expect(matches).toEqual([])
})
