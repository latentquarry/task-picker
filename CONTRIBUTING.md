# Contributing to task-picker

`task-picker` is a small, dependency-free Node.js web panel for GitHub issues, pull requests and reading lists. Anyone with repository access can develop locally, open a branch/PR and ask a maintainer to deploy.

## Quick start

Requirements: Node.js 20+ (production image uses Node 24). There are no npm runtime dependencies and no build step.

```bash
git clone https://github.com/latentquarry/task-picker.git
cd task-picker
npm test
node --check server.js && node --check app.js && node --check core.js
```

For local development with GitHub login:

```bash
cp .env.example .env
# Fill in .env with your own development values. Never commit .env.
npm start
# http://localhost:3000
```

Use a **separate development GitHub App** for local work (callback URL `http://localhost:3000/auth/github/callback`, same repository permissions as production: Issues RW, Metadata Read, Contents Read, Pull requests Read). If a maintainer gives you shared development credentials, keep them in your local `.env` only and never paste them into commits, PRs, issues or chat logs. Production secrets are not needed to run tests or edit the UI.

See [docs/OPERATIONS.md](docs/OPERATIONS.md) for configuration, GitHub App setup, deployment, adding project repositories, domains and secret handoff/rotation.

## How the code is organized

- `server.js` — dependency-free HTTP server: static files, GitHub OAuth, encrypted `HttpOnly` session cookie, GitHub API proxy, board/articles/assign/claim/read endpoints.
- `core.js` — pure helpers shared by browser and tests (title/phase parsing, status derivation, dependency parsing, PR normalization, markdown rendering, dates).
- `app.js` — single-page UI (task pool/team/PRs, task modal, assign checklist, dependency wires/panel, article tab, themes).
- `theme.js` — early light/dark/navy theme bootstrap.
- `index.html`, `styles.css` — page shell and styles.
- `tests/core.test.js`, `tests/server.test.js` — Node built-in test suite (`node --test`).
- `Dockerfile`, `docker-compose.yml`, `Caddyfile` — production container + Caddy HTTPS setup.

## Workflow

1. Create a branch from `main` (use a separate worktree if someone else is using the same checkout):
   - `feat/<topic>` for features, `fix/<topic>` for bug fixes.
2. Keep changes focused; add or update tests in `tests/` for pure logic and server helpers.
3. Run before pushing:
   ```bash
   npm test
   node --check server.js && node --check app.js && node --check core.js
   ```
4. Open a PR with a short human-readable summary and the commands you ran. Do not work directly on `main` unless you are a maintainer doing a small hotfix.
5. Pushing to GitHub **does not deploy** to the live panel. A maintainer with server access must deploy; see [docs/OPERATIONS.md](docs/OPERATIONS.md).

## Conventions and invariants

- Keep the server zero-dependency: Node built-ins only in `server.js`, vanilla JS/CSS in the browser. No build pipeline.
- Keep pure logic in `core.js` so it can be unit-tested; do not duplicate phase/status/dependency parsing in multiple places.
- UI is Turkish, intentionally calm and compact. Preserve the three themes (light, dark, navy), accessibility labels, and the **no horizontal scrolling** requirement at all viewport widths.
- Task phase comes from a `phase-<N>` label (or `[Phase N]` title tag fallback); every issue should belong to exactly one numbered phase. PRs are matched to issues via `Closes/Fixes #N` bodies or branch names.
- Dependency wires are drawn only inside the pool section, never over the team cards. Hovering a card highlights only its related edges and resets on leave.
- Article read/unread buttons must continue posting `/read` or `/unread` comments; existing `article-tracking` GitHub Actions workflows own `data/articles.json`.

## Do not commit

- `.env`, `*.local.env`, `deploy.local.env`, SSH scripts/keys, tokens, client secrets, session secrets, passwords, or private keys.
- Personal paths (for example local home-directory paths), personal emails/usernames, or machine-specific setup notes.
- Real task/issue contents or screenshots containing sensitive research data in tests, docs or fixtures. Use synthetic examples.
- Local handoff files (`HANDOFF.local.md`) or generated artifacts.

If a secret is committed or pasted publicly, treat it as leaked: rotate it immediately (GitHub App client secret, `SESSION_SECRET`, SSH keys) and remove it from history before continuing.

## Issue / PR updates

Keep important status updates on the linked GitHub issue and summarize them in the PR. For long AI-generated output or tables, put the detailed part inside a GitHub `<details><summary>…</summary>` dropdown and keep a short human-readable summary at the top.
