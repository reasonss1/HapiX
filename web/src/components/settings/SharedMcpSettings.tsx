import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { McpConnection, type ConnectionInput, type McpProbe, type PluginAgent, type SharedConnection } from '@hapi/protocol'
import { ApiError, type ApiClient } from '@/api/client'
import { SettingsSection } from './SettingsPrimitives'
import { useTranslation } from '@/lib/use-translation'

const field = 'mt-1 block w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2'
const button = 'rounded-lg border border-[var(--app-border)] px-3 py-2 text-sm disabled:opacity-50'
const primary = 'rounded-lg bg-[var(--app-button)] px-3 py-2 text-sm text-[var(--app-button-text)] disabled:opacity-50'
const info = 'text-sm text-[var(--app-hint)]'
const queryKey = ['shared-mcp'] as const
const preset = 'xiaomaque'

export type Migration = { machineId: string; agent: PluginAgent; url: string; newEntry?: boolean }

export function SharedMcpSettings({ api, migration, clear }: { api: ApiClient; migration?: Migration; clear: () => void }) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const list = useQuery({ queryKey, queryFn: () => api.sharedConnections(), retry: false })
    const [edit, setEdit] = useState<SharedConnection>()
    const [open, setOpen] = useState(false)
    const [name, setName] = useState(preset)
    const [url, setUrl] = useState('')
    const [auth, setAuth] = useState<ConnectionInput['auth']>('bearer')
    const [header, setHeader] = useState('X-API-Key')
    const [key, setKey] = useState('')
    const [tested, setTested] = useState<McpProbe>()
    const [tools, setTools] = useState<string[]>([])
    const [book, setBook] = useState('')
    const [allBooks, setAllBooks] = useState(true)
    const [followTools, setFollowTools] = useState(true)
    const writable = ['library_get_doc', 'library_create_doc', 'library_update_doc']
        .every(name => tested?.tools.some(t => t.name === name))
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState('')
    const [remove, setRemove] = useState('')
    const library = name === preset
    const existing = list.data?.find(row => row.name === preset)

    useEffect(() => {
        if (!migration) return
        setEdit(undefined)
        setName(preset)
        setUrl(migration.url)
        setAuth('bearer')
        setKey('')
        setTested(undefined)
        setMessage('')
        setOpen(true)
    }, [migration])

    function begin(item?: SharedConnection) {
        setEdit(item)
        setName(item?.name ?? (existing ? '' : preset))
        setUrl(item?.url ?? '')
        setAuth(item?.auth ?? 'bearer')
        setHeader(item?.header ?? 'X-API-Key')
        setKey('')
        setTested(undefined)
        setMessage('')
        setOpen(true)
    }

    function finish() {
        setKey('')
        setTested(undefined)
        setOpen(false)
        clear()
    }

    async function run(action: () => Promise<void>) {
        if (busy) return
        setBusy(true)
        setMessage('')
        try { await action() }
        catch (e) {
            const code = e instanceof ApiError ? e.code : ''
            setMessage(t(code === 'key_required' ? 'shared.keyRequired' : code === 'rejected' ? 'shared.rejected'
                : code === 'changed' ? 'shared.changed' : code === 'permissions' ? 'shared.permissions'
                : code === 'unsafe_url' ? 'shared.unsafe' : code === 'rate_limit' ? 'shared.rate' : 'shared.failed'))
        } finally { setBusy(false) }
    }

    async function submit(createBook = false) {
        const parsed = McpConnection.safeParse({
            name, url: url.trim(), auth, header: auth === 'header' ? header : undefined,
            key: auth !== 'none' && key.trim() ? key.trim() : undefined
        })
        if (!parsed.success) return setMessage(t('shared.invalid'))
        if (!tested || createBook) {
            const result = createBook ? await api.createEngineeringBook(parsed.data) : await api.testConnection(parsed.data)
            setTested(result)
            const available = result.tools.filter(tool => !library || !['library_create_book', 'library_organize_doc'].includes(tool.name))
            const follow = library && (!edit || !!edit.followTools)
            setFollowTools(follow)
            setAllBooks(library && (!edit || !!edit.allBooks))
            setTools(available.filter(tool => follow || (edit ? edit.tools.includes(tool.name) : tool.read)).map(t => t.name))
            const selected = result.books.find(b => createBook ? b.name === '工程知识库' : b.book_id === edit?.book)
            setBook(selected?.book_id ?? '')
            return
        }
        const rows = await api.saveConnection(parsed.data, library
            ? { tools, allBooks, followTools, book: book || undefined } : { tools }, edit?.revision)
        setKey('')
        setMessage(t('shared.saved'))
        if (migration && !migration.newEntry) {
            try {
                const result = await api.managePlugins(migration.machineId, {
                    action: 'toggleMcp', agent: migration.agent, name: preset, enabled: false
                })
                if (!result.ok) throw new Error()
                client.setQueryData(['machine-plugins', migration.machineId, migration.agent], result)
            } catch { setMessage(t('shared.localError')) }
        }
        client.setQueryData(queryKey, rows)
        finish()
    }

    async function change(row: SharedConnection, enabled?: boolean) {
        client.setQueryData(queryKey, await api.changeConnection(row, enabled))
        setRemove('')
    }

    return <div id="shared-mcp">
        <SettingsSection title={t('shared.title')} description={t('shared.description')}>
            {list.isError ? <p className="p-3" role="alert">{t('shared.failed')}</p> : null}
            {list.data?.map(row => <div key={row.name} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                    <div className="break-all font-medium">{row.name === preset ? '小麻雀' : row.name} · {t(row.enabled ? 'shared.enabled' : 'settings.plugins.disabled')}</div>
                    <div className={info}>{row.allBooks ? t('shared.allBooks') + ' · ' : row.bookName ? row.bookName + ' · ' : ''}{row.hasKey ? t('shared.hasKey') : t('shared.none')}</div>
                </div>
                <fieldset disabled={busy || open} className="flex flex-wrap gap-2">
                    <button className={button} onClick={() => begin(row)}>{t('shared.edit')}</button>
                    <button className={button} onClick={() => void run(() => change(row, !row.enabled))}>{t(row.enabled ? 'settings.plugins.disable' : 'settings.plugins.enable')}</button>
                    {remove === row.name ? <>
                        <button className={button} onClick={() => void run(() => change(row))}>{t('settings.plugins.confirmRemove')}</button>
                        <button className={button} onClick={() => setRemove('')}>{t('settings.plugins.cancel')}</button>
                    </> : <button className={button} onClick={() => setRemove(row.name)}>{t('settings.plugins.remove')}</button>}
                </fieldset>
            </div>)}
            {open && migration && existing ? <div className="space-y-2 p-3 text-sm">
                <p role="status">{t('shared.alreadyConfigured')}</p>
                <button className={button} onClick={finish}>{t('button.close')}</button>
            </div> : open ? <form className="p-3 text-sm" onSubmit={e => { e.preventDefault(); void run(submit) }}>
                <fieldset className="space-y-3" disabled={busy}>
                    <div className="grid gap-3 sm:grid-cols-2" onChange={() => setTested(undefined)}>
                        <label>{t('shared.type')}
                            <select className={field} disabled={!!edit || !!migration} value={library ? preset : 'http'}
                                onChange={e => { setName(e.target.value === preset ? preset : ''); setAuth('bearer'); setKey(''); setUrl('') }}>
                                <option value={preset} disabled={!!existing && !library}>小麻雀</option>
                                <option value="http">Streamable HTTP</option>
                            </select>
                        </label>
                        {!library ? <label>{t('settings.plugins.name')}<input required disabled={!!edit} className={field} value={name} placeholder="project-docs" onChange={e => setName(e.target.value.trim())}/></label> : null}
                        <label className="sm:col-span-2">{t('settings.plugins.url')}<input className={field} type="url" required value={url}
                            onChange={e => { setUrl(e.target.value); setKey('') }} placeholder={library ? 'https://notes.example.com/library/mcp' : 'https://example.com/mcp'}/></label>
                        <label>{t('shared.auth')}<select className={field} disabled={library} value={auth}
                            onChange={e => { setAuth(e.target.value as ConnectionInput['auth']); setKey('') }}>
                            <option value="bearer">Bearer Key</option><option value="header">{t('shared.header')}</option><option value="none">{t('shared.none')}</option>
                        </select></label>
                        {auth === 'header' ? <label>{t('shared.header')}<input className={field} required value={header} onChange={e => setHeader(e.target.value)}/></label> : null}
                        {auth !== 'none' ? <label>MCP Key<input className={field} type="password" autoComplete="new-password" value={key} required={!edit?.hasKey}
                            placeholder={edit?.hasKey ? t('shared.retain') : t('shared.keyRequired')} onChange={e => setKey(e.target.value)}/></label> : null}
                    </div>
                    {library ? <p className={info}>{t('shared.help')}</p> : null}
                    {migration && !migration.newEntry ? <p className={info}>{t('shared.migrationHelp')}</p> : null}
                    {tested ? <div className="space-y-2">
                        {library ? <>
                            <p className="font-medium">{t('shared.authorizedBooks')} ({tested.books.length})</p>
                            <ul className="flex max-h-36 flex-wrap gap-1.5 overflow-auto">
                                {tested.books.map(b => <li key={b.book_id}
                                    className="break-all rounded-md bg-[var(--app-subtle-bg)] px-2 py-1">{b.name}</li>)}
                            </ul>
                            {edit && !edit.allBooks ? <label className="flex items-start gap-2">
                                <input type="checkbox" checked={allBooks} onChange={e => {
                                    setAllBooks(e.target.checked)
                                    setBook(e.target.checked ? '' : tested.books.find(b => b.book_id === edit.book)?.book_id ?? '')
                                }}/>
                                {t('shared.expand', { name: edit.bookName ?? '' })}
                            </label> : <p className={info}>{t('shared.allBooks')}</p>}
                            {!tested.books.length ? <p className={info}>{t('shared.noBooks')}</p> : null}
                            {!writable ? <p className={info}>{t('shared.readOnly')}</p> : null}
                            {!tested.fullText ? <p className={info}>{t('shared.searchLimited')}</p> : null}
                        </> : null}
                        <details open={!library}>
                            <summary className="cursor-pointer py-1 font-medium">{t(library ? 'shared.advanced' : 'shared.tools')}</summary>
                            {library && writable && allBooks ? <label className="block py-2">{t('shared.book')}
                                <select className={field} value={book} onChange={e => setBook(e.target.value)}>
                                    <option value="">{t('shared.choose')}</option>
                                    {tested.books.map(b => <option key={b.book_id} value={b.book_id}>{b.name}</option>)}
                                </select>
                            </label> : null}
                            {library && allBooks && tested.tools.some(tool => tool.name === 'library_create_book')
                                && !tested.books.some(b => b.name === '工程知识库')
                                ? <button className={button} type="button" onClick={() => void run(() => submit(true))}>{t('shared.createBook')}</button> : null}
                            {library ? <label className="flex items-center gap-2 py-2">
                                <input type="checkbox" checked={followTools} onChange={e => {
                                    setFollowTools(e.target.checked)
                                    if (e.target.checked) setTools(tested.tools.filter(tool =>
                                        !['library_create_book', 'library_organize_doc'].includes(tool.name)).map(t => t.name))
                                }}/>
                                {t('shared.followTools')}
                            </label> : null}
                            <fieldset disabled={library && followTools} className="max-h-56 space-y-1 overflow-auto">
                                {tested.tools.filter(tool => !library || !['library_create_book', 'library_organize_doc'].includes(tool.name)).map(tool =>
                                    <label key={tool.name} className="flex items-center gap-2 break-all py-1">
                                        <input type="checkbox" checked={tools.includes(tool.name)} onChange={e =>
                                            setTools(e.target.checked ? [...tools, tool.name] : tools.filter(n => n !== tool.name))}/>
                                        {library && tool.name === 'library_create_doc' ? t('shared.newDraft')
                                            : library && tool.name === 'library_update_doc' ? t('shared.editDraft') : tool.name}
                                    </label>)}
                            </fieldset>
                        </details>
                    </div> : null}
                    <div className="flex gap-2">
                        <button className={primary} disabled={!!tested && (!tools.length || (library && !allBooks && !book))}>{t(busy ? 'loading' : tested ? 'shared.save' : 'shared.test')}</button>
                        <button type="button" className={button} onClick={finish}>{t('settings.plugins.cancel')}</button>
                    </div>
                </fieldset>
            </form> : <div className="p-3"><button className={primary} disabled={!list.data} onClick={() => begin()}>{t('shared.add')}</button></div>}
            {message ? <p className="p-3 text-sm" role="status">{message}</p> : null}
        </SettingsSection>
    </div>
}
