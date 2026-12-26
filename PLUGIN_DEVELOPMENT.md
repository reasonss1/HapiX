# HapiX 插件与待办开发

在 [reasonss1/HapiX](https://github.com/reasonss1/HapiX) 的 `dev` 分支上开发。安装和启动见 [README](README.md)，用户配置见 [MCP 与 Skills 指南](docs/guide/plugins.md)。

## 两种接入方式

| 能力 | 运行位置 | 接入方式 |
| --- | --- | --- |
| 设备 MCP 与 Skills | 选定的 Runner | 受信任的 Runner 设置 `HAPI_ENABLE_PLUGIN_MANAGEMENT=1`，在「设置 → 插件」选择设备和 Agent，保存后新建会话 |
| Microsoft To Do | Hub | 在 Hub 设置 `HAPI_TODO_MCP_COMMAND` 为已完成授权的连接器程序绝对路径，`HAPI_TODO_NAMESPACE` 为允许访问的命名空间 |

Hub 的 `hapi-todo` 桥接向同一命名空间内的新 Codex 和 Claude Code 会话提供三种只读能力，即列出清单、列出任务和查看任务。用户可在待办页确认计划、指派任务、查看结果并确认完成。写回 Microsoft To Do 需要连接器具备相应权限。

本地命令型 MCP 服务以设备账号运行。只在信任该命名空间用户的设备上开启插件管理，并检查要安装的 Skill 和脚本。

## 从哪里开始改

| 功能 | 代码入口 |
| --- | --- |
| 插件设置 | [Web 页面](web/src/routes/settings/plugins.tsx) · [Hub 路由](hub/src/web/routes/plugins.ts) · [协议](shared/src/plugins.ts) |
| 设备插件与 Hub 桥接 | [Runner 管理](cli/src/plugins/manager.ts) · [To Do 代理](cli/src/plugins/hubTodo.ts) |
| To Do 权限与工具 | [连接器](hub/src/web/todoMcp.ts) · [Agent 路由](hub/src/web/routes/todoAgent.ts) |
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
