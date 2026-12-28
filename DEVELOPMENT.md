# HapiX 二次开发指南

想把自己的工具接给 Codex 或 Claude Code，可以直接配置 MCP 或安装 Skill。要改待办、会话、设备管理等内置功能，先从下面选一项试做。

| 我想先做什么 | 从哪里开始 | 需要什么 |
| --- | --- | --- |
| 改一句话的处理逻辑 | [给会话秘书增加一种问法](#给会话秘书增加一种问法) | 源码和依赖 |
| 看待办、OKR、派发如何交互 | [用示例数据跑浏览器测试](#用示例数据跑浏览器测试) | Playwright 的 Chromium |
| 调试一个完整的请求 | [本地联调](#本地联调) · [跟踪一次分析频率修改](#跟踪一次分析频率修改) | Hub 和 Web，按需接入 Runner 或连接器 |
| 接入自己的工具或客户端 | [MCP、Skills 与待办桥接](PLUGIN_DEVELOPMENT.md) · [客户端协议](docs/api/client-contract/index.md) | 按接入方式选择 |

## 准备源码

准备 Git、[Bun](https://bun.sh/) 1.4.4、Node.js（下文用 22 验证）和 Python 3.9+。Bun 管理工作区和锁文件，部分工具和测试会调用 Node.js，Git 隐私检查使用 Python。以下命令在 Linux 或 macOS 的 Bash、Zsh 中运行。

- **自己定制**　按 [README 的源码步骤](README.md#第一次跑源码) 安装依赖，执行 `git switch -c feat/secretary-question` 创建工作分支。
- **准备贡献**　先按 [Fork 步骤](CONTRIBUTING.md#start-from-your-fork) 操作。即使你的 Fork 只有 `main`，也可以基于原仓库的 `dev` 开分支。

下面的命令都在仓库根目录运行。测试命令中的文件路径从相应工作区算起，例如 `test:web` 后面的 `src/` 指的是 `web/src/`。

## 给会话秘书增加一种问法

会话秘书在浏览器里读取当前会话的公开消息、工具进度和待确认事项。可以只改 Web 来试一个新问法。这里的目标是让「现在啥阶段了」得到进度答复，去掉答复末尾的「这个问题我还判断不了」。

1. 打开 [侧栏测试](web/src/components/SessionSecretaryPanel.test.tsx)，搜索 `acknowledges every question`。在这个测试的 `for (const text of …)` 数组中，把 `'现在啥阶段了',` 插到最后一个问句 `'我需要知道他进行到哪一步'` 前面。保留最后一项，后面的断言会用到它。
2. 运行下面的测试。新问法会让一条断言失败。查看输出，秘书已经显示了正在执行的工具，但仍然附带「我可以查进度」的兜底提示。

   ```sh
   bun run test:web -- src/components/SessionSecretaryPanel.test.tsx
   ```

3. 打开 [侧栏组件](web/src/components/SessionSecretaryPanel.tsx)，找到 `identifyQuestion` 中返回 `'progress'` 的那一行。只把正则开头的 `/进度|进展|` 改成 `/啥阶段|进度|进展|`，保留其余匹配项。
4. 再运行同一条命令。测试应通过，答复中保留 `正在执行「Test」`，多余的提示消失。用 `git diff` 确认只改了组件和测试文件。

想改变秘书判断「当前在做什么」的依据，继续看 [buildSessionSecretary](web/src/chat/sessionSecretary.ts) 和[对应测试](web/src/chat/sessionSecretary.test.ts)。待办页的小秘书有独立的运行逻辑，它会把规划请求交给指定设备上的模型。

## 用示例数据跑浏览器测试

[待办浏览器测试](e2e/todo-desk.spec.ts) 自带七条导入故障示例任务，拦截网络请求并模拟 Hub 回复。可以查看 OKR 页内起草、批量验收部分失败后的重试，以及多条任务分别派发的全过程。无需 Microsoft 登录、模型密钥或正在运行的 Hub。

```sh
bun x --no-install playwright install chromium --only-shell
bun run test:e2e -- todo-desk.spec.ts
```

首次运行需要下载与项目 Playwright 版本匹配的浏览器。测试会启动 Vite，默认使用 5179 端口。若端口被占用，在第二条命令前加 `PLAYWRIGHT_WEB_PORT=5189`。需要逐步查看页面时，安装完整 Chromium（去掉 `--only-shell`），在有桌面环境的机器上运行 `bun run test:e2e:ui`，选择 `todo-desk.spec.ts`。

## 本地联调

先开两个终端，都进入仓库根目录。下面使用独立的数据目录和仅本机可访问的端口。请用干净的终端，检查环境和 `.env`，避免沿用正式环境的 `DB_PATH`、`CLI_API_TOKEN`、`HAPI_PUBLIC_URL`、连接器和模型配置。`DB_PATH` 会覆盖默认数据库位置。

**终端一 · 启动 Hub**

```sh
HAPI_HOME="$HOME/.hapix-dev" \
HAPI_LISTEN_HOST=127.0.0.1 HAPI_LISTEN_PORT=3106 \
CORS_ORIGINS=http://127.0.0.1:5174 \
bun run dev:hub
```

打开 [Hub 健康检查](http://127.0.0.1:3106/health) 确认服务可访问。首次启动会生成登录令牌，保存在 `~/.hapix-dev/settings.json`，本地数据库为 `~/.hapix-dev/hapi.db`。令牌只用于本地登录，请从截图和日志中移除。

**终端二 · 启动 Web**

```sh
VITE_HUB_PROXY=http://127.0.0.1:3106 \
bun run --cwd web dev -- --host 127.0.0.1 --port 5174 --strictPort
```

用浏览器隐私窗口打开 [开发版网页](http://127.0.0.1:5174)，用终端一的令牌登录。看到空会话列表是正常的。修改 Web 组件后观察页面热更新，修改 Hub 源码后等待服务自动重启。

**终端三 · 需要设备时再启动 Runner**

```sh
mkdir -p "$HOME/hapix-sandbox"
HAPI_HOME="$HOME/.hapix-dev" HAPI_API_URL=http://127.0.0.1:3106 \
bun run --cwd cli dev runner start-sync --workspace-root "$HOME/hapix-sandbox"
```

在「设置 → 设备」确认新设备在线。Runner 在前台运行，和开发版 Hub 共用登录配置。启动真实编程会话前，再安装并登录一个[受支持的 Agent](docs/guide/agents.md)。工作目录限制了可选的项目路径，Agent 仍以当前系统账号运行。需要隔离个人工具配置时，使用单独的开发账号。

结束调试时，依次在 Runner、Web 和 Hub 终端按 `Ctrl+C`。开发数据会保留在 `~/.hapix-dev`，可供下次继续使用。

| 遇到的问题 | 先查哪里 |
| --- | --- |
| 打开网页看到了原来中台的数据 | 确认地址是 5174，查看浏览器是否保存了另一个 Hub 地址，核对 `VITE_HUB_PROXY` 和 `DB_PATH`。 |
| 改端口后登录或终端连接失败 | 改 Hub 端口时同时修改 `VITE_HUB_PROXY` 和 `HAPI_API_URL`。改 Web 端口时同步修改 `CORS_ORIGINS`。 |
| 登录正常，设备列表为空 | `bun run dev` 只启动 Hub 和 Web。检查终端三是否仍在运行，以及两端的 `HAPI_HOME`、令牌和命名空间。 |
| 待办为空，或找不到插件管理能力 | [接入真实待办](PLUGIN_DEVELOPMENT.md#在-hub-接入-microsoft-to-do) 需要 Hub 连接器。[设备插件管理](PLUGIN_DEVELOPMENT.md#在设备接入-mcp-与-skills) 需要 Runner 单独开启。 |

## 按功能找代码

```text
Web / iOS / Android  ←── REST + SSE ──→  Hub  ←── Socket.IO /cli ──→  Runner
                                         │                            │
                                       SQLite                   Codex / Claude Code …
```

[Web](web/README.md) 用 React 渲染交互。[Hub](hub/README.md) 用 Bun 和 Hono 提供 API，负责身份校验、数据存储和调度。[Runner](cli/README.md) 是 CLI 的一部分，负责访问设备上的项目和启动 Agent。Web 终端单独使用 Socket.IO 的 `/terminal` 通道。

| 想改的行为 | 代码入口 | 可参照的测试 |
| --- | --- | --- |
| 会话进度、回复和卡点 | [侧栏](web/src/components/SessionSecretaryPanel.tsx) → [从会话记录提取状态](web/src/chat/sessionSecretary.ts) | [状态提取](web/src/chat/sessionSecretary.test.ts) |
| 目标、关键结果和计划 | [目标页](web/src/routes/todo-goals.tsx) → [OKR 草稿与采纳](hub/src/web/routes/todoGoals.ts) → [规划设备](hub/src/web/todoAssistant.ts) | [指标与验收](web/src/routes/todo-desk.test.tsx) |
| 多任务派发与重试 | [派发预览](web/src/routes/todo-dispatch.tsx) → [批次路由](hub/src/web/routes/todoBatches.ts) | [批次处理](hub/src/web/routes/todoBatches.test.ts) |
| MCP 服务和 Skills | [插件设置](web/src/routes/settings/plugins.tsx) → [Hub 转发](hub/src/web/routes/plugins.ts) → [Runner 安装](cli/src/plugins/manager.ts) | [设备插件](cli/src/plugins/manager.test.ts) |
| Codex 模型源 | [模型源页面](web/src/routes/settings/codex-sources.tsx) → [Hub 配置与同步](hub/src/web/routes/codexSources.ts) | [模型源设置](web/src/routes/settings/codex-sources.test.tsx) |
| 接入设备和选择工作目录 | [设备页面](web/src/routes/settings/machines.tsx) · [接入码](hub/src/web/routes/runnerEnrollment.ts) · [Runner 目录校验](cli/src/runner/validateWorkspaceDirectory.ts) | [设备接入](hub/src/web/routes/runnerEnrollment.test.ts) · [目录限制](cli/src/runner/validateWorkspaceDirectory.test.ts) |

新页面从 [Web 路由](web/src/router.tsx) 找挂载位置，新增 API 先看 [Hub 路由注册](hub/src/web/server.ts)。跨端字段变动要同时核对 `@hapi/protocol` 的[运行时校验](shared/src/schemas.ts)、[消息类型](shared/src/types.ts)和 [Socket.IO 事件](shared/src/socket.ts)，以及实际读写该字段的客户端。自建客户端可从[客户端协议](docs/api/client-contract/index.md)了解鉴权、事件流和分页。

### 跟踪一次分析频率修改

以「自动分析保持暂停，频率改为每天一次」为例。即使没有真实连接器，也可以按下面的顺序看测试和实现。

1. [建议面板](web/src/routes/todo-suggestions.tsx) 收到选择事件，调用 [setAnalysisInterval](web/src/api/todoDesk.ts)。在浏览器网络面板中，对应请求是 `PATCH /api/todo/analysis`，请求体为 `{"intervalHours":24}`。切换开关和立即分析有各自的操作。
2. [Hub 路由](hub/src/web/routes/todoOverview.ts) 校验 1、6、12、24 小时这四种间隔，调用 [TodoAnalysis.setIntervalHours](hub/src/web/todoAnalysis.ts)。仅传频率时，暂停状态应保留。
3. [存储层](hub/src/store/todoAnalysis.ts) 保存设置。重新打开页面检查频率，确认这次操作没有额外触发模型请求。

```sh
bun run test:web -- src/routes/todo-suggestions.test.tsx
bun run test:hub ./src/web/todoAnalysis.test.ts ./src/web/routes/todoAnalysis.test.ts
```

## 提交前检查

改动集中在单个工作区时，先跑对应的测试文件，再跑该包的类型检查，例如 `bun run typecheck:web`。改了跨包行为或共享协议时，运行 `bun run typecheck` 和 `bun run test`。如果改到了 [聊天样本生成流程](.github/workflows/fixtures.yml) 覆盖的文件，运行 `bun run gen:fixtures` 并带上生成的变化。

改文档时运行 `bun run --cwd docs docs:build`。VitePress 只构建 `docs/` 下的页面，仓库根目录的 Markdown 还要单独检查相对链接、截图和章节锚点。

首次提交前，用 `git config user.email` 确认仓库使用 GitHub 提供的 noreply 邮箱，避免触发[隐私检查](CONTRIBUTING.md#protect-local-data-before-publishing)。然后查看 `git diff` 和 `git diff --cached`，确认不含真实会话、数据库、令牌或个人路径。按[贡献流程](CONTRIBUTING.md#send-your-change)将分支推到自己的 Fork，向 `reasonss1/HapiX:dev` 提交 PR，说明怎么复现、改了什么、如何验证。若用 AI 生成代码，请注明所用模型。

需要分发定制版时，再看[本机打包](README.md#在本机跑起来)和[构建与发布](docs/guide/internal-releases.md)。维护自己的长期分支时，可查阅[上游版本与合并记录](LOCAL-CHANGES.md)。
