# Contributing to HapiX

HapiX is maintained at [reasonss1/HapiX](https://github.com/reasonss1/HapiX). Start a short-lived branch from `dev` and open your pull request against `dev`. Releases are promoted to `main`. The `upstream` branch tracks the last reviewed HAPI baseline.

Preserve the `hapi` CLI, settings paths and API compatibility. When porting upstream changes, review the Web UI and workflows for promotions, third-party publishing and deployment changes. Run `bun run test:web -- src/lib/noUpstreamPromotions.test.ts` after integration.

## Protect local data before publishing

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

## Getting Started

1. Fork and clone the repository
2. Install Bun 1.4.4, then install dependencies from the repo root:
   ```bash
   bun install
   ```
3. Start development:
   ```bash
   bun run dev
   ```

See the [README](README.md) for more build options.

From the repo root, `bun typecheck` checks CLI, Hub, Web, and Relay;
`bun run test` runs CLI/Web Vitest and Hub/Shared/Relay Bun tests. Native
toolchains and checks are documented in [iOS](ios/README.md) and
[Android](android/README.md).

For documentation changes, run `bun run --cwd docs docs:build` and check
affected links and anchors in the generated site.

## Questions?

If you have questions, feel free to open an issue. We're here to help!
