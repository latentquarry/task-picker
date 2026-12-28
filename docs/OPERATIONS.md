# Operations guide — task-picker

This guide is for maintainers who run, deploy or change the hosted panel. It contains **no real secrets, server IPs, SSH keys or personal credentials**; those live only on the server and in the team password manager.

## Architecture

```
Browser
  │  HTTPS (Caddy + automatic Let's Encrypt)
  ▼
Caddy reverse proxy (Docker service: caddy)
  │  internal HTTP :3000
  ▼
Node app (Docker service: app, zero npm dependencies)
  ├─ serves index.html / app.js / core.js / theme.js / styles.css
  ├─ GitHub OAuth + AES-256-GCM encrypted HttpOnly session cookie
  └─ GitHub REST API proxy (issues, PRs, comments, assignees, articles)
         │
         ▼
   GitHub App (organization installation)
```

- No database and no server-side task storage. Board/article data is fetched live from GitHub and returned to the browser; the session token never reaches the browser—it lives only in an encrypted `HttpOnly; Secure; SameSite=Lax` cookie.
- The production image copies only the runtime files (`package.json`, `server.js`, `core.js`, `theme.js`, `index.html`, `styles.css`, `app.js`); README, tests, docs, `.env` and local handoff/SSH files are not part of the image.
- Caddy obtains and renews HTTPS certificates automatically for every hostname in `SITE_ADDRESS`.

## Configuration reference

All values live in a local `.env` file (production: `/opt/task-picker/.env`, permissions `600`; local: repo root `.env`). `.env` is gitignored and must never be committed or copied into a release archive.

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BASE_URL` | yes | `http://localhost:3000` | Public primary URL, no trailing slash. Must be an exact GitHub App callback origin. `https://` enables `Secure` cookies and HSTS. |
| `ALT_BASE_URLS` | no | empty | Comma-separated extra public base URLs (for example an alternate hostname). Used for OAuth redirect selection and CSRF origin allowlist. Every URL must be registered as a GitHub App callback URL. |
| `PORT` | no | `3000` | Internal app port; not published to the host. |
| `SITE_ADDRESS` | yes | `localhost` | Caddy site address(es); comma-separated for multiple hostnames. No scheme. |
| `GITHUB_CLIENT_ID` | yes | — | GitHub App client ID (server-side only). |
| `GITHUB_CLIENT_SECRET` | yes | — | GitHub App client secret (server-side only). |
| `GITHUB_SCOPE` | no | empty | Leave empty for a GitHub App. Set only for a classic OAuth App if used. |
| `ALLOWED_REPOS` | yes | empty | Comma-separated `owner/repo` list shown in the panel. This is the only place projects are configured. |
| `DEFAULT_REPO` | no | first accessible repo | Default project selected on first load for users who have not explicitly picked another project (must be present in `ALLOWED_REPOS`). |
| `ALLOWED_LOGINS` | no | empty | Optional comma-separated GitHub logins. Empty = any user with access to a listed repo can enter. |
| `ARTICLE_REPO` | no | `latentquarry/article-tracking` | Repo holding `data/articles.json` and the existing `/read` workflow. |
| `ARTICLE_DOCS_REPO` | no | `latentquarry/travel-route-agent` | Fallback repo for reading plan when `/api/articles` has no repo argument. |
| `ARTICLE_DOCS_PATH` | no | `docs/article_analysis.md` | Path read from each selected project repo for its reading plan. |
| `SESSION_SECRET` | yes | — | Minimum 32 chars. Encrypts session cookies. Generate with `openssl rand -base64 48`. Changing it logs everyone out. |
| `SESSION_DAYS` | no | `30` | Session cookie lifetime in days. |

## GitHub App setup

The app is an organization-owned GitHub App. Required repository permissions:

- **Issues:** Read and write (comments, assignees, claim comments, `/read` comments)
- **Metadata:** Read
- **Contents:** Read (article data and `docs/article_analysis.md`)
- **Pull requests:** Read
- Webhooks/events: none required
- Installation: organization-owned, repository selection `all` (or selected repos; every repo in `ALLOWED_REPOS` must be included)

**Callback URLs:** under *Identifying and authorizing users*, register one exact URL per public base URL:

```
https://<your-panel-host>/auth/github/callback
```

There is no need to enable wildcard matching when exact URLs are listed. Keep existing callback URLs when adding another one. Up to 10 are supported.

