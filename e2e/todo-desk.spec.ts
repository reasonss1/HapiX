import { expect, test } from '@playwright/test'

const rows = [
    ['确认旧记录的保留范围', 'waiting', '原始文件是否需要保留？'],
    ['修复空文件导入报错', 'ready', '已增加空文件提示，12 项测试通过。'],
    ['优化大文件导入速度', 'running', '正在验证 10 万行样本'],
    ['复现断网重试时的重复写入', null, '用断网样本重现问题。'],
    ['给导入重试加去重校验', null, '同一批次重试三次，重复写入为零。'],
    ['补齐导入重试的回归测试', null, '同时验证正常导入路径。'],
    ['准备断网重试的样本', 'completed', '已验收'],
]
const tasks = rows.map(([title, phase, body], i) => ({
    id: 'task' + i, title, body, status: phase === 'completed' ? 'completed' : 'notStarted',
    dueDateTime: null, checklist: [], importance: 'normal',
}))
const assigned = rows.flatMap(([, phase, body], i) => phase && phase !== 'completed' ? [{
    id: 'assign' + i, listId: 'product', taskId: tasks[i].id, phase, sessionId: 'session' + i,
    pendingReason: phase === 'waiting' ? body : null, result: phase === 'ready' ? body : null,
    progress: phase === 'running' ? { current: body, completed: 2, total: 4 } : null, updatedAt: Date.now(),
}] : [])
const deviceName = '工作站'
const links = tasks.slice(3).map((task) => ({ listId: 'product', taskId: task.id, keyResultId: 'kr', title: task.title, status: task.status }))
const goal = { objective: '让数据导入更可靠', keyResult: '断网重试后，重复写入降至 0 条', period: 'Q3' }
const plan = { scope: '优化数据导入', steps: '准备测试样本，再验证重试。', acceptance: '重复写入为零。' }

