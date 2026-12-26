import { useEffect, useMemo, useState } from 'react'
import type { AttachedJob } from '@hapi/protocol'
import { formatDuration } from '@/chat/presentation'
import { buildSessionSecretary, isSecretaryQuiet, type SecretaryActivity } from '@/chat/sessionSecretary'
import type { ChatBlock } from '@/chat/types'
import { ArrowRightIcon, CloseIcon } from '@/components/icons'
import { hasUrgentModelError } from '@/components/ModelErrorBanner'
import { ChecklistList } from '@/components/ToolCard/checklist'
import { Button } from '@/components/ui/button'
import { useHubClock } from '@/lib/app-context'
import { formatAttachedJobProgress, isAttachedJobStale } from '@/lib/attachedJob'
import { getPendingRequestDetail, getPendingRequestStatusText } from '@/lib/pendingRequests'
import { formatAbsoluteDateTime } from '@/lib/relativeTime'
import { useTranslation } from '@/lib/use-translation'
import type { DecryptedMessage, Session } from '@/types/api'

type SessionSecretaryPanelProps = {
    session: Session
    blocks: readonly ChatBlock[]
    messages: readonly DecryptedMessage[]
    isLive: boolean
    isConnected?: boolean
    attachedJob?: AttachedJob | null
    onOpenRequest?: (requestId: string) => void
    onOpenReply?: (messageId: string) => void
    onClose: () => void
}

const questions = ['progress', 'result', 'wait', 'action', 'delivery'] as const
type Question = typeof questions[number] | 'hello' | 'unsupported'

// Only answer from the local snapshot. Never forward a question to the main session.
function identifyQuestion(text: string): Question {
    if (/^(?:hi+|hey|hello|你好呀?|您好|嗨|哈[啰喽]|在[吗么嘛]?|小?秘书[在吗]*|こんにちは|привет)[\s!！?？。.~～]*$/iu.test(text)) return 'hello'
    if (/结果|成果|结论|产出|交付|怎么样了|完成了吗|弄好|做好|好了吗|跑完|上次回复|最近.*(回复|说)|说了什么|回复了什么|result|outcome|last reply|finished|結果|результат/iu.test(text)) return 'result'
    if (/要我|用我|我需要(?!知道|了解|看)|我来|我应该|我该|我能做|插手|介入|干预|帮忙|待确认|批准|审批|授权|待处理|需要处理|等我|need me|need.*(input|help)|should i|do i|approval|action|нуж|подтверд|от меня|対応|承認|必要/iu.test(text)) return 'action'
    if (/回复|不理|不回|没回|没理|不说话|回我|没信|reply|replied|respond|ответ|返信|返事/iu.test(text)) return 'wait'
    if (/收到|送达|排队|看到.*(消息|要求)|消息.*(到|看)|发出去|发成功|已读|deliver|receiv|queue|did .* (get|see)|достав|получ|очеред|届|配信|送信/iu.test(text)) return 'delivery'
    if (/没动|没反应|没什么动静|响应|回应|卡|等多久|这么久|慢|延迟|停[滞了]|出错|报错|失败|异常|delay|wait|slow|stuck|error|fail|задерж|завис|遅|止ま/iu.test(text)) return 'wait'
    if (/进度|进展|情况|状态|在[做干忙跑]|[做干忙]了?(啥|什么)|干嘛|工作到|到哪|多久|活动|任务|怎么样|咋样|[几哪下]一?步|还[差剩]|完成|结束|[做跑干弄]完|好[了没]|progress|status|doing|how (far|long)|done|finish|next step|прогресс|ход|статус|делает|進捗|状態|状況/iu.test(text)) return 'progress'
    return 'unsupported'
}

function relativeAge(at: number | null, now: number, formatter: Intl.RelativeTimeFormat) {
    if (at === null) return '—'
    const seconds = Math.max(0, Math.floor((now - at) / 1000))
    if (seconds < 60) return formatter.format(-seconds, 'second')
    if (seconds < 3600) return formatter.format(-Math.floor(seconds / 60), 'minute')
    if (seconds < 86400) return formatter.format(-Math.floor(seconds / 3600), 'hour')
    return formatter.format(-Math.floor(seconds / 86400), 'day')
}

type Exchange = { id: number, text: string, question: Question }

