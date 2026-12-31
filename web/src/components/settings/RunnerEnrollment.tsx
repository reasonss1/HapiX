import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, type RunnerEnrollment as RunnerEnrollmentResponse } from '@/api/client'
import { Button } from '@/components/ui/button'
import { CheckIcon, CopyIcon, PlusIcon } from '@/components/icons'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { useTranslation, type I18nContextValue } from '@/lib/use-translation'

function shellQuote(value: string): string {
    return `'${value.replaceAll("'", `'"'"'`)}'`
}

function installCommand(hubUrl: string, code?: string): string {
    const steps = [
        'set -e',
        'work=$(mktemp -d)',
        `trap 'rm -rf -- "$work"' EXIT`,
        'script="$work/install-hapi-runner.sh"',
        'if command -v curl >/dev/null 2>&1; then status=$(curl -q -fsS --globoff --connect-timeout 15 --max-time 60 -w "%{http_code}" -o "$script" -- "$1/install-hapi-runner.sh"); test "$status" = 200; elif command -v wget >/dev/null 2>&1; then wget --no-config -q --max-redirect=0 --timeout=15 --tries=2 -O "$script" -- "$1/install-hapi-runner.sh"; else echo "Install curl or wget to download the HapiX installer." >&2; exit 1; fi',
        'bash "$script" "$@"',
    ].join('; ')

    return `bash -c ${shellQuote(steps)} hapi-install ${shellQuote(hubUrl)}${code ? ` ${shellQuote(code)}` : ''}`
}

function windowsInstallCommand(hubUrl: string, { locale, t }: I18nContextValue, enrollment?: RunnerEnrollmentResponse): string {
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
    const deadline = enrollment ? ` -EnrollmentExpiresAt ${quote(String(enrollment.expiresAt))}` : ''
    const steps = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        `$hub = ${quote(hubUrl)}`,
        "$file = Join-Path ([IO.Path]::GetTempPath()) (([guid]::NewGuid()).ToString() + '.ps1')",
        '$savedCode = $env:HAPI_ENROLLMENT_CODE',
        `try { Write-Host ${quote(t('settings.machines.enrollment.windowsFetching'))}`,
        `try { Invoke-WebRequest -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 60 -Uri "$hub/install-hapi-runner.ps1" -OutFile $file } catch { if ($_.Exception.Status -eq 'Timeout' -or $_.Exception -is [TimeoutException] -or $_.Exception -is [OperationCanceledException] -or [int]$_.Exception.Response.StatusCode -in 408,504) { throw ${quote(t('settings.machines.enrollment.windowsTimeout'))} }; throw ${quote(t('settings.machines.enrollment.windowsUnreachable'))} }`,
        `if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne '${__WINDOWS_INSTALLER_SHA256__}') { throw ${quote(t('settings.machines.enrollment.windowsChecksum'))} }`,
        `$env:HAPI_ENROLLMENT_CODE = ${enrollment ? quote(enrollment.code) : '$null'}`,
        `& "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $file -HubUrl $hub -ApproveCurrentFolder -Language ${quote(locale)}${deadline}`,
        `if ($LASTEXITCODE) { throw ${quote(t('settings.machines.enrollment.windowsFailed'))} }`,
        '} finally { $env:HAPI_ENROLLMENT_CODE = $savedCode; Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }',
    ]
    return `& { ${steps.join('; ')} }`
}

function allowedHubOrigin(baseUrl: string): string | null {
    try {
        const hub = new URL(baseUrl || window.location.origin)
        if (hub.username || hub.password) return null
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(hub.hostname)
        return hub.protocol === 'https:' || (hub.protocol === 'http:' && local) ? hub.origin : null
    } catch {
        return null
    }
}

type Platform = 'linux' | 'windows'
type Command = { text: string; expiresAt?: number; scriptUrl: string }
type Feedback = 'copied' | 'copyFailed' | 'generateFailed' | 'generateTimeout' | 'insecureHub' | 'expired'

