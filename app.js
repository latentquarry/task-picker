/* task-picker — minimal hosted research panel client. No dependencies, no build step. */
(function () {
  'use strict';

  const Core = window.TaskPickerCore;
  const PANEL_URL = 'https://panel.latentquarry.dev';
  const LS = {
    active: 'tp.active.v1',
    names: 'tp.names.v1',
    view: 'tp.view.v1',
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const state = {
    booted: false,
    viewer: null,
    projects: [],
    activeRepo: '',
    names: {},
    data: null,
    loading: false,
    error: null,
    loginMessage: '',
    staticMode: false,
    showAllPool: false,
    view: 'tasks',
    articles: null,
    articlesPhases: [],
    articlesLoading: false,
    articlesError: null,
    articlesSyncedAt: '',
    articlesSeq: 0,
    articleBusy: new Set(),
    commentsAllOpen: false,
    drawerNumber: null,
    syncSeq: 0,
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
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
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

  function loadLocal() {
    const cachedNames = safeGet(LS.names, {}) || {};
    state.names = typeof cachedNames === 'object' ? cachedNames : {};
    state.activeRepo = safeGetStr(LS.active) || '';
    state.view = safeGetStr(LS.view) === 'articles' ? 'articles' : 'tasks';
  }

  async function api(path, opts) {
    opts = opts || {};
    const headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(path, {
        method: opts.method || 'GET',
        headers,
        credentials: 'same-origin',
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (_) {
      const err = new Error('Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.');
      err.network = true;
      throw err;
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch (_) { data = null; }
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Sunucu hatası (${res.status})`);
      err.status = res.status;
      if (res.status === 401) err.auth = true;
      throw err;
    }
    return data;
  }

  function errorMessage(err) {
    if (!err) return '';
    if (err.network) return 'Sunucuya ulaşılamadı. İnternet bağlantını kontrol et.';
    if (err.status === 401) return 'Oturum sona erdi. Tekrar giriş yap.';
    if (err.status === 403) return 'Bu projeye erişimin yok ya da bu işlem için yetkin yok.';
    if (err.status === 404) return 'Repo bulunamadı ya da erişim yok.';
    return err.message || 'Bir şeyler ters gitti.';
  }

  async function fetchMe() {
    try {
      const me = await api('/api/me');
      state.viewer = me.viewer || null;
      state.projects = Array.isArray(me.repos) ? me.repos : [];
      if (!state.projects.includes(state.activeRepo)) state.activeRepo = state.projects[0] || '';
      if (state.activeRepo) safeSetStr(LS.active, state.activeRepo);
      return true;
    } catch (err) {
      state.viewer = null;
      if (err && err.status === 404) {
        state.staticMode = true;
        return false;
      }
      if (err && !err.auth) state.loginMessage = errorMessage(err);
      return false;
    }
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
        missing.map((login) => api(`/api/users/${encodeURIComponent(login)}`))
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
      const res = await api(`/api/board?repo=${encodeURIComponent(repo)}`);
      if (seq !== state.syncSeq) return;
      const logins = new Set();
      for (const u of res.roster || []) if (u && u.login && !Core.isBot(u)) logins.add(u.login);
      for (const i of res.issues || []) {
        for (const a of i.assignees || []) if (a && a.login) logins.add(a.login);
      }
      const nameMap = await ensureNames(Array.from(logins));
      const model = Core.buildBoardModel({
        issues: res.issues,
        comments: res.comments,
        roster: res.roster,
        names: nameMap,
      });
      if (seq !== state.syncSeq) return;
      const latest = Array.isArray(res.commits) && res.commits.length ? res.commits[0] : null;
      const commentsByNumber = Core.groupComments(res.comments || []);
      const pulls = (Array.isArray(res.pullRequests) ? res.pullRequests : [])
        .map((pr) => Core.normalizePullRequest(pr, commentsByNumber[pr.number] || []));
      const prByNumber = new Map();
      for (const pr of pulls) prByNumber.set(pr.number, pr);
      const issueNums = new Set(model.issues.map((i) => i.number));
      const related = new Map();
      for (const i of model.issues) related.set(i.number, new Set());
      for (const i of model.issues) {
        for (const d of i.dependencies || []) {
          if (d === i.number || !issueNums.has(d)) continue;
          related.get(i.number).add(d);
          related.get(d).add(i.number);
        }
      }
      const dependencyCounts = new Map();
      for (const [num, set] of related.entries()) dependencyCounts.set(num, set.size);
      state.data = {
        repo: res.repo || repo,
        meta: res.meta || {},
        model,
        pulls,
        prByNumber,
        dependencyCounts,
        latestCommit: latest,
        syncedAt: res.syncedAt || new Date().toISOString(),
        defaultBranch: (res.meta && res.meta.default_branch) || 'main',
      };
      state.error = null;
    } catch (err) {
      if (seq !== state.syncSeq) return;
      if (err && err.auth) {
        state.viewer = null;
        state.data = null;
        state.loginMessage = 'Oturum sona erdi. Tekrar giriş yap.';
      } else if (!opts.quiet || !state.data) {
        state.error = err;
      }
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
    const login = $('#login');
    const app = $('#app');
    const syncBtn = $('#syncBtn');
    const syncText = $('#syncText');
    const chip = $('#viewerChip');
    const logoutBtn = $('#logoutBtn');
    const tasksTab = $('#tasksTab');
    const articlesTab = $('#articlesTab');
    const projectLine = $('#projectLine');
    const boardHost = $('#boardHost');
    const articlesHost = $('#articlesHost');
    if (!select) return;

    const authed = Boolean(state.viewer);
    const hasRepo = authed && Boolean(state.activeRepo);
    const isArticles = authed && state.view === 'articles';
    const isLoginState = !authed && state.booted;

    if (login) login.hidden = !isLoginState;
    if (app) app.hidden = !authed;
    document.body.classList.toggle('authed', authed);
    document.body.classList.toggle('view-articles', isArticles);
    if (projectLine) projectLine.hidden = isArticles;
    if (boardHost) boardHost.hidden = isArticles;
    if (articlesHost) articlesHost.hidden = !isArticles;
    if (tasksTab) {
      tasksTab.classList.toggle('is-active', authed && state.view === 'tasks');
      tasksTab.setAttribute('aria-current', authed && state.view === 'tasks' ? 'page' : 'false');
    }
    if (articlesTab) {
      articlesTab.classList.toggle('is-active', isArticles);
      articlesTab.setAttribute('aria-current', isArticles ? 'page' : 'false');
    }

    select.innerHTML = '';
    if (!state.projects.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = authed ? 'proje yok' : '';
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
    select.disabled = !authed || !state.projects.length;
    syncBtn.disabled = !authed || (!isArticles && !hasRepo);
    const spinning = isArticles ? state.articlesLoading : state.loading;
    syncBtn.classList.toggle('spinning', spinning);
    if (!authed) {
      if (syncText) syncText.textContent = '';
      document.title = 'latentquarry panel';
    } else if (isArticles) {
      document.title = 'Makaleler · latentquarry';
      updateSyncText(syncText);
    } else {
      document.title = state.activeRepo ? `${state.activeRepo} · latentquarry` : 'latentquarry panel';
      updateSyncText(syncText);
    }
    if (chip) {
      if (authed) {
        chip.hidden = false;
        chip.innerHTML = `${avatarHtml(state.viewer, 'avatar-sm')}<span>${Core.escapeHtml(state.viewer.name || state.viewer.login)}</span>`;
      } else {
        chip.hidden = true;
        chip.innerHTML = '';
      }
    }
    if (logoutBtn) logoutBtn.hidden = !authed;
  }

  function renderLogin() {
    const login = $('#login');
    if (!login || login.hidden) return;
    const errEl = $('#loginError');
    if (errEl) errEl.textContent = state.loginMessage || '';
    const link = $('.login-btn', login);
    if (link) {
      if (state.staticMode) {
        link.href = PANEL_URL;
        link.textContent = 'Panele git';
      } else {
        link.href = '/auth/github';
        link.textContent = 'GitHub ile giriş yap';
      }
    }
  }

  function updateSyncText(el) {
    if (!el) return;
    if (state.view === 'articles') {
      if (state.articlesLoading) { el.textContent = 'senkron…'; return; }
      el.textContent = state.articlesSyncedAt ? `son sync ${Core.formatRelativeTime(state.articlesSyncedAt)}` : '';
      return;
    }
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
    if (!state.viewer || !state.data || state.error) { line.innerHTML = ''; return; }
    const { model, latestCommit, defaultBranch, meta } = state.data;
    const c = model.counts;
    const stats = `<span class="stat"><span class="status-dot s-ready-dot"></span>${c.ready} hazır</span>` +
      `<span class="stat"><span class="status-dot s-blocked-dot"></span>${c.blocked} bloklu</span>` +
      `<span class="stat"><span class="status-dot s-active-dot"></span>${c.active} devam</span>`;
    let commitHtml = '';
    if (latestCommit && latestCommit.sha) {
      const sha = String(latestCommit.sha).slice(0, 7);
      const msg = Core.truncate(String((latestCommit.commit && latestCommit.commit.message) || '').split('\n')[0], 64);
      const href = `${(meta && meta.html_url) || `https://github.com/${state.data.repo}`}/commit/${latestCommit.sha}`;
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
    const depCount = state.data && state.data.dependencyCounts
      ? (state.data.dependencyCounts.get(Number(issue.number)) || 0)
      : 0;
    const depBadge = `<span class="dep-badge${depCount ? '' : ' is-zero'}" title="Bağlı görev sayısı">${depCount} bağımlılık</span>`;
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
      `<div class="task-meta">${depBadge}<span class="meta-sep">·</span><span class="status-dot"></span><span>${Core.escapeHtml(issue.statusText)}</span>` +
      `<span class="meta-sep">·</span><span>#${issue.number}</span>` +
      (showTag && parsed.tag ? `<span class="meta-sep">·</span><span class="task-tag">${Core.escapeHtml(parsed.tag)}</span>` : '') +
      `</div>${activity}</article>`;
  }

  function memberColumnHtml(m) {
    const sub = [
      m.name.toLowerCase() !== m.login.toLowerCase() ? `@${m.login}` : '',
      m.tasks.length ? `${m.tasks.length} görev` : 'boşta',
    ].filter(Boolean).join(' · ');
    const groups = Core.groupTasksByPhase(m.tasks);
    const tasks = m.tasks.length
      ? groups.map((g) => `<div class="task-phase-group">` +
          `<div class="task-phase-label">${Core.escapeHtml(g.label)}</div>` +
          g.tasks.map((t) => taskCardHtml(t, false)).join('') +
          `</div>`).join('')
      : '<div class="col-empty">—</div>';
    return `<section class="col" aria-label="${Core.escapeHtml(m.name)}">` +
      `<header class="member-head">${avatarHtml(m)}` +
      `<div class="member-info"><div class="member-name">${Core.escapeHtml(m.name)}</div>` +
      `<div class="member-sub">${Core.escapeHtml(sub)}</div></div></header>` +
      `<div class="tasks">${tasks}</div></section>`;
  }

  const POOL_PREVIEW_PER_GROUP = 4;

  function poolSectionHtml(model) {
    const pool = model.pool;
    const ready = pool.filter((p) => p.status === 'ready').length;
    const blocked = pool.filter((p) => p.status === 'blocked').length;
    const sub = `${ready} hazır${blocked ? ` · ${blocked} bloklu` : ''}`;
    const groups = Core.groupTasksByPhase(pool);
    let tasksHtml = '';
    if (!pool.length) {
      tasksHtml = '<div class="col-empty">havuz boş</div>';
    } else {
      tasksHtml = groups.map((group) => {
        const visible = state.showAllPool ? group.tasks : group.tasks.slice(0, POOL_PREVIEW_PER_GROUP);
        const countText = state.showAllPool || group.tasks.length <= POOL_PREVIEW_PER_GROUP
          ? `${group.tasks.length} görev`
          : `${visible.length}/${group.tasks.length} görev`;
        return `<div class="phase-group">` +
          `<div class="phase-head"><span class="phase-name">${Core.escapeHtml(group.label)}</span>` +
          `<span class="member-sub">${Core.escapeHtml(countText)}</span></div>` +
          `<div class="pool-grid">${visible.map((t) => taskCardHtml(t, true)).join('')}</div></div>`;
      }).join('');
    }
    const toggleLabel = state.showAllPool ? 'Daralt' : 'Tüm taskları görüntüle';
    const toggleBtn = pool.length
      ? `<button class="text-btn view-all-btn" id="toggleAllTasksBtn" type="button">${toggleLabel}</button>`
      : '';
    return `<section class="pool-section" aria-label="Havuz">` +
      `<header class="member-head pool-head"><div class="pool-title">` +
      `<div class="member-info"><div class="member-name">Havuz</div>` +
      `<div class="member-sub">${Core.escapeHtml(sub)}</div></div></div>${toggleBtn}</header>` +
      `${tasksHtml}</section>`;
  }

  function teamSectionHtml(model) {
    const members = model.members.length
      ? model.members.map(memberColumnHtml).join('')
      : '<div class="col-empty">—</div>';
    return `<section class="team-section" aria-label="Ekip">` +
      `<header class="section-head"><span class="section-label">Ekip</span>` +
      `<span class="member-sub">${model.members.length} kişi</span></header>` +
      `<div class="team-grid">${members}</div></section>`;
  }

  function isArticleReadByViewer(article) {
    if (!state.viewer) return false;
    const key = state.viewer.login.toLowerCase();
    return Object.keys((article && article.read_by) || {}).some((k) => k.toLowerCase() === key);
  }

  function articleCardHtml(a) {
    const read = isArticleReadByViewer(a);
    const readCount = Object.keys(a.read_by || {}).length;
    const prio = a.priority_code
      ? `<span class="article-prio prio-${Core.escapeHtml(a.priority_code)}">${Core.escapeHtml(a.priority_code)}</span>`
      : '';
    const authors = [a.authors, a.venue].filter(Boolean).join(' · ');
    const pdf = a.pdf_url
      ? `<a class="article-link" href="${Core.escapeHtml(a.pdf_url)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>`
      : '';
    const issue = a.issue_url
      ? `<a class="article-link" href="${Core.escapeHtml(a.issue_url)}" target="_blank" rel="noopener noreferrer">#${a.number} ↗</a>`
      : '';
    const busy = state.articleBusy.has(Number(a.number));
    return `<article class="article-card${read ? ' is-read' : ''}">` +
      `<div class="article-top"><span class="article-read-dot" aria-hidden="true"></span>${prio}` +
      `<span class="article-meta">${Core.escapeHtml(authors)}</span></div>` +
      `<h3 class="article-title">${Core.escapeHtml(a.title)}</h3>` +
      `<div class="article-footer"><div class="article-links">${pdf}${issue}</div>` +
      `<button class="btn article-read-btn${read ? '' : ' primary'}" type="button" data-number="${a.number}" data-read="${read ? 'false' : 'true'}"${busy ? ' disabled' : ''}>${busy ? '…' : (read ? 'Okunmadı işaretle' : 'Okundu işaretle')}</button></div>` +
      (readCount ? `<div class="article-readers">${readCount} kişi okudu${read ? ' · sende ✓' : ''}</div>` : '') +
      `</article>`;
  }

  function renderArticles() {
    const host = $('#articlesHost');
    if (!host) return;
    if (!state.viewer) { host.innerHTML = ''; return; }
    if (state.articlesError) {
      host.innerHTML = `<div class="state-panel"><p>${Core.escapeHtml(errorMessage(state.articlesError))}</p>` +
        `<div class="state-actions"><button class="btn" id="articlesRetryBtn">Tekrar dene</button></div></div>`;
      return;
    }
    if (!state.articles) {
      host.innerHTML = '<div class="state-panel loading">yükleniyor…</div>';
      return;
    }
    const phases = state.articlesPhases.length ? state.articlesPhases : ['Phase 0', 'Phase 1', 'Phase 2', 'Phase 3'];
    const total = state.articles.length;
    const readTotal = state.articles.filter(isArticleReadByViewer).length;
    const header = `<div class="articles-head"><div><h1>Makale takibi</h1>` +
      `<p class="muted small">Faz bazında okunması gereken makaleler; okundu işaretlemek GitHub’daki mevcut <code>/read</code> workflow’unu tetikler.</p></div>` +
      `<span class="member-sub">${readTotal} / ${total} okundu</span></div>`;
    const sections = phases.map((phase) => {
      const list = state.articles.filter((a) => (a.phases || []).includes(phase));
      if (!list.length) return '';
      const readCount = list.filter(isArticleReadByViewer).length;
      return `<section class="article-phase" aria-label="${Core.escapeHtml(phase)}">` +
        `<header class="phase-head article-phase-head"><span class="phase-name">${Core.escapeHtml(phase)}</span>` +
        `<span class="member-sub">${list.length} makale · ${readCount} okundu</span></header>` +
        `<div class="article-grid">${list.map(articleCardHtml).join('')}</div></section>`;
    }).join('');
    host.innerHTML = header + (sections || '<div class="state-panel">Gösterilecek makale yok.</div>');
  }

  async function loadArticles(opts) {
    opts = opts || {};
    if (!state.viewer) return;
    const seq = ++state.articlesSeq;
    state.articlesLoading = true;
    if (!opts.quiet) state.articlesError = null;
    renderHeader();
    renderArticles();
    try {
      const res = await api('/api/articles');
      if (seq !== state.articlesSeq) return;
      state.articles = Array.isArray(res.articles) ? res.articles : [];
      state.articlesPhases = Array.isArray(res.phases) && res.phases.length ? res.phases : ['Phase 0', 'Phase 1', 'Phase 2', 'Phase 3'];
      state.articlesSyncedAt = res.syncedAt || new Date().toISOString();
      state.articlesError = null;
    } catch (err) {
      if (seq !== state.articlesSeq) return;
      if (err && err.auth) {
        state.viewer = null;
        state.data = null;
        state.articles = null;
        state.loginMessage = 'Oturum sona erdi. Tekrar giriş yap.';
      } else if (!opts.quiet || !state.articles) {
        state.articlesError = err;
      }
    } finally {
      if (seq === state.articlesSeq) {
        state.articlesLoading = false;
        render();
      }
    }
  }

  async function toggleArticleRead(number, read) {
    number = Number(number);
    if (!Number.isInteger(number) || state.articleBusy.has(number) || !state.viewer) return;
    state.articleBusy.add(number);
    renderArticles();
    try {
      await api('/api/article-read', { method: 'POST', body: { number, read: Boolean(read) } });
      const myLogin = state.viewer.login;
      for (const a of state.articles || []) {
        if (Number(a.number) !== number) continue;
        a.read_by = a.read_by && typeof a.read_by === 'object' ? a.read_by : {};
        if (read) {
          a.read_by[myLogin] = { date: new Date().toISOString().slice(0, 10), comment_url: '' };
        } else {
          for (const key of Object.keys(a.read_by)) {
            if (key.toLowerCase() === myLogin.toLowerCase()) delete a.read_by[key];
          }
        }
      }
      toast(read ? 'Okundu işaretlendi — GitHub Action birkaç saniye içinde senkronlar.' : 'Okunmadı işaretlendi — GitHub Action birkaç saniye içinde senkronlar.');
    } catch (err) {
      if (err && err.auth) {
        state.viewer = null;
        state.data = null;
        state.articles = null;
        state.loginMessage = 'Oturum sona erdi. Tekrar giriş yap.';
        closeDrawer();
      } else {
        toast(errorMessage(err));
      }
    } finally {
      state.articleBusy.delete(number);
      render();
    }
  }

  function setView(view) {
    const nextView = view === 'articles' ? 'articles' : 'tasks';
    if (state.view === nextView) return;
    state.view = nextView;
    safeSetStr(LS.view, nextView);
    closeDrawer();
    render();
    if (nextView === 'articles') {
      if (state.viewer && !state.articles && !state.articlesLoading) loadArticles();
    } else if (state.viewer && state.activeRepo && (!state.data || state.data.repo !== state.activeRepo)) {
      syncProject();
    }
  }

  function refreshCurrent() {
    if (state.view === 'articles') loadArticles();
    else syncProject();
  }

  function prCardHtml(pr) {
    const parsed = Core.parseTitle(pr.title);
    const latest = pr.latestComment;
    let activity = '';
    if (latest && latest.user) {
      const snippet = Core.truncate(Core.stripMarkdown(latest.body), 78);
      if (snippet) {
        activity = `<div class="task-activity" title="${Core.escapeHtml(snippet)}">` +
          `<span class="activity-author">${Core.escapeHtml(personName(latest.user))}</span> ${Core.escapeHtml(snippet)}</div>`;
      }
    }
    const branch = pr.head && pr.base && pr.head.ref ? `${pr.head.ref} → ${pr.base.ref}` : '';
    return `<article class="task-card pr-card s-${pr.status}" data-number="${pr.number}" tabindex="0" role="button" aria-label="${Core.escapeHtml(parsed.cleanTitle)}">` +
      `<div class="task-title">${Core.escapeHtml(parsed.cleanTitle)}</div>` +
      `<div class="task-meta"><span class="status-dot"></span><span>${Core.escapeHtml(pr.statusText)}</span>` +
      `<span class="meta-sep">·</span><span>#${pr.number}</span>` +
      (branch ? `<span class="meta-sep">·</span><span class="pr-branch">${Core.escapeHtml(branch)}</span>` : '') +
      `</div>${activity}</article>`;
  }

  function prSectionHtml() {
    const pulls = (state.data && state.data.pulls) || [];
    if (!pulls.length) return '';
    const order = { 'pr-open': 0, 'pr-draft': 1, 'pr-merged': 2, 'pr-closed': 3 };
    const sorted = pulls.slice().sort((a, b) => {
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (d) return d;
      return new Date(b.updated_at || 0) - new Date(a.updated_at || 0);
    });
    return `<section class="pr-section" aria-label="Pull request'ler">` +
      `<header class="section-head"><span class="section-label">PR'lar</span>` +
      `<span class="member-sub">${sorted.length} PR</span></header>` +
      `<div class="pr-grid">${sorted.map(prCardHtml).join('')}</div></section>`;
  }

  function drawDependencyLines() {
    const host = $('#boardHost');
    if (!host || !state.data || state.view !== 'tasks') return;
    const board = host.querySelector('.board');
    if (!board) return;
    let svg = board.querySelector('svg.dependency-svg');
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'dependency-svg');
      svg.setAttribute('aria-hidden', 'true');
      board.prepend(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const cards = new Map();
    for (const el of host.querySelectorAll('.task-card:not(.pr-card)[data-number]')) {
      const num = Number(el.dataset.number);
      if (!cards.has(num)) cards.set(num, el);
    }
    if (cards.size < 2) return;
    const boardRect = board.getBoundingClientRect();
    const width = board.clientWidth;
    const height = board.clientHeight;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));

    const anchor = (rect, other) => {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const ox = other.left + other.width / 2;
      const oy = other.top + other.height / 2;
      const dx = ox - cx;
      const dy = oy - cy;
      if (Math.abs(dx) >= Math.abs(dy)) {
        return {
          x: (dx >= 0 ? rect.right : rect.left) - boardRect.left,
          y: cy - boardRect.top,
          side: dx >= 0 ? 'right' : 'left',
        };
      }
      return {
        x: cx - boardRect.left,
        y: (dy >= 0 ? rect.bottom : rect.top) - boardRect.top,
        side: dy >= 0 ? 'bottom' : 'top',
      };
    };

    const seen = new Set();
    for (const issue of state.data.model.issues || []) {
      const src = cards.get(issue.number);
      if (!src) continue;
      for (const depNum of issue.dependencies || []) {
        if (depNum === issue.number) continue;
        const dst = cards.get(depNum);
        if (!dst) continue;
        const key = issue.number < depNum ? `${issue.number}-${depNum}` : `${depNum}-${issue.number}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const r1 = src.getBoundingClientRect();
        const r2 = dst.getBoundingClientRect();
        const a = anchor(r1, r2);
        const b = anchor(r2, r1);
        let d;
        let mx;
        let my;
        if (a.side === 'left' || a.side === 'right') {
          const c = Math.max(24, Math.min(80, Math.abs(b.x - a.x) / 2));
          const c1x = a.x + (a.side === 'right' ? c : -c);
          const c2x = b.x + (b.side === 'left' ? -c : c);
          d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${c1x.toFixed(1)} ${a.y.toFixed(1)}, ${c2x.toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
          mx = 0.125 * a.x + 0.375 * c1x + 0.375 * c2x + 0.125 * b.x;
          my = 0.5 * a.y + 0.5 * b.y;
        } else {
          const c = Math.max(24, Math.min(80, Math.abs(b.y - a.y) / 2));
          const c1y = a.y + (a.side === 'bottom' ? c : -c);
          const c2y = b.y + (b.side === 'top' ? -c : c);
          d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${a.x.toFixed(1)} ${c1y.toFixed(1)}, ${b.x.toFixed(1)} ${c2y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
          mx = 0.5 * a.x + 0.5 * b.x;
          my = 0.125 * a.y + 0.375 * c1y + 0.375 * c2y + 0.125 * b.y;
        }
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('class', 'dep-line');
        path.setAttribute('data-a', String(issue.number));
        path.setAttribute('data-b', String(depNum));
        svg.appendChild(path);
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', mx.toFixed(1));
        dot.setAttribute('cy', my.toFixed(1));
        dot.setAttribute('r', '3');
        dot.setAttribute('class', 'dep-dot');
        dot.setAttribute('data-a', String(issue.number));
        dot.setAttribute('data-b', String(depNum));
        svg.appendChild(dot);
      }
    }
  }

  function setDependencyHighlight(num) {
    const host = $('#boardHost');
    if (!host) return;
    const svg = host.querySelector('svg.dependency-svg');
    if (!svg) return;
    const items = Array.from(svg.querySelectorAll('.dep-line, .dep-dot'));
    const cards = Array.from(host.querySelectorAll('.task-card:not(.pr-card)[data-number]'));
    if (num == null) {
      svg.classList.remove('has-highlight');
      items.forEach((el) => el.classList.remove('is-active'));
      cards.forEach((c) => c.classList.remove('dep-highlight'));
      return;
    }
    const key = String(num);
    const related = new Set();
    items.forEach((el) => {
      const active = el.getAttribute('data-a') === key || el.getAttribute('data-b') === key;
      el.classList.toggle('is-active', active);
      if (active) {
        related.add(el.getAttribute('data-a'));
        related.add(el.getAttribute('data-b'));
      }
    });
    svg.classList.add('has-highlight');
    cards.forEach((c) => c.classList.toggle('dep-highlight', related.has(String(c.dataset.number))));
  }

  function renderBoard() {
    const host = $('#boardHost');
    if (!host) return;
    renderProjectLine();
    if (!state.viewer) { host.innerHTML = ''; return; }
    if (!state.activeRepo) {
      host.innerHTML = `<div class="state-panel"><p>${state.projects.length ? 'Bir proje seç.' : 'Erişilebilir proje yok. GitHub App’in bu repoya kurulu olduğundan ve hesabının repoya erişimi olduğundan emin ol.'}</p></div>`;
      return;
    }
    if (state.error) {
      host.innerHTML = `<div class="state-panel"><p>${Core.escapeHtml(errorMessage(state.error))}</p>` +
        `<div class="state-actions"><button class="btn" id="retryBtn">Tekrar dene</button></div></div>`;
      return;
    }
    if (!state.data || state.data.repo !== state.activeRepo) {
      host.innerHTML = '<div class="state-panel loading">yükleniyor…</div>';
      return;
    }
    const model = state.data.model;
    host.innerHTML = `<div class="board">${poolSectionHtml(model)}${prSectionHtml()}${teamSectionHtml(model)}</div>`;
    requestAnimationFrame(drawDependencyLines);
  }

  function render() {
    renderHeader();
    renderLogin();
    if (state.viewer && state.view === 'articles') renderArticles();
    else renderBoard();
    if (state.drawerNumber != null) {
      if (state.data && state.viewer) renderDrawer();
      else closeDrawer();
    }
  }

  // ---------------- Drawer / task detail ----------------

  function findIssue(number) {
    if (!state.data) return null;
    const n = Number(number);
    return state.data.model.byNumber.get(n) || state.data.prByNumber.get(n) || null;
  }

  function commentHtml(c) {
    const user = c.user || {};
    const preview = Core.truncate(Core.stripMarkdown(c.body), 78);
    return `<details class="comment-dropdown"${state.commentsAllOpen ? ' open' : ''}>` +
      `<summary class="comment-head">${avatarHtml(user, 'avatar-sm')}` +
      `<span class="comment-author">${Core.escapeHtml(personName(user))}</span>` +
      `<span class="comment-time">${Core.escapeHtml(Core.formatRelativeTime(c.created_at))}</span>` +
      `<span class="comment-preview">${Core.escapeHtml(preview)}</span>` +
      `<svg class="comment-caret" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>` +
      `</summary>` +
      `<div class="comment-body md">${Core.renderMarkdown(c.body)}</div></details>`;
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
    const isPr = Boolean(issue.isPull);
    const labels = issue.labels.filter((l) => !['status:ready', 'blocked', 'status:blocked'].includes(l.toLowerCase()));
    const labelsHtml = labels.length
      ? `<div class="label-row">${labels.map((l) => `<span class="label">${Core.escapeHtml(l)}</span>`).join('')}</div>`
      : '';
    const assigneeHtml = issue.assignees.length
      ? `<div class="assignees">${issue.assignees.map((a) => `<span class="assignee">${avatarHtml(a, 'avatar-xs')}<span>${Core.escapeHtml(personName(a))}</span></span>`).join('')}</div>`
      : (isPr ? '' : '<div class="assignees muted">atanmamış</div>');
    const comments = issue.comments || [];
    const commentsToggle = comments.length
      ? `<button class="btn comments-toggle-btn" id="toggleCommentsBtn" type="button" title="Tüm AI çıktılarını aç">${state.commentsAllOpen ? 'Tümünü kapat' : 'Tümünü aç'}</button>`
      : '';
    const activityHtml = comments.length
      ? comments.map(commentHtml).join('')
      : '<p class="muted small">Henüz yorum yok.</p>';

    let footerAction = '';
    if (isPr) {
      footerAction = '<span class="muted small">pull request</span>';
    } else if (state.viewer) {
      const memberMap = new Map();
      const addMember = (u) => {
        if (!u || !u.login) return;
        const key = u.login.toLowerCase();
        if (!memberMap.has(key)) memberMap.set(key, { login: u.login, name: personName(u) });
      };
      addMember(state.viewer);
      for (const m of (state.data.model.members || [])) addMember(m);
      for (const a of issue.assignees) addMember(a);
      const members = Array.from(memberMap.values()).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
      const assignedKeys = new Set(issue.assignees.map((a) => a.login.toLowerCase()));
      const original = Array.from(assignedKeys).sort().join(',');
      const checklist = members.map((m) => {
        const checked = assignedKeys.has(m.login.toLowerCase());
        const label = m.name && m.name.toLowerCase() !== m.login.toLowerCase() ? `${m.name} (@${m.login})` : m.login;
        return `<label class="assign-item"><input type="checkbox" class="assign-check" value="${Core.escapeHtml(m.login)}"${checked ? ' checked' : ''}><span>${Core.escapeHtml(label)}</span></label>`;
      }).join('');
      footerAction = `<div class="assign-box" data-original="${Core.escapeHtml(original)}">` +
        `<span class="assign-label">Assign</span>` +
        `<div class="assign-list">${checklist}</div>` +
        `<button class="btn primary" id="assignBtn" data-number="${issue.number}" disabled>Assign et</button>` +
        `</div>`;
    } else {
      footerAction = '<span class="muted small">giriş gerekli</span>';
    }

    const bodyHtml = issue.body
      ? `<section class="task-body-section"><h3>Açıklama</h3><div class="md">${Core.renderMarkdown(issue.body)}</div></section>`
      : '';
    root.innerHTML = `<div class="drawer-backdrop" data-close-drawer></div>` +
      `<aside class="drawer task-modal" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">` +
      `<div class="drawer-top"><span class="repo-mini">${Core.escapeHtml(state.data.repo)}</span>` +
      `<button class="icon-btn" data-close-drawer aria-label="Kapat">` +
      `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></div>` +
      `<div class="drawer-scroll">` +
      `<h2 id="drawerTitle" class="drawer-title">${Core.escapeHtml(parsed.cleanTitle)}</h2>` +
      `<div class="drawer-meta"><span class="status-pill s-${issue.status}"><span class="status-dot"></span>${Core.escapeHtml(issue.statusText)}</span>` +
      `<span>#${issue.number}</span>${parsed.tag ? `<span class="meta-sep">·</span><span>${Core.escapeHtml(parsed.tag)}</span>` : ''}` +
      (isPr && issue.head && issue.base && issue.head.ref ? `<span class="meta-sep">·</span><span class="pr-branch">${Core.escapeHtml(issue.head.ref)} → ${Core.escapeHtml(issue.base.ref)}</span>` : '') +
      `<span class="meta-sep">·</span><span>${Core.escapeHtml(Core.formatRelativeTime(issue.updated_at))} güncellendi</span></div>` +
      `<div class="task-people">${assigneeHtml}${labelsHtml}</div>` +
      `<div class="task-modal-content ${issue.body ? '' : 'single'}">${bodyHtml}` +
      `<section class="activity-block"><div class="activity-head"><h3>Son hareketler</h3>${commentsToggle}</div>${activityHtml}</section>` +
      `</div>` +
      `</div>` +
      `<div class="drawer-footer"><a class="gh-link" href="${Core.escapeHtml(issue.html_url)}" target="_blank" rel="noopener noreferrer">GitHub’da aç ↗</a>` +
      `<div class="claim-box">${footerAction}</div></div></aside>`;

    document.body.classList.add('drawer-open');
    const closeBtn = $('.drawer .icon-btn', root);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function openDrawer(number) {
    state.drawerNumber = Number(number);
    state.commentsAllOpen = false;
    renderDrawer();
  }

  function closeDrawer() {
    state.drawerNumber = null;
    const root = $('#drawerRoot');
    if (root) root.innerHTML = '';
    document.body.classList.remove('drawer-open');
  }

  function updateAssignButton() {
    const root = $('#drawerRoot');
    const btn = $('#assignBtn');
    const box = root ? $('.assign-box', root) : null;
    if (!root || !btn || !box || !state.viewer) return;
    const checks = Array.from(root.querySelectorAll('.assign-check'));
    const selected = checks.filter((c) => c.checked).map((c) => c.value.toLowerCase()).sort().join(',');
    const original = box.dataset.original || '';
    btn.disabled = selected === original;
    btn.textContent = 'Assign et';
  }

  async function assignIssue(number) {
    const root = $('#drawerRoot');
    if (!root || !state.viewer || !state.data) return;
    const checks = Array.from(root.querySelectorAll('.assign-check'));
    const assignees = checks.filter((c) => c.checked).map((c) => c.value);
    const btn = $('#assignBtn');
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
      const res = await api('/api/assign', {
        method: 'POST',
        body: { repo: state.data.repo, number: Number(number), assignees },
      });
      closeDrawer();
      await syncProject({ quiet: true });
      toast(res && res.unchanged ? 'Atama değişmedi.' : 'Atamalar güncellendi.');
    } catch (err) {
      if (btn) { btn.textContent = 'Assign et'; }
      updateAssignButton();
      if (err && err.auth) {
        state.viewer = null;
        state.data = null;
        state.loginMessage = 'Oturum sona erdi. Tekrar giriş yap.';
        closeDrawer();
        render();
        return;
      }
      toast(errorMessage(err));
    }
  }

  async function claimIssue(number, note) {
    const issue = findIssue(number);
    if (!issue || !state.viewer) return;
    const btn = $('#claimBtn');
    if (btn) { btn.disabled = true; btn.textContent = '…'; }
    try {
      const res = await api('/api/claim', {
        method: 'POST',
        body: { repo: state.data.repo, number: Number(number), note: String(note || '').trim() },
      });
      closeDrawer();
      await syncProject({ quiet: true });
      if (res && res.assigned === false && res.warning) toast(res.warning);
      else toast(`Claim edildi · @${state.viewer.login}`);
    } catch (err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Claim et'; }
      if (err && err.auth) {
        state.viewer = null;
        state.data = null;
        state.loginMessage = 'Oturum sona erdi. Tekrar giriş yap.';
        closeDrawer();
        render();
        return;
      }
      toast(errorMessage(err));
    }
  }

  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  // ---------------- Events ----------------

  function bindEvents() {
    const select = $('#projectSelect');
    select.addEventListener('change', () => {
      state.activeRepo = select.value;
      state.data = null;
      state.error = null;
      closeDrawer();
      if (state.activeRepo) safeSetStr(LS.active, state.activeRepo);
      renderHeader();
      renderBoard();
      if (state.activeRepo) syncProject();
    });

    const themeBtn = $('#themeBtn');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const T = window.TaskPickerTheme;
        if (!T) return;
        T.set(T.next());
        T.updateButton();
      });
    }

    const tasksTab = $('#tasksTab');
    const articlesTab = $('#articlesTab');
    if (tasksTab) tasksTab.addEventListener('click', () => setView('tasks'));
    if (articlesTab) articlesTab.addEventListener('click', () => setView('articles'));

    $('#syncBtn').addEventListener('click', () => refreshCurrent());
    $('#brandLink').addEventListener('click', (e) => {
      e.preventDefault();
      refreshCurrent();
    });
    const logoutBtn = $('#logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
        window.location.href = '/';
      });
    }

    $('#boardHost').addEventListener('click', (e) => {
      if (e.target.closest('#toggleAllTasksBtn')) {
        state.showAllPool = !state.showAllPool;
        renderBoard();
        return;
      }
      const card = e.target.closest('.task-card');
      if (card) openDrawer(card.dataset.number);
      if (e.target.closest('#retryBtn')) syncProject();
    });
    $('#boardHost').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.task-card');
      if (!card) return;
      e.preventDefault();
      openDrawer(card.dataset.number);
    });
    const boardHost = $('#boardHost');
    boardHost.addEventListener('mouseover', (e) => {
      const card = e.target.closest('.task-card:not(.pr-card)');
      if (card) setDependencyHighlight(card.dataset.number);
    });
    boardHost.addEventListener('mouseleave', () => setDependencyHighlight(null));
    boardHost.addEventListener('focusin', (e) => {
      const card = e.target.closest('.task-card:not(.pr-card)');
      if (card) setDependencyHighlight(card.dataset.number);
    });
    boardHost.addEventListener('focusout', (e) => {
      if (!boardHost.contains(e.relatedTarget)) setDependencyHighlight(null);
    });
    boardHost.addEventListener('click', (e) => {
      const card = e.target.closest('.task-card:not(.pr-card)');
      if (card) setDependencyHighlight(card.dataset.number);
    });

    $('#articlesHost').addEventListener('click', (e) => {
      const readBtn = e.target.closest('.article-read-btn');
      if (readBtn) {
        toggleArticleRead(Number(readBtn.dataset.number), readBtn.dataset.read === 'true');
        return;
      }
      if (e.target.closest('#articlesRetryBtn')) loadArticles();
    });

    $('#drawerRoot').addEventListener('click', (e) => {
      if (e.target.closest('[data-close-drawer]')) { closeDrawer(); return; }
      const commentsToggle = e.target.closest('#toggleCommentsBtn');
      if (commentsToggle) {
        const details = Array.from(document.querySelectorAll('#drawerRoot details.comment-dropdown'));
        const anyClosed = details.some((d) => !d.open);
        details.forEach((d) => { d.open = anyClosed; });
        state.commentsAllOpen = anyClosed;
        commentsToggle.textContent = anyClosed ? 'Tümünü kapat' : 'Tümünü aç';
        return;
      }
      const assignBtn = e.target.closest('#assignBtn');
      if (assignBtn) {
        assignIssue(Number(assignBtn.dataset.number));
        return;
      }
      const claimBtn = e.target.closest('#claimBtn');
      if (claimBtn) {
        const noteInput = $('#claimNote');
        claimIssue(Number(claimBtn.dataset.number), noteInput ? noteInput.value : '');
      }
    });
    $('#drawerRoot').addEventListener('change', (e) => {
      if (e.target.classList && e.target.classList.contains('assign-check')) updateAssignButton();
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(drawDependencyLines, 120);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.drawerNumber != null) closeDrawer();
    });
  }

  function startTimers() {
    setInterval(() => {
      const el = $('#syncText');
      if (el) updateSyncText(el);
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.viewer) {
        const el = $('#syncText');
        if (el) updateSyncText(el);
      }
    });
  }

  async function init() {
    loadLocal();
    bindEvents();
    const params = new URLSearchParams(window.location.search);
    const loginParam = params.get('login');
    if (loginParam === 'forbidden') {
      state.loginMessage = 'Bu GitHub hesabı panel için yetkili değil. latentquarry repo erişimi gerekli.';
    } else if (loginParam === 'failed') {
      state.loginMessage = 'GitHub girişi tamamlanamadı. Tekrar dene.';
    }
    if (loginParam) {
      try { history.replaceState({}, '', window.location.pathname + window.location.hash); } catch (_) {}
    }
    state.booted = true;
    const ok = await fetchMe();
    render();
    if (ok) {
      if (state.view === 'articles') await loadArticles();
      else if (state.activeRepo) await syncProject();
    }
    startTimers();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