test('task triage, inline OKR, partial acceptance and independent dispatch', async ({ page, baseURL }, info) => {
    page.setDefaultTimeout(10000)
    page.setDefaultNavigationTimeout(30000)
    const origin = 'http://127.0.0.1:48217'
    const errors: string[] = []
    const sent: { conflictPolicy: string; items: { planId: string }[] }[] = []
    const approvals: string[][] = []
    const drafted = new Set<string>()
    const attempts: string[] = []
    let batch: unknown
    let intervalHours = 24
    let generated = false
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript((url) => {
        localStorage.setItem('hapi_hub_url', url)
        localStorage.setItem('hapi_access_token::' + url, 'mock')
        localStorage.setItem('hapi-lang', 'zh-CN')
    }, origin)
    await page.route('**/*', async route => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin === baseURL && !url.pathname.startsWith('/api/')) return route.continue()
        if (url.origin !== origin) return route.abort()
        const path = url.pathname.replace('/api/', '')
        const body = req.postData() ? req.postDataJSON() : {}
        const respond = (json: unknown) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } })
        if (path === 'auth') return respond({ token: 'test.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString('base64url') + '.mock', user: { id: 'demo' } })
        if (path === 'events') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"type":"connection-changed","data":{"subscriptionId":"mock","resume":"ok"}}\n\n' })
        if (path === 'machines') return respond({ machines: [{ id: 'station', active: true, metadata: { capabilities: ['agent-availability', 'cursor-chat-store-status'], displayName: deviceName, host: deviceName } }] })
        if (path === 'todo/status') return respond({ available: true })
        if (path === 'todo/overview/groups') return respond({ groups: [] })
        if (path.startsWith('todo/overview')) return respond({ snapshot: { syncedAt: Date.now(), lists: [{ id: 'product', displayName: '产品迭代' }], tasks: { product: tasks } } })
        if (path === 'todo/assignments') return respond({ assignments: assigned })
        if (path === 'todo/assistant/legacy') return respond({ count: 0 })
        if (path === 'todo/analysis') {
            if (req.method() === 'PATCH') {
                if ('enabled' in body || ![1, 6, 12, 24].includes(body.intervalHours)) errors.push('Unexpected schedule change')
                intervalHours = body.intervalHours
            }
            const lastRunAt = Date.UTC(2026, 7, 4, 2, 30)
            return respond({
                deviceName, machineId: 'station', enabled: true, running: false, remaining: 0,
                intervalHours, lastRunAt, nextRunAt: lastRunAt + intervalHours * 3600_000,
            })
        }
        if (path === 'todo/suggestions') return respond({ suggestions: [{
            id: 'one', kind: 'dependency', title: '先复现再修复', status: 'open', tasks: links.slice(0, 2),
            reason: '两条待办都涉及断网重试，建议先准备复现样本。', difference: '',
        }, {
            id: 'two', kind: 'group', title: '归入「让数据导入更可靠」', status: 'open', tasks: links.slice(0, 3),
            reason: '复现、修复和回归测试都可以用重复写入条数来验收。', difference: '',
        }] })
        if (path === 'todo/workspace/okr') return respond({
            objectives: [{ id: 'goal', title: goal.objective, period: goal.period }],
            keyResults: [{ id: 'kr', objectiveId: 'goal', title: goal.keyResult, metric: { baseline: 8, current: 2, target: 0, unit: ' 条' } }],
            links,
        })
        if (path === 'todo/assistant/okr') {
            generated ||= body.action === 'generate'
            return respond({ revision: generated ? 2 : 0, deviceName, messages: [],
                draft: generated ? goal : { objective: '', keyResult: '', period: '' } })
        }
        if (path === 'todo/bulk-complete') {
            approvals.push(body.items.map((i: {taskId: string}) => i.taskId))
            return respond({ items: body.items.map((i: object) => ({ ...i, ok: true })) })
        }
        if (path === 'todo/batches/preview') return respond({ items: body.items.map((i: object) => ({ ...i, path: '/project', fingerprint: 'a'.repeat(64), conflict: true })) })
        if (path === 'todo/batches') {
            if (req.method() === 'POST') {
                sent.push(body)
                batch = { id: body.requestId, createdAt: Date.now(), items: body.items.map((item: object) => ({ ...item, status: 'queued' })) }
                return respond({ batch })
            }
            return respond({ batches: batch ? [batch] : [] })
        }
        if (path.startsWith('todo/lists/')) {
            const id = path.split('/')[4]
            if (path.endsWith('/planning/confirm')) return respond({ id: 'plan-' + id, revision: 3, plan })
            if (path.endsWith('/planning/chat')) {
                attempts.push(id)
                if (body.priority !== 'batch') errors.push('Wrong batch priority')
                if (id === 'task4' && !drafted.has(id) && attempts.filter((task) => task === id).length === 1) {
                    return respond({ revision: 1, plan: { scope: '', steps: '', acceptance: '' }, deviceName,
                        confirmed: null, messages: [], pending: false, failed: true })
                }
                drafted.add(id)
            }
            if (path.includes('/planning')) return respond({ revision: 1, plan: drafted.has(id) ? plan : { scope: '', steps: '', acceptance: '' },
                deviceName, confirmed: null, messages: [], pending: false, failed: false })
            return respond({ task: { ...tasks.find((t) => t.id === id), assignment: assigned.find((a) => a.taskId === id) ?? null }, confirmedPlan: plan })
        }
        return respond({ sessions: [], sessionIds: [], settings: {}, providers: [], models: [], entries: [], success: true, githubPrAwareness: { enabled: false } })
    })
    const exact = (name: string) => page.getByText(name, { exact: true }).first()
    async function capture(name: string) {
        if (!process.env.HAPI_TODO_SHOTS) return
        await page.waitForTimeout(180)
        await page.screenshot({ path: process.env.HAPI_TODO_SHOTS + '/' + info.project.name + '-' + name + '.png' })
    }
    await page.goto('/todos')
    await page.addStyleTag({ content: '.tsqd-open-btn-container {display:none!important}' })
    await expect(exact('答复')).toBeVisible({ timeout: 15000 })
    await expect(exact('正在同步任务…')).toHaveCount(0)
    await capture('tasks')
    await exact('批量验收').click()
    await page.getByRole('dialog').getByRole('checkbox').first().check()
    await exact('通过选中 1 项').click()
    await exact('通过并同步').click()
    await expect.poll(() => approvals).toEqual([['task1']])
    await expect(page.getByRole('dialog')).toContainText('已通过 1 项')
    await page.keyboard.press('Escape')
    await page.getByRole('banner').getByRole('button', { name: /^小秘书/ }).click()
    await expect(page.getByRole('switch')).toBeChecked()
    await expect(exact('先复现再修复')).toBeVisible()
    const interval = page.getByRole('combobox', { name: '运行设置' })
    await expect(interval).toHaveValue('24')
    await capture('suggestions')
    await interval.selectOption('6')
    await expect.poll(() => intervalHours).toBe(6)
    await expect(interval).toBeEnabled()
    await interval.selectOption('24')
    await expect.poll(() => intervalHours).toBe(24)
    await expect(page.getByRole('switch')).toBeChecked()
    await exact('目标 OKR').click()
    await expect(exact('75%')).toBeVisible()
    await capture('goals')
    await exact('复现断网重试时的重复写入').click()
    await expect(page.getByRole('heading', { name: '复现断网重试时的重复写入' })).toBeVisible()
    await page.getByRole('button', { name: '返回待办列表' }).click()
    await expect(exact('75%')).toBeVisible()
    await exact('帮我拟 OKR').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('checkbox').first().check()
    await exact('下一步').click()
    await dialog.getByRole('button', { name: '帮我拟 OKR', exact: true }).click()
    await expect(dialog.locator('input').first()).toHaveValue(goal.objective)
    await page.keyboard.press('Escape')
    await exact('生成计划').click()
    await exact('让小秘书逐条生成计划').click()
    await exact('仅重试失败的 1 项计划').click()
    await expect.poll(() => drafted.size).toBe(3)
    expect(attempts).toEqual(['task3', 'task4', 'task5', 'task4'])
    await exact('预览派发').click()
    const dispatch = dialog.getByRole('button', { name: '确认计划并派发' })
    await expect(dispatch).toBeDisabled()
    expect(sent).toHaveLength(0)
    await capture('conflict')
    await dialog.getByRole('radio').last().check()
    await dispatch.click()
    await expect.poll(() => sent.length).toBe(1)
    await expect(exact('最近派发 3 项，0 项已完成，0 项需要我')).toBeVisible()
    expect(sent[0].conflictPolicy).toBe('parallel')
    expect(new Set(sent[0].items.map((i) => i.planId)).size).toBe(3)
    expect(errors).toEqual([])
})
