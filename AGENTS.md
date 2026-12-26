# AGENTS.md — task-picker

Repo-specific guidance for human and AI contributors. See also `CONTRIBUTING.md` and `docs/OPERATIONS.md`.

- **Never commit personal or server-specific data.** No usernames, real names, emails, local absolute paths, server IPs/hostnames beyond the public panel domain, SSH keys, tokens, `.env`, `*.local.env`, `deploy.local.env`, or handoff files. Use synthetic fixtures and placeholder hosts (`owner/repo`, `panel.example.test`).
- **No secrets in issues/PRs/chat logs.** Share credentials only through the team password manager/secure channel; rotate anything leaked.
- **Run before pushing:** `npm test` and `node --check server.js && node --check app.js && node --check core.js`.
- **Workflow:** use a branch from `main` and a PR for features/fixes; avoid sharing a dirty checkout with another agent. Do not force-push or rewrite `main` history.
- **Zero dependencies:** Node built-ins only for the server, vanilla JS/CSS for the browser, no build step. Keep pure helpers in `core.js` and test them.
- **UI invariants:** Turkish UI, light/dark/navy themes, no horizontal scroll, calm minimal design; dependency wires only in the Havuz/pool section, never connected to Ekip/team cards; hover highlights only related edges; articles keep using the existing `/read`/`/unread` comment workflows.
- **Deployment:** pushing to GitHub does not deploy. A maintainer with server access deploys tracked files to `/opt/task-picker` and rebuilds/recreates the app container; never overwrite the server `.env`. See `docs/OPERATIONS.md`.
- **Issue/PR etiquette:** put concise human-readable status updates on the linked issue/PR, and wrap long AI output/tables in `<details><summary>…</summary>` blocks.
