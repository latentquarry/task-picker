/* task-picker — minimal browser-only GitHub task board. No dependencies, no build step. */
(function () {
  'use strict';

  const Core = window.TaskPickerCore;
  const API = 'https://api.github.com';
  const LS = {
    projects: 'tp.projects.v1',
    active: 'tp.active.v1',
    token: 'tp.token.v1',
    names: 'tp.names.v1',
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const state = {
    token: '',
    projects: [],
    activeRepo: '',
    viewer: null,
    names: {},
    data: null,
    loading: false,
    error: null,
    onboardingError: '',
    drawerNumber: null,
    syncSeq: 0,
    lastCommit: null,
  };

  function safeGet(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val == null ? fallback : JSON.parse(val);
    } catch (_) {
      return fallback;
    }
  }
  function safeSet(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }
  function safeGetStr(key) {
    try { return localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }
  function safeSetStr(key, value) {
    try { localStorage.setItem(key, value); } catch (_) {}
  }
  function safeRemove(key) {
    try { localStorage.removeItem(key); } catch (_) {}
  }

  function loadState() {
    state.token = safeGetStr(LS.token) || '';
    state.projects = (safeGet(LS.projects, []) || []).filter((r) => typeof r === 'string' && r.includes('/'));
    state.activeRepo = safeGetStr(LS.active) || '';
    if (!state.projects.includes(state.activeRepo)) state.activeRepo = state.projects[0] || '';
    const cachedNames = safeGet(LS.names, {}) || {};
    state.names = typeof cachedNames === 'object' ? cachedNames : {};
  }

  async function loadConfig() {
    try {
      const res = await fetch('./config.json', { cache: 'no-store' });
      if (!res.ok) return;
      const cfg = await res.json();
      if (Array.isArray(cfg.projects)) {
        for (const item of cfg.projects) {
          const repo = typeof item === 'string' ? item : item && item.repo;
          const norm = normalizeRepoInput(repo || '');
          if (norm && !state.projects.includes(norm)) state.projects.push(norm);
        }
      }
      const def = normalizeRepoInput(cfg.default_project || '');
      if (def && !state.activeRepo) state.activeRepo = def;
      if (state.activeRepo && !state.projects.includes(state.activeRepo)) {
        state.projects.unshift(state.activeRepo);
      }
    } catch (_) {}
  }

  function normalizeRepoInput(raw) {
    let s = String(raw || '').trim();
    s = s.replace(/^https?:\/\/github\.com\//i, '').replace(/^github\.com\//i, '');
    s = s.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    const parts = s.split('/').filter(Boolean);
    if (parts.length < 2) return '';
    const repo = `${parts[0]}/${parts[1]}`;
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? repo : '';
  }

  function persistProjects() {
    safeSet(LS.projects, state.projects);
    safeSetStr(LS.active, state.activeRepo);
  }

  function setToken(token) {
    state.token = String(token || '').trim();
    if (state.token) safeSetStr(LS.token, state.token);
    else safeRemove(LS.token);
    state.viewer = null;
  }

  async function api(path, opts) {
    opts = opts || {};
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(API + path, {
        method: opts.method || 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      const err = new Error('GitHub’a ulaşılamadı. İnternet bağlantını kontrol et.');
      err.network = true;
      throw err;
    }
    if (!res.ok) {
      let msg = '';
      try {
        const j = await res.json();
        msg = j && j.message ? j.message : '';
      } catch (_) {}
      const err = new Error(msg || `GitHub API ${res.status}`);
      err.status = res.status;
      if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') err.rateLimited = true;
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function fetchViewer() {
    if (!state.token) { state.viewer = null; return; }
    try {
      const u = await api('/user');
      state.viewer = { login: u.login, avatar_url: u.avatar_url || '', name: u.name || u.login };
    } catch (_) {
      state.viewer = null;
    }
  }

  async function fetchOpenIssues(repo) {
    const all = [];
    for (let page = 1; page <= 5; page += 1) {
      const batch = await api(`/repos/${repo}/issues?state=open&per_page=100&sort=updated&direction=desc&page=${page}`);
      if (!Array.isArray(batch)) break;
      for (const item of batch) if (item && !item.pull_request) all.push(item);
      if (batch.length < 100) break;
    }
    return all;
  }

  async function fetchRoster(repo) {
    try {
      const collab = await api(`/repos/${repo}/collaborators?per_page=100&affiliation=all`);
      if (Array.isArray(collab) && collab.length) return collab;
    } catch (_) {}
    const out = [];
    const seen = new Set();
    const add = (u) => {
      if (!u || !u.login || Core.isBot(u)) return;
      const k = u.login.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push(u);
    };
    const results = await Promise.allSettled([
      api(`/repos/${repo}/assignees?per_page=100`),
      api(`/repos/${repo}/contributors?per_page=100`),
    ]);
    for (const r of results) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) r.value.forEach(add);
    }
    return out;
  }

  async function ensureNames(logins) {
    const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const unique = [];
    const seen = new Set();
    for (const l of logins || []) {
      if (!l) continue;
      const k = l.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      unique.push(l);
    }
    const missing = unique.filter((login) => {
      const rec = state.names[login.toLowerCase()];
      return !rec || !rec.fetchedAt || now - rec.fetchedAt > MAX_AGE || !rec.name;
    }).slice(0, 20);
    if (missing.length) {
      const results = await Promise.allSettled(
        missing.map((login) => api(`/users/${encodeURIComponent(login)}`))
      );
      results.forEach((r, idx) => {
        if (r.status === 'fulfilled' && r.value) {
          const login = missing[idx];
          state.names[login.toLowerCase()] = {
            name: r.value.name || r.value.login || login,
            avatar_url: r.value.avatar_url || '',
            fetchedAt: Date.now(),
          };
        }
      });
      safeSet(LS.names, state.names);
    }
    const nameMap = {};
    for (const login of unique) {
      const rec = state.names[login.toLowerCase()];
      if (rec && rec.name) nameMap[login] = rec.name;
    }
    return nameMap;
  }

  function personName(user) {
    if (!user) return 'bilinmeyen';
    const login = typeof user === 'string' ? user : user.login;
    if (!login) return 'bilinmeyen';
    const rec = state.names[login.toLowerCase()];
    return (rec && rec.name) || login;
  }

  function personAvatar(user) {
    if (!user) return '';
    const rec = state.names[String(user.login || '').toLowerCase()];
    return (user && user.avatar_url) || (rec && rec.avatar_url) || '';
  }

  function avatarHtml(user, sizeClass) {
    const cls = `avatar ${sizeClass || ''}`.trim();
    const url = personAvatar(user);
    if (url) return `<img class="${cls}" src="${Core.escapeHtml(url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
    const ch = String((user && user.login) || '?').slice(0, 1).toUpperCase();
    return `<span class="${cls} avatar-fallback" aria-hidden="true">${Core.escapeHtml(ch)}</span>`;
  }

  function errorMessage(err) {
    if (err && err.rateLimited) return 'GitHub API limiti doldu (saatte 60 istek). Ayarlar’dan token eklersen limit 5000’e çıkar.';
    if (err && (err.status === 404 || err.status === 401)) {
      return 'Repo bulunamadı ya da private. Private repolar için Ayarlar’dan GitHub token ekle.';
    }
    if (err && err.status === 403) return 'Bu repoya erişim yok. Token’ın Issues/Metadata izinlerini kontrol et.';
    return (err && err.message) || 'Bir şey ters gitti.';
  }

  async function syncProject(opts) {
    opts = opts || {};
    const repo = state.activeRepo;
    if (!repo) return;
    const seq = ++state.syncSeq;
    state.loading = true;
    if (!opts.quiet) state.error = null;
    renderHeader();
    if (!state.data || state.data.repo !== repo) renderBoard();

    try {
      const [meta, issues, comments, roster, commits] = await Promise.all([
        api(`/repos/${repo}`),
        fetchOpenIssues(repo),
        api(`/repos/${repo}/issues/comments?sort=updated&direction=desc&per_page=100`).catch(() => []),
        fetchRoster(repo).catch(() => []),
        api(`/repos/${repo}/commits?per_page=1`).catch(() => []),
      ]);
      if (seq !== state.syncSeq) return;
      if (state.token && !state.viewer) await fetchViewer();

      const logins = new Set();
      for (const u of roster || []) if (u && u.login && !Core.isBot(u)) logins.add(u.login);
      for (const i of issues || []) {
        for (const a of i.assignees || []) if (a && a.login) logins.add(a.login);
      }
      const nameMap = await ensureNames(Array.from(logins));
      const model = Core.buildBoardModel({
        issues,
        comments: Array.isArray(comments) ? comments : [],
        roster: Array.isArray(roster) ? roster : [],
        names: nameMap,
      });
      if (seq !== state.syncSeq) return;
      const latest = Array.isArray(commits) && commits.length ? commits[0] : null;
      state.data = {
        repo,
        meta,
        model,
        latestCommit: latest,
        syncedAt: new Date().toISOString(),
        defaultBranch: (meta && meta.default_branch) || 'main',
      };
      state.error = null;
    } catch (err) {
      if (seq !== state.syncSeq) return;
      if (!opts.quiet || !state.data) state.error = err;
    } finally {
      if (seq === state.syncSeq) {
        state.loading = false;
        render();
      }
    }
  }

  // ---------------- Rendering ----------------

  function renderHeader() {
    const select = $('#projectSelect');
    const onboarding = $('#onboarding');
    const app = $('#app');
    const syncBtn = $('#syncBtn');
    const syncText = $('#syncText');
    if (!select) return;

    const hasRepo = Boolean(state.activeRepo);
    if (onboarding) onboarding.hidden = hasRepo;
    if (app) app.hidden = !hasRepo;
    document.body.classList.toggle('has-repo', hasRepo);

    select.innerHTML = '';
    if (!state.projects.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'proje yok';
      select.appendChild(opt);
    } else {
      for (const repo of state.projects) {
        const opt = document.createElement('option');
        opt.value = repo;
        opt.textContent = repo;
        if (repo === state.activeRepo) opt.selected = true;
        select.appendChild(opt);
      }
    }
    select.disabled = !state.projects.length;
    syncBtn.disabled = !hasRepo;
    syncBtn.classList.toggle('spinning', state.loading);
    if (!hasRepo) {
      syncText.textContent = '';
      document.title = 'task-picker';
    } else {
      document.title = `${state.activeRepo} · task-picker`;
      updateSyncText(syncText);
    }
  }

  function updateSyncText(el) {
    if (!el) return;
    if (state.loading) { el.textContent = 'senkron…'; return; }
    if (state.data && state.data.repo === state.activeRepo) {
      el.textContent = `son sync ${Core.formatRelativeTime(state.data.syncedAt)}`;
    } else {
      el.textContent = '';
    }
  }

  function renderProjectLine() {
    const line = $('#projectLine');
    if (!line) return;
    if (!state.data || state.error) { line.innerHTML = ''; return; }
    const { model, latestCommit, defaultBranch, meta } = state.data;
    const c = model.counts;
    const stats = `<span class="stat"><span class="status-dot s-ready-dot"></span>${c.ready} hazır</span>` +
      `<span class="stat"><span class="status-dot s-blocked-dot"></span>${c.blocked} bloklu</span>` +
      `<span class="stat"><span class="status-dot s-active-dot"></span>${c.active} devam</span>`;
    let commitHtml = '';
    if (latestCommit && latestCommit.sha) {
      const sha = String(latestCommit.sha).slice(0, 7);
      const msg = Core.truncate(String((latestCommit.commit && latestCommit.commit.message) || '').split('\n')[0], 64);
      const href = `${meta.html_url || `https://github.com/${state.data.repo}`}/commit/${latestCommit.sha}`;
      commitHtml = `<a class="commit" href="${Core.escapeHtml(href)}" target="_blank" rel="noopener noreferrer">` +
        `<span class="commit-branch">${Core.escapeHtml(defaultBranch)}</span>` +
        `<span class="commit-sha">${Core.escapeHtml(sha)}</span>` +
        `<span class="commit-msg">${Core.escapeHtml(msg)}</span></a>`;
    }
    line.innerHTML = `<div class="stats">${stats}</div>${commitHtml}`;
  }

  function taskCardHtml(issue, showTag) {
    const parsed = Core.parseTitle(issue.title);
    const latest = issue.latestComment;
    let activity = '';
    if (latest && latest.user) {
      const snippet = Core.truncate(Core.stripMarkdown(latest.body), 78);
      if (snippet) {
        activity = `<div class="task-activity" title="${Core.escapeHtml(snippet)}">` +
          `<span class="activity-author">${Core.escapeHtml(personName(latest.user))}</span> ${Core.escapeHtml(snippet)}</div>`;
      }
    }
    return `<article class="task-card s-${issue.status}" data-number="${issue.number}" tabindex="0" role="button" aria-label="${Core.escapeHtml(parsed.cleanTitle)}">` +
      `<div class="task-title">${Core.escapeHtml(parsed.cleanTitle)}</div>` +
      `<div class="task-meta"><span class="status-dot"></span><span>${Core.escapeHtml(issue.statusText)}</span>` +
      `<span class="meta-sep">·</span><span>#${issue.number}</span>` +
      (showTag && parsed.tag ? `<span class="meta-sep">·</span><span class="task-tag">${Core.escapeHtml(parsed.tag)}</span>` : '') +
      `</div>${activity}</article>`;
  }

  function memberColumnHtml(m) {
    const sub = [
      m.name.toLowerCase() !== m.login.toLowerCase() ? `@${m.login}` : '',
      m.tasks.length ? `${m.tasks.length} görev` : 'boşta',
    ].filter(Boolean).join(' · ');
    const tasks = m.tasks.length
      ? m.tasks.map((t) => taskCardHtml(t, false)).join('')
      : '<div class="col-empty">—</div>';
    return `<section class="col" aria-label="${Core.escapeHtml(m.name)}">` +
      `<header class="member-head">${avatarHtml(m)}` +
      `<div class="member-info"><div class="member-name">${Core.escapeHtml(m.name)}</div>` +
      `<div class="member-sub">${Core.escapeHtml(sub)}</div></div></header>` +
      `<div class="tasks">${tasks}</div></section>`;
  }

  function poolColumnHtml(model) {
    const pool = model.pool;
    const ready = pool.filter((p) => p.status === 'ready').length;
    const blocked = pool.filter((p) => p.status === 'blocked').length;
    const sub = `${ready} hazır${blocked ? ` · ${blocked} bloklu` : ''}`;
    const tasks = pool.length
      ? pool.map((t) => taskCardHtml(t, true)).join('')
      : '<div class="col-empty">havuz boş</div>';
    return `<section class="col pool-col" aria-label="Havuz">` +
      `<header class="member-head pool-head"><span class="pool-mark" aria-hidden="true">+</span>` +
      `<div class="member-info"><div class="member-name">Havuz</div>` +
      `<div class="member-sub">${Core.escapeHtml(sub)}</div></div></header>` +
      `<div class="tasks">${tasks}</div></section>`;
  }

  function renderBoard() {
    const host = $('#boardHost');
    if (!host) return;
    renderProjectLine();
    if (!state.activeRepo) { host.innerHTML = ''; return; }
    if (state.error) {
      host.innerHTML = `<div class="state-panel"><p>${Core.escapeHtml(errorMessage(state.error))}</p>` +
        `<div class="state-actions"><button class="btn" id="retryBtn">Tekrar dene</button>` +
        `<button class="btn" id="errorSettingsBtn">Ayarlar</button></div></div>`;
      return;
    }
    if (!state.data || state.data.repo !== state.activeRepo) {
      host.innerHTML = '<div class="state-panel loading">yükleniyor…</div>';
      return;
    }
    const model = state.data.model;
    const cols = model.members.map(memberColumnHtml).join('') + poolColumnHtml(model);
    host.innerHTML = `<div class="board">${cols}</div>`;
  }

  function render() {
    renderHeader();
    renderBoard();
    if (state.drawerNumber != null) {
      if (state.data) renderDrawer();
    }
  }

  // ---------------- Drawer / task detail ----------------

  function findIssue(number) {
    if (!state.data) return null;
    return state.data.model.byNumber.get(Number(number)) || null;
  }

  function commentHtml(c) {
    const user = c.user || {};
    return `<div class="comment">` +
      `<div class="comment-head">${avatarHtml(user, 'avatar-sm')}` +
      `<span class="comment-author">${Core.escapeHtml(personName(user))}</span>` +
      `<span class="comment-time">${Core.escapeHtml(Core.formatRelativeTime(c.created_at))}</span></div>` +
      `<div class="comment-body">${Core.renderMarkdown(c.body)}</div></div>`;
  }

  function statusClassFor(issue) {
    return `s-${issue.status}`;
  }

  function renderDrawer() {
    const root = $('#drawerRoot');
    if (!root) return;
    const issue = findIssue(state.drawerNumber);
    if (!issue) {
      closeDrawer();
      return;
    }
    const parsed = Core.parseTitle(issue.title);
    const labels = issue.labels.filter((l) => !['status:ready', 'blocked', 'status:blocked'].includes(l.toLowerCase()));
    const labelsHtml = labels.length
      ? `<div class="label-row">${labels.map((l) => `<span class="label">${Core.escapeHtml(l)}</span>`).join('')}</div>`
      : '';
    const assigneeHtml = issue.assignees.length
      ? `<div class="assignees">${issue.assignees.map((a) => `<span class="assignee">${avatarHtml(a, 'avatar-xs')}<span>${Core.escapeHtml(personName(a))}</span></span>`).join('')}</div>`
      : '<div class="assignees muted">atanmamış</div>';
    const comments = issue.comments.slice(0, 4);
    const activityHtml = comments.length
      ? comments.map(commentHtml).join('')
      : '<p class="muted small">Henüz yorum yok.</p>';

    let footerAction = '';
    if (issue.status === 'blocked') {
      footerAction = '<span class="muted small">bloklu — bağımlılık bekliyor</span>';
    } else if (issue.assignees.length > 0) {
      const mine = state.viewer && issue.assignees.some((a) => a.login.toLowerCase() === state.viewer.login.toLowerCase());
      footerAction = `<span class="muted small">${mine ? 'sende ✓' : `atanmış: @${Core.escapeHtml(issue.assignees[0].login)}`}</span>`;
    } else if (state.token && state.viewer) {
      footerAction = `<input id="claimNote" class="claim-note" type="text" maxlength="220" placeholder="Kısa not (opsiyonel)" autocomplete="off">` +
        `<button class="btn primary" id="claimBtn" data-number="${issue.number}">Claim et</button>`;
    } else {
      footerAction = `<button class="btn primary" id="copyClaimBtn" data-number="${issue.number}">Claim yorumunu kopyala</button>`;
    }

    root.innerHTML = `<div class="drawer-backdrop" data-close-drawer></div>` +
      `<aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">` +
      `<div class="drawer-scroll">` +
      `<div class="drawer-top"><span class="repo-mini">${Core.escapeHtml(state.data.repo)}</span>` +
      `<button class="icon-btn" data-close-drawer aria-label="Kapat">` +
      `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></div>` +
      `<h2 id="drawerTitle" class="drawer-title">${Core.escapeHtml(parsed.cleanTitle)}</h2>` +
      `<div class="drawer-meta"><span class="status-pill ${statusClassFor(issue)}"><span class="status-dot"></span>${Core.escapeHtml(issue.statusText)}</span>` +
      `<span>#${issue.number}</span>${parsed.tag ? `<span class="meta-sep">·</span><span>${Core.escapeHtml(parsed.tag)}</span>` : ''}` +
      `<span class="meta-sep">·</span><span>${Core.escapeHtml(Core.formatRelativeTime(issue.updated_at))} güncellendi</span></div>` +
      assigneeHtml + labelsHtml +
      (issue.body ? `<div class="drawer-body md">${Core.renderMarkdown(issue.body)}</div>` : '') +
      `<div class="activity-block"><h3>Son hareketler</h3>${activityHtml}</div>` +
      `</div>` +
      `<div class="drawer-footer"><a class="gh-link" href="${Core.escapeHtml(issue.html_url)}" target="_blank" rel="noopener noreferrer">GitHub’da aç ↗</a>` +
      `<div class="claim-box">${footerAction}</div></div></aside>`;

    document.body.classList.add('drawer-open');
    const closeBtn = $('.drawer .icon-btn', root);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function openDrawer(number) {
    state.drawerNumber = Number(number);
    renderDrawer();
  }

  function closeDrawer() {
    state.drawerNumber = null;
    const root = $('#drawerRoot');
    if (root) root.innerHTML = '';
    document.body.classList.remove('drawer-open');
  }

  async function claimIssue(number, note) {
    const issue = findIssue(number);
    if (!issue || !state.viewer) return;
    const btn = $('#claimBtn');
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    const commentBody = `Claiming: ${String(note || '').trim() || 'I will take this task.'}`;
    try {
      await api(`/repos/${state.data.repo}/issues/${number}/comments`, {
        method: 'POST',
        body: { body: commentBody },
      });
      await api(`/repos/${state.data.repo}/issues/${number}/assignees`, {
        method: 'POST',
        body: { assignees: [state.viewer.login] },
      });
      closeDrawer();
      await syncProject({ quiet: true });
      toast(`Claim edildi · @${state.viewer.login}`);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Claim et'; }
      toast(errorMessage(err));
    }
  }

  async function copyClaim(number) {
    const issue = findIssue(number);
    if (!issue) return;
    const noteEl = $('#claimNote');
    const note = noteEl ? noteEl.value.trim() : '';
    const text = `Claiming: ${note || 'I will take this task.'}`;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch (__) {}
      document.body.removeChild(ta);
    }
    toast(ok ? 'Kopyalandı — GitHub issue’da yorum olarak yapıştır.' : 'Kopyalanamadı.');
  }

  // ---------------- Settings / onboarding ----------------

  function openSettings() {
    const root = $('#modalRoot');
    if (!root) return;
    const projectsHtml = state.projects.length
      ? state.projects.map((r) => `<div class="settings-row"><span>${Core.escapeHtml(r)}</span>` +
          `<button class="text-btn danger remove-project" data-repo="${Core.escapeHtml(r)}" title="Kaldır">kaldır</button></div>`).join('')
      : '<p class="muted small">Henüz proje yok.</p>';
    const tokenState = state.token
      ? '<button class="text-btn remove-token" type="button">Token’ı kaldır</button>'
      : '';
    root.innerHTML = `<div class="modal-backdrop" data-close-modal></div>` +
      `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">` +
      `<div class="modal-head"><h2 id="settingsTitle">Ayarlar</h2>` +
      `<button class="icon-btn" data-close-modal aria-label="Kapat">` +
      `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></div>` +
      `<section class="settings-section"><h3>Projeler</h3><div class="project-list">${projectsHtml}</div>` +
      `<form id="addProjectForm" class="inline-form"><input id="addRepoInput" type="text" placeholder="owner/repo" autocomplete="off" spellcheck="false">` +
      `<button class="btn" type="submit">Ekle</button></form></section>` +
      `<section class="settings-section"><h3>GitHub token</h3>` +
      `<p class="muted small">Private repolar ve claim/yorum için gerekir. Sadece bu tarayıcıda saklanır; sadece api.github.com’a gider.</p>` +
      `<form id="tokenForm" class="inline-form"><input id="tokenInput" type="password" placeholder="${state.token ? 'yeni token (opsiyonel)' : 'github_pat_…'}" autocomplete="off" spellcheck="false">` +
      `<button class="btn" type="submit">Kaydet</button></form>` +
      `<div class="token-actions">${tokenState}<span class="muted small">${state.token ? 'token bağlı' : 'token yok (public repolar okunur)'}</span></div></section>` +
      `<p class="muted small modal-note">Fine-grained token için: Repository access → proje; Permissions → Issues: Read and write, Metadata: Read.</p>` +
      `</div>`;
    document.body.classList.add('modal-open');
  }

  function closeModal() {
    const root = $('#modalRoot');
    if (root) root.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  function addProject(repo, makeActive) {
    if (!repo) return false;
    if (!state.projects.includes(repo)) state.projects.push(repo);
    if (makeActive !== false) state.activeRepo = repo;
    persistProjects();
    renderHeader();
    return true;
  }

  function removeProject(repo) {
    state.projects = state.projects.filter((p) => p !== repo);
    if (state.activeRepo === repo) {
      state.activeRepo = state.projects[0] || '';
      state.data = null;
      state.error = null;
      closeDrawer();
    }
    persistProjects();
    renderHeader();
    if (state.activeRepo) syncProject();
    else render();
  }

  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  // ---------------- Events ----------------

  function bindEvents() {
    const select = $('#projectSelect');
    select.addEventListener('change', () => {
      state.activeRepo = select.value;
      state.data = null;
      state.error = null;
      closeDrawer();
      persistProjects();
      renderHeader();
      renderBoard();
      if (state.activeRepo) syncProject();
    });

    $('#addProjectBtn').addEventListener('click', openSettings);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#syncBtn').addEventListener('click', () => syncProject());
    $('#brandLink').addEventListener('click', (e) => {
      e.preventDefault();
      if (state.activeRepo) syncProject();
    });

    const onboardingForm = $('#onboardForm');
    onboardingForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const repo = normalizeRepoInput($('#onboardRepo').value);
      const token = $('#onboardToken').value.trim();
      const errEl = $('#onboardError');
      errEl.textContent = '';
      if (!repo) {
        errEl.textContent = 'Geçerli bir repo yaz: owner/repo';
        return;
      }
      if (token) setToken(token);
      addProject(repo, true);
      const ok = await testAndSync();
      if (!ok) {
        // stay on error panel; clear onboarding error
      }
    });

    $('#boardHost').addEventListener('click', (e) => {
      const card = e.target.closest('.task-card');
      if (card) openDrawer(card.dataset.number);
      if (e.target.closest('#retryBtn')) syncProject();
      if (e.target.closest('#errorSettingsBtn')) openSettings();
    });
    $('#boardHost').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.task-card');
      if (!card) return;
      e.preventDefault();
      openDrawer(card.dataset.number);
    });

    $('#drawerRoot').addEventListener('click', (e) => {
      if (e.target.closest('[data-close-drawer]')) { closeDrawer(); return; }
      const claimBtn = e.target.closest('#claimBtn');
      if (claimBtn) {
        const noteInput = $('#claimNote');
        claimIssue(Number(claimBtn.dataset.number), noteInput ? noteInput.value : '');
        return;
      }
      const copyBtn = e.target.closest('#copyClaimBtn');
      if (copyBtn) { copyClaim(Number(copyBtn.dataset.number)); }
    });

    $('#modalRoot').addEventListener('click', (e) => {
      if (e.target.closest('[data-close-modal]')) { closeModal(); return; }
      const removeBtn = e.target.closest('.remove-project');
      if (removeBtn) {
        removeProject(removeBtn.dataset.repo);
        openSettings();
        return;
      }
      if (e.target.closest('.remove-token')) {
        setToken('');
        openSettings();
        if (state.activeRepo) syncProject({ quiet: true });
      }
    });
    $('#modalRoot').addEventListener('submit', async (e) => {
      if (e.target.id === 'addProjectForm') {
        e.preventDefault();
        const input = $('#addRepoInput');
        const repo = normalizeRepoInput(input.value);
        if (!repo) { input.focus(); return; }
        const changed = repo !== state.activeRepo;
        addProject(repo, true);
        closeModal();
        if (changed) { state.data = null; state.error = null; render(); }
        await syncProject();
      } else if (e.target.id === 'tokenForm') {
        e.preventDefault();
        const val = $('#tokenInput').value.trim();
        if (val) setToken(val);
        closeModal();
        if (state.activeRepo) await syncProject();
        toast(val ? 'Token kaydedildi.' : 'Token değişmedi.');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if ($('#modalRoot').innerHTML.trim()) closeModal();
        else if (state.drawerNumber != null) closeDrawer();
      }
    });
  }

  async function testAndSync() {
    await syncProject();
    if (state.error) {
      const msg = errorMessage(state.error);
      const errEl = $('#onboardError');
      if (errEl && !state.activeRepo) errEl.textContent = msg;
      return false;
    }
    return true;
  }

  function startTimers() {
    setInterval(() => {
      const el = $('#syncText');
      if (el) updateSyncText(el);
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.activeRepo && !state.loading) {
        // refresh relative times without network
        const el = $('#syncText');
        if (el) updateSyncText(el);
      }
    });
  }

  async function init() {
    loadState();
    bindEvents();
    await loadConfig();
    const params = new URLSearchParams(window.location.search);
    const repoParam = normalizeRepoInput(params.get('repo') || '');
    if (repoParam) {
      addProject(repoParam, true);
    }
    if (!state.activeRepo && state.projects.length) state.activeRepo = state.projects[0];
    render();
    if (state.activeRepo) {
      await syncProject();
    }
    startTimers();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
