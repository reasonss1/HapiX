# HapiX 插件与待办开发

接入现成的 MCP 服务或 Skill 可直接按下面的步骤配置。想改 HapiX 的插件能力，先按[二次开发指南](DEVELOPMENT.md#准备源码)安装依赖，再用[模拟连接器做本地测试](#开发与检查)。完整配置说明见 [MCP 与 Skills 指南](docs/guide/plugins.md)。

## 接入方式

| 能力 | 运行位置 | 接入方式 |
| --- | --- | --- |
| 中台共享 MCP | Hub | 「设置 → 插件 → 添加共享 MCP」连接 HTTPS 服务，支持 Bearer 和自定义 X- 请求头。见[小麻雀接入和工程归档](docs/design/shared-mcp-knowledge.md)。 |
| 设备 MCP 与 Skills | 选定的 Runner | 受信任的 Runner 设置 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1`，在「设置 → 插件」选择设备和 Agent，保存后新建会话 |
| Microsoft To Do | Hub | 在 Hub 设置 `HAPI_TODO_MCP_COMMAND` 为已完成授权的连接器程序绝对路径，`HAPI_TODO_NAMESPACE` 为允许访问的命名空间 |

## 中台共享与小麻雀归档

共享服务由默认命名空间的管理员配置。设备仅启用经授权的工具，独立于设备插件管理开关。新会话启动时查询 `/cli/shared-mcp`，通过内置 `hapi shared-mcp <name>` 代理转发发现和调用请求。密钥加密保存在数据库，主密钥为 Hub 数据目录下的 `shared-mcp.key`。备份时另行安全保管主密钥。

设置使用 `/api/shared-mcp`，单会话的整理与查询使用 `/api/sessions/:id/knowledge`。归档请求可选传入 `knowledge`，其中 `book` 为授权库 ID，`project` 为库内项目目录，`revision` 为连接版本。整理任务会固定目标库并复核授权。设备的读取范围与用户选择的归档位置分别保存。数据表由 Hub 启动时建立。整理在后台使用中台本机 Runner 的隔离 Codex RPC。前台仅在失败时提醒，成功后的文档链接可从原会话菜单查看。

在仓库根目录执行 `bun run test:hub ./src/sharedMcp` 运行模拟测试。将 `HAPI_TEST_XMQ_CHECKOUT` 设为已安装依赖的小麻雀源码目录可同时运行跨仓库测试。测试使用临时实例、临时授权、模拟模型回复和真实 CLI，无需正式 Key。

## 在设备接入 MCP 与 Skills

设备插件管理默认关闭。将 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1` 放在实际运行 Runner 的环境里。如果 Runner 由系统服务管理，请在该服务里配置并重启。仅在信任该命名空间用户的设备上开启，本地命令会以 Runner 账号执行。

| 在「设置 → 插件」选择 | 配置示例 |
| --- | --- |
| HTTP 地址 | 服务名称填 `project-docs`，服务地址填你自己的 Streamable HTTP 地址，例如 `https://mcp.example.com/mcp`。不接受带账号、密码、查询参数或片段的 URL。 |
| 本地命令（stdio） | 如果已在目标设备安装 Node.js 和服务脚本，程序填 `node`，启动参数第一行填脚本的绝对路径，例如 `/opt/project-tools/server.mjs`。其他参数各占一行。 |
| Skill | 上传含 `name` 和 `description` 的 `SKILL.md`，或选择根目录含它的文件夹。最多 100 个文件、合计 2 MiB。先检查脚本，安装器会保留已有同名目录并拒绝覆盖。 |

**验证接入。** 在同一设备上用刚才选定的 Agent 新建会话。请它列出新服务的工具，试用一个只读工具。列表中的「新会话启用」只表示配置已保存。服务启动失败时，检查程序和参数是否在该设备上可用，必要时停用该服务再重开会话。

停用 MCP 不会卸载 Skill。Skill 写入 Codex 或 Claude Code 的用户目录，同一设备账号下的其他会话也可能发现它。目录和卸载方法见 [安装 Skill](docs/guide/plugins.md#install-a-skill)。

## 在 Hub 接入 Microsoft To Do

先在 Hub 主机上准备一个已完成 Microsoft 授权、兼容下表工具的 stdio MCP 连接器。确保运行 Hub 的系统账号可以直接启动它。Hub 接受一个可执行文件的绝对路径，若服务需要启动参数，请使用自己的启动脚本。

以下是 Hub 进程的环境变量示例。请替换为实际路径和允许访问待办的命名空间，重启 Hub 后生效。

```sh
export HAPI_TODO_MCP_COMMAND=/opt/hapix/bin/todo-connector
export HAPI_TODO_NAMESPACE=default
```

| 连接器工具 | 用途 | 通过 `hapi-todo` 提供给 Agent |
| --- | --- | --- |
| `list-todo-task-lists` | 读取清单 | 是 |
| `list-todo-tasks` | 分页读取指定清单中的任务 | 是 |
| `get-todo-task` | 查看任务详情和步骤 | 是 |
| `update-todo-task` | 用户在待办页确认后写回完成状态，需要写权限 | 否 |

打开 **待办**（`/todos`），确认可查看清单和任务。用同一命名空间新建 Codex 或 Claude Code 会话，试问「用 hapi-todo 列出我的待办清单」。设备侧通过 `hapi todo-mcp` 代理调用 Hub，无需在设备上再次登录 Microsoft。单独添加的设备 MCP 服务按其自身授权运行。

### 配置待办小秘书

在 Hub 环境指定一台规划设备。请使用同一命名空间内唯一匹配的设备显示名称。多台设备同名时，先到设备页改名。

```sh
export HAPI_TODO_PLANNING_DEVICE_NAME='规划工作站'
```

更新并重启规划设备上的 Runner，确保它在线并提供 `todo-assistant` 能力。设备需要可用的 Codex、已配置的模型和支持临时线程及空环境的 Codex App Server。更改 Hub 环境后重启 Hub。若同一主机上有多个 Microsoft 账号，建议为连接器分别指定稳定且唯一的 `HAPI_TODO_ACCOUNT_KEY`。默认账号标识取自连接器命令路径，切换标识会切换到对应账号的本地工作区。

**拟定计划。** 在「待办」选择任务或进入「目标 OKR」，让小秘书根据选中的任务拟定目标和计划。Hub 将任务上下文、当前草稿、近期讨论及补充要求发送给指定 Runner 使用的模型。Runner 在临时目录启动只读、无工作环境的 Codex 线程，禁用设备 MCP 服务、插件和通知。Hub 保存草稿和讨论，主会话列表保持不变。设备离线、Runner 版本过旧或 Codex 无法建立隔离线程时，可以手动填写计划，恢复后再请求 AI。

**自动整理。** 先核对接收设备和模型，再到「待办 → 小秘书」打开「自动分析」。在「运行设置」选择每 1、6、12 小时或每天一次，默认每天一次。也可以在首次启用前给 Hub 设置 `HAPI_TODO_AUTO_ANALYSIS=1` 作为初始值，已保存的页面开关优先。规划设备的名称或设备 ID 变化时，先核对接收方，再重新开启。使用「立即分析」可单独发起一次整理。

开启后即使网页关闭，Hub 也会按选定的间隔运行。每天一次表示上次分析完成后 24 小时，页面显示本地时区的下次运行时间。打开待办或调整频率不会额外发起 AI 分析。首次分批分析所有清单中的未完成任务，后续分析新增、变化的任务及相关候选项。发送内容包括标题、正文、清单名称、截止日期、重要性和关联目标，过长正文会截断。该功能会消耗设备所用模型的额度。分析只产生建议，折叠相似项仅改变 HapiX 内的展示。需要暂停时关闭页面上的自动分析开关。

**执行与验收。** 确认派发后每条任务独立建立执行会话。同设备同目录的并行修改可能互相影响，派发前可选择排队或调整目录。验收时可单条通过、批量通过或要求补做，完成状态按任务写回 Microsoft To Do。

**整理旧话题。** 若检测到有明确任务关联且已空闲的旧规划会话，「小秘书」中会出现「整理旧规划会话」。选择「确认归档」后保留原有草稿和历史。仅同名的会话以及用户已继续用于其他工作的会话会跳过。

## 从哪里开始改

| 功能 | 代码入口 |
| --- | --- |
| 插件设置 | [Web 页面](web/src/routes/settings/plugins.tsx) · [Hub 路由](hub/src/web/routes/plugins.ts) · [协议](shared/src/plugins.ts) |
| 设备插件与 Hub 桥接 | [Runner 管理](cli/src/plugins/manager.ts) · [To Do 代理](cli/src/plugins/hubTodo.ts) |
| To Do 权限与工具 | [连接器](hub/src/web/todoMcp.ts) · [Agent 路由](hub/src/web/routes/todoAgent.ts) |
| 清单、角色与 OKR | [清单分组](web/src/routes/todo-overview.tsx) · [目标与指标](web/src/routes/todo-goals.tsx) · [起草与采纳](hub/src/web/routes/todoGoals.ts) · [角色](web/src/routes/todo-workspace.tsx) · [工作台路由](hub/src/web/routes/todoWorkspace.ts) |
| 小秘书与规划 | [AI 规划](hub/src/web/routes/todoPlanning.ts) · [设备调度](hub/src/web/todoAssistant.ts) · [Runner 临时线程](cli/src/codex/todoAssistant.ts) |
| 自动分析与建议 | [后台调度](hub/src/web/todoAnalysis.ts) · [建议中心](web/src/routes/todo-suggestions.tsx) |
| 任务派发与验收 | [待办页](web/src/routes/todo.tsx) · [派发预览](web/src/routes/todo-dispatch.tsx) · [批量操作](hub/src/web/routes/todoBatches.ts) · [任务指派](hub/src/store/todoAssignments.ts) |

## 开发与检查

**改设备插件**　从[管理协议](shared/src/plugins.ts)找操作名，在 [Hub 路由](hub/src/web/routes/plugins.ts)检查设备归属和能力，再到 [Runner](cli/src/plugins/manager.ts) 看落盘行为。下面的测试使用临时目录和模拟设备，直接从仓库根目录运行。

```sh
bun run test:cli -- src/plugins/manager.test.ts src/plugins/hubTodo.test.ts
bun run test:hub ./src/web/routes/plugins.test.ts
```

**改待办桥接**　以 Agent 请求工具列表为例，设备侧 [createHubTodoMcpServer](cli/src/plugins/hubTodo.ts) 通过 `/cli/todo-mcp/tools` 请求 [Hub 路由](hub/src/web/routes/todoAgent.ts)。Hub 校验命名空间，并按 [AGENT_TODO_TOOLS](hub/src/web/todoMcp.ts) 筛选可见工具。调整工具范围时要同时测试工具发现和实际调用，确保 Agent 只能使用约定的只读工具。

在装有 Node.js 的 Linux 或 macOS 上，可以用[桥接集成测试](hub/src/web/routes/todoAgent.integration.test.ts)运行一次真实的 `hapi todo-mcp` 调用。以下命令使用测试自带的模拟连接器，无需 Microsoft 登录或模型密钥。

```sh
unset HAPI_TEST_TODO_MCP_COMMAND
HAPI_RUN_TODO_BRIDGE_TESTS=1 bun run test:hub ./src/web/routes/todoAgent.integration.test.ts
```

通过时，测试设备能读到模拟清单，看不到连接器提供的额外工具 `send-mail`。如果结果显示跳过，检查 `HAPI_RUN_TODO_BRIDGE_TESTS` 是否传给了测试进程。更多检查和 PR 流程见[贡献指南](CONTRIBUTING.md#choose-your-checks)。

[原始设计草案](docs/design/plugins-todo.md) 记录了基于 [tiann/hapi](https://github.com/tiann/hapi) v0.36.0 的早期探索。历史提交与后续集成来源见 [LOCAL-CHANGES.md](LOCAL-CHANGES.md)。
