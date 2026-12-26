# HapiX 插件与待办开发

在 [reasonss1/HapiX](https://github.com/reasonss1/HapiX) 的 `dev` 分支上开发。安装和启动见 [README](README.md)，用户配置见 [MCP 与 Skills 指南](docs/guide/plugins.md)。

## 两种接入方式

| 能力 | 运行位置 | 接入方式 |
| --- | --- | --- |
| 设备 MCP 与 Skills | 选定的 Runner | 受信任的 Runner 设置 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1`，在「设置 → 插件」选择设备和 Agent，保存后新建会话 |
| Microsoft To Do | Hub | 在 Hub 设置 `HAPI_TODO_MCP_COMMAND` 为已完成授权的连接器程序绝对路径，`HAPI_TODO_NAMESPACE` 为允许访问的命名空间 |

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

**可选的 AI 规划。** 在 Hub 环境设置 `HAPI_TODO_PLANNING_DEVICE_NAME`，值为同一命名空间内唯一匹配的设备显示名称。设备须在线，有可用的工作目录和 Codex。点击「指派」后，可预览将发送给这台设备的任务内容，选择「问 Codex」或「生成计划」。未配置时仍可手动填写并确认计划。

## 从哪里开始改

| 功能 | 代码入口 |
| --- | --- |
| 插件设置 | [Web 页面](web/src/routes/settings/plugins.tsx) · [Hub 路由](hub/src/web/routes/plugins.ts) · [协议](shared/src/plugins.ts) |
| 设备插件与 Hub 桥接 | [Runner 管理](cli/src/plugins/manager.ts) · [To Do 代理](cli/src/plugins/hubTodo.ts) |
| To Do 权限与工具 | [连接器](hub/src/web/todoMcp.ts) · [Agent 路由](hub/src/web/routes/todoAgent.ts) |
| 清单、角色与 OKR | [清单分组](web/src/routes/todo-overview.tsx) · [角色和关键结果](web/src/routes/todo-workspace.tsx) · [工作台路由](hub/src/web/routes/todoWorkspace.ts) |
| 计划与执行 | [待办页](web/src/routes/todo.tsx) · [工作计划](hub/src/web/routes/todoPlanning.ts) · [任务指派](hub/src/store/todoAssignments.ts) |

## 开发与检查

```sh
git clone --branch dev https://github.com/reasonss1/HapiX.git
cd HapiX
git switch -c feat/your-task
bun install --frozen-lockfile
```

按 [AGENTS.md](AGENTS.md) 选择检查范围。改动设备端插件时覆盖 CLI，改动连接器时核对命名空间隔离和只读工具范围。跨包修改运行 `bun run typecheck` 和 `bun run test`。

[原始设计草案](docs/design/plugins-todo.md) 记录了基于 [tiann/hapi](https://github.com/tiann/hapi) v0.36.0 的早期探索。历史提交与后续集成来源见 [LOCAL-CHANGES.md](LOCAL-CHANGES.md)。
