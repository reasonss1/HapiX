# Contributing to HapiX

HapiX is a self-hosted control panel for coding agents. The React app talks to the Hub over HTTP and SSE. The Hub stores sessions in SQLite and coordinates Runners over Socket.IO. Runners start agents on machines that have access to the project.

[中文二次开发指南](DEVELOPMENT.md) · [Web](web/README.md) · [Hub](hub/README.md) · [CLI and Runner](cli/README.md) · [Client API](docs/api/client-contract/index.md)

## Start from your fork

Fork [reasonss1/HapiX](https://github.com/reasonss1/HapiX) on GitHub. Keeping only the default branch in your fork is fine. Install Git, Bun 1.4.4, Node.js and Python 3.9+. The commands below use a POSIX shell. Replace `YOUR-ACCOUNT` with your GitHub username and choose a branch name for your change.

```sh
git clone https://github.com/YOUR-ACCOUNT/HapiX.git
cd HapiX
git remote add hapix https://github.com/reasonss1/HapiX.git
git fetch hapix dev
git switch --no-track -c feat/secretary-question hapix/dev
bun install --frozen-lockfile
bun run test:web -- src/components/SessionSecretaryPanel.test.tsx
```

The test renders the session secretary with simulated messages. It needs no running Hub, agent credentials or Microsoft account. To try another feature, pick a [focused check](#choose-your-checks). For a local UI, run `bun run dev` on a clean development machine and open the URL printed by Vite. This starts the Hub on port 3006 and Vite with network access. On a shared machine or one already running HapiX, follow the [loopback setup with separate ports and data](DEVELOPMENT.md#本地联调).

### Send your change

[Check your Git identity and staged files](#protect-local-data-before-publishing), run the relevant tests and commit your change. With the remote names above, `git push -u origin HEAD` publishes your branch to **your fork**. Open a pull request with **base `reasonss1/HapiX:dev`**. Include the problem, how to reproduce it, the change and the checks you ran. Use sample data in screenshots and logs.

Maintainers promote stable changes to `main`. The `upstream` branch records the last reviewed HAPI baseline. Preserve the `hapi` command, settings paths and API compatibility. When porting upstream changes, review the Web UI and workflows for promotions, third-party publishing and deployment changes. Run `bun run test:web -- src/lib/noUpstreamPromotions.test.ts` after integration.

## Choose your checks

Run commands from the repository root. Paths passed to a workspace test are relative to that workspace.

| Change | Example check |
| --- | --- |
| Web component | `bun run test:web -- src/routes/todo-suggestions.test.tsx` and `bun run typecheck:web` |
| Hub API | `bun run test:hub ./src/web/routes/plugins.test.ts` and `bun run typecheck:hub` |
| CLI or Runner | `bun run test:cli -- src/plugins/manager.test.ts` and `bun run typecheck:cli` |
| Shared protocol or cross-package behavior | `bun run typecheck` and `bun run test` |
| Documentation | `bun run --cwd docs docs:build` and check links and anchors, including standalone Markdown files |
| Native clients | Use the [iOS](ios/README.md) or [Android](android/README.md) toolchain and checks |

For changes covered by the [fixture workflow](.github/workflows/fixtures.yml), run `bun run gen:fixtures` and include any generated changes under `shared/fixtures/`. See [AGENTS.md](AGENTS.md) for protocol and review conventions.

## Protect local data before publishing

Before your first commit, check `git config user.email`. If needed, copy your noreply address from [GitHub email settings](https://github.com/settings/emails) and set it with `git config --local user.email` followed by that address. This limits the change to this checkout.

Use Git and Python 3.9+ on development machines. The root `bun install` normally installs local privacy checks. If you disabled install scripts, or after updating the checks, run `bun run privacy:install`. The installer keeps existing hooks intact and warns about a custom `core.hooksPath`. For an existing hook manager, chain `python3 -I -B scripts/privacy_guard.py` with the matching argument below and propagate any nonzero exit. The push check needs the original Git input on stdin.

| Git hook | Arguments | Checked data |
| --- | --- | --- |
| pre-commit and pre-merge-commit | `staged` | Staged paths, added lines, author and committer |
| commit-msg | `message "$1"` | Commit message |
| pre-push | `push "$1"` | Outgoing commits, including intermediate versions, identities, ref names and annotated tags |

Keep databases, local profiles, logs, credentials, backups and archives outside the checkout. Forced staging still triggers the checks. The scanner blocks files over 16 MiB and common archive formats. It checks text for known credential patterns, email addresses, phone numbers, identity numbers and private paths. Use reserved test domains for examples and a GitHub noreply address for commits. For additional names and private domains, put one literal per line in `hapix-private-patterns` under the directory reported by `git rev-parse --git-common-dir`. This optional file stays local and applies across linked worktrees. Never put passwords or keys in the list.

Run `python3 -B scripts/privacy_guard.py staged` to review the index. Remove any offending content before committing. A later deletion leaves earlier commits intact, so correct unpublished history before pushing. If the destination commit is missing locally, fetch it before retrying. Treat images and other binary attachments as requiring manual review. Local hooks can be skipped by some Git clients and cannot enforce checks on other machines or web uploads.

Test using isolated repositories with `python3 -B -m unittest discover -s scripts -p test_privacy_guard.py`.

## Code of Conduct

- **Be friendly and respectful** - Treat everyone with kindness and professionalism
- **Help others** - Share knowledge and assist fellow contributors
- **Give constructive feedback** - Focus on the code, not the person
- **Be patient** - Remember that everyone has different experience levels

## AI-Generated Code Policy (Vibe Coding)

If you used AI tools to generate code ("Vibe Coding"), please disclose the model in your PR description. Code is judged on merit — focused scope, tests, and the other expectations below apply equally regardless of how the code was authored.

## Pull Request Guidelines

### No Mega PRs

We do not accept oversized pull requests that introduce large features all at once. Large PRs are:

- Difficult to review thoroughly
- More likely to introduce bugs
- Harder to revert if issues arise

**If you want to add a significant feature, please open an issue first to discuss the approach.** We can help break it down into smaller, reviewable chunks.

### PR Best Practices

- Keep PRs focused on a single concern
- Write clear commit messages
- Include relevant tests if applicable
- Update documentation if needed
- Reference related issues in your PR description

## Bug Reports

Bug reports are always welcome! When reporting a bug, please include:

- A clear description of the issue
- Steps to reproduce
- Expected vs actual behavior
- Your environment (OS, Node/Bun version, etc.)
- Any relevant logs or screenshots

## Feature Requests

Have an idea to improve HapiX? Open an issue with:

- A clear description of the feature
- The problem it solves
- Any implementation ideas you have

## Questions?

Open a [HapiX issue](https://github.com/reasonss1/HapiX/issues) and include the step where you got stuck.