function QuickQuestions({ answers, openReply }: {
    answers: Record<Question, string>
    openReply?: () => void
}) {
    const { t } = useTranslation()
    const [exchange, setExchange] = useState<Exchange | null>(null)
    const [query, setQuery] = useState('')

    // Reset the answer scroll position on each submission. New session events
    // update the open answer without another submission or a network request.
    function ask(text: string, question: Question) {
        setExchange(previous => ({ id: (previous?.id ?? 0) + 1, text, question }))
    }

    function submitQuery() {
        const text = query.trim()
        if (!text) return
        ask(text, identifyQuestion(text))
        setQuery('')
    }

    return (
        <div className="@container flex min-h-0 flex-col gap-2 border-t border-[var(--app-border)] p-3 [@container(height<17rem)]:py-1">
            <div className="flex shrink-0 gap-1 overflow-x-auto">
                {questions.map((key) => {
                    const label = t(`session.secretary.question.${key}`)
                    const selected = key === exchange?.question
                    return (
                        <Button key={key} type="button" size="sm" variant={selected ? 'default' : 'outline'}
                            className="h-8 shrink-0 grow rounded-full px-1.5 text-xs"
                            aria-label={label} aria-pressed={selected} onClick={() => ask('', key)}
                        >
                            {t(`session.secretary.short.${key}`)}
                        </Button>
                    )
                })}
            </div>
            {exchange && (
                <div key={exchange.id} className="min-h-0 max-h-56 overflow-y-auto overscroll-contain rounded-xl bg-[var(--app-subtle-bg)] px-3 py-2">
                    <div className="mb-1 flex items-center gap-2 text-xs [@container(height<17rem)]:hidden">
                        <span className="shrink-0 font-semibold text-[var(--app-link)]">{t('session.secretary.title')}</span>
                        {exchange.text && <span className="truncate text-[var(--app-hint)]" title={exchange.text}>{exchange.text}</span>}
                    </div>
                    <p role="status" className="whitespace-pre-line text-sm leading-relaxed [overflow-wrap:anywhere]">
                        {answers[exchange.question]}
                    </p>
                    {openReply && exchange.question !== 'action' && exchange.question !== 'delivery' && (
                        <button type="button" className="mt-1 text-xs font-medium text-[var(--app-link)]" onClick={openReply}>
                            {t('session.secretary.openReply')}
                        </button>
                    )}
                </div>
            )}
            <form
                className="flex shrink-0 items-center gap-1 rounded-xl border border-[var(--app-border)] py-1 pl-3 pr-1 focus-within:border-[var(--app-link)]"
                onSubmit={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    submitQuery()
                }}
            >
                <input
                    className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-[var(--app-hint)] sm:text-sm"
                    aria-label={t('session.secretary.ask')}
                    placeholder={t('session.secretary.placeholder')}
                    autoComplete="off"
                    enterKeyHint="send"
                    maxLength={240}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape' && !event.nativeEvent.isComposing) return
                        event.stopPropagation()
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                            event.preventDefault()
                            submitQuery()
                        }
                    }}
                />
                <Button type="submit" size="sm" className="w-8 rounded-lg p-0" aria-label={t('session.secretary.ask')} disabled={!query.trim()}>
                    <ArrowRightIcon />
                </Button>
            </form>
        </div>
    )
}

