# HapiX plugins, Skills and Microsoft To Do

Choose where the integration should run.

- **Settings → Plugins → Shared Hub MCP** connects a public HTTPS Streamable HTTP service once for devices in the default namespace. Test the connection and choose allowed tools. The Hub stores credentials encrypted. Keep its private `shared-mcp.key` file separate from database backups. Start a new Codex or Claude Code session to discover the tools. Local plugin management can stay off.
- **Settings → Plugins → Local device plugins** manages MCP services and Skills on a specific Runner. Pick the device and either Codex or Claude Code. Start a new session after changing the configuration.
- **To Do** uses the [Hub connection](#share-microsoft-to-do-through-the-hub) to share Microsoft To Do across devices in one namespace. This works even when device plugin management is off.

To extend these integrations, see the [plugin development guide and local tests (中文)](https://github.com/reasonss1/HapiX/blob/main/PLUGIN_DEVELOPMENT.md#开发与检查).

## Xiaomaque project knowledge

Connect with a dedicated Xiaomaque key. New connections can search all libraries granted by that key. A read-only key works for browsing. Existing single-library connections keep their device access scope until the owner explicitly expands it. Agents can read project context and, if enabled, work on drafts. Open a session menu to save progress or opt into documentation when archiving a session. The Hub reads synced messages and uses the Codex model and quota of its local Runner to summarize visible, redacted text. Run this Runner with the same HAPI data directory as the Hub. The original device can be offline. Select the destination library and confirm the folder path before saving. The picker shows all libraries authorized by the key. Saving requires read, create and edit access. Submitting closes the dialog and leaves the Hub to work in the background. Archiving the open session with Xiaomaque returns you to the session list. The active web app alerts you only on failure. Find status, retries and private document links in the session menu. Retry older failed requests explicitly after checking the destination. See the [Chinese setup and troubleshooting guide](../design/shared-mcp-knowledge.md).

## Enable management on a trusted Runner

Start the Runner with `HAPI_ENABLE_PLUGIN_MANAGEMENT=1` only if you administer it and trust the users of its namespace. Local MCP commands run under the Runner's OS account, and Skills can instruct agents to run scripts. Keep separate OS accounts or containers for parties that must not share native agent configuration and Skills. If a supervisor manages your Runner, add the variable to its environment and restart it through that supervisor.

```sh
HAPI_ENABLE_PLUGIN_MANAGEMENT=1 hapi runner start
```

In PowerShell, set the same variable before starting the Runner.

```powershell
$env:HAPI_ENABLE_PLUGIN_MANAGEMENT = '1'
hapi runner start
```

This mode applies to sessions started with the same Runner environment. If you start a session from a separate terminal, it must inherit the same opt-in and use the same HapiX data directory and access credential. Changing the Hub access credential makes the previous MCP registry unavailable to the new credential. To turn off management, restart the Runner without the variable. Previously uploaded native Skills remain installed.

## Connect an MCP service

- **HTTP endpoint** — Enter the Streamable HTTP URL, for example `https://mcp.example.com/mcp`. Use HTTPS for a remote service. For local development you can use `http://127.0.0.1:3000/mcp`. Loopback refers to the selected Runner. Local HTTP entries store only a URL. Use Shared Hub MCP for a Bearer key or a custom X- header. URLs with embedded credentials or query parameters are rejected.
- **Local command (stdio)** — Enter the executable on the selected Runner and provide each argument on a separate line. The command starts under the agent when the session loads tools. Paste only the executable in the program field. The arguments field supplies its argument list. On Windows, use a native executable such as `node.exe` with the package's entry point if a package-manager shim is unavailable to the agent.

Once added, a server is enabled for new sessions. The list shows the saved configuration. Ask an agent in a new session to list or call a read-only tool to test it. Disable or remove the entry to omit it from future sessions. Close running sessions if access needs to stop immediately. HapiX-managed tool server names begin with `hapi-plugin-`. Other servers configured directly in the agent remain in the agent's native settings.

Codex waits for enabled HapiX device MCP plugins to initialize before starting a parent or child agent turn. Discovery waits up to each server’s startup timeout. If a plugin cannot start, check its startup error, repair or disable it in Settings → Plugins, and start a new session. This prevents a child agent's first turn from silently missing tools from a slow-starting service. In Codex code mode, agents discover deferred MCP tools through `ALL_TOOLS` inside `functions.exec`. The initial tool list and MCP resource list are not a complete tool inventory. Normal tool approval rules still apply.

### Microsoft To Do and multiple topics

#### Share Microsoft To Do through the Hub

Set these environment variables on the Hub and restart it.

| Variable | Value |
| --- | --- |
| `HAPI_TODO_MCP_COMMAND` | Absolute path to an executable that starts an authenticated stdio MCP connector. Use a wrapper script if the program needs arguments. |
| `HAPI_TODO_NAMESPACE` | The namespace allowed to access this account. |
| `HAPI_TODO_ACCOUNT_KEY` (optional) | Stable identifier for the connected account. Change it when switching accounts, including when the same connector command is reused. Defaults to the connector command. |
| `HAPI_TODO_AUTO_ANALYSIS` (optional) | Set to `1` to enable scheduled analysis by default for an account with a planning device. A saved preference for the account takes priority. |
| `HAPI_TODO_PLANNING_DEVICE_NAME` (optional) | A unique device display name in that namespace. The device must be online with a compatible Runner and Codex App Server to draft plans. |

The Hub uses `list-todo-task-lists`, `list-todo-tasks` and `get-todo-task` to read data. To mark a task complete from the To Do page, the connector must also support `update-todo-task` with write permission.

Open **To Do** from the session list to check that tasks load. New Codex and Claude Code sessions in the configured namespace and their child agents receive the `hapi-todo` MCP server. Both the Hub and device CLI must support this bridge. Start a new session and ask the agent to list your task lists through `hapi-todo`.

The device runs the built-in `hapi todo-mcp` stdio proxy. It forwards tool discovery and calls through the authenticated Hub connection. The provider executable, Microsoft login, and Microsoft token cache stay on the Hub. No separate MCP port or Microsoft installation is needed on the device, and local plugin-management opt-in is not required. Other MCP clients can explicitly configure `hapi todo-mcp` as a stdio command using that device's existing HapiX connection settings.

The bridge exposes three read-only tools: list task lists, list tasks, and get a task. Devices in other namespaces cannot discover or call the connector. Task changes still use the To Do page or a separately configured MCP server with write access.

If the Hub is unavailable or has no connector for the device's namespace, no Hub server is injected into new sessions. Local MCP entries continue to load independently. A connection lost during a call is reported as a tool error. For the Hub connection, check `HAPI_API_URL`, the device's HapiX credential, and its namespace. Copying the Hub's local MCP executable path into a remote device's plugin settings will not work.

#### Review automatic suggestions

Open the assistant tab in **To Do** and check the planning device. **Analyze now** starts one pass. **Automatic analysis** lets the Hub process tasks while the browser is closed. Select a 1, 6, 12 or 24 hour interval in the assistant panel. The default is once a day, 24 hours after the last completed run. The next run is shown in local time. Opening To Do or changing the interval does not trigger an extra model call. The first pass includes unfinished tasks across all lists. It sends their titles, notes, list names, due dates, importance and linked goal information in batches to the configured planning device and its AI provider. Long notes are clipped to fit the request size. Review the account, device and provider before enabling this feature. Model usage may incur charges.

The Hub stores progress and suggestions per namespace and account. Subsequent passes focus on changes and include matching tasks from other lists for context. Pausing cancels pending analysis. If the device is offline or a sync fails, previous valid suggestions remain available and automatic analysis retries at the selected interval. Changing the planning device name or machine ID pauses automatic sharing until you enable it again.

The Hub also revisits a task three days before its due date, on the due date and when it becomes overdue. An undated task is reconsidered after 14 days without an update. These checks use UTC calendar dates and preserve decisions such as ignoring a suggestion or folding a duplicate.

Compare possible duplicates and choose a primary task to fold the others in HapiX. **History** lets you restore a suggestion or undo a fold. You can review task dependencies, associate related tasks with a key result and prepare independent plans for parallel work. An analysis never starts an execution session, marks a task complete or edits a Microsoft To Do list.

#### Draft goals and plans

Set `HAPI_TODO_PLANNING_DEVICE_NAME` on the Hub to the unique name of a trusted Runner in the same namespace. Restart the Hub and update the planning Runner. It needs the `todo-assistant` capability and a configured Codex App Server with ephemeral, environment-free threads. The Runner receives task context, draft text and recent discussion. It uses a private temporary directory with tools disabled. Planning conversations stay in To Do. If the device is unavailable or incompatible, you can still write a plan manually. Automatic analysis is opt-in and defaults to once a day when enabled. To initially enable it on a new installation, set `HAPI_TODO_AUTO_ANALYSIS=1`. Saved preferences take precedence.

Select tasks across lists in the OKR tab, draft a goal with the assistant and edit it before accepting. A task can belong to one key result at a time. Check the warning before moving linked tasks. You can reopen a saved draft or see the drafting history under an adopted goal. Set a period and track each key result manually or enter a baseline, current value, target and unit. Lower targets are supported. Completing tasks updates the task count separately from the measured outcome.

#### Assign and review tasks

Use the task detail to set the scope, steps and acceptance criteria. You can configure a primary role and collaborators under advanced settings. For a batch, choose up to 50 eligible tasks, review each plan and preview the resolved device and directory. The default concurrency limit is three tasks per device in the batch. If directories overlap, adjust the targets, queue the overlapping tasks or explicitly allow concurrent edits. Confirming dispatch creates one independent execution session per task.

Tasks that need an answer, encounter a problem or have a result ready for review appear together at the top of My Tasks. Review a result and send follow-up instructions or approve it. Batch approval lists the selected results for confirmation before writing completion to Microsoft To Do. Failed items stay selected for retry.

#### Connect a separate MCP service

Microsoft To Do can be connected through an existing MCP service, such as [jordanburke/microsoft-todo-mcp-server](https://github.com/jordanburke/microsoft-todo-mcp-server). The service operator sets up the server and its Microsoft authentication. Before adding the endpoint to HapiX, verify that your client supports the server's authentication and that each user is authorized for the intended To Do account.

The same HTTP service can be connected on several Runner/agent pairs. Each new session, including a topic using that Runner and agent type, receives the configured tools. Separate HapiX topics don't automatically map to separate Microsoft accounts or task lists. A topic that must not get the tools should use a separate Runner/agent configuration without the connection. Native client configuration can also supply tools independently of this page.

If multiple agents use the same To Do account, they can work from the same list. For a first trial, have one dispatcher assign tasks and handle writes, and have other agents read and report back. Server-side read-only credentials or tool restrictions are needed if you want to enforce that division. MCP tool access alone does not implement ownership, prevent duplicate claims, or record human acceptance.

## Install a Skill

Upload a `SKILL.md` file, or select a folder with `SKILL.md` at its root to keep companion files. The manifest must contain a `name` and a `description`. The installer preserves folders and file contents, refuses to overwrite an existing skill directory, and accepts up to 100 files totaling 2 MiB. Read the Skill and its scripts before installing it. Browser uploads do not retain executable permission bits. Invoke companion scripts through their interpreter where needed.

For Codex, the destination is the user's `.agents/skills` directory. For Claude Code, it's the `skills` directory under its user configuration (`CLAUDE_CONFIG_DIR`, default `~/.claude`). These are native, device user settings, so a Skill can also be discovered by sessions of that user outside HapiX. The page lists user-visible skills. Project-specific skills depend on the session directory. To remove a Skill, remove its installed directory on the device.
