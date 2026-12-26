# HapiX

HapiX 是一个可自托管的个人多 Agent 中台。在电脑或手机浏览器里，你可以查看多台设备上的编程会话，给正在工作的 Agent 补充要求，处理授权请求，跟踪长任务。

项目基于 [tiann/hapi](https://github.com/tiann/hapi) 独立维护。命令仍叫 `hapi`，默认数据目录仍是 `~/.hapi`。要使用本仓库的定制功能，请从 HapiX 源码构建。

## 会话秘书

打开任意 Web 会话，点击右上角的 **会话秘书** 展开或收起右侧栏。可以直接点快捷问题，也可以输入「为什么还没回我？」

| 想知道什么 | 在侧栏里看什么 |
| --- | --- |
| 做到哪了？ | 当前工具、计划项完成数、长任务进度，以及展示最近 6 条活动的执行时间线 |
| 为什么没回复？ | 分开显示最近活动与上次文字回复的时间，提示已知的模型错误、外部等待或长时间无新动态 |
| 需要我处理吗？ | 查看待回答的问题或待审批的操作，跳到会话里处理 |
| 刚才的补充要求收到了吗？ | 查看最近一条消息是否还在排队、已交给助手，或暂时无法确认送达 |

秘书在浏览器里根据已同步的记录回答这四类问题，不调用额外模型，也不会把问题发给主会话。实时连接中断时会标明快照状态。没有新输出只能说明暂时看不到进展，无法据此判定任务已经卡死。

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

## 接入 Windows 设备

先让 Windows 电脑能够通过可信的 HTTPS 地址访问你的 Hub。默认的本机地址只在 Hub 所在电脑上可用。

1. 在网页打开 **设置 → 设备 → 一键安装 Runner**，选择 **Windows**，检查中台连接并复制安装命令。
2. 在允许访问的项目目录打开 Windows PowerShell，核对中台地址和目录后执行。一次性接入码有效期为 10 分钟，请勿转发命令。
3. 保持 Runner 窗口打开，回到设备页确认在线。按需[导入本机历史](docs/guide/import-local-sessions.md)或新建会话。

详见 [Windows 配对与诊断](docs/guide/installation.md#connect-windows-to-an-existing-hub) 和 [Hub 部署](docs/guide/deployment.md)。自建 Hub 要分发匹配的 Windows 定制版，需另行[构建并配置 Windows Runner](docs/guide/internal-releases.md)。

## 常用工具

- **设备与模型**　查看设备状态、管理工作目录、检查 Codex 更新。Hub 所有者可配置 [Codex 模型源](docs/guide/installation.md#select-codex-models)，同步前请确认接收密钥的设备。
- **插件与待办**　在受信任的 Runner 上为 Codex、Claude Code 配置 [MCP 和 Skills](docs/guide/plugins.md)。接入 Microsoft To Do 后，可在待办页确认计划、指派会话并验收成果。
- **会话与进程**　通过 [CLI](cli/README.md) 查看或联系其他会话。对于会在本轮结束后继续运行的任务，使用 [`hapi job run`](docs/guide/session-jobs.md) 上报进度。
- **移动访问**　通过 [PWA](docs/guide/pwa.md) 将网页添加到主屏幕。原生客户端的构建说明见 [iOS](ios/README.md) 和 [Android](android/README.md)。

## 开发与来源

`main` 保存稳定版本，`dev` 用于日常开发和集成，`upstream` 保留上次集成的未修改上游代码，当前基线为 [tiann/hapi v0.37.3](https://github.com/tiann/hapi/tree/v0.37.3)。HapiX 独立管理版本号。

从仓库根目录运行 `bun run dev` 启动 Hub 与 Web 开发服务。检查代码可用 `bun run typecheck` 和 `bun run test`。另见 [集成记录](LOCAL-CHANGES.md)、[插件开发](PLUGIN_DEVELOPMENT.md)、[构建与发布](docs/guide/internal-releases.md)。

本项目采用 [AGPL-3.0-only](LICENSE) 许可证。感谢 HAPI 上游及其贡献者。CLI 中源自 Happy 的代码及其许可证见 [NOTICE](cli/NOTICE)。
