# HapiX

HapiX 是一个可自托管的多设备 AI 编程中台。你可以在手机上把 Microsoft To Do 里的任务交给工作站上的 Codex，打开会话秘书看它跑到了哪一步，最后回到待办页验收成果。

**想用 HapiX**　[本机安装](#在本机跑起来) · [接入设备](#接入其他设备) · [插件](#插件管理) · [待办与 OKR](#microsoft-to-do-工作台) · [会话秘书](#会话秘书) · [模型源](#设备与模型)

**想改 HapiX**　[第一次跑源码](#第一次跑源码) · [二次开发指南](DEVELOPMENT.md) · [开发插件](PLUGIN_DEVELOPMENT.md) · [Contributing in English](CONTRIBUTING.md)

<p align="center">
  <a href="assets/readme/plugins.png"><img src="assets/readme/plugins.png" width="32%" alt="插件管理，按设备和 Agent 配置 MCP 服务与 Skills"></a>
  <a href="assets/readme/tasks.png"><img src="assets/readme/tasks.png" width="32%" alt="我的任务，集中处理待答复和待验收的任务"></a>
  <a href="assets/readme/secretary.png"><img src="assets/readme/secretary.png" width="32%" alt="会话秘书，查看任务清单、执行时间线和即时答复"></a>
</p>

*从左到右依次是插件管理、待办工作台和会话秘书。截图使用示例数据，点击可放大。*

HapiX 基于 [tiann/hapi](https://github.com/tiann/hapi) 独立维护，保留 `hapi` 命令和 `~/.hapi` 数据目录。网页版移除了上游原生 App 推广和赞助提示，仍可通过 [PWA](docs/guide/pwa.md) 添加到手机主屏幕。

## 第一次跑源码

HapiX 使用 TypeScript 和 Bun 工作区。React 网页负责交互，Hub 用 Hono 提供 API、用 SQLite 存储数据，Runner 在设备上启动 Agent。你可以单独改其中一层。

第一次动手，先跑会话秘书的组件测试。它使用模拟会话，无需启动 Hub、登录 Microsoft 或配置模型。准备 Git、[Bun](https://bun.sh/) 1.4.4、Node.js 和 Python 3.9+。准备提 PR 的开发者可以直接从 [Fork 步骤](CONTRIBUTING.md#start-from-your-fork) 开始。

```sh
git clone --branch dev https://github.com/reasonss1/HapiX.git
cd HapiX
bun install --frozen-lockfile
bun run test:web -- src/components/SessionSecretaryPanel.test.tsx
```

看到 `SessionSecretaryPanel.test.tsx` 通过后，就可以改[会话秘书侧栏](web/src/components/SessionSecretaryPanel.tsx)，再运行最后一条命令看结果。开发时可以直接运行源码，无需先打包可执行文件。

| 你想做什么 | 下一步 |
| --- | --- |
| 跟着例子改第一个功能 | [给会话秘书增加一种进度问法](DEVELOPMENT.md#给会话秘书增加一种问法) |
| 没有 Microsoft 账号，想体验待办和 OKR 的交互 | [用示例任务跑浏览器测试](DEVELOPMENT.md#用示例数据跑浏览器测试) |
| 在浏览器里调试，保留已有中台 | [单独启动开发版 Hub、Web 和 Runner](DEVELOPMENT.md#本地联调) |
| 改 OKR、任务派发、模型源或设备管理 | [按功能找代码和测试](DEVELOPMENT.md#按功能找代码) |
| 把自己的工具接给 Agent | [先选设备插件或 Hub 连接器](PLUGIN_DEVELOPMENT.md#两种接入方式) |
| 开发自己的客户端 | [登录、REST、SSE 和消息格式](docs/api/client-contract/index.md) |

## 插件管理

在 **设置 → 插件** 选择在线设备，再选择 **Codex** 或 **Claude Code**。你可以让工作站上的 Codex 使用本地浏览器工具，给另一台设备上的 Claude Code 配置项目文档服务。

| 能力 | 怎么用 |
| --- | --- |
| MCP 服务 | 填写 Streamable HTTP 地址，或选择本地命令（stdio），逐行填写启动参数。已添加的服务可单独启用、停用或移除。 |
| Skills | 查看设备上的可用 Skill，上传 `SKILL.md` 或根目录含该文件的整个文件夹。安装时保留配套脚本和资源，不覆盖同名目录。 |

设备插件管理默认关闭。仅在可信 Runner 上设置 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1` 并重启该 Runner。本地命令以设备账号运行，Skill 安装到该账号的原生目录。保存配置后，**新建会话**，请 Agent 列出工具并试一次只读查询，确认服务可用。

[插件配置与排查](docs/guide/plugins.md) · [插件开发与接入示例](PLUGIN_DEVELOPMENT.md)

## Microsoft To Do 工作台

Hub [接入 Microsoft To Do](PLUGIN_DEVELOPMENT.md#在-hub-接入-microsoft-to-do) 后，点击会话列表顶部的 **待办**。三个标签页共用一份任务清单。

- **我的任务** 把等你答复、执行异常和待验收的任务集中到「需要我」。点开某一条就能查看结果、要求补做或确认完成。批量验收只会提交你勾选并确认的结果，失败项可单独重试。
- **目标 OKR** 支持跨清单挑选待办，让小秘书在当前窗口拟定目标和关键结果。可以补充要求、保留草稿，采纳后也能回看讨论。每个目标可填写周期，关键结果支持手动核验或录入起始值、当前值和目标值。任务完成数和指标进度分别显示。
- **小秘书** 会给出疑似重复、适合并行、先后顺序、归类和积压任务的建议。可比较差异、选一条作为主任务，其他条目暂时折叠。折叠可以撤销，Microsoft To Do 中的原任务都会保留。

<p align="center">
  <a href="assets/readme/goals.png"><img src="assets/readme/goals.png" width="32%" alt="目标 OKR，分别查看指标进度与关联任务"></a>
  <a href="assets/readme/suggestions.png"><img src="assets/readme/suggestions.png" width="32%" alt="小秘书，按需分析或定时整理待办"></a>
  <a href="assets/readme/dispatch.png"><img src="assets/readme/dispatch.png" width="32%" alt="并行派发，确认每条任务的设备、目录和验收标准"></a>
</p>

**从目标到执行。** 例如要把断网重试产生的重复记录从 8 条降到 0 条，先关联复现、修复、回归测试三条待办。当前还剩 2 条重复记录时，指标进度为 75%。可以从关键结果直接发起规划，也可以从「我的任务 → 并行派发」开始。每批最多选 50 条，每条各有一份计划，确认派发才会分别新建执行会话。每台设备在该批默认并发 3 条，目录冲突时可改目录、依次执行或明确选择并行。单条任务还可以在高级设置中指定协作角色。

**启用 AI。** [配置规划设备并更新 Runner](PLUGIN_DEVELOPMENT.md#配置待办小秘书) 后，起草 OKR 和计划的讨论留在待办里。可在「小秘书」点击「立即分析」，也可以开启「自动分析」。在「运行设置」可选择每 1、6、12 小时或每天一次。新安装默认关闭，开启时默认每天一次。开启后，Hub 在网页关闭时也会将所有清单中未完成任务的标题、正文和相关信息分批发送给规划设备及其模型。长正文会截断，后续优先分析变化的任务，可以随时暂停。

Hub 只需配置一次连接器。同一命名空间内的新 Codex 和 Claude Code 会话及其子 Agent 可通过 `hapi-todo` **只读**查询清单、任务和详情。Microsoft 登录凭据留在 Hub，设备无需重复登录或开启插件管理。待办页写回完成状态需要连接器具有写权限。

## 会话秘书

在 Web 会话右上角点击 **会话秘书** 展开右侧栏。点击快捷问题，或输入「Hi」直接看本轮进展。主助手发来新回复后，秘书会更新当前答案。点击「查看原文」可以回到对应的消息。

| 想知道什么 | 在侧栏里看什么 |
| --- | --- |
| 做到哪一步了？ | 当前工具、计划项完成数、长任务进度，以及最近 6 条活动的执行时间线 |
| 有结果了吗？ | 本轮最新公开回复的摘录。任务仍在运行时，会区分过程说明和最终回复 |
| 为什么没回复？ | 最近活动与上次文字回复的时间，已知模型错误、外部等待或长时间没有新动态的提示 |
| 需要我处理吗？ | 待回答的问题和待审批的操作，可跳到会话里处理 |
| 刚才的补充要求收到了吗？ | 最近一条消息是否还在排队、已交给助手，或暂时无法确认送达 |

秘书在浏览器里根据已同步的记录即时回答这五类问题，不调用额外模型，也不会把问题发给主会话。断线时会标明快照状态。没有新输出只能说明暂时看不到进展，无法据此判定任务已经卡死。

## 设备与模型

| 入口 | 可以做什么 |
| --- | --- |
| 设置 → 设备 | 查看在线、离线和仅保留会话记录的设备。设备详情显示资源使用情况、Runner 当前目录和已添加的工作目录。 |
| 设备详情 → 三网 Ping | 从所选设备向广东移动、联通、电信的测试地址发起探测，比较延迟、抖动和丢包。 |
| 设备详情 → Codex 更新 | 在支持的设备上检查和更新 Codex。新版本单独安装，新会话使用新版本，运行中的会话继续使用原版本。 |
| 设置 → Codex 模型源 | Hub 所有者可按 API 源刷新模型列表、手填模型 ID、勾选多个模型并指定默认值。[同步后在新会话选模型](docs/guide/installation.md#select-codex-models)。 |

**同步模型源前请核对设备范围。** 点击「同步到设备」会把配置和 API 密钥发给所有支持同步的受管设备，包括之后上线的设备。

**清理退役设备时请核对会话记录。** 「删除设备及 Hub 历史」会永久清除这台设备关联的 Hub 会话和消息。设备上的原生历史文件会保留，共享连接令牌也仍然有效。

## 在本机跑起来

Hub 保存会话并提供网页，Runner 在项目所在的设备上启动 Agent。可以先在同一台电脑上体验。下面以 **Linux x64** 为例，准备 Git、[Bun](https://bun.sh/) 1.4.4 和至少一个已配置凭据的 [Agent CLI](docs/guide/agents.md)，例如 Codex 或 Claude Code。

如果机器上已运行 HAPI，请先为新实例设置独立的 `HAPI_HOME` 和空闲端口，并在 Runner 终端设置相同的 `HAPI_HOME` 和匹配的 `HAPI_API_URL`。`hapi runner start` 会替换同一数据目录下的现有 Runner。详见[配置说明](docs/guide/configuration.md)。

```sh
git clone https://github.com/reasonss1/HapiX.git
cd HapiX
bun install --frozen-lockfile
bun run build:single-exe
./cli/dist-exe/bun-linux-x64-baseline/hapi hub
```

构建时会联网下载 tunwg 等依赖。首次启动时，Hub 会生成访问令牌。保持终端运行，用浏览器打开 [本机中台](http://127.0.0.1:3006) 并按提示登录。请妥善保管令牌和 `~/.hapi/settings.json`。

另开一个终端，进入刚才的 HapiX 源码目录。将下面的项目路径换成你希望 Agent 访问的实际目录。

```sh
export PATH="$PWD/cli/dist-exe/bun-linux-x64-baseline:$PATH"
hapi runner start --workspace-root "$HOME/projects/my-app"
hapi runner status
```

看到设备上线后，在网页中选择 **新建会话**，选设备、项目目录和 Agent。也可在项目目录直接运行 `hapi codex` 或 `hapi claude`。

## 接入其他设备

让目标电脑通过可信的 HTTPS 地址访问 Hub。在 **设置 → 设备 → 一键安装 Runner** 选择系统，复制安装命令。一次性接入码有效期为 10 分钟，请勿转发命令。

- **Linux**　进入允许访问的项目目录，用 Bash 执行安装命令。安装器会按需补齐 Node.js 和 Codex，并启动 Runner。
- **Windows**　在项目目录打开 Windows PowerShell，核对中台地址和工作目录后执行命令。保持 Runner 窗口打开。可以先接入设备，再完成 Codex 登录。

设备上线后可以[导入本机历史](docs/guide/import-local-sessions.md)或新建会话。自建 Hub 要分发匹配的 Windows 定制版，需另行[构建并配置 Windows Runner](docs/guide/internal-releases.md)。

[设备接入与诊断](docs/guide/installation.md#install-a-runner-from-the-hub) · [Hub 部署](docs/guide/deployment.md) · [跨会话协作](cli/README.md) · [用 `hapi job run` 跟踪后台进程](docs/guide/session-jobs.md)

## 开发与来源

`main` 保存稳定版本，`dev` 用于日常开发和集成，`upstream` 保留上次集成的未修改上游代码，当前基线为 [tiann/hapi v0.37.3](https://github.com/tiann/hapi/tree/v0.37.3)。HapiX 独立管理版本号。

欢迎用 [Issue](https://github.com/reasonss1/HapiX/issues) 提交复现步骤或讨论新功能。想贡献改动，请从 `dev` 开分支，向 `reasonss1/HapiX` 的 `dev` 提交 PR。详见[贡献流程](CONTRIBUTING.md)、[上游集成记录](LOCAL-CHANGES.md)和[构建与发布](docs/guide/internal-releases.md)。

本项目采用 [AGPL-3.0-only](LICENSE) 许可证。感谢 HAPI 上游及其贡献者。CLI 中源自 Happy 的代码及其许可证见 [NOTICE](cli/NOTICE)。