**User access vs. panel actions:** the panel uses the logged-in user's GitHub App user access token. Its effective permissions are the intersection of the app's permissions and the user's repository role. For panel write actions (assign/claim, claim comment, article read toggle), the person needs at least **Triage** on the repo; **Read** is enough to view the board but the panel disables the assign box and shows a permission note. Triage does not grant code push access. If a user sees an assign/permission error, check their repo role before changing the app's permissions.

Do not use production GitHub App credentials for local development; create a separate development app with a localhost callback URL.

## Adding a project (repository) to the panel

The project list is **not hardcoded in Git**; it is read from `ALLOWED_REPOS` in the server `.env`. A maintainer with server access can add a repository without code changes:

1. Confirm the GitHub App organization installation includes the repository (the `latentquarry-panel` app uses `repository_selection: all`, so new org repos are included automatically) and that team members who need access are collaborators/org members with at least Read (Triage for assign/comment/read-toggle).
2. On the server, edit `/opt/task-picker/.env` and append the repo to the comma-separated list. Example:
   ```dotenv
   ALLOWED_REPOS=latentquarry/cyber-security,latentquarry/travel-route-agent
   DEFAULT_REPO=latentquarry/cyber-security
   ```
3. Recreate the app container so it reloads `.env`:
   ```bash
   cd /opt/task-picker
   docker compose up -d app
   ```
   (Use `docker compose up -d --build app` when code changed; env-only changes do not need a rebuild. Never overwrite `/opt/task-picker/.env` during a deploy.)
4. Have a signed-in user reload the panel; `/api/me` returns the accessible repo list plus `defaultRepo`, and the top project picker defaults to `DEFAULT_REPO` (unless that user explicitly picked another project before). Verify `docker compose logs --tail=100 app` if it does not appear.

Optional: a project can have its own reading plan at `docs/article_analysis.md` in that repository. The panel fetches it via the GitHub API; if missing, the Articles tab falls back to a general article list. The article read/unread tracking itself posts `/read` or `/unread` comments to `ARTICLE_REPO` (`latentquarry/article-tracking`) and relies on that repo's existing GitHub Actions workflows—do not modify or bypass those workflows.

Other agents/people without server SSH access cannot edit the live `.env`; they can contribute the documented repo addition in a PR or ask a maintainer to apply the two steps above.

## Domains, alternate hostnames and HTTPS

- `SITE_ADDRESS` can contain comma-separated hostnames, e.g. `panel.latentquarry.dev, alt.example.net`; Caddy serves both and issues Let's Encrypt certificates automatically.
- `BASE_URL` is the primary URL; list every extra public URL in `ALT_BASE_URLS` (comma-separated, no trailing slash) so OAuth redirects and CSRF same-origin checks accept it.
- Add every public URL's `/auth/github/callback` to the GitHub App callback list. Cookies are host-only, so a user signs in separately on each hostname.
- If an external wildcard DNS service (for example `sslip.io`) is used as a temporary alternate hostname, it only maps the hostname to the server IP; TLS still terminates on our Caddy and traffic is not proxied through that service. Keep real server IPs and hostnames in the server `.env` only—never commit them to this repository. Prefer an organization-controlled domain or institution allowlist for long-term use, and remove the alternate hostname when no longer needed.

## Deployment and updates

