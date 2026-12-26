# HapiX

HapiX 是一个可自托管的多设备 AI 编程中台。你可以在手机上把 Microsoft To Do 里的任务交给工作站上的 Codex，打开会话秘书看它跑到了哪一步，最后回到待办页验收成果。

[本机快速开始](#在本机跑起来) · [接入其他设备](#接入其他设备) · [插件管理](#插件管理) · [待办工作台](#microsoft-to-do-工作台) · [会话秘书](#会话秘书) · [设备与模型](#设备与模型)

<p align="center">
  <a href="assets/readme/plugins.png"><img src="assets/readme/plugins.png" width="32%" alt="插件管理，按设备和 Agent 配置 MCP 服务与 Skills"></a>
  <a href="assets/readme/tasks.png"><img src="assets/readme/tasks.png" width="32%" alt="Microsoft To Do 任务详情，查看关键结果、执行进度和协作角色"></a>
  <a href="assets/readme/secretary.png"><img src="assets/readme/secretary.png" width="32%" alt="会话秘书，查看任务清单、执行时间线和即时答复"></a>
</p>

*从左到右依次是插件管理、待办工作台和会话秘书。截图使用示例数据，点击可放大。*

HapiX 基于 [tiann/hapi](https://github.com/tiann/hapi) 独立维护，保留 `hapi` 命令和 `~/.hapi` 数据目录。网页版移除了上游原生 App 推广和赞助提示，仍可通过 [PWA](docs/guide/pwa.md) 添加到手机主屏幕。

## 插件管理

在 **设置 → 插件** 选择在线设备，再选择 **Codex** 或 **Claude Code**。你可以让工作站上的 Codex 使用本地浏览器工具，给另一台设备上的 Claude Code 配置项目文档服务。

| 能力 | 怎么用 |
| --- | --- |
| MCP 服务 | 填写 Streamable HTTP 地址，或选择本地命令（stdio），逐行填写启动参数。已添加的服务可单独启用、停用或移除。 |
| Skills | 查看设备上的可用 Skill，上传 `SKILL.md` 或根目录含该文件的整个文件夹。安装时保留配套脚本和资源，不覆盖同名目录。 |

设备插件管理默认关闭。仅在可信 Runner 上设置 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1` 并重启该 Runner。本地命令以设备账号运行，Skill 安装到该账号的原生目录。保存配置后，**新建会话**，请 Agent 列出工具并试一次只读查询，确认服务可用。

[插件配置与排查](docs/guide/plugins.md) · [插件开发与接入示例](PLUGIN_DEVELOPMENT.md)

## Microsoft To Do 工作台

Hub [接入 Microsoft To Do](PLUGIN_DEVELOPMENT.md#在-hub-接入-microsoft-to-do) 后，点击会话列表顶部的 **待办**。以「修复重复导入」为例，一条任务可以这样交给 Agent 处理。

1. **整理任务。** 给清单分组，把任务关联到 OKR 的关键结果，例如「重复记录数降至零」。
2. **确认计划。** 点击「指派」，填写范围、步骤和验收标准。配置规划设备后，也可以预览将要发送的内容，让 Codex 起草计划。
3. **分派工作。** 选定设备和工作目录，开始执行时会新建 Codex 会话。可把「开发」设为主责角色，把「测试」设为协作角色，分别查看进展。
4. **验收成果。** 筛选「执行中」或「待确认」，在待办详情中把合适的回复设为成果，也能打开关联会话查看过程。可补充要求让 Agent 继续处理，或点击「确认完成」将完成状态写回 Microsoft To Do。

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

从仓库根目录运行 `bun run dev` 启动 Hub 与 Web 开发服务。检查代码可用 `bun run typecheck` 和 `bun run test`。另见 [集成记录](LOCAL-CHANGES.md)、[插件开发](PLUGIN_DEVELOPMENT.md)、[构建与发布](docs/guide/internal-releases.md)。

本项目采用 [AGPL-3.0-only](LICENSE) 许可证。感谢 HAPI 上游及其贡献者。CLI 中源自 Happy 的代码及其许可证见 [NOTICE](cli/NOTICE)。
