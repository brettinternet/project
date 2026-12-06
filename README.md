# Project

A local development template built for parallel human and AI-agent workflows with
Worktrunk, Hum, Docker Compose, Bun, mise, Task, Varlock, Biome, Prettier,
ShellCheck, Betterleaks, and Lefthook.

It includes a runnable HTTP + PostgreSQL example so worktree isolation, 12-factor
environment resolution, readiness probes, agent DB inspection, optional local HTTPS
routing, and teardown can be verified before adding an application.

## Quick start

Install [mise](https://mise.jdx.dev/). Docker is only required when starting the
Postgres backing service (`task init` works without Docker):

```sh
mise trust
mise install
mise exec -- task init
mise exec -- task ci
```

Start the supervised stack (PostgreSQL + example HTTP app):

```sh
mise exec -- hum up --detach
mise exec -- task broker:status
```

Open `http://127.0.0.1:3000` (direct loopback works with zero external proxy or DNS
setup). Stop the stack with:

```sh
mise exec -- hum down
```

> [!WARNING]
> Local Postgres uses `POSTGRES_HOST_AUTH_METHOD=trust` bound strictly to `127.0.0.1`.
> Do not expose it to an untrusted network or deploy this Compose file as written.

## Fast feedback & checks

Every check is available both scoped (fast inner loop) and full (local/CI parity):

```sh
task check:staged  # Staged files only (Biome, Prettier, ShellCheck, Betterleaks, Varlock)
task check:scripts # Biome + ShellCheck
task check:format  # Prettier (YAML & Markdown)
task check:compose # Validate Compose manifests (no Docker daemon needed)
task security      # Betterleaks secret scan
task test          # Worktree, env, Hum lifecycle, broker, and commit-msg tests
task ci            # Full local & CI gate (security + check + test)
task fix           # Auto-format Biome + Prettier
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) and are
checked locally by `scripts/check-commit-message` via Lefthook's `commit-msg` hook.

## Querying Postgres (no pgAdmin needed)

Instead of running a heavy pgAdmin container in every worktree, query this checkout's
isolated Postgres directly through Task:

```sh
task db:tables                   # List tables and sizes
task db:schema                   # Dump schema DDL for fast inspection
task db:query -- "SELECT 1;"     # Read-only SQL (safe default for agents)
task db:psql -- -c "CREATE ..."  # Non-interactive read/write psql (supports stdin)
task db:shell                    # Interactive psql shell
task db:reset                    # Drop & recreate public schema
```

## Optional HTTPS via `../local`

Direct loopback (`http://127.0.0.1:<APP_PORT>`) is the default so partners, CI, and
headless agents never need a reverse proxy.

When running the shared machine-level Traefik broker (`../local`), opt in per
checkout to serve `https://app.local.<domain>` (primary) or
`https://app-<hash>.local.<domain>` (worktrees, matching a single `*.local.<domain>`
wildcard certificate):

```sh
task broker:enable   # Atomically writes ../local/config/<DEV_ENV_ID>.yaml
task broker:status   # Shows direct and broker URLs
task broker:disable  # Removes only this checkout's route file
```

Containerized services that join `local-broker` directly can layer the optional
`docker-compose.broker.yaml` overlay. Removing a worktree via Worktrunk
automatically cleans up its optional broker route if one was enabled.

## 12-factor environment (Varlock)

Varlock resolves committed defaults and ignored local overrides:

| File                  | Git       | Contents                                     |
| --------------------- | --------- | -------------------------------------------- |
| `.env.schema`         | committed | Variable contract and non-secret defaults    |
| `.env.local`          | ignored   | Local overrides and encrypted secrets        |
| `.env.worktree.local` | ignored   | Generated worktree identity, host, and ports |

`.env.schema` fails closed (`@defaultSensitive=true @defaultRequired=true`). Any new
secret declared in `.env.schema` is automatically sensitive and redacted:

```dotenv
API_KEY=
```

Encrypt its local value in `.env.local`:

```dotenv
API_KEY=varlock(prompt)
```

```sh
task setup:env:check
task setup:env:run -- some-command
task setup:env:encrypt
task setup:env:lock
```

`ENV_RUN` clears inherited checkout/Compose variables from ambient shells, pins
`COMPOSE_FILE`, disables Compose's implicit `.env`, and derives `DATABASE_URL`,
`APP_URL`, and `BROKER_URL` from the checkout's resolved ports and host.

## Parallel worktrees

### One-time Worktrunk setup

```sh
mise exec worktrunk -- wt config shell install zsh
mise exec worktrunk -- wt config approvals add
```

Personal placement and optional Herdr integration belong in
`~/.config/worktrunk/config.toml`:

```toml
worktree-path = "{{ repo_path }}/.worktrees/{{ branch | sanitize }}"

[post-start]
herdr = '''
if [ "${HERDR_ENV:-}" = "1" ]; then
  herdr worktree open --cwd {{ repo_path }} --path {{ worktree_path }} --label {{ worktree_name }} --no-focus
fi
'''
```

### Create, run, and remove

```sh
mise exec worktrunk -- wt switch --create feature-a --base main --no-cd --format=json
wt up          # Start/reuse this checkout's isolated Hum + Postgres stack
wt shared      # Read-only status of the primary stack
wt broker-on   # Optional: register https://app-<hash>.local.<domain> with ../local
wt remove feature-a --foreground --no-delete-branch
```

- Each linked worktree gets a deterministic `DEV_ENV_ID`, `COMPOSE_PROJECT_NAME`,
  single-label `APP_HOST`, and non-ephemeral port pair (`20000..31999`).
- Postgres uses a Compose project-scoped named volume (`postgres-data`). `hum down`
  preserves data while the worktree exists; `wt remove` runs `[pre-remove]` to stop
  Hum, delete the worktree's Compose volume, and remove its optional broker route.
- To copy ignored dependencies (such as `node_modules`) via CoW reflinks, add them to
  `.worktreeinclude` and uncomment the `dependencies` block in `.config/wt.toml`.

## Optional add-ons

- **Backlog (`bl`):** Pinned in `mise.toml` and ignored by Prettier (`backlog/`). Run
  `mise exec -- bl init` and add `"bl": { "command": "mise", "args": ["exec", "--", "bl", "mcp"] }`
  to `.mcp.json` when tracking multi-session tasks.
- **Releases (`git-cliff`):** Add `git-cliff` to `mise.toml` and a `cliff.toml` to
  generate changelogs directly from the enforced Conventional Commits.
- **Schedules / notifications (`noon` / `tell`):** Add to `mise.toml` and `.mcp.json`
  only in projects that need scheduled jobs or outbound alerts.

## License

No license is provided. Public visibility does not grant permission to use,
modify, or distribute this code.