function ActivityTimeline({ timeline, now }: { timeline: readonly SecretaryActivity[], now: number }) {
    const { t, locale } = useTranslation()
    const clock = useMemo(() => new Intl.DateTimeFormat(locale, {
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }), [locale])
    if (!timeline.length) return <p className="text-sm text-[var(--app-hint)]">{t('session.secretary.empty')}</p>

    // All bars share a time axis. Point events and unknown durations get a single tick.
    const rows = timeline.map((entry) => ({
        entry,
        start: entry.at - (entry.durationMs ?? 0),
        end: entry.state === 'running' ? Math.max(now, entry.at) : entry.at
    }))
    const origin = Math.min(...rows.map(row => row.start))
    const range = Math.max(1, Math.max(...rows.map(row => row.end)) - origin)
    return (
        <ol className="space-y-3">
            {rows.map(({ entry, start, end }) => {
                const label = entry.title || t(`session.secretary.${entry.kind}`)
                const duration = entry.state === 'running' ? end - start : entry.durationMs
                const status = entry.state === 'completed' ? t('session.summary.status.done')
                    : entry.state === 'running' ? t('session.item.running')
                    : entry.state === 'error' ? t('session.secretary.error')
                    : entry.state === 'pending' ? t('session.status.subagent.waiting') : null
                const color = entry.kind === 'retry' || entry.state === 'pending' ? 'text-[var(--app-badge-warning-text)]'
                    : entry.state === 'error' ? 'text-[var(--app-badge-error-text)]'
                    : entry.state === 'running' ? 'text-blue-500'
                    : entry.state === 'completed' ? 'text-[var(--app-badge-success-text)]' : 'text-[var(--app-hint)]'
                return (
                    <li key={entry.id}>
                        <div className="flex items-baseline gap-2 text-xs">
                            <time className="shrink-0 tabular-nums text-[var(--app-hint)]" title={formatAbsoluteDateTime(entry.at) ?? undefined}>{clock.format(entry.at)}</time>
                            <span className="min-w-0 flex-1 truncate font-medium" title={label}>{label}</span>
                            {entry.kind === 'tool' && status && <span className={color}>{status}</span>}
                            {duration !== null && <span className="shrink-0 tabular-nums">{formatDuration(duration)}</span>}
                        </div>
                        <div aria-hidden="true" className="relative mt-1.5 h-1 rounded-full bg-[var(--app-border)]">
                            <span
                                className={`absolute h-full min-w-1 rounded-full bg-current ${color}`}
                                style={{
                                    left: `min(${100 * (start - origin) / range}%, calc(100% - 0.25rem))`,
                                    width: `${100 * (end - start) / range}%`
                                }}
                            />
                        </div>
                    </li>
                )
            })}
        </ol>
    )
}

