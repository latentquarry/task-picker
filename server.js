/* task-picker — hosted research panel server. Zero dependencies. */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const GITHUB_API = 'https://api.github.com';
const GITHUB_WEB = 'https://github.com';
const USER_AGENT = 'latentquarry-task-picker';
const SESSION_COOKIE = 'tp_session';
const STATE_COOKIE = 'tp_oauth_state';
const DEFAULT_SESSION_DAYS = 30;
const MAX_BODY_BYTES = 16 * 1024;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/core.js', { file: 'core.js', type: 'application/javascript; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/theme.js', { file: 'theme.js', type: 'application/javascript; charset=utf-8' }],
]);

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://avatars.githubusercontent.com https://*.githubusercontent.com data:",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// ---------- config ----------

function normalizeRepo(raw) {
  const repo = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
  return REPO_RE.test(repo) ? repo : '';
}

function parseRepos(raw) {
  const out = [];
  const seen = new Set();
  for (const part of String(raw || '').split(/[\s,]+/)) {
    const repo = part.trim().replace(/^\/+|\/+$/g, '');
    if (!REPO_RE.test(repo)) continue;
    const key = repo.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(repo);
  }
  return out;
}

function parseLogins(raw) {
  const out = [];
  const seen = new Set();
  for (const part of String(raw || '').split(/[\s,]+/)) {
    const login = part.trim().replace(/^@/, '');
    if (!LOGIN_RE.test(login)) continue;
    const key = login.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function loadConfig(env) {
  env = env || process.env;
  const baseUrl = String(env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const altBaseUrls = [];
  for (const raw of String(env.ALT_BASE_URLS || '').split(',')) {
    const value = String(raw || '').trim().replace(/\/+$/, '');
    if (!value) continue;
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    } catch (_) {
      continue;
    }
    if (value !== baseUrl && !altBaseUrls.includes(value)) altBaseUrls.push(value);
  }
  const config = {
    port: Number(env.PORT || 3000),
    baseUrl,
    altBaseUrls,
    clientId: String(env.GITHUB_CLIENT_ID || '').trim(),
    clientSecret: String(env.GITHUB_CLIENT_SECRET || '').trim(),
    scope: String(env.GITHUB_SCOPE || '').trim(),
    sessionSecret: String(env.SESSION_SECRET || '').trim(),
    sessionDays: Number(env.SESSION_DAYS || DEFAULT_SESSION_DAYS),
    repos: parseRepos(env.ALLOWED_REPOS || ''),
    defaultRepo: normalizeRepo(env.DEFAULT_REPO || ''),
    allowedLogins: parseLogins(env.ALLOWED_LOGINS || ''),
    articleRepo: normalizeRepo(env.ARTICLE_REPO || 'latentquarry/article-tracking'),
    articleDocsRepo: normalizeRepo(env.ARTICLE_DOCS_REPO || 'latentquarry/travel-route-agent') || 'latentquarry/travel-route-agent',
    articleDocsPath: String(env.ARTICLE_DOCS_PATH || 'docs/article_analysis.md').replace(/^\/+/, '') || 'docs/article_analysis.md',
    secure: baseUrl.startsWith('https://'),
    nameCache: new Map(),
  };
  return config;
}

function validateConfig(config) {
  const missing = [];
  if (!config.baseUrl) missing.push('BASE_URL');
  if (!config.clientId) missing.push('GITHUB_CLIENT_ID');
  if (!config.clientSecret) missing.push('GITHUB_CLIENT_SECRET');
  if (!config.sessionSecret || config.sessionSecret.length < 32) missing.push('SESSION_SECRET (min 32 chars)');
  if (!config.repos || !config.repos.length) missing.push('ALLOWED_REPOS');
  if (!Number.isFinite(config.port) || config.port <= 0) missing.push('PORT');
  return missing;
}

// ---------- helpers ----------

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch (_) {
      out[key] = val;
    }
  }
  return out;
}

function serializeCookie(name, value, opts) {
  opts = opts || {};
  let out = `${name}=${encodeURIComponent(String(value || ''))}; Path=${opts.path || '/'}; HttpOnly; SameSite=${opts.sameSite || 'Lax'}`;
  if (typeof opts.maxAge === 'number') out += `; Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`;
  if (opts.secure) out += '; Secure';
  return out;
}

function deriveKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptSession(session, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

function decryptSession(value, secret) {
  try {
    const parts = String(value || '').split('.');
    if (parts.length !== 3) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(parts[0], 'base64url'));
    decipher.setAuthTag(Buffer.from(parts[1], 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64url')), decipher.final()]).toString('utf8');
    const session = JSON.parse(plain);
    if (!session || typeof session !== 'object' || typeof session.login !== 'string' || typeof session.token !== 'string') return null;
    return session;
  } catch (_) {
    return null;
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function findAllowedRepo(config, raw) {
  const wanted = String(raw || '').trim().toLowerCase();
  if (!wanted) return null;
  return config.repos.find((r) => r.toLowerCase() === wanted) || null;
}

function isAllowedLogin(config, login) {
  if (!config.allowedLogins || !config.allowedLogins.length) return true;
  return config.allowedLogins.includes(String(login || '').toLowerCase());
}

function minimalUser(u) {
  if (!u || !u.login) return null;
  return {
    login: u.login,
    avatar_url: u.avatar_url || '',
    html_url: u.html_url || `https://github.com/${u.login}`,
    type: u.type || 'User',
  };
}

function cleanMdInline(value) {
  return String(value || '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function parseArticleAnalysis(markdown) {
  const phasesByNumber = {};
  const priorityByNumber = {};
  const summaryByNumber = {};
  const detailsByNumber = {};
  const phaseTitles = {};
  const lines = String(markdown || '').split(/\r?\n/);

  for (const line of lines) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 6) continue;
    const m = cells[0].match(/`?#(\d+)`?/);
    if (!m) continue;
    const num = Number(m[1]);
    const phaseText = cells[3] || '';
    if (/faz/i.test(phaseText)) {
      const nums = (phaseText.match(/\d+/g) || []).map(Number);
      phasesByNumber[num] = Array.from(new Set(nums)).sort((a, b) => a - b).map((n) => `Phase ${n}`);
    }
    const prioClean = (cells[5] || '').replace(/\*/g, '');
    const pm2 = prioClean.match(/\bP[012]\b/);
    if (pm2) priorityByNumber[num] = pm2[0];
    summaryByNumber[num] = {
      phaseLabel: cleanMdInline(phaseText),
      decision: cleanMdInline(cells[4] || ''),
      priorityLabel: cleanMdInline(cells[5] || ''),
      reason: cleanMdInline(cells[6] || ''),
    };
  }

  let currentNums = [];
  let currentSections = [];
  let currentSection = null;
  const finishHeading = () => {
    if (!currentNums.length) return;
    const sections = currentSections
      .map((sec) => ({ heading: sec.heading, body: sec.lines.join('\n').trim() }))
      .filter((sec) => sec.heading || sec.body);
    if (sections.length) {
      for (const n of currentNums) detailsByNumber[n] = sections.map((sec) => ({ ...sec }));
    }
    currentNums = [];
    currentSections = [];
    currentSection = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    const faz = line.match(/^###\s+FAZ\s+(\d+)\s+[—–-]\s+(.+)$/i);
    if (faz) {
      finishHeading();
      phaseTitles[`Phase ${faz[1]}`] = cleanMdInline(faz[2]);
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      finishHeading();
      const h4 = line.match(/^####\s+(.*)$/);
      if (h4) {
        const nums = [];
        const re = /#(\d+)/g;
        let hm;
        let guard = 0;
        while ((hm = re.exec(h4[1])) && guard < 20) {
          const n = Number(hm[1]);
          if (n > 0) nums.push(n);
          guard += 1;
        }
        currentNums = Array.from(new Set(nums));
        currentSections = [];
        currentSection = null;
      }
      continue;
    }
    if (!currentNums.length) continue;
    const top = line.match(/^-\s+\*\*(.+?):\*\*\s*(.*)$/);
    if (top) {
      currentSection = { heading: cleanMdInline(top[1]), lines: [] };
      if (top[2].trim()) currentSection.lines.push(top[2].trim());
      currentSections.push(currentSection);
      continue;
    }
    if (currentSection && line.trim()) {
      const cleaned = line.replace(/^\s{2,}/, '').replace(/^-\s+/, '- ').trim();
      if (cleaned) currentSection.lines.push(cleaned);
    }
  }
  finishHeading();
  return { phasesByNumber, priorityByNumber, summaryByNumber, detailsByNumber, phaseTitles };
}

function baseHeaders(config, extra) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (config && config.secure) headers['Strict-Transport-Security'] = 'max-age=15552000; includeSubDomains';
  return Object.assign(headers, extra || {});
}

function addCookie(res, cookie) {
  if (!res._tpCookies) res._tpCookies = [];
  res._tpCookies.push(cookie);
}

function send(res, config, status, body, headers) {
  const finalHeaders = baseHeaders(config, headers);
  if (res._tpCookies && res._tpCookies.length) {
    finalHeaders['Set-Cookie'] = res._tpCookies;
  }
  res.writeHead(status, finalHeaders);
  if (body === null || body === undefined) res.end();
  else res.end(body);
}

function sendJson(res, config, status, payload) {
  send(res, config, status, JSON.stringify(payload), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

function redirect(res, config, location) {
  send(res, config, 302, null, {
    Location: location,
    'Cache-Control': 'no-store',
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error('İstek çok büyük.');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (_) {
        const err = new Error('Geçersiz JSON.');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function allowedBaseUrls(config) {
  const list = [];
  const add = (value) => {
    const normalized = String(value || '').trim().replace(/\/+$/, '');
    if (normalized && !list.includes(normalized)) list.push(normalized);
  };
  add(config && config.baseUrl);
  const extras = (config && Array.isArray(config.altBaseUrls)) ? config.altBaseUrls : [];
  for (const extra of extras) add(extra);
  return list;
}

function requestBaseUrl(req, config) {
  const urls = allowedBaseUrls(config);
  const host = String((req && req.headers && req.headers.host) || '').trim().toLowerCase();
  if (host) {
    for (const candidate of urls) {
      try {
        if (new URL(candidate).host.toLowerCase() === host) return candidate;
      } catch (_) {}
    }
  }
  return urls[0] || '';
}

function sameOrigin(req, config) {
  const urls = allowedBaseUrls(config);
  const origin = req.headers.origin;
  if (origin) return urls.includes(String(origin).replace(/\/+$/, ''));
  const referer = String(req.headers.referer || '');
  if (!referer) return false;
  return urls.some((u) => referer === u || referer.startsWith(`${u}/`));
}

// ---------- GitHub ----------

async function tokenRequest(config, params) {
  const res = await fetch(`${GITHUB_WEB}/login/oauth/access_token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify(params),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  return { ok: res.ok, data };
}

async function gh(token, method, apiPath, body) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
    Authorization: `Bearer ${token}`,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(GITHUB_API + apiPath, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (_) {
    const err = new Error('GitHub’a ulaşılamadı.');
    err.status = 502;
    throw err;
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (_) { data = null; }
  }
  if (!res.ok) {
    const err = new Error((data && data.message) || `GitHub API ${res.status}`);
    err.status = res.status;
    err.github = data;
    throw err;
  }
  return data;
}

async function ghText(token, apiPath) {
  const headers = {
    Accept: 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
    Authorization: `Bearer ${token}`,
  };
  let res;
  try {
    res = await fetch(GITHUB_API + apiPath, { headers });
  } catch (_) {
    const err = new Error('GitHub’a ulaşılamadı.');
    err.status = 502;
    throw err;
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = '';
    try { const j = JSON.parse(text); msg = j && j.message ? j.message : ''; } catch (_) {}
    const err = new Error(msg || `GitHub API ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return text;
}

function sessionFromToken(base, tokenData) {
  const now = Date.now();
  const session = Object.assign({}, base, {
    token: tokenData.access_token,
    refreshToken: tokenData.refresh_token || base.refreshToken || '',
    tokenExpiresAt: tokenData.expires_in ? now + Number(tokenData.expires_in) * 1000 : 0,
    refreshExpiresAt: tokenData.refresh_token_expires_in
      ? now + Number(tokenData.refresh_token_expires_in) * 1000
      : (base.refreshExpiresAt || 0),
  });
  return session;
}

async function refreshSession(session, config) {
  if (!session.refreshToken) return null;
  if (session.refreshExpiresAt && Date.now() > session.refreshExpiresAt - 60000) return null;
  if (session.refreshExpiresAt === 0 && !session.refreshToken) return null;
  let result;
  try {
    result = await tokenRequest(config, {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
    });
  } catch (_) {
    return null;
  }
  if (!result.data || !result.data.access_token) return null;
  return sessionFromToken(session, result.data);
}

function setSessionCookie(res, config, session) {
  const value = encryptSession(session, config.sessionSecret);
  addCookie(res, serializeCookie(SESSION_COOKIE, value, {
    maxAge: config.sessionDays * 24 * 3600,
    secure: config.secure,
    path: '/',
  }));
}

function clearSessionCookie(res, config) {
  addCookie(res, serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: config.secure, path: '/' }));
}

async function getValidSession(req, res, config) {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return null;
  let session = decryptSession(raw, config.sessionSecret);
  if (!session) {
    clearSessionCookie(res, config);
    return null;
  }
  const now = Date.now();
  if (session.expiresAt && now > session.expiresAt) {
    clearSessionCookie(res, config);
    return null;
  }
  if (session.tokenExpiresAt && now > session.tokenExpiresAt - 120000) {
    const refreshed = await refreshSession(session, config);
    if (!refreshed) {
      clearSessionCookie(res, config);
      return null;
    }
    session = refreshed;
    setSessionCookie(res, config, session);
  }
  return session;
}

async function fetchOpenIssues(token, repo) {
  const all = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = await gh(token, 'GET', `/repos/${repo}/issues?state=all&per_page=100&sort=updated&direction=desc&page=${page}`);
    if (!Array.isArray(batch)) break;
    for (const item of batch) {
      if (item && !item.pull_request) all.push(item);
    }
    if (batch.length < 100) break;
  }
  return all;
}

async function fetchRoster(token, repo) {
  try {
    const collab = await gh(token, 'GET', `/repos/${repo}/collaborators?per_page=100&affiliation=all`);
    if (Array.isArray(collab) && collab.length) {
      return collab.map(minimalUser).filter(Boolean);
    }
  } catch (_) {}
  const out = [];
  const seen = new Set();
  const add = (u) => {
    if (!u || !u.login) return;
    if (u.type === 'Bot' || /\[bot\]$/i.test(u.login)) return;
    const key = u.login.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(minimalUser(u));
  };
  const results = await Promise.allSettled([
    gh(token, 'GET', `/repos/${repo}/assignees?per_page=100`),
    gh(token, 'GET', `/repos/${repo}/contributors?per_page=100`),
  ]);
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) r.value.forEach(add);
  }
  return out;
}

// ---------- handlers ----------

async function handleMe(req, res, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { authenticated: false });
  let authFailed = false;
  const checks = await Promise.all(config.repos.map(async (repo) => {
    try {
      await gh(session.token, 'GET', `/repos/${repo}`);
      return repo;
    } catch (err) {
      if (err.status === 401) authFailed = true;
      return null;
    }
  }));
  const accessible = checks.filter(Boolean);
  if (authFailed && !accessible.length) {
    clearSessionCookie(res, config);
    return sendJson(res, config, 401, { authenticated: false });
  }
  const defaultRepo = config.defaultRepo && config.repos.includes(config.defaultRepo)
    ? config.defaultRepo
    : (config.repos[0] || '');
  return sendJson(res, config, 200, {
    authenticated: true,
    viewer: { login: session.login, name: session.name, avatar_url: session.avatar_url },
    repos: accessible,
    defaultRepo,
  });
}

async function handleBoard(req, res, url, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  const repo = findAllowedRepo(config, url.searchParams.get('repo') || config.articleDocsRepo);
  if (!repo) return sendJson(res, config, 403, { error: 'Bu proje panelde tanımlı değil.' });
  try {
    const meta = await gh(session.token, 'GET', `/repos/${repo}`);
    const [issues, comments, roster, commits, pullRequests] = await Promise.all([
      fetchOpenIssues(session.token, repo),
      gh(session.token, 'GET', `/repos/${repo}/issues/comments?sort=updated&direction=desc&per_page=100`).catch(() => []),
      fetchRoster(session.token, repo).catch(() => []),
      gh(session.token, 'GET', `/repos/${repo}/commits?per_page=1`).catch(() => []),
      gh(session.token, 'GET', `/repos/${repo}/pulls?state=all&per_page=30&sort=updated&direction=desc`).catch(() => []),
    ]);
    const pulls = Array.isArray(pullRequests) ? pullRequests.map((pr) => ({
      number: pr.number,
      title: String(pr.title || ''),
      state: pr.state || 'open',
      draft: Boolean(pr.draft),
      merged_at: pr.merged_at || null,
      created_at: pr.created_at || '',
      updated_at: pr.updated_at || '',
      html_url: pr.html_url || '',
      body: String(pr.body || ''),
      user: minimalUser(pr.user),
      assignees: (Array.isArray(pr.assignees) ? pr.assignees : []).map(minimalUser).filter(Boolean),
      labels: (Array.isArray(pr.labels) ? pr.labels : []).map((l) => ({ name: typeof l === 'string' ? l : l.name })).filter((l) => l.name),
      head: { ref: (pr.head && pr.head.ref) || '' },
      base: { ref: (pr.base && pr.base.ref) || '' },
      comments: Number(pr.comments || 0),
    })) : [];
    return sendJson(res, config, 200, {
      repo,
      meta: {
        full_name: meta.full_name || repo,
        default_branch: meta.default_branch || 'main',
        html_url: meta.html_url || `https://github.com/${repo}`,
        permissions: meta.permissions && typeof meta.permissions === 'object' ? meta.permissions : null,
      },
      issues: Array.isArray(issues) ? issues : [],
      pullRequests: pulls,
      comments: Array.isArray(comments) ? comments : [],
      roster: Array.isArray(roster) ? roster : [],
      commits: Array.isArray(commits) ? commits : [],
      syncedAt: new Date().toISOString(),
    });
  } catch (err) {
    return sendGitHubError(res, config, err);
  }
}

async function handleUser(req, res, login, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  if (!LOGIN_RE.test(login)) return sendJson(res, config, 400, { error: 'Geçersiz kullanıcı adı.' });
  const key = login.toLowerCase();
  const cached = config.nameCache && config.nameCache.get(key);
  const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
  if (cached && Date.now() - cached.at < MAX_AGE) {
    return sendJson(res, config, 200, cached.data);
  }
  try {
    const u = await gh(session.token, 'GET', `/users/${encodeURIComponent(login)}`);
    const data = { login: u.login || login, name: u.name || u.login || login, avatar_url: u.avatar_url || '' };
    if (config.nameCache) config.nameCache.set(key, { at: Date.now(), data });
    return sendJson(res, config, 200, data);
  } catch (err) {
    return sendGitHubError(res, config, err);
  }
}

function validateClaimBody(body) {
  const note = String(body.note == null ? '' : body.note).trim().slice(0, 220);
  const number = Number(body.number);
  if (!Number.isInteger(number) || number <= 0 || number > 1000000) {
    return { error: 'Geçersiz görev numarası.' };
  }
  return { number, note, repo: String(body.repo || '') };
}

async function handleClaim(req, res, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  if (!sameOrigin(req, config)) return sendJson(res, config, 403, { error: 'Geçersiz istek kaynağı.' });
  const ctype = String(req.headers['content-type'] || '');
  if (!ctype.toLowerCase().startsWith('application/json')) {
    return sendJson(res, config, 415, { error: 'JSON içerik tipi gerekli.' });
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, config, err.status || 400, { error: err.message || 'Geçersiz istek.' });
  }
  const input = validateClaimBody(body);
  if (input.error) return sendJson(res, config, 400, { error: input.error });
  const repo = findAllowedRepo(config, input.repo);
  if (!repo) return sendJson(res, config, 403, { error: 'Bu proje panelde tanımlı değil.' });
  const number = input.number;
  try {
    const issue = await gh(session.token, 'GET', `/repos/${repo}/issues/${number}`);
    if (!issue || issue.pull_request) return sendJson(res, config, 400, { error: 'Bu bir issue değil.' });
    if (issue.state !== 'open') return sendJson(res, config, 409, { error: 'Bu görev kapalı.' });
    const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean).map((l) => String(l).toLowerCase());
    if (labels.includes('blocked') || labels.includes('status:blocked')) {
      return sendJson(res, config, 409, { error: 'Bloklu görev claim edilemez.' });
    }
    const assignees = Array.isArray(issue.assignees) ? issue.assignees : [];
    if (assignees.length) {
      const who = assignees[0] && assignees[0].login;
      if (who && who.toLowerCase() === session.login.toLowerCase()) {
        return sendJson(res, config, 409, { error: `Bu görev zaten sende (@${who}).` });
      }
      return sendJson(res, config, 409, { error: `Bu görev zaten @${who || 'başka biri'} tarafından alınmış.` });
    }
    const note = input.note;
    const commentBody = `Claiming: ${note || 'I will take this task.'}`;
    await gh(session.token, 'POST', `/repos/${repo}/issues/${number}/comments`, { body: commentBody });
    let assigned = false;
    let warning = '';
    try {
      await gh(session.token, 'POST', `/repos/${repo}/issues/${number}/assignees`, { assignees: [session.login] });
      assigned = true;
    } catch (err) {
      if (err.status === 401) return sendGitHubError(res, config, err);
      warning = 'Yorum eklendi ama assignee eklenemedi (repo yazma yetkisi gerekebilir).';
    }
    return sendJson(res, config, 200, { ok: true, assigned, warning });
  } catch (err) {
    return sendGitHubError(res, config, err);
  }
}

function sendGitHubError(res, config, err) {
  const status = err.status || 502;
  if (status === 401) {
    clearSessionCookie(res, config);
    return sendJson(res, config, 401, { error: 'GitHub oturumu geçersiz. Tekrar giriş yap.' });
  }
  if (status === 403) {
    return sendJson(res, config, 403, { error: 'Bu işlem için GitHub yetkiniz yok. Repoda en az Triage/Write yetkisi gerekir.' });
  }
  if (status === 404) {
    return sendJson(res, config, 404, { error: 'Repo veya görev bulunamadı ya da erişim yok.' });
  }
  if (status === 422) {
    return sendJson(res, config, 422, { error: 'GitHub isteği reddetti (kullanıcı repoya atanamıyor olabilir).' });
  }
  if (status === 502) {
    return sendJson(res, config, 502, { error: 'GitHub’a ulaşılamadı.' });
  }
  return sendJson(res, config, status >= 400 && status < 600 ? status : 502, { error: 'GitHub isteği başarısız oldu.' });
}

async function handleArticles(req, res, url, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  if (!config.articleRepo) return sendJson(res, config, 503, { error: 'Makale reposu yapılandırılmamış.' });
  const repo = findAllowedRepo(config, url.searchParams.get('repo'));
  if (!repo) return sendJson(res, config, 403, { error: 'Bu proje panelde tanımlı değil.' });
  try {
    const [articlesText, analysisText] = await Promise.all([
      ghText(session.token, `/repos/${config.articleRepo}/contents/data/articles.json`),
      ghText(session.token, `/repos/${repo}/contents/${encodeURI(config.articleDocsPath)}`).catch(() => ''),
    ]);
    let parsed;
    try { parsed = JSON.parse(articlesText); } catch (_) {
      return sendJson(res, config, 502, { error: 'Makale verisi okunamadı.' });
    }
    const map = (parsed && parsed.articles && typeof parsed.articles === 'object') ? parsed.articles : {};
    const analysis = parseArticleAnalysis(analysisText);
    const hasPlan = Object.keys(analysis.phasesByNumber).length > 0;
    const prioOrder = { P0: 0, P1: 1, P2: 2 };
    const articles = [];
    for (const raw of Object.values(map)) {
      if (!raw || typeof raw !== 'object') continue;
      const num = Number(raw.issue_number || 0);
      const phases = analysis.phasesByNumber[num] || [];
      const pdfPath = String(raw.pdf_path || '');
      const summary = analysis.summaryByNumber[num] || {};
      const guide = analysis.detailsByNumber[num] || [];
      articles.push({
        number: num,
        title: String(raw.title || ''),
        authors: String(raw.authors || ''),
        venue: String(raw.venue || ''),
        year: String(raw.year || ''),
        url: String(raw.url || raw.issue_url || ''),
        arxiv_id: String(raw.arxiv_id || ''),
        issue_url: String(raw.issue_url || `https://github.com/${config.articleRepo}/issues/${num}`),
        pdf_path: pdfPath,
        pdf_url: pdfPath ? `https://github.com/${config.articleRepo}/blob/main/${encodeURI(pdfPath)}` : '',
        labels: Array.isArray(raw.labels) ? raw.labels : [],
        priority: String(raw.priority || ''),
        priority_code: analysis.priorityByNumber[num] || '',
        decision: summary.decision || '',
        reason: summary.reason || '',
        phase_label: summary.phaseLabel || '',
        guide,
        assigned_to: Array.isArray(raw.assigned_to) ? raw.assigned_to : [],
        read_by: raw.read_by && typeof raw.read_by === 'object' ? raw.read_by : {},
        state: String(raw.state || 'open'),
        phases,
        required: phases.length > 0,
      });
    }
    articles.sort((a, b) => {
      const d = (prioOrder[a.priority_code] ?? 9) - (prioOrder[b.priority_code] ?? 9);
      if (d) return d;
      return Number(a.number) - Number(b.number);
    });
    return sendJson(res, config, 200, {
      repo,
      hasPlan,
      articles,
      phases: ['Phase 0', 'Phase 1', 'Phase 2', 'Phase 3'],
      phaseTitles: analysis.phaseTitles || {},
      syncedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err.status === 404) {
      return sendJson(res, config, 404, { error: `Makale reposuna erişilemedi. GitHub App kurulumuna ${config.articleRepo} reposunu ekle.` });
    }
    return sendGitHubError(res, config, err);
  }
}

async function handleArticleRead(req, res, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  if (!sameOrigin(req, config)) return sendJson(res, config, 403, { error: 'Geçersiz istek kaynağı.' });
  const ctype = String(req.headers['content-type'] || '');
  if (!ctype.toLowerCase().startsWith('application/json')) return sendJson(res, config, 415, { error: 'JSON içerik tipi gerekli.' });
  let body;
  try { body = await readJsonBody(req); } catch (err) { return sendJson(res, config, err.status || 400, { error: err.message }); }
  const number = Number(body.number);
  if (!Number.isInteger(number) || number <= 0 || number > 1000000) return sendJson(res, config, 400, { error: 'Geçersiz makale numarası.' });
  const read = Boolean(body.read);
  if (!config.articleRepo) return sendJson(res, config, 503, { error: 'Makale reposu yapılandırılmamış.' });
  try {
    const issue = await gh(session.token, 'GET', `/repos/${config.articleRepo}/issues/${number}`);
    if (!issue || issue.pull_request) return sendJson(res, config, 400, { error: 'Bu bir makale issue’su değil.' });
    const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean).map((l) => String(l).toLowerCase());
    if (!labels.includes('paper')) return sendJson(res, config, 400, { error: 'Bu issue bir makale kaydı değil.' });
    await gh(session.token, 'POST', `/repos/${config.articleRepo}/issues/${number}/comments`, { body: read ? '/read' : '/unread' });
    return sendJson(res, config, 200, { ok: true, number, read });
  } catch (err) {
    if (err.status === 404) {
      return sendJson(res, config, 404, { error: `Makale reposuna erişilemedi. GitHub App kurulumuna ${config.articleRepo} reposunu ekle.` });
    }
    return sendGitHubError(res, config, err);
  }
}

async function handleAssign(req, res, config) {
  const session = await getValidSession(req, res, config);
  if (!session) return sendJson(res, config, 401, { error: 'Oturum sona erdi. Tekrar giriş yap.' });
  if (!sameOrigin(req, config)) return sendJson(res, config, 403, { error: 'Geçersiz istek kaynağı.' });
  const ctype = String(req.headers['content-type'] || '');
  if (!ctype.toLowerCase().startsWith('application/json')) return sendJson(res, config, 415, { error: 'JSON içerik tipi gerekli.' });
  let body;
  try { body = await readJsonBody(req); } catch (err) { return sendJson(res, config, err.status || 400, { error: err.message }); }
  const repo = findAllowedRepo(config, body.repo);
  if (!repo) return sendJson(res, config, 403, { error: 'Bu proje panelde tanımlı değil.' });
  const number = Number(body.number);
  if (!Number.isInteger(number) || number <= 0 || number > 1000000) return sendJson(res, config, 400, { error: 'Geçersiz görev numarası.' });
  let desired;
  if (Array.isArray(body.assignees)) {
    const seen = new Set();
    desired = [];
    for (const item of body.assignees) {
      const login = String(item || '').trim();
      if (!LOGIN_RE.test(login)) return sendJson(res, config, 400, { error: 'Geçersiz kullanıcı adı.' });
      const key = login.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      desired.push(login);
    }
    if (desired.length > 30) return sendJson(res, config, 400, { error: 'Çok fazla assignee.' });
  } else {
    const assignee = String(body.assignee || '').trim();
    if (!LOGIN_RE.test(assignee)) return sendJson(res, config, 400, { error: 'Geçersiz kullanıcı adı.' });
    desired = [assignee];
  }
  const note = String(body.note == null ? '' : body.note).trim().slice(0, 220);
  try {
    const issue = await gh(session.token, 'GET', `/repos/${repo}/issues/${number}`);
    if (!issue || issue.pull_request) return sendJson(res, config, 400, { error: 'Bu bir issue değil.' });
    if (issue.state !== 'open') return sendJson(res, config, 409, { error: 'Bu görev kapalı.' });
    const current = (Array.isArray(issue.assignees) ? issue.assignees : []).map((a) => a && a.login).filter(Boolean);
    const currentKeys = new Set(current.map((login) => login.toLowerCase()));
    const desiredKeys = new Set(desired.map((login) => login.toLowerCase()));
    const added = desired.filter((login) => !currentKeys.has(login.toLowerCase()));
    const removed = current.filter((login) => !desiredKeys.has(login.toLowerCase()));
    if (!added.length && !removed.length) {
      return sendJson(res, config, 200, { ok: true, assignees: current, added: [], removed: [], unchanged: true });
    }
    let commented = false;
    if (added.some((login) => login.toLowerCase() === session.login.toLowerCase())) {
      await gh(session.token, 'POST', `/repos/${repo}/issues/${number}/comments`, {
        body: `Claiming: ${note || 'I will take this task.'}`,
      });
      commented = true;
    }
    const assignedLogins = desired.map((login) => {
      const existing = current.find((c) => c.toLowerCase() === login.toLowerCase());
      return existing || login;
    });
    await gh(session.token, 'PATCH', `/repos/${repo}/issues/${number}`, { assignees: assignedLogins });
    return sendJson(res, config, 200, { ok: true, assignees: assignedLogins, added, removed, commented });
  } catch (err) {
    return sendGitHubError(res, config, err);
  }
}

async function handleLogin(req, res, config) {
  const baseUrl = requestBaseUrl(req, config);
  const state = crypto.randomBytes(24).toString('base64url');
  addCookie(res, serializeCookie(STATE_COOKIE, state, {
    maxAge: 600,
    secure: config.secure,
    path: '/auth',
  }));
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: `${baseUrl}/auth/github/callback`,
    state,
  });
  if (config.scope) params.set('scope', config.scope);
  return redirect(res, config, `${GITHUB_WEB}/login/oauth/authorize?${params.toString()}`);
}

async function handleCallback(req, res, url, config) {
  const baseUrl = requestBaseUrl(req, config);
  const cookies = parseCookies(req.headers.cookie);
  const cookieState = cookies[STATE_COOKIE] || '';
  addCookie(res, serializeCookie(STATE_COOKIE, '', { maxAge: 0, secure: config.secure, path: '/auth' }));
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  if (error || !code || !cookieState || !safeEqual(state, cookieState)) {
    return redirect(res, config, '/?login=failed');
  }
  let result;
  try {
    result = await tokenRequest(config, {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: `${baseUrl}/auth/github/callback`,
    });
  } catch (_) {
    return redirect(res, config, '/?login=failed');
  }
  if (!result.data || !result.data.access_token) {
    return redirect(res, config, '/?login=failed');
  }
  const token = result.data.access_token;
  let user;
  try {
    user = await gh(token, 'GET', '/user');
  } catch (_) {
    return redirect(res, config, '/?login=failed');
  }
  if (!user || !user.login) return redirect(res, config, '/?login=failed');
  if (!isAllowedLogin(config, user.login)) return redirect(res, config, '/?login=forbidden');
  let hasAccess = false;
  let authFailed = false;
  for (const repo of config.repos) {
    try {
      await gh(token, 'GET', `/repos/${repo}`);
      hasAccess = true;
      break;
    } catch (err) {
      if (err.status === 401) authFailed = true;
    }
  }
  if (authFailed) return redirect(res, config, '/?login=failed');
  if (!hasAccess) return redirect(res, config, '/?login=forbidden');
  const now = Date.now();
  const baseSession = {
    v: 1,
    login: user.login,
    name: user.name || user.login,
    avatar_url: user.avatar_url || '',
    expiresAt: now + config.sessionDays * 24 * 3600 * 1000,
  };
  const session = sessionFromToken(baseSession, result.data);
  setSessionCookie(res, config, session);
  return redirect(res, config, '/');
}

async function handleLogout(req, res, config) {
  if (!sameOrigin(req, config)) return sendJson(res, config, 403, { error: 'Geçersiz istek kaynağı.' });
  clearSessionCookie(res, config);
  return sendJson(res, config, 200, { ok: true });
}

function serveStatic(req, res, pathname, config) {
  if (pathname === '/favicon.ico') {
    return send(res, config, 204, null, { 'Cache-Control': 'public, max-age=86400' });
  }
  if (pathname === '/robots.txt') {
    return send(res, config, 200, 'User-agent: *\nDisallow: /\n', {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    });
  }
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return false;
  let buf;
  try {
    buf = fs.readFileSync(path.join(ROOT, entry.file));
  } catch (_) {
    send(res, config, 500, 'Sunucu hatası', { 'Content-Type': 'text/plain; charset=utf-8' });
    return true;
  }
  const headers = {
    'Content-Type': entry.type,
    'Cache-Control': 'no-cache',
  };
  if (entry.type.startsWith('text/html')) headers['Content-Security-Policy'] = CSP;
  send(res, config, 200, buf, headers);
  return true;
}

async function handleRequest(req, res, config) {
  let url;
  try {
    url = new URL(req.url, config.baseUrl);
  } catch (_) {
    return sendJson(res, config, 400, { error: 'Geçersiz istek.' });
  }
  const method = req.method || 'GET';
  const pathname = url.pathname;

  try {
    if (pathname === '/healthz' && method === 'GET') {
      return sendJson(res, config, 200, { ok: true });
    }
    if (pathname === '/auth/github' && method === 'GET') {
      return await handleLogin(req, res, config);
    }
    if (pathname === '/auth/github/callback' && method === 'GET') {
      return await handleCallback(req, res, url, config);
    }
    if (pathname === '/api/me' && method === 'GET') {
      return await handleMe(req, res, config);
    }
    if (pathname === '/api/board' && method === 'GET') {
      return await handleBoard(req, res, url, config);
    }
    if (pathname === '/api/claim' && method === 'POST') {
      return await handleClaim(req, res, config);
    }
    if (pathname === '/api/assign' && method === 'POST') {
      return await handleAssign(req, res, config);
    }
    if (pathname === '/api/articles' && method === 'GET') {
      return await handleArticles(req, res, url, config);
    }
    if (pathname === '/api/article-read' && method === 'POST') {
      return await handleArticleRead(req, res, config);
    }
    if (pathname === '/api/auth/logout' && method === 'POST') {
      return await handleLogout(req, res, config);
    }
    const userMatch = pathname.match(/^\/api\/users\/([^/]+)$/);
    if (userMatch && method === 'GET') {
      return await handleUser(req, res, decodeURIComponent(userMatch[1]), config);
    }
    if (method === 'GET' || method === 'HEAD') {
      if (serveStatic(req, res, pathname, config)) return;
      return send(res, config, 404, 'Bulunamadı', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    return sendJson(res, config, 405, { error: 'Yöntem desteklenmiyor.' });
  } catch (err) {
    if (err && err.status === 401) return sendGitHubError(res, config, err);
    return sendJson(res, config, 500, { error: 'Sunucu hatası.' });
  }
}

function createServer(config) {
  return http.createServer((req, res) => {
    handleRequest(req, res, config).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Sunucu hatası.' }));
      } else {
        res.end();
      }
    });
  });
}

if (require.main === module) {
  const config = loadConfig(process.env);
  const missing = validateConfig(config);
  if (missing.length) {
    console.error(`Eksik yapılandırma: ${missing.join(', ')}`);
    process.exit(1);
  }
  const server = createServer(config);
  server.listen(config.port, '0.0.0.0', () => {
    console.log(`task-picker listening on :${config.port}`);
  });
}

module.exports = {
  loadConfig,
  validateConfig,
  normalizeRepo,
  parseRepos,
  parseLogins,
  parseArticleAnalysis,
  parseCookies,
  serializeCookie,
  encryptSession,
  decryptSession,
  findAllowedRepo,
  isAllowedLogin,
  allowedBaseUrls,
  requestBaseUrl,
  sameOrigin,
  validateClaimBody,
  minimalUser,
  createServer,
};