Production runs Docker Compose from `/opt/task-picker` with two services: `app` (built from this repo's `Dockerfile`) and `caddy` (public ports 80/tcp, 443/tcp, 443/udp).

Server prerequisites:

- Linux host with Docker Engine + Compose plugin; `ufw` enabled with only SSH (key-only login), 80/tcp, 443/tcp and 443/udp allowed; no password SSH login.
- DNS A/AAAA record for the primary domain pointing to the host.
- `/opt/task-picker/.env` created manually on the server (never committed/copied from a repo archive) with real values and `chmod 600`.
- Copy tracked project files (code/config; **never `.env` or local files**) to `/opt/task-picker`, then:
  ```bash
  cd /opt/task-picker
  docker compose up -d --build
  docker compose ps
  curl -fsS https://<primary-host>/healthz
  ```
  Expected health response: `{"ok":true}`. First start may take a few seconds while Caddy obtains certificates; check `docker compose logs --tail=100 caddy app` if HTTPS fails.

Applying code updates: pull/copy the changed tracked files into `/opt/task-picker` (do not delete or overwrite `.env`), then:

```bash
cd /opt/task-picker
docker compose up -d --build app
docker compose ps
curl -fsS https://<primary-host>/healthz
```

Pushing to GitHub alone does not update the live server; a maintainer with server access must deploy. Rollback: deploy the previous Git commit's tracked files the same way and rebuild. Because there is no database, rollback is code/config-only.

## Access handoff and secret rotation

Share these **out-of-band** (password manager / encrypted channel), never through Git, GitHub issues/PR comments or public chats:

1. GitHub repository write/maintainer access for code contributions (org membership or collaborator role; Triage if only issues).
2. GitHub App administration access (needed to add callback URLs or rotate the client secret), or a maintainer who can do it.
3. Server SSH access: add the new maintainer's **public** key to the server's `authorized_keys`; never put a private key in the repo. SSH private keys stay on each maintainer's machine.
4. Production `.env` values: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `ALLOWED_REPOS`, `BASE_URL`, `ALT_BASE_URLS`, `SITE_ADDRESS`. Store in the team password manager and transfer only via secure channel.
5. DNS provider access for the panel domain (if changing DNS/records).
6. This guide plus `CONTRIBUTING.md`.

Rotation procedures:

- **Session secret:** generate a new value (`openssl rand -base64 48`), update server `.env`, recreate `app` (`docker compose up -d app`). All users are logged out and must sign in again.
- **GitHub App client secret:** generate a new client secret in GitHub App settings, update server `.env` immediately, recreate `app`, then revoke the old secret in GitHub App settings.
- **SSH key:** add new public key, verify login with new key, remove old key from `authorized_keys` and revoke it from GitHub if applicable.
- **Remove a collaborator:** remove from GitHub org/repo, rotate shared secrets if they had access, and remove their SSH key from the server.
- If `.env` or a key was ever committed to Git or pasted publicly, treat it as compromised and rotate before continuing.

## Security model and troubleshooting

- Sessions: AES-256-GCM encrypted cookie, `HttpOnly`, `Secure` (when `BASE_URL` is HTTPS), `SameSite=Lax`, `Path=/`, default 30-day expiry; GitHub App user tokens refresh automatically before expiry; tokens are never sent to the browser.
- CSRF: write endpoints require JSON content type and same-origin `Origin`/`Referer` matching `BASE_URL` or an entry in `ALT_BASE_URLS`.
- Headers: CSP restricts scripts to self, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, HSTS on HTTPS.
- No task/article data is persisted by the server; access is controlled by GitHub App access + user's GitHub repo permissions. Read-only repo users cannot assign/comment from the panel; give them Triage if they should manage issues (without code push).

Common issues:

| Symptom | Likely cause / fix |
|---|---|
| GitHub says `redirect_uri_mismatch` | Add exact `https://<host>/auth/github/callback` to the GitHub App Redirect URIs; check `BASE_URL`/`ALT_BASE_URLS` match with no trailing slash. |
| 403 "Geçersiz istek kaynağı" | Request origin not in `BASE_URL`/`ALT_BASE_URLS`; update server `.env` and restart `app`. |
| Assign box disabled / 403 permission error | User's repo role is Read. Give at least Triage on the repo (admin → Collaborators and teams); then have them refresh/re-login. |
| New repo not listed | Add it to `ALLOWED_REPOS` in server `.env` and restart `app`; confirm GitHub App installation includes it and user has access. |
| Articles tab empty / no plan | Check `ARTICLE_REPO`, access to `data/articles.json`, and `docs/article_analysis.md` in the selected project repo. |
| 401 / logged out | Session expired or `SESSION_SECRET` changed; sign in again. |
| 502/network errors | Check server outbound access to `api.github.com` and GitHub App permissions; check `docker compose logs --tail=100 app`. |
| HTTPS cert errors | Check DNS points to the host, ports 80/443 are open, and `SITE_ADDRESS` contains the hostname; inspect Caddy logs. |
| University/network blocks domain | Use an allowed alternate hostname configured via `SITE_ADDRESS`/`ALT_BASE_URLS` + GitHub callback, or request an IT allowlist/categorization for the primary domain (see domain notes above). |

## Tests and CI

- `npm test` runs `node --test tests/*.test.js` (no dependencies/network).
- `.github/workflows/test.yml` runs tests and syntax checks on pushes and pull requests; it uses no secrets.
- Do not put secrets in GitHub Actions; deployment remains manual by a maintainer with SSH access unless a safer deployment mechanism is explicitly configured later.