export function SessionSecretaryPanel({
    session, blocks, messages, isLive, isConnected = true, attachedJob, onClose, onOpenRequest, onOpenReply
}: SessionSecretaryPanelProps) {
    const { t, locale } = useTranslation()
    const formatter = useMemo(() => new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' }), [locale])
    // Keep the cached timeline offline, without extending open tools or surfacing stale requests.
    const snapshot = useMemo(() => buildSessionSecretary({
        session: isConnected ? session : { ...session, active: false }, blocks, messages, isLive, t
    }), [session, blocks, messages, isLive, isConnected, t])
    const { pending, turnStartedAt, lastWorkAt, lastReplyAt, timeline, runningTool, delivery } = snapshot
    const clock = useHubClock()
    const [now, setNow] = useState(() => clock?.now() ?? Date.now())
    useEffect(() => {
        const timer = window.setInterval(() => setNow(clock?.now() ?? Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [clock])

    const job = isConnected && attachedJob?.status === 'running' ? attachedJob : null
    const staleJob = job && isAttachedJobStale(job, now)
    const jobInfo = job && [job.label, formatAttachedJobProgress(job, now, {
        left: t('session.item.attachedJob.left'),
        running: t('session.item.attachedJob.running'),
        noHeartbeat: t('session.item.attachedJob.noHeartbeat')
    })].join(' · ')
    const state = job && (snapshot.state === 'inactive' || snapshot.state === 'idle') ? 'background' : snapshot.state
    const tasks = session.todosUpdatedAt != null && session.todosUpdatedAt < snapshot.requestAt ? [] : session.todos ?? []
    const completed = tasks.filter(task => task.status === 'completed').length
    const current = tasks.find(task => task.status === 'in_progress')?.content
    const progress = tasks.length ? `${t('session.status.tasks')} ${completed}/${tasks.length}` : null
    const error = session.metadata?.lastModelError
    const modelError = isConnected && error && !error.supersededByUserTurn && hasUrgentModelError(session.metadata)
        ? t('session.modelError.banner.title', { kind: error.kind }) : null
    const quiet = !modelError && !job && isSecretaryQuiet(snapshot, now)
    const request = getPendingRequestStatusText(pending, t)
    const label = request ?? modelError ?? (!isConnected ? t('session.secretary.snapshot')
        : quiet || (staleJob && state === 'background') ? t('session.secretary.quiet')
        : state === 'working' ? t('session.item.running')
        : state === 'background' ? t('session.item.background')
        : t(`session.secretary.${state}`))
    const detail = state === 'external' ? session.metadata?.waiting?.reason
        : runningTool || (state === 'working' ? current : null)
    const tone = modelError ? 'text-[var(--app-badge-error-text)]'
        : request || quiet || staleJob || state === 'external' ? 'text-[var(--app-badge-warning-text)]'
        : state === 'working' || state === 'background' ? 'text-[var(--app-badge-success-text)]'
        : 'text-[var(--app-hint)]'
    const summary = [label, detail, jobInfo].filter(Boolean).join(' · ')
    const times = [[t('session.secretary.lastWork'), lastWorkAt], [t('session.secretary.lastReply'), lastReplyAt]] as const
    const reason = request ? [request, getPendingRequestDetail(pending[0]).text].join(' · ')
        : modelError ? modelError
        : quiet ? t('session.secretary.quietHint')
        : state === 'inactive' ? t('session.inactive.disconnected')
        : state === 'idle' ? t('session.secretary.idleHint')
        : state === 'external' || state === 'background' ? summary
        : [runningTool, t('session.secretary.workingHint')].filter(Boolean).join(' · ')
    const replyAge = lastReplyAt ? `${t('session.secretary.lastReply')} ${relativeAge(lastReplyAt, now, formatter)}` : null
    const history = !isConnected ? t('session.secretary.offline') : !isLive ? t('session.secretary.history') : null
    const deliveryLabel = t(`session.secretary.delivery.${delivery ?? 'indeterminate'}`)
    const { reply, lastStep, task } = snapshot
    const deliveryIssue = delivery === 'failed' || delivery === 'queued' || delivery === 'scheduled' || delivery === 'sending'
        ? deliveryLabel : null
    const lastOperation = lastStep && lastStep.at > (lastReplyAt ?? 0) ? lastStep : null
    const stepText = lastOperation?.kind === 'retry' ? t('session.secretary.retrying')
        : lastOperation?.state === 'error' ? lastOperation.title
            ? t('session.secretary.failedStep', { text: lastOperation.title }) : t('session.secretary.toolError')
        : lastOperation?.state === 'completed' && lastOperation.title
            ? t('session.secretary.finishedStep', { text: lastOperation.title }) : null
    const next = tasks.find(item => item.status === 'pending')
    const plan = tasks.length ? t('session.secretary.plan', { done: completed, total: tasks.length }) : null
    const nextStep = next && state === 'working' ? t('session.secretary.next', { text: next.content }) : null
    const lastDone = tasks.findLast(item => item.status === 'completed')
    const done = !stepText && !reply && lastDone ? t('session.secretary.finishedStep', { text: lastDone.content }) : null
    const notice = request || modelError ? reason : state === 'external' ? summary : null
    const activeStep = state === 'working' && detail && (!quiet || runningTool)
        ? t('session.secretary.running', { text: detail }) : null
    const background = jobInfo || (state === 'background' ? label : null)
    const latest = reply && t(state === 'idle' && !lastOperation ? 'session.secretary.answer' : 'session.secretary.quote', {
        text: reply.text
    })
    const topic = !latest && !activeStep && !stepText && task ? t('session.secretary.task', { text: task }) : null
    const pendingResult = state !== 'idle' || !reply || lastOperation != null || modelError != null
    const noProgress = !notice && !activeStep && !background && !latest && !stepText && !done && !deliveryIssue
        ? state === 'working' ? t('session.secretary.noUpdate')
        : state === 'inactive' ? reason
        : task || snapshot.requestAt ? t('session.secretary.noResult') : t('session.secretary.noTask')
        : null
    const lines = (...items: (string | null | false)[]) => [...new Set(items.filter(Boolean))].join('\n')
    const intervention = state === 'working' && !notice && !deliveryIssue ? t('session.secretary.noRequests') : null
    const progressAnswer = history ?? lines(notice, activeStep, background, stepText, latest, topic, done, plan, nextStep,
        quiet ? reason : noProgress, deliveryIssue, intervention)
    const resultAnswer = history ?? lines(notice, deliveryIssue, pendingResult && !noProgress && t('session.secretary.noResult'),
        latest, stepText, activeStep, background, topic, noProgress, done, plan)
    const answers = {
        hello: [t('session.secretary.hello'), progressAnswer].join(locale === 'zh-CN' || locale === 'ja' ? '' : ' '),
        progress: progressAnswer,
        result: resultAnswer,
        wait: history ?? lines(notice, deliveryIssue, stepText, reason, latest, replyAge),
        action: request || modelError ? reason : history ?? (delivery === 'failed' ? deliveryLabel : t('session.secretary.noRequests')),
        delivery: [history, isLive && deliveryLabel].filter(Boolean).join(' '),
        unsupported: lines(progressAnswer, t('session.secretary.unsupported'))
    }

    return (
        <div className="flex h-full min-h-0 w-full flex-col overflow-hidden [container-type:size] bg-[var(--app-bg)] text-[var(--app-fg)]">
            <header className="flex shrink-0 items-center justify-between border-b border-[var(--app-border)] py-2 pl-4 pr-2">
                <h2 className="text-sm font-semibold">{t('session.secretary.title')}</h2>
                <button type="button" className="grid h-9 w-9 place-items-center rounded-lg text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]" onClick={onClose} aria-label={t('button.close')}>
                    <CloseIcon className="h-4 w-4" />
                </button>
            </header>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4 [@container(height<20rem)]:py-0 [overflow-wrap:anywhere]">
                <section className="space-y-3 rounded-xl bg-[var(--app-subtle-bg)] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className={`flex items-center gap-2 text-sm font-semibold ${tone}`}>
                            <span className="h-2 w-2 rounded-full bg-current" aria-hidden="true" />
                            {label}
                        </h3>
                        {turnStartedAt != null && <span className="text-xs tabular-nums">{t('session.secretary.turn', { time: formatDuration(Math.max(0, now - turnStartedAt)) })}</span>}
                    </div>
                    {detail && <p className="line-clamp-2 text-sm" title={detail}>{detail}</p>}
                    {!detail && stepText && !history && <p className="text-sm">{stepText}</p>}
                    {latest && !history && <p className="line-clamp-3 text-sm [overflow-wrap:anywhere]">{latest}</p>}
                    {jobInfo && <p className="text-sm tabular-nums">{jobInfo}</p>}
                    {quiet && <p className="text-xs">{t('session.secretary.quietHint')}</p>}
                    {history && <p className="text-xs text-[var(--app-hint)]">{history}</p>}
                    {isLive && (
                        <dl className="grid grid-cols-2 gap-3 border-t border-[var(--app-border)] pt-3">
                            {times.map(([name, stamp]) => (
                                <div key={name}>
                                    <dt className="text-xs text-[var(--app-hint)]">{name}</dt>
                                    <dd className="mt-0.5 text-sm font-medium tabular-nums" title={stamp ? formatAbsoluteDateTime(stamp) ?? undefined : undefined}>
                                        {relativeAge(stamp, now, formatter)}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    {pending.map(item => {
                        const { text } = getPendingRequestDetail(item)
                        return (
                            <button type="button" key={item.id} disabled={!onOpenRequest} onClick={() => onOpenRequest?.(item.id)}
                                className="flex w-full items-center gap-2 rounded-lg bg-[var(--app-badge-warning-bg)] p-2 text-left text-sm">
                                <span className="min-w-0 flex-1">
                                    <span className="block text-xs font-semibold">{t(item.kind === 'input' ? 'misc.inputRequired' : 'misc.permissionRequired')}</span>
                                    <span className="line-clamp-2" title={text}>{text}</span>
                                </span>
                                {onOpenRequest && <ArrowRightIcon />}
                            </button>
                        )
                    })}
                </section>
                {progress && (
                    <details open={tasks.length <= 5}>
                        <summary className="cursor-pointer text-sm font-semibold">{progress}</summary>
                        <div className="mt-2">
                            <ChecklistList items={tasks.map(task => ({ text: task.content, status: task.status }))} />
                        </div>
                    </details>
                )}
                {isLive && (
                    <section>
                        <h3 className="mb-3 text-sm font-semibold">{t('session.secretary.timeline')}</h3>
                        <ActivityTimeline timeline={timeline} now={now} />
                    </section>
                )}
            </div>
            <QuickQuestions key={session.id} answers={answers}
                openReply={reply && !history && onOpenReply ? () => onOpenReply(reply.id) : undefined}
            />
        </div>
    )
}
