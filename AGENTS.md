@AGENTS.local.md

# Agents

## Tooling & Fast Feedback

- Install pinned tools, local env files, and Git hooks with `task init` (no Docker daemon required).
- Use project `task` targets instead of reconstructing commands. Invoke managed tools via `mise exec <tool> -- <cmd>` (or `mise exec -- <cmd>`).
- Use the smallest verification loop that covers your change:

| Change                                        | Run                  |
| --------------------------------------------- | -------------------- |
| Before every commit (staged files only)       | `task check:staged`  |
| Scripts or JSON config                        | `task check:scripts` |
| YAML or Markdown docs                         | `task check:format`  |
| Compose manifests                             | `task check:compose` |
| Worktree, env, lifecycle, or broker logic     | `task test`          |
| Cross-cutting changes, release, or final gate | `task ci`            |

- Format with `task fix`. Never run Prettier from a subdirectory (it resolves `.prettierignore` relative to cwd).
- Use Conventional Commits (`type(scope): summary`); enforced by the `commit-msg` hook.

## Environment & Database

- 12-factor environment variables are defined in `.env.schema` (fail-closed: `@defaultSensitive=true`). Local overrides and secrets live in gitignored `.env.local`; per-worktree identity and ports live in gitignored `.env.worktree.local`.
- Run commands with scoped checkout env via `task setup:env:run -- <cmd>`. Never print, log, or commit secret values.
- Query this checkout's isolated Postgres directly without a GUI:
    - `task db:query -- "SELECT ..."` — read-only SQL (safe default for inspection)
    - `task db:tables` / `task db:schema` — inspect tables and DDL
    - `task db:psql` — non-interactive read/write `psql`

## Git & Worktrees

- Agent-created branches MUST be Worktrunk worktrees under `.worktrees/`; do not create branches in the primary checkout.
- Create one with `mise exec worktrunk -- wt switch --create <branch> --base main --no-cd --format=json`, then work from the returned path. Review/approve `.config/wt.toml` before unattended use.
- Blocking `[[pre-start]]` hooks install tools and run `task setup:worktree` without starting services or copying secrets. Plain Git worktrees require running `mise exec -- task setup:worktree`.
- `wt shared` inspects the primary stack (primary-checkout code, read-only). `wt up` starts/reuses this checkout's isolated Hum stack on direct loopback (`APP_URL`).
- Optional HTTPS routing (`https://app.local.<domain>` / `https://app-<id>.local.<domain>`) via `../local` is opt-in: `task broker:enable` / `task broker:disable` / `task broker:status`. Partners and headless agents do not need `../local`.
- Remove finished worktrees via Worktrunk (`wt remove <branch> --foreground`) so `[pre-remove]` stops Hum, deletes this checkout's Compose volumes, and removes only this checkout's optional broker route.
- Use `gh` for GitHub operations. Do not push or open a pull request without explicit instruction.

## Scope

- Do not edit files outside the current task scope.