function EnrollmentCountdown({ expiresAt }: { expiresAt: number }) {
    const { t } = useTranslation()
    const [now, setNow] = useState(Date.now)
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [])
    const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
    const time = [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':')
    return (
        <p role="timer" className={`text-sm font-medium tabular-nums ${seconds <= 60 ? 'text-amber-700 dark:text-amber-400' : ''}`}>
            {t('settings.machines.enrollment.countdown', { time })}
        </p>
    )
}

export function RunnerEnrollment(props: {
    baseUrl: string
    createRunnerEnrollment?: () => Promise<RunnerEnrollmentResponse>
}) {
    const i18n = useTranslation()
    const { t } = i18n
    const panelId = useId()
    const origin = allowedHubOrigin(props.baseUrl)
    const commandField = useRef<HTMLTextAreaElement>(null)
    const [expanded, setExpanded] = useState(false)
    const [platform, setPlatform] = useState<Platform>('linux')
    const [busy, setBusy] = useState(false)
    const [command, setCommand] = useState<Command | null>(null)
    const [feedback, setFeedback] = useState<Feedback | null>(null)

    useEffect(() => {
        if (command?.expiresAt === undefined) return
        const timer = window.setTimeout(() => {
            setCommand(null)
            setFeedback('expired')
        }, Math.max(0, command.expiresAt - Date.now()))
        return () => window.clearTimeout(timer)
    }, [command])

    useEffect(() => {
        if (feedback === 'copyFailed') {
            commandField.current?.focus()
            commandField.current?.select()
        }
    }, [feedback])

    async function prepare(copy: boolean, target: Platform = platform) {
        setPlatform(target)
        setExpanded(true)
        setFeedback(null)
        setBusy(true)

        try {
            if (!origin) {
                setFeedback('insecureHub')
                return
            }
            const build = (enrollment?: RunnerEnrollmentResponse) => target === 'windows'
                ? windowsInstallCommand(origin, i18n, enrollment)
                : installCommand(origin, enrollment?.code)
            const scriptUrl = origin + (target === 'windows' ? '/install-hapi-runner.ps1' : '/install-hapi-runner.sh')
            // A displayed Windows command may already have been run via manual copy.
            // Always issue a fresh code when the user follows the installer's retry prompt.
            const reusable = target === 'linux' && copy && feedback !== 'copied' && command?.scriptUrl === scriptUrl
                && (command.expiresAt === undefined || command.expiresAt > Date.now()) ? command : null
            if (!reusable) setCommand(null)

            const next = reusable ?? (props.createRunnerEnrollment
                ? props.createRunnerEnrollment().then(issued => ({ text: build(issued), scriptUrl, expiresAt: issued.expiresAt }))
                : { text: build(), scriptUrl })
            const copying = copy ? safeCopyToClipboard(next instanceof Promise ? next.then(({ text }) => text) : next.text)
                .then(() => 'copied' as const, () => 'copyFailed' as const) : null

            const prepared: Command = await next
            setCommand(prepared)
            if (copying) {
                const result = await copying
                if (prepared.expiresAt === undefined || prepared.expiresAt > Date.now()) setFeedback(result)
            }
        } catch (error) {
            const timedOut = ((error instanceof DOMException || error instanceof Error) && error.name === 'TimeoutError')
                || (error instanceof ApiError && [408, 504].includes(error.status))
            setFeedback(timedOut ? 'generateTimeout' : 'generateFailed')
        } finally {
            setBusy(false)
        }
    }

    function toggle() {
        if (expanded) {
            setExpanded(false)
            setCommand(null)
            setFeedback(null)
        } else {
            void prepare(false)
        }
    }

    const copyLabel = t('settings.machines.enrollment.copy')
    const error = feedback !== null && feedback !== 'copied'

    return (
        <div className="px-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div role="group" aria-label={t('settings.machines.enrollment.platform')} className="inline-flex gap-1 rounded-lg bg-[var(--app-subtle-bg)] p-1">
                    {(['linux', 'windows'] as const).map((target) => (
                        <button
                            key={target}
                            type="button"
                            aria-pressed={platform === target}
                            disabled={busy}
                            onClick={() => {
                                if (target === platform) return
                                if (expanded && target === 'linux') {
                                    void prepare(false, target)
                                } else {
                                    setPlatform(target)
                                    setExpanded(false)
                                    setCommand(null)
                                    setFeedback(null)
                                }
                            }}
                            className="rounded-md px-3 py-1.5 text-sm font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm"
                        >
                            {target === 'windows' ? 'Windows' : 'Linux'}
                        </button>
                    ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" onClick={toggle} disabled={busy} aria-expanded={expanded} aria-controls={panelId} className="gap-2">
                        <PlusIcon className="h-4 w-4" />
                        {t('settings.machines.enrollment.add')}
                    </Button>
                    <Button type="button" variant="outline" onClick={() => void prepare(true)} disabled={busy} aria-label={copyLabel} title={copyLabel} className="gap-2 px-3">
                        {feedback === 'copied' ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
                        {copyLabel}
                    </Button>
                </div>
            </div>
            {platform === 'windows' ? (
                <div className="mt-3 space-y-2 rounded-lg border border-[var(--app-border)] p-3 text-sm">
                    {origin ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <code className="select-all break-all text-xs">{origin}</code>
                            <a href={origin + '/health'} target="_blank" rel="noopener noreferrer" className="text-[var(--app-link)] hover:underline">
                                {t('settings.machines.enrollment.health')}
                            </a>
                        </div>
                    ) : null}
                    <p className="text-xs text-[var(--app-hint)]">{t('settings.machines.enrollment.windowsNotice')}</p>
                </div>
            ) : null}
            <div id={panelId} hidden={!expanded} className="mt-3 space-y-2">
                <p className="text-sm text-[var(--app-hint)]">{t(platform === 'windows' ? 'settings.machines.enrollment.windows' : 'settings.machines.enrollment.instructions')}</p>
                <p className="text-xs text-[var(--app-hint)]">{t('settings.machines.enrollment.autoUpgrade')}</p>
                <p className="text-xs text-[var(--app-hint)]">
                    {t(!props.createRunnerEnrollment ? 'settings.machines.enrollment.manual'
                        : platform === 'windows' ? 'settings.machines.enrollment.windowsCode' : 'settings.machines.enrollment.oneTime')}
                </p>
                {command ? (
                    <>
                        {command.expiresAt !== undefined ? <EnrollmentCountdown key={command.expiresAt} expiresAt={command.expiresAt} /> : null}
                        <textarea
                            ref={commandField}
                            aria-label={t('settings.machines.enrollment.command')}
                            rows={3}
                            readOnly
                            spellCheck={false}
                            value={command.text}
                            onFocus={(event) => event.currentTarget.select()}
                            className="block w-full resize-none rounded-md border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-2 font-mono text-xs text-[var(--app-fg)]"
                        />
                        <a href={command.scriptUrl} download target="_blank" rel="noopener noreferrer" className="inline-block text-xs text-[var(--app-link)] hover:underline">
                            {t('settings.machines.enrollment.download')} {platform === 'windows' ? '(.ps1)' : '(.sh)'}
                        </a>
                    </>
                ) : null}
                {busy ? <p role="status" className="text-xs text-[var(--app-hint)]">{t('settings.machines.enrollment.preparing')}</p> : null}
                {feedback ? (
                    <p role={error ? 'alert' : 'status'} className={`text-xs ${error ? 'text-red-600 dark:text-red-400' : 'text-[var(--app-hint)]'}`}>
                        {t(`settings.machines.enrollment.${feedback}`)}
                    </p>
                ) : null}
            </div>
        </div>
    )
}
