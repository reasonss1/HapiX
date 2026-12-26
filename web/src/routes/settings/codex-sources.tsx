import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, type ApiClient } from '@/api/client'
import type { CodexSourceInput, CodexSourcesResponse, PublicCodexSource } from '@hapi/protocol'
import { SettingsPageContent, SettingsSection } from '@/components/settings/SettingsPrimitives'
import { getNamespaceFromToken } from '@/components/settings/SettingsNav'
import { useAppContext } from '@/lib/app-context'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

const field = 'w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm'
const button = 'rounded-lg border border-[var(--app-border)] px-3 py-2 text-sm font-medium disabled:opacity-50'
const primary = 'rounded-lg bg-[var(--app-button)] px-3 py-2 text-sm font-medium text-[var(--app-button-text)] disabled:opacity-50'

export default function SettingsCodexSourcesPage() {
    const { t } = useTranslation()
    const { api, token } = useAppContext()
    const owner = getNamespaceFromToken(token) === 'default'
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.codexSources,
        queryFn: () => api!.getCodexSources(),
        enabled: owner && Boolean(api),
        refetchInterval: 2500,
        retry: false
    })
    const [selectedId, setSelectedId] = useState<string>()
    const [editor, setEditor] = useState<PublicCodexSource | 'new' | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(false)

    // Invalidate a machine's picker when its sync receipt arrives after activation.
    useEffect(() => {
        for (const device of query.data?.devices ?? []) {
            if (device.status === 'synced') {
                void queryClient.invalidateQueries({ queryKey: queryKeys.machineCodexModels(device.id) })
            }
        }
    }, [queryClient, query.data?.devices, query.data?.active?.version])

    if (!owner) return <SettingsPageContent description={t('settings.codexSources.ownerOnly')}>{null}</SettingsPageContent>
    if (!query.data || !api) {
        return <SettingsPageContent description={t(query.isError ? 'settings.codexSources.loadError' : 'misc.loading')}>{null}</SettingsPageContent>
    }

    const { sources, active, devices } = query.data
    const selected = sources.find(item => item.id === selectedId)
        ?? sources.find(item => item.id === active?.sourceId)
        ?? sources[0]
    const edited = editor === 'new' ? null : editor

    async function update(action: () => Promise<CodexSourcesResponse>, after?: () => void) {
        if (busy) return
        setBusy(true)
        setError(false)
        try {
            await queryClient.cancelQueries({ queryKey: queryKeys.codexSources })
            queryClient.setQueryData(queryKeys.codexSources, await action())
            after?.()
        } catch {
            setError(true)
        } finally {
            setBusy(false)
        }
    }

    function save(source: CodexSourceInput) {
        void update(async () => {
            const response = await api.saveCodexSource(source, edited?.id)
            setSelectedId(edited?.id ?? response.sources.at(-1)?.id)
            return response
        }, () => setEditor(null))
    }

    return (
        <SettingsPageContent description={t('settings.codexSources.description')}>
            <SettingsSection title={t('settings.codexSources.sources')}>
                <div className="space-y-3 p-3">
                    <p className="text-sm text-[var(--app-hint)]">
                        {active ? t('settings.codexSources.active', { name: active.name, model: active.defaultModel, version: active.version }) : t(sources.length ? 'settings.codexSources.savedOnly' : 'settings.codexSources.inactive')}
                    </p>
                    {selected && (
                        <div className="space-y-1 text-sm">
                            <label htmlFor="codex-source-selection">{t('settings.codexSources.source')}</label>
                            <select id="codex-source-selection" className={field} value={selected.id} disabled={busy || Boolean(editor)} onChange={event => setSelectedId(event.target.value)}>
                                {sources.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}
                            </select>
                            <p className="break-all text-xs text-[var(--app-hint)]">
                                {t('settings.codexSources.model')} · {selected.defaultModel}
                                {selected.models && ' · ' + t('settings.codexSources.selected', { count: selected.models.length })}
                            </p>
                        </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {selected && (
                            <>
                                <button type="button" className={primary} disabled={busy || Boolean(editor)} onClick={() => void update(() => api.syncCodexSource(selected.id))}>
                                    {t('settings.codexSources.sync')}
                                </button>
                                <button type="button" className={button} disabled={busy || Boolean(editor)} onClick={() => setEditor(selected)}>
                                    {t('settings.codexSources.edit')}
                                </button>
                            </>
                        )}
                        <button type="button" className={button} disabled={busy || Boolean(editor)} onClick={() => setEditor('new')}>
                            {t('settings.codexSources.add')}
                        </button>
                    </div>
                    {selected && !editor && <p className="text-xs text-[var(--app-hint)]">{t('settings.codexSources.scope')}</p>}
                </div>
                {editor && (
                    <SourceEditor key={edited?.id ?? 'new'} source={edited} api={api} busy={busy}
                        onSave={save} onCancel={() => { setEditor(null); setError(false) }} />
                )}
            </SettingsSection>
            {error && <p role="alert" className="text-sm text-[var(--app-danger)]">{t('settings.codexSources.error')}</p>}
            <SettingsSection title={t('settings.codexSources.devices')}>
                {devices.length === 0 && <p className="p-3 text-sm text-[var(--app-hint)]">{t('settings.codexSources.noDevices')}</p>}
                {devices.map(device => (
                    <div key={device.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                        <span className="min-w-0 break-words font-medium">{device.label}</span>
                        <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[var(--app-hint)]">
                                {active && t(`settings.codexSources.${device.status}`)}
                                {!device.online && `${active ? ' · ' : ''}${t('settings.codexSources.offline')}`}
                            </span>
                            {device.canRetry && (
                                <button type="button" className={button} disabled={busy} onClick={() => void update(() => api.retryCodexSourceSync(device.id))}>
                                    {t('settings.codexSources.retry')}
                                </button>
                            )}
                        </div>
                    </div>
                ))}
            </SettingsSection>
        </SettingsPageContent>
    )
}

function SourceEditor({ source, api, busy, onSave, onCancel }: {
    source: PublicCodexSource | null
    api: ApiClient
    busy: boolean
    onSave: (source: CodexSourceInput) => void
    onCancel: () => void
}) {
    const { t } = useTranslation()
    const [url, setUrl] = useState(source?.baseUrl ?? '')
    const [key, setKey] = useState('')
    const [selected, setSelected] = useState(source?.models ?? (source ? [source.defaultModel] : []))
    const [defaultModel, setDefault] = useState(source?.defaultModel ?? '')
    const [catalog, setCatalog] = useState<string[]>([])
    const [search, setSearch] = useState('')
    const [manual, setManual] = useState('')
    const [refresh, setRefresh] = useState(0)
    const [loading, setLoading] = useState(false)
    const [problem, setProblem] = useState('')
    const baseUrl = url.trim().replace(/\/+$/, '')
    const apiKey = key.trim()
    const reuse = Boolean(source && baseUrl === source.baseUrl)
    const ready = Boolean(baseUrl && (apiKey || reuse))

    useEffect(() => {
        setProblem('')
        setLoading(false)
        setCatalog([])
        if (!ready) return
        if (!/^https:\/\//i.test(baseUrl)) {
            setProblem('unsafe_url')
            return
        }
        const controller = new AbortController()
        const { signal } = controller
        setLoading(true)
        // Keep keys out of the query cache and cancel stale requests while editing.
        const timer = setTimeout(async () => {
            try {
                const result = await api.discoverCodexModels({
                    baseUrl, ...(apiKey ? { apiKey } : { id: source?.id })
                }, signal)
                if (!signal.aborted) setCatalog(result.models)
            } catch (error) {
                if (signal.aborted) return
                const code = error instanceof ApiError && error.code
                setProblem(code && ['rejected', 'invalid_list', 'unsafe_url', 'key_required'].includes(code)
                    ? code : 'unavailable')
            } finally {
                if (!signal.aborted) setLoading(false)
            }
        }, apiKey ? 750 : 100)
        return () => {
            clearTimeout(timer)
            controller.abort()
        }
    }, [api, source?.id, baseUrl, apiKey, ready, refresh])

    const ids = new Set(selected)
    const available = new Set(catalog)
    const filter = search.trim().toLowerCase()
    const visible = [...selected.filter(id => !available.has(id)), ...catalog]
        .filter(id => id.toLowerCase().includes(filter))
    const manualId = manual.trim()
    const canAdd = Boolean(manualId && manualId !== 'auto' && !/[\s\x00-\x1f\x7f]/.test(manualId) && !ids.has(manualId) && selected.length < 2000)
    function choose(next: string[]) {
        setSelected(next)
        if (!next.includes(defaultModel)) setDefault(next[0] ?? '')
    }
    function add() {
        if (!canAdd) return
        choose([...selected, manualId])
        setManual('')
        setSearch('')
    }

    return (
        <form className="p-3" autoComplete="off" onSubmit={event => {
            event.preventDefault()
            if (!ready || busy || !defaultModel) return
            const values = new FormData(event.currentTarget)
            onSave({ name: String(values.get('name') ?? '').trim(), baseUrl, defaultModel, models: selected,
                ...(apiKey ? { apiKey } : {}) })
        }}>
            <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
                <label className="block space-y-1">
                    <span>{t('settings.codexSources.name')}</span>
                    <input name="name" className={field} defaultValue={source?.name} maxLength={120} required />
                </label>
                <label className="block space-y-1">
                    <span>{t('settings.codexSources.url')}</span>
                    <input name="baseUrl" type="url" className={field} value={url} maxLength={2048}
                        placeholder="https://api.example.com/v1" required onChange={event => {
                            setUrl(event.target.value)
                            setKey('')
                        }} />
                </label>
                <label className="block space-y-1">
                    <span>{t('settings.codexSources.key')}{reuse && ' · ••••••••'}</span>
                    <input name="apiKey" type="password" autoComplete="new-password" className={field}
                        value={key} onChange={event => setKey(event.target.value)} required={!reuse} maxLength={4096}
                        placeholder={reuse ? t('settings.codexSources.keyPlaceholder') : undefined} />
                </label>
                {source && !reuse && !apiKey && (
                    <p className="text-xs text-[var(--app-hint)]">{t('settings.codexSources.key_required')}</p>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong aria-live="polite">{t('settings.codexSources.selected', { count: selected.length })}</strong>
                    <button type="button" className={button} disabled={!ready || loading} onClick={() => setRefresh(n => n + 1)}>
                        {loading ? t('misc.loading') : t('settings.codexSources.refresh')}
                    </button>
                </div>
                {problem && <p role="alert" className="text-sm text-[var(--app-danger)]">{t('settings.codexSources.' + problem)}</p>}
                {catalog.length > 0 && (
                    <div className="space-y-2">
                        <p className="text-xs text-[var(--app-hint)]">{t('settings.codexSources.found', { count: catalog.length })}</p>
                        <input type="search" value={search} className={field} placeholder={t('settings.codexSources.search')}
                            aria-label={t('settings.codexSources.search')} onChange={e => setSearch(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
                    </div>
                )}
                {(catalog.length > 0 || selected.length > 0) && (
                    <div className="max-h-64 divide-y divide-[var(--app-divider)] overflow-y-auto rounded-lg border border-[var(--app-border)]">
                        {!visible.length && <p className="p-2 text-[var(--app-hint)]">{t('settings.codexSources.noMatches')}</p>}
                        {visible.map(id => (
                            <label key={id} className="flex min-h-10 cursor-pointer items-center gap-2 px-3 py-2">
                                <input type="checkbox" className="size-4 shrink-0 accent-[var(--app-link)]" checked={ids.has(id)}
                                    disabled={selected.length >= 2000 && !ids.has(id)}
                                    onChange={e => choose(e.target.checked ? [...selected, id] : selected.filter(item => item !== id))} />
                                <span className="min-w-0 break-all">{id}</span>
                                {catalog.length > 0 && !available.has(id) && (
                                    <span className="ml-auto shrink-0 text-xs text-[var(--app-hint)]">{t('settings.codexSources.unlisted')}</span>
                                )}
                            </label>
                        ))}
                    </div>
                )}
                <div className="flex items-center gap-2">
                    <input className={field + ' min-w-0'} value={manual} maxLength={200} aria-label={t('settings.codexSources.manual')}
                        placeholder={t('settings.codexSources.manual')} onChange={e => setManual(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
                    <button type="button" className={button + ' shrink-0'} disabled={!canAdd} onClick={add}>
                        {t('settings.codexSources.addModel')}
                    </button>
                </div>
                <label className="block space-y-1">
                    <span>{t('settings.codexSources.model')}</span>
                    <select name="defaultModel" className={field} disabled={!selected.length} required
                        value={defaultModel} onChange={event => setDefault(event.target.value)}>
                        {!selected.length && <option value="">{t('settings.codexSources.choose')}</option>}
                        {selected.map(id => <option key={id} value={id}>{id}</option>)}
                    </select>
                </label>
                <p className="text-xs text-[var(--app-hint)]">{t('settings.codexSources.saveHint')}</p>
                <div className="flex gap-2">
                    <button type="submit" className={primary} disabled={!ready || !defaultModel}>{t('button.save')}</button>
                    <button type="button" className={button} onClick={onCancel}>{t('button.cancel')}</button>
                </div>
            </fieldset>
        </form>
    )
}
