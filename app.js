/* task-picker — minimal hosted research panel client. No dependencies, no build step. */
(function () {
  'use strict';

  const Core = window.TaskPickerCore;
  const PANEL_URL = 'https://panel.latentquarry.dev';
  const LS = {
    active: 'tp.active.v2',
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
    articlesProject: '',
    articlesRepo: '',
    articlesHasPlan: true,
    articlesPhases: [],
    articlePhaseTitles: {},
    articlesLoading: false,
    articlesError: null,
    articlesSyncedAt: '',
    articlesSeq: 0,
    articleBusy: new Set(),
    commentsAllOpen: false,
    depPanel: null,
    showMergedPrs: false,
    statusFilter: '',
    relatedPrView: null,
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
      const defaultRepo = typeof me.defaultRepo === 'string' ? me.defaultRepo : '';
      if (!state.projects.includes(state.activeRepo)) {
        state.activeRepo = state.projects.includes(defaultRepo) ? defaultRepo : (state.projects[0] || '');
      }
      if (!state.articlesProject) state.articlesProject = state.activeRepo;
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
      const prByIssue = new Map();
      const isActivePr = (pr) => pr.status === 'pr-open' || pr.status === 'pr-draft';
      for (const pr of pulls) {
        for (const n of pr.linkedIssues || []) {
          const prev = prByIssue.get(n);
          if (!prev) { prByIssue.set(n, pr); continue; }
          const a1 = isActivePr(prev);
          const a2 = isActivePr(pr);
          if ((a2 && !a1) || (a2 === a1 && new Date(pr.updated_at || 0) > new Date(prev.updated_at || 0))) {
            prByIssue.set(n, pr);
          }
        }
      }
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
        prByIssue,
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
    const statBtn = (status, dotClass, count, label) => {
      const active = state.statusFilter === status;
      return `<button class="stat stat-btn${active ? ' is-active' : ''}" type="button" data-status-filter="${status}" aria-pressed="${active ? 'true' : 'false'}" title="${active ? 'Filtreyi kaldır' : `Sadece ${label} görevleri göster`}">` +
        `<span class="status-dot ${dotClass}"></span>${count} ${label}</button>`;
    };
    const stats = statBtn('ready', 's-ready-dot', c.ready, 'hazır') +
      statBtn('blocked', 's-blocked-dot', c.blocked, 'bloklu') +
      statBtn('active', 's-active-dot', c.active, 'devam') +
      statBtn('done', 's-done-dot', c.done, 'bitti');
    const toggleBtn = (model.issues || []).length
      ? `<button class="text-btn view-all-btn" id="toggleAllTasksBtn" type="button">${state.showAllPool ? 'Daralt' : 'Tüm taskları görüntüle'}</button>`
      : '';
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
    line.innerHTML = `<div class="pool-head-row"><span class="pool-heading">Havuz</span>${commitHtml}</div>` +
      `<div class="pool-controls"><div class="stats">${stats}</div>${toggleBtn}</div>`;
  }

  function cardAssigneesHtml(assignees) {
    if (!assignees || !assignees.length) return '';
    const MAX = 4;
    const shown = assignees.slice(0, MAX);
    const rest = assignees.length - MAX;
    const names = assignees.map((a) => personName(a)).join(', ');
    const avatars = shown.map((a) => avatarHtml(a, 'avatar-xs card-avatar')).join('');
    const more = rest > 0
      ? `<span class="avatar avatar-xs card-avatar avatar-more" aria-hidden="true">...</span>`
      : '';
    return `<div class="card-assignees" title="${Core.escapeHtml(names)}">${avatars}${more}</div>`;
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
    const assigneesHtml = cardAssigneesHtml(issue.assignees);
    const foot = (activity || assigneesHtml)
      ? `<div class="task-foot">${activity}${assigneesHtml}</div>`
      : '';
    const checkSvg = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.3 8.4l2.7 2.7 6.5-6.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    let stateMark;
    if (issue.status === 'done') {
      stateMark = `<span class="task-state-mark state-done" title="Tamamlandı" aria-label="Tamamlandı">${checkSvg}</span>`;
    } else if (issue.status === 'blocked') {
      stateMark = '<span class="task-state-mark state-blocked" title="Bloklu" aria-label="Bloklu">!</span>';
    } else if ((issue.assignees || []).length) {
      stateMark = '<span class="task-state-mark state-assigned" title="Atanmış — bekliyor" aria-label="Atanmış, bekliyor">…</span>';
    } else {
      stateMark = '<span class="task-state-mark state-unassigned" title="Atanmamış — claim edilebilir" aria-label="Atanmamış"><span class="state-dot-core"></span></span>';
    }
    return `<article class="task-card s-${issue.status}" data-number="${issue.number}" tabindex="0" role="button" aria-label="${Core.escapeHtml(parsed.cleanTitle)}">` +
      stateMark +
      `<div class="task-title">${Core.escapeHtml(parsed.cleanTitle)}</div>` +
      `<div class="task-meta">${depBadge}<span class="meta-sep">·</span><span class="status-dot"></span><span>${Core.escapeHtml(issue.statusText)}</span>` +
      `<span class="meta-sep">·</span><span>#${issue.number}</span>` +
      (showTag && parsed.tag ? `<span class="meta-sep">·</span><span class="task-tag">${Core.escapeHtml(parsed.tag)}</span>` : '') +
      `</div>${foot}</article>`;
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
    const allTasks = model.issues || [];
    const pool = state.statusFilter ? allTasks.filter((t) => t.status === state.statusFilter) : allTasks;
    const groups = Core.groupTasksByPhase(pool).map((g) => ({
      ...g,
      tasks: g.tasks.slice().sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || a.number - b.number),
    }));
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
    return `<section class="pool-section" aria-label="Görevler">${tasksHtml}</section>`;
  }

  function teamSectionHtml(model) {
    const members = model.members.length
      ? model.members.map((m) => {
          const tasks = state.statusFilter
            ? (m.tasks || []).filter((t) => t.status === state.statusFilter)
            : (m.tasks || []);
          return memberColumnHtml({ ...m, tasks });
        }).join('')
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

  function articleLinksHtml(a) {
    const pdf = a.pdf_url
      ? `<a class="article-link" href="${Core.escapeHtml(a.pdf_url)}" target="_blank" rel="noopener noreferrer">PDF ↗</a>`
      : '';
    const issue = a.issue_url
      ? `<a class="article-link" href="${Core.escapeHtml(a.issue_url)}" target="_blank" rel="noopener noreferrer">#${a.number} ↗</a>`
      : '';
    return pdf + issue;
  }

  function articleCardHtml(a) {
    const read = isArticleReadByViewer(a);
    const readCount = Object.keys(a.read_by || {}).length;
    const prio = a.priority_code
      ? `<span class="article-prio prio-${Core.escapeHtml(a.priority_code)}">${Core.escapeHtml(a.priority_code)}</span>`
      : '';
    const authors = [a.authors, a.venue].filter(Boolean).join(' · ');
    const links = articleLinksHtml(a);
    const busy = state.articleBusy.has(Number(a.number));
    const decision = a.decision
      ? `<span class="article-decision">${Core.escapeHtml(a.decision)}</span>`
      : '';
    const reason = a.reason
      ? `<p class="article-reason">${Core.escapeHtml(a.reason)}</p>`
      : '';
    const guideHtml = a.guide && a.guide.length
      ? `<details class="article-guide"><summary>Okuma rehberi</summary><div class="article-guide-body">` +
        a.guide.map((sec) => `<div class="guide-section"><div class="guide-heading">${Core.escapeHtml(sec.heading)}</div>` +
          `<div class="md guide-md">${Core.renderMarkdown(sec.body)}</div></div>`).join('') +
        `</div></details>`
      : '';
    return `<article class="article-card${read ? ' is-read' : ''}">` +
      `<div class="article-top"><span class="article-read-dot" aria-hidden="true"></span>${prio}${decision}` +
      `<span class="article-meta">${Core.escapeHtml(authors)}</span></div>` +
      `<h3 class="article-title">${Core.escapeHtml(a.title)}</h3>` +
      reason + guideHtml +
      `<div class="article-footer"><div class="article-links">${links}</div>` +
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
    const required = state.articles.filter((a) => a.required);
    const skipped = state.articles.filter((a) => !a.required);
    const tracked = state.articlesHasPlan ? required : state.articles;
    const readTotal = tracked.filter(isArticleReadByViewer).length;
    const header = `<div class="articles-head"><div><h1>Makale takibi</h1>` +
      `<p class="muted small">Faz bazında okunması gereken makaleler; okundu işaretlemek GitHub’daki mevcut <code>/read</code> workflow’unu tetikler.</p></div>` +
      `<span class="member-sub">${readTotal} / ${tracked.length} okundu</span></div>`;
    const sections = phases.map((phase) => {
      const list = required.filter((a) => (a.phases || []).includes(phase));
      if (!list.length) return '';
      const readCount = list.filter(isArticleReadByViewer).length;
      const phaseTitle = state.articlePhaseTitles && state.articlePhaseTitles[phase]
        ? `<span class="phase-subtitle">${Core.escapeHtml(state.articlePhaseTitles[phase])}</span>`
        : '';
      return `<section class="article-phase" aria-label="${Core.escapeHtml(phase)}">` +
        `<header class="phase-head article-phase-head"><span class="phase-name">${Core.escapeHtml(phase)}</span>${phaseTitle}` +
        `<span class="member-sub">${list.length} makale · ${readCount} okundu</span></header>` +
        `<div class="article-grid">${list.map(articleCardHtml).join('')}</div></section>`;
    }).join('');
    const planNotice = !state.articlesHasPlan
      ? `<div class="state-panel"><p>Bu proje için okuma analizi (docs/article_analysis.md) bulunamadı.</p></div>`
      : '';
    const viewRepo = state.articlesRepo || state.articlesProject || state.activeRepo;
    const projectOptions = (state.projects || []).map((repo) =>
      `<option value="${Core.escapeHtml(repo)}"${repo === viewRepo ? ' selected' : ''}>${Core.escapeHtml(repo)}</option>`
    ).join('');
    const linksForSkip = (a) => articleLinksHtml(a);
    const skipRows = skipped.map((a) => {
      const authors = [a.authors, a.venue].filter(Boolean).join(' · ');
      return `<div class="article-skip-row"><div class="article-skip-main">` +
        `<div class="article-title">${Core.escapeHtml(a.title)}</div>` +
        `<div class="article-meta">${Core.escapeHtml(authors)}${a.decision ? ` · ${Core.escapeHtml(a.decision)}` : ''}</div>` +
        (a.reason ? `<div class="article-reason">${Core.escapeHtml(a.reason)}</div>` : '') +
        `</div><div class="article-links">${linksForSkip(a)}</div></div>`;
    }).join('');
    const skipTitle = state.articlesHasPlan ? `Gerek yok / Atla (${skipped.length})` : `Genel makale listesi (${skipped.length})`;
    const skipHtml = skipped.length
      ? `<details class="article-skip" open><summary>${skipTitle}</summary><div class="article-skip-list">${skipRows}</div></details>`
      : '';
    const general = `<section class="articles-general" aria-label="Genel görünüm">` +
      `<h2>Genel görünüm</h2>` +
      `<div class="articles-general-picker-row">` +
      `<label class="articles-project-picker"><span class="member-sub">Proje</span>` +
      `<select id="articlesProjectSelect" class="ghost-select project-inline-select" aria-label="Makale projesi seç">${projectOptions}</select></label>` +
      `<div class="articles-general-summary muted small">` +
      (state.articlesHasPlan
        ? `${Core.escapeHtml(viewRepo)} · ${required.length} okunmalı · ${skipped.length} gerek yok · ${readTotal}/${required.length} okundu`
        : `${Core.escapeHtml(viewRepo)} · ${state.articles.length} makale (okuma analizi yok)`) +
      `</div></div>${planNotice}${skipHtml}</section>`;
    host.innerHTML = header + (sections || '') + general;
  }

  async function loadArticles(opts) {
    opts = opts || {};
    if (!state.viewer) return;
    const repo = opts.repo || state.articlesProject || state.activeRepo;
    if (!repo) {
      state.articles = [];
      state.articlesRepo = '';
      state.articlesError = new Error('Önce bir proje seç.');
      render();
      return;
    }
    const seq = ++state.articlesSeq;
    state.articlesLoading = true;
    if (!opts.quiet) state.articlesError = null;
    renderHeader();
    renderArticles();
    try {
      const res = await api(`/api/articles?repo=${encodeURIComponent(repo)}`);
      if (seq !== state.articlesSeq) return;
      state.articles = Array.isArray(res.articles) ? res.articles : [];
      state.articlesRepo = res.repo || repo;
      state.articlesProject = state.articlesRepo;
      state.articlesHasPlan = Boolean(res.hasPlan);
      state.articlesPhases = Array.isArray(res.phases) && res.phases.length ? res.phases : ['Phase 0', 'Phase 1', 'Phase 2', 'Phase 3'];
      state.articlePhaseTitles = res.phaseTitles && typeof res.phaseTitles === 'object' ? res.phaseTitles : {};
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
    closeDepPanel();
    render();
    if (nextView === 'articles') {
      if (state.activeRepo && !state.articlesProject) state.articlesProject = state.activeRepo;
      if (state.viewer && (!state.articles || state.articlesRepo !== state.articlesProject) && !state.articlesLoading) {
        loadArticles({ repo: state.articlesProject });
      }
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
    const peopleMap = new Map();
    const addPerson = (u) => {
      if (!u || !u.login) return;
      const key = u.login.toLowerCase();
      if (!peopleMap.has(key)) peopleMap.set(key, u);
    };
    for (const u of pr.assignees || []) addPerson(u);
    addPerson(pr.user);
    const peopleHtml = cardAssigneesHtml(Array.from(peopleMap.values()));
    let activity = '';
    if (latest && latest.user) {
      const snippet = Core.truncate(Core.stripMarkdown(latest.body), 78);
      if (snippet) {
        activity = `<div class="task-activity" title="${Core.escapeHtml(snippet)}">` +
          `<span class="activity-author">${Core.escapeHtml(personName(latest.user))}</span> ${Core.escapeHtml(snippet)}</div>`;
      }
    }
    const foot = (activity || peopleHtml)
      ? `<div class="task-foot">${activity}${peopleHtml}</div>`
      : '';
    const branch = pr.head && pr.base && pr.head.ref ? `${pr.head.ref} → ${pr.base.ref}` : '';
    return `<article class="task-card pr-card s-${pr.status}" data-number="${pr.number}" tabindex="0" role="button" aria-label="${Core.escapeHtml(parsed.cleanTitle)}">` +
      `<div class="task-title">${Core.escapeHtml(parsed.cleanTitle)}</div>` +
      `<div class="task-meta"><span class="status-dot"></span><span>${Core.escapeHtml(pr.statusText)}</span>` +
      `<span class="meta-sep">·</span><span>#${pr.number}</span>` +
      (branch ? `<span class="meta-sep">·</span><span class="pr-branch">${Core.escapeHtml(branch)}</span>` : '') +
      `</div>${foot}</article>`;
  }

  function prSectionHtml() {
    if (state.statusFilter) return '';
    const all = (state.data && state.data.pulls) || [];
    if (!all.length) return '';
    const active = all.filter((pr) => pr.status === 'pr-open' || pr.status === 'pr-draft');
    const hidden = all.filter((pr) => pr.status !== 'pr-open' && pr.status !== 'pr-draft');
    const list = state.showMergedPrs ? all.slice() : active.slice();
    const order = { 'pr-open': 0, 'pr-draft': 1, 'pr-merged': 2, 'pr-closed': 3 };
    const sorted = list.sort((a, b) => {
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (d) return d;
      return new Date(b.updated_at || 0) - new Date(a.updated_at || 0);
    });
    const toggle = hidden.length
      ? `<button class="text-btn merged-pr-toggle" id="toggleMergedPrsBtn" type="button">${state.showMergedPrs ? 'Mergelenenleri gizle' : `Mergelenenleri göster (${hidden.length})`}</button>`
      : '';
    const body = sorted.length
      ? `<div class="pr-grid">${sorted.map(prCardHtml).join('')}</div>`
      : '<div class="col-empty">Aktif PR yok.</div>';
    return `<section class="pr-section" aria-label="Pull request'ler">` +
      `<header class="section-head"><span class="section-label">PR'lar</span>` +
      `<span class="member-sub">${active.length} aktif PR</span>${toggle}</header>` +
      `${body}</section>`;
  }

  function drawDependencyLines() {
    const host = $('#boardHost');
    if (!host || !state.data || state.view !== 'tasks') return;
    const board = host.querySelector('.board');
    if (!board) return;
    const poolSection = board.querySelector('.pool-section');
    if (!poolSection) return;
    let svg = poolSection.querySelector('svg.dependency-svg');
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'dependency-svg');
      svg.setAttribute('aria-hidden', 'true');
      poolSection.prepend(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const cards = new Map();
    for (const el of poolSection.querySelectorAll('.task-card:not(.pr-card)[data-number]')) {
      const num = Number(el.dataset.number);
      if (!cards.has(num)) cards.set(num, el);
    }
    if (cards.size < 2) return;

    const boardRect = poolSection.getBoundingClientRect();
    const width = poolSection.clientWidth;
    const height = poolSection.clientHeight;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));

    const CELL = 8;
    const cols = Math.max(1, Math.ceil(width / CELL));
    const rows = Math.max(1, Math.ceil(height / CELL));
    const blocked = new Uint8Array(cols * rows);
    const allCardEls = poolSection.querySelectorAll('.task-card');
    const obstacles = [];
    for (const el of allCardEls) {
      const r = el.getBoundingClientRect();
      obstacles.push({
        left: r.left - boardRect.left,
        right: r.right - boardRect.left,
        top: r.top - boardRect.top,
        bottom: r.bottom - boardRect.top,
      });
    }
    const PAD = 5;
    for (const o of obstacles) {
      const c0 = Math.max(0, Math.floor((o.left - PAD) / CELL));
      const c1 = Math.min(cols - 1, Math.floor((o.right + PAD) / CELL));
      const r0 = Math.max(0, Math.floor((o.top - PAD) / CELL));
      const r1 = Math.min(rows - 1, Math.floor((o.bottom + PAD) / CELL));
      for (let r = r0; r <= r1; r += 1) {
        for (let c = c0; c <= c1; c += 1) {
          const cx = c * CELL + CELL / 2;
          const cy = r * CELL + CELL / 2;
          if (cx > o.left - PAD && cx < o.right + PAD && cy > o.top - PAD && cy < o.bottom + PAD) {
            blocked[r * cols + c] = 1;
          }
        }
      }
    }

    const cellCenter = (r, c) => ({ x: c * CELL + CELL / 2, y: r * CELL + CELL / 2 });
    const isFree = (r, c) => r >= 0 && c >= 0 && r < rows && c < cols && !blocked[r * cols + c];

    const nearestFree = (px, py) => {
      const c0 = Math.max(0, Math.min(cols - 1, Math.floor(px / CELL)));
      const r0 = Math.max(0, Math.min(rows - 1, Math.floor(py / CELL)));
      if (isFree(r0, c0)) return { r: r0, c: c0 };
      let best = null;
      let bestD = Infinity;
      for (let rad = 1; rad <= 9; rad += 1) {
        for (let r = r0 - rad; r <= r0 + rad; r += 1) {
          for (let c = c0 - rad; c <= c0 + rad; c += 1) {
            if (!isFree(r, c)) continue;
            const d = (r - r0) * (r - r0) + (c - c0) * (c - c0);
            if (d < bestD) { bestD = d; best = { r, c }; }
          }
        }
        if (best) break;
      }
      return best;
    };

    const pickPort = (rect, side) => {
      const cx = (rect.left + rect.right) / 2;
      const cy = (rect.top + rect.bottom) / 2;
      const centerC = Math.max(0, Math.min(cols - 1, Math.floor(cx / CELL)));
      const centerR = Math.max(0, Math.min(rows - 1, Math.floor(cy / CELL)));
      const tryCell = (r, c) => {
        if (!isFree(r, c)) return null;
        const pt = cellCenter(r, c);
        if (side === 'right' && pt.x <= rect.right + 1) return null;
        if (side === 'left' && pt.x >= rect.left - 1) return null;
        if (side === 'bottom' && pt.y <= rect.bottom + 1) return null;
        if (side === 'top' && pt.y >= rect.top - 1) return null;
        return { r, c, cell: pt };
      };
      let found = null;
      if (side === 'right' || side === 'left') {
        const startC = side === 'right'
          ? Math.floor((rect.right + 2) / CELL)
          : Math.floor((rect.left - 2) / CELL);
        const dir = side === 'right' ? 1 : -1;
        for (let off = 0; off <= 3 && !found; off += 1) {
          const r = centerR + (off % 2 === 0 ? (off / 2) : -(off + 1) / 2);
          for (let step = 0; step < 5 && !found; step += 1) {
            const c = startC + dir * step;
            const cell = tryCell(r, c);
            if (cell) found = cell;
          }
        }
        if (found) {
          const y = Math.max(rect.top + 2, Math.min(rect.bottom - 2, found.cell.y));
          return {
            start: { x: side === 'right' ? rect.right + 2 : rect.left - 2, y },
            cell: found,
            horizontal: true,
          };
        }
      } else {
        const startR = side === 'bottom'
          ? Math.floor((rect.bottom + 2) / CELL)
          : Math.floor((rect.top - 2) / CELL);
        const dir = side === 'bottom' ? 1 : -1;
        for (let off = 0; off <= 3 && !found; off += 1) {
          const c = centerC + (off % 2 === 0 ? (off / 2) : -(off + 1) / 2);
          for (let step = 0; step < 5 && !found; step += 1) {
            const r = startR + dir * step;
            const cell = tryCell(r, c);
            if (cell) found = cell;
          }
        }
        if (found) {
          const x = Math.max(rect.left + 2, Math.min(rect.right - 2, found.cell.x));
          return {
            start: { x, y: side === 'bottom' ? rect.bottom + 2 : rect.top - 2 },
            cell: found,
            horizontal: false,
          };
        }
      }
      return null;
    };

    const findRoute = (s, t) => {
      if (!s || !t) return null;
      const N = cols * rows * 4;
      const INF = 0x3fffffff;
      const dist = new Int32Array(N);
      dist.fill(INF);
      const prev = new Int32Array(N);
      prev.fill(-1);
      const heap = [];
      const push = (item) => {
        heap.push(item);
        let i = heap.length - 1;
        while (i > 0) {
          const par = (i - 1) >> 1;
          if (heap[par][0] <= item[0]) break;
          heap[i] = heap[par];
          i = par;
        }
        heap[i] = item;
      };
      const pop = () => {
        const top = heap[0];
        const last = heap.pop();
        if (heap.length) {
          let i = 0;
          const n = heap.length;
          while (true) {
            const l = i * 2 + 1;
            if (l >= n) break;
            const rr = l + 1;
            let m = l;
            if (rr < n && heap[rr][0] < heap[l][0]) m = rr;
            if (heap[m][0] >= last[0]) break;
            heap[i] = heap[m];
            i = m;
          }
          heap[i] = last;
        }
        return top;
      };
      const h = (r, c) => 10 * (Math.abs(r - t.r) + Math.abs(c - t.c));
      for (let d = 0; d < 4; d += 1) {
        const st = ((s.r * cols + s.c) << 2) | d;
        dist[st] = 0;
        push([h(s.r, s.c), 0, st]);
      }
      const DR = [0, 1, 0, -1];
      const DC = [1, 0, -1, 0];
      let goal = -1;
      while (heap.length) {
        const item = pop();
        const g = item[1];
        const state = item[2];
        if (g !== dist[state]) continue;
        const cell = state >> 2;
        const dir = state & 3;
        const r = Math.floor(cell / cols);
        const c = cell % cols;
        if (r === t.r && c === t.c) { goal = state; break; }
        for (let nd = 0; nd < 4; nd += 1) {
          const nr = r + DR[nd];
          const nc = c + DC[nd];
          if (!isFree(nr, nc)) continue;
          const isStart = r === s.r && c === s.c;
          const ng = g + 10 + ((!isStart && nd !== dir) ? 100 : 0);
          const ns = ((nr * cols + nc) << 2) | nd;
          if (ng < dist[ns]) {
            dist[ns] = ng;
            prev[ns] = state;
            push([ng + h(nr, nc), ng, ns]);
          }
        }
      }
      if (goal === -1) return null;
      const cells = [];
      let cur = goal;
      let guard = 0;
      while (cur !== -1 && guard < 100000) {
        const cell = cur >> 2;
        cells.push({ r: Math.floor(cell / cols), c: cell % cols });
        cur = prev[cur];
        guard += 1;
      }
      cells.reverse();
      const uniq = [];
      for (const p of cells) {
        const last = uniq[uniq.length - 1];
        if (!last || last.r !== p.r || last.c !== p.c) uniq.push(p);
      }
      return uniq;
    };

    const buildPathData = (points) => {
      const hitsObstacle = (r, a, b, c) => {
        if (r <= 0) return false;
        const len1 = Math.hypot(b.x - a.x, b.y - a.y);
        const len2 = Math.hypot(c.x - b.x, c.y - b.y);
        if (!len1 || !len2) return false;
        const p1 = { x: b.x - ((b.x - a.x) / len1) * r, y: b.y - ((b.y - a.y) / len1) * r };
        const p2 = { x: b.x + ((c.x - b.x) / len2) * r, y: b.y + ((c.y - b.y) / len2) * r };
        for (const t of [0.25, 0.5, 0.75]) {
          const mt = 1 - t;
          const x = mt * mt * p1.x + 2 * mt * t * b.x + t * t * p2.x;
          const y = mt * mt * p1.y + 2 * mt * t * b.y + t * t * p2.y;
          for (const o of obstacles) {
            if (x > o.left - 1 && x < o.right + 1 && y > o.top - 1 && y < o.bottom + 1) return true;
          }
        }
        return false;
      };
      const cleaned = [];
      for (const p of points) {
        const last = cleaned[cleaned.length - 1];
        if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
        cleaned.push(p);
      }
      const simp = [];
      for (let i = 0; i < cleaned.length; i += 1) {
        const p = cleaned[i];
        if (i > 0 && i < cleaned.length - 1) {
          const a = simp[simp.length - 1];
          const n = cleaned[i + 1];
          const sameX = Math.abs(a.x - p.x) < 0.5 && Math.abs(p.x - n.x) < 0.5;
          const sameY = Math.abs(a.y - p.y) < 0.5 && Math.abs(p.y - n.y) < 0.5;
          if (sameX || sameY) continue;
        }
        simp.push(p);
      }
      if (simp.length < 2) return null;
      const pts = [];
      let d = `M ${simp[0].x.toFixed(1)} ${simp[0].y.toFixed(1)}`;
      pts.push(simp[0]);
      for (let i = 1; i < simp.length - 1; i += 1) {
        const a = simp[i - 1];
        const b = simp[i];
        const c = simp[i + 1];
        const len1 = Math.hypot(b.x - a.x, b.y - a.y);
        const len2 = Math.hypot(c.x - b.x, c.y - b.y);
        if (!len1 || !len2) continue;
        let rad = Math.min(20, len1 / 2, len2 / 2);
        for (const candidate of [rad, 10, 5, 0]) {
          if (!hitsObstacle(candidate, a, b, c)) { rad = candidate; break; }
          rad = 0;
        }
        if (rad <= 0.5) {
          d += ` L ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
          pts.push(b);
          continue;
        }
        const p1 = { x: b.x - ((b.x - a.x) / len1) * rad, y: b.y - ((b.y - a.y) / len1) * rad };
        const p2 = { x: b.x + ((c.x - b.x) / len2) * rad, y: b.y + ((c.y - b.y) / len2) * rad };
        d += ` L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${b.x.toFixed(1)} ${b.y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
        pts.push(p1, p2);
      }
      const last = simp[simp.length - 1];
      d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
      pts.push(last);
      let total = 0;
      const segLens = [];
      for (let i = 1; i < pts.length; i += 1) {
        const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        segLens.push(len);
        total += len;
      }
      let target = total / 2;
      let mx = pts[0].x;
      let my = pts[0].y;
      for (let i = 1; i < pts.length; i += 1) {
        const len = segLens[i - 1];
        if (target <= len || i === pts.length - 1) {
          const frac = len ? Math.max(0, Math.min(1, target / len)) : 0;
          mx = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * frac;
          my = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * frac;
          break;
        }
        target -= len;
      }
      return { d, mx, my };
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
        const o1 = { left: r1.left - boardRect.left, right: r1.right - boardRect.left, top: r1.top - boardRect.top, bottom: r1.bottom - boardRect.top };
        const o2 = { left: r2.left - boardRect.left, right: r2.right - boardRect.left, top: r2.top - boardRect.top, bottom: r2.bottom - boardRect.top };
        const c1x = (o1.left + o1.right) / 2;
        const c1y = (o1.top + o1.bottom) / 2;
        const c2x = (o2.left + o2.right) / 2;
        const c2y = (o2.top + o2.bottom) / 2;
        const overlapY = Math.min(o1.bottom, o2.bottom) - Math.max(o1.top, o2.top);
        let side1;
        let side2;
        if (overlapY > 0) {
          if (c2x >= c1x) { side1 = 'right'; side2 = 'left'; }
          else { side1 = 'left'; side2 = 'right'; }
        } else if (c2y >= c1y) { side1 = 'bottom'; side2 = 'top'; }
        else { side1 = 'top'; side2 = 'bottom'; }
        let port1 = pickPort(o1, side1);
        let port2 = pickPort(o2, side2);
        if (!port1) port1 = pickPort(o1, side1 === 'right' ? 'left' : (side1 === 'left' ? 'right' : (side1 === 'bottom' ? 'top' : 'bottom')));
        if (!port2) port2 = pickPort(o2, side2 === 'right' ? 'left' : (side2 === 'left' ? 'right' : (side2 === 'bottom' ? 'top' : 'bottom')));
        if (!port1 || !port2) continue;
        const cells = findRoute({ r: port1.cell.r, c: port1.cell.c }, { r: port2.cell.r, c: port2.cell.c });
        if (!cells || cells.length < 1) continue;
        const cellPts = cells.map((p) => cellCenter(p.r, p.c));
        const points = [port1.start];
        if (port1.horizontal) points.push({ x: cellPts[0].x, y: port1.start.y });
        else points.push({ x: port1.start.x, y: cellPts[0].y });
        for (const p of cellPts) points.push(p);
        const lastCell = cellPts[cellPts.length - 1];
        if (port2.horizontal) points.push({ x: lastCell.x, y: port2.start.y });
        else points.push({ x: port2.start.x, y: lastCell.y });
        points.push(port2.start);
        const data = buildPathData(points);
        if (!data) continue;
        const edge = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        edge.setAttribute('class', 'dep-edge');
        edge.setAttribute('data-a', String(issue.number));
        edge.setAttribute('data-b', String(depNum));
        const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        hit.setAttribute('d', data.d);
        hit.setAttribute('class', 'dep-hit');
        edge.appendChild(hit);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', data.d);
        path.setAttribute('class', 'dep-line');
        path.setAttribute('data-a', String(issue.number));
        path.setAttribute('data-b', String(depNum));
        edge.appendChild(path);
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', data.mx.toFixed(1));
        dot.setAttribute('cy', data.my.toFixed(1));
        dot.setAttribute('r', '3');
        dot.setAttribute('class', 'dep-dot');
        dot.setAttribute('data-a', String(issue.number));
        dot.setAttribute('data-b', String(depNum));
        edge.appendChild(dot);
        svg.appendChild(edge);
      }
    }
  }

  function setDependencyHighlight(num) {
    const host = $('#boardHost');
    if (!host) return;
    const svg = host.querySelector('svg.dependency-svg');
    if (!svg) return;
    const items = Array.from(svg.querySelectorAll('.dep-line, .dep-dot'));
    const poolSection = host.querySelector('.pool-section');
    const cards = poolSection
      ? Array.from(poolSection.querySelectorAll('.task-card:not(.pr-card)[data-number]'))
      : [];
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

  function depRowHtml(issue, highlight) {
    const parsed = Core.parseTitle(issue.title);
    return `<div class="dep-row task-dep-row${highlight ? ' is-highlight' : ''}" data-number="${issue.number}" tabindex="0" role="button">` +
      `<span class="status-dot s-${issue.status}-dot"></span>` +
      `<span class="dep-row-num">#${issue.number}</span>` +
      `<span class="dep-row-title">${Core.escapeHtml(parsed.cleanTitle)}</span>` +
      `<span class="dep-row-status">${Core.escapeHtml(issue.statusText)}</span></div>`;
  }

  function depListHtml(issues, isHighlight) {
    return `<div class="dep-list">` + (issues || []).map((issue) => {
      const highlight = typeof isHighlight === 'function' ? Boolean(isHighlight(issue)) : false;
      return depRowHtml(issue, highlight);
    }).join('') + `</div>`;
  }

  function closeDepPanel() {
    state.depPanel = null;
    const root = $('#depPanelRoot');
    if (root) root.innerHTML = '';
  }

  function openDepPanel(a, b) {
    state.depPanel = { a: Number(a), b: Number(b) };
    renderDepPanel();
  }

  function renderDepPanel() {
    const root = $('#depPanelRoot');
    if (!root) return;
    if (!state.depPanel || !state.data || !state.data.model) {
      root.innerHTML = '';
      return;
    }
    const { a, b } = state.depPanel;
    const source = state.data.model.byNumber.get(Number(a)) || state.data.model.byNumber.get(Number(b));
    if (!source) {
      closeDepPanel();
      return;
    }
    const all = state.data.model.issues || [];
    const deps = (source.dependencies || [])
      .map((n) => state.data.model.byNumber.get(Number(n)))
      .filter(Boolean)
      .sort((x, y) => x.number - y.number);
    const dependents = all
      .filter((i) => (i.dependencies || []).includes(source.number))
      .sort((x, y) => x.number - y.number);
    const clickIsOutgoing = source.number === Number(a);
    const depsHtml = deps.length
      ? depListHtml(deps, (i) => clickIsOutgoing && i.number === Number(b))
      : '<p class="muted small">Bağımlı olduğu görev yok.</p>';
    const dependentsHtml = dependents.length
      ? depListHtml(dependents, (i) => !clickIsOutgoing && i.number === Number(a))
      : '<p class="muted small">Bu göreve bağımlı görev yok.</p>';
    const parsedSource = Core.parseTitle(source.title);
    root.innerHTML = `<aside class="dep-panel" role="dialog" aria-label="Bağımlılık listesi">` +
      `<header class="dep-panel-head"><div class="dep-panel-title-wrap">` +
      `<div class="section-label">Bağımlılık</div>` +
      `<div class="dep-panel-title">#${source.number} ${Core.escapeHtml(parsedSource.cleanTitle)}</div>` +
      `<div class="member-sub">Seçilen bağ: #${a} ↔ #${b}</div></div>` +
      `<button class="icon-btn" id="closeDepPanelBtn" type="button" aria-label="Bağımlılık panelini kapat">` +
      `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>` +
      `</button></header>` +
      `<div class="dep-panel-body">` +
      `<section><h3>Bağımlı olduğu görevler</h3>${depsHtml}</section>` +
      `<section><h3>Bu göreve bağımlı olanlar</h3>${dependentsHtml}</section>` +
      `</div></aside>`;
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
    if (!state.viewer) closeDepPanel();
    else renderDepPanel();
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

  function relatedPrsForIssue(issueNumber) {
    const pulls = (state.data && state.data.pulls) || [];
    return pulls
      .filter((pr) => (pr.linkedIssues || []).includes(Number(issueNumber)))
      .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
  }

  function renderRelatedPrView(root, issue) {
    const related = relatedPrsForIssue(issue.number);
    if (!related.length) {
      state.relatedPrView = null;
      renderDrawer();
      return;
    }
    const wanted = state.relatedPrView && state.relatedPrView.prNumber;
    const selected = related.find((pr) => pr.number === wanted) ||
      related.find((pr) => pr.status === 'pr-open' || pr.status === 'pr-draft') ||
      related[0];
    state.relatedPrView = { issueNumber: issue.number, prNumber: selected.number };
    const issueParsed = Core.parseTitle(issue.title);
    const chain = related.map((pr, idx) => {
      const p = Core.parseTitle(pr.title);
      const sep = idx ? '<span class="related-pr-sep" aria-hidden="true">→</span>' : '';
      return sep + `<button class="related-pr-block s-${pr.status}${pr.number === selected.number ? ' is-current' : ''}" type="button" data-number="${pr.number}" aria-label="PR #${pr.number} ${Core.escapeHtml(p.cleanTitle)}">` +
        `<span class="rp-top"><span class="status-dot"></span><span class="rp-num">#${pr.number}</span><span class="rp-status">${Core.escapeHtml(pr.statusText)}</span></span>` +
        `<span class="rp-title">${Core.escapeHtml(p.cleanTitle)}</span></button>`;
    }).join('');
    const parsed = Core.parseTitle(selected.title);
    const labels = selected.labels.filter((l) => !['status:ready', 'blocked', 'status:blocked'].includes(l.toLowerCase()));
    const labelsHtml = labels.length
      ? `<div class="label-row">${labels.map((l) => `<span class="label">${Core.escapeHtml(l)}</span>`).join('')}</div>`
      : '';
    const pmap = new Map();
    const addP = (u) => { if (u && u.login && !pmap.has(u.login.toLowerCase())) pmap.set(u.login.toLowerCase(), u); };
    for (const u of selected.assignees || []) addP(u);
    addP(selected.user);
    const people = Array.from(pmap.values());
    const assigneeHtml = people.length
      ? `<div class="assignees">${people.map((a) => `<span class="assignee">${avatarHtml(a, 'avatar-xs')}<span>${Core.escapeHtml(personName(a))}</span></span>`).join('')}</div>`
      : '';
    const comments = selected.comments || [];
    const commentsToggle = comments.length
      ? `<button class="btn comments-toggle-btn" id="toggleCommentsBtn" type="button" title="Tüm AI çıktılarını aç">${state.commentsAllOpen ? 'Tümünü kapat' : 'Tümünü aç'}</button>`
      : '';
    const activityHtml = comments.length
      ? comments.map(commentHtml).join('')
      : '<p class="muted small">Henüz yorum yok.</p>';
    const bodyHtml = selected.body
      ? `<section class="task-body-section"><h3>Açıklama</h3><div class="md">${Core.renderMarkdown(selected.body)}</div></section>`
      : '';
    root.innerHTML = `<div class="drawer-backdrop" data-close-drawer></div>` +
      `<aside class="drawer task-modal related-pr-modal" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">` +
      `<div class="drawer-top"><button class="text-btn back-to-issue" id="backToIssueBtn" type="button">← #${issue.number}</button>` +
      `<span class="repo-mini">${Core.escapeHtml(state.data.repo)}</span>` +
      `<button class="icon-btn" data-close-drawer aria-label="Kapat">` +
      `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9l-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button></div>` +
      `<div class="drawer-scroll">` +
      `<div class="section-label">Related PR's · #${issue.number}</div>` +
      `<h2 id="drawerTitle" class="drawer-title">${Core.escapeHtml(issueParsed.cleanTitle)}</h2>` +
      `<div class="related-pr-chain" role="tablist" aria-label="Related pull requests">${chain}</div>` +
      `<div class="related-pr-detail">` +
      `<h2 class="drawer-title">${Core.escapeHtml(parsed.cleanTitle)}</h2>` +
      `<div class="drawer-meta"><span class="status-pill s-${selected.status}"><span class="status-dot"></span>${Core.escapeHtml(selected.statusText)}</span>` +
      `<span>#${selected.number}</span>${parsed.tag ? `<span class="meta-sep">·</span><span>${Core.escapeHtml(parsed.tag)}</span>` : ''}` +
      (selected.head && selected.base && selected.head.ref ? `<span class="meta-sep">·</span><span class="pr-branch">${Core.escapeHtml(selected.head.ref)} → ${Core.escapeHtml(selected.base.ref)}</span>` : '') +
      `<span class="meta-sep">·</span><span>${Core.escapeHtml(Core.formatRelativeTime(selected.updated_at))} güncellendi</span></div>` +
      `<div class="task-people">${assigneeHtml}${labelsHtml}</div>` +
      `<div class="task-modal-content ${bodyHtml ? '' : 'single'}">${bodyHtml}` +
      `<section class="activity-block"><div class="activity-head"><h3>Son hareketler</h3>${commentsToggle}</div>${activityHtml}</section>` +
      `</div></div>` +
      `</div>` +
      `<div class="drawer-footer"><a class="gh-link" href="${Core.escapeHtml(selected.html_url)}" target="_blank" rel="noopener noreferrer">GitHub’da aç ↗</a>` +
      `<div class="claim-box"><span class="muted small">PR #${selected.number}</span></div></div></aside>`;
    document.body.classList.add('drawer-open');
    const closeBtn = $('.drawer .icon-btn', root);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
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
    if (!isPr && state.relatedPrView && state.relatedPrView.issueNumber === issue.number) {
      renderRelatedPrView(root, issue);
      return;
    }
    const labels = issue.labels.filter((l) => !['status:ready', 'blocked', 'status:blocked'].includes(l.toLowerCase()));
    const labelsHtml = labels.length
      ? `<div class="label-row">${labels.map((l) => `<span class="label">${Core.escapeHtml(l)}</span>`).join('')}</div>`
      : '';
    let peopleForCard = issue.assignees || [];
    if (isPr) {
      const pmap = new Map();
      const addP = (u) => { if (u && u.login && !pmap.has(u.login.toLowerCase())) pmap.set(u.login.toLowerCase(), u); };
      for (const u of issue.assignees || []) addP(u);
      addP(issue.user);
      peopleForCard = Array.from(pmap.values());
    }
    const assigneeHtml = peopleForCard.length
      ? `<div class="assignees">${peopleForCard.map((a) => `<span class="assignee">${avatarHtml(a, 'avatar-xs')}<span>${Core.escapeHtml(personName(a))}</span></span>`).join('')}</div>`
      : (isPr ? '' : '<div class="assignees muted">atanmamış</div>');
    const comments = issue.comments || [];
    const commentsToggle = comments.length
      ? `<button class="btn comments-toggle-btn" id="toggleCommentsBtn" type="button" title="Tüm AI çıktılarını aç">${state.commentsAllOpen ? 'Tümünü kapat' : 'Tümünü aç'}</button>`
      : '';
    const activityHtml = comments.length
      ? comments.map(commentHtml).join('')
      : '<p class="muted small">Henüz yorum yok.</p>';
    const relatedPrs = !isPr ? relatedPrsForIssue(issue.number) : [];
    const relatedTrigger = relatedPrs.length
      ? `<button class="related-pr-trigger" id="relatedPrTrigger" type="button" title="Go to related PR's" aria-label="Go to related PR's">` +
        `<span class="related-pr-label">Go to related PR's</span><span class="related-pr-arrow" aria-hidden="true">→</span></button>`
      : '';

    let footerAction = '';
    if (isPr) {
      footerAction = '<span class="muted small">pull request</span>';
    } else if (issue.status === 'done') {
      footerAction = '<span class="muted small">tamamlandı ✓</span>';
    } else if (state.viewer) {
      const perms = state.data && state.data.meta && state.data.meta.permissions;
      const canAssign = !perms || Boolean(perms.admin || perms.maintain || perms.push || perms.triage);
      if (!canAssign) {
        footerAction = '<span class="muted small">Atama için GitHub repoda Triage/Write yetkisi gerekli</span>';
      } else {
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
      }
    } else {
      footerAction = '<span class="muted small">giriş gerekli</span>';
    }

    let depsSectionHtml = '';
    if (!isPr && state.data && state.data.model) {
      const allIssues = state.data.model.issues || [];
      const depsOut = (issue.dependencies || [])
        .map((n) => state.data.model.byNumber.get(Number(n)))
        .filter(Boolean)
        .sort((x, y) => x.number - y.number);
      const depsIn = allIssues
        .filter((i) => (i.dependencies || []).includes(issue.number))
        .sort((x, y) => x.number - y.number);
      if (depsOut.length || depsIn.length) {
        depsSectionHtml = `<section class="task-body-section task-deps-section"><h3>Bağımlılıklar</h3>` +
          (depsOut.length ? `<div class="task-deps-group"><div class="member-sub">Bağımlı olduğu görevler</div>${depListHtml(depsOut, () => false)}</div>` : '') +
          (depsIn.length ? `<div class="task-deps-group"><div class="member-sub">Bu göreve bağımlı olanlar</div>${depListHtml(depsIn, () => false)}</div>` : '') +
          `</section>`;
      }
    }
    const bodyHtml = issue.body
      ? `<section class="task-body-section"><h3>Açıklama</h3><div class="md">${Core.renderMarkdown(issue.body)}</div></section>`
      : '';
    const leftHtml = bodyHtml + depsSectionHtml;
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
      `<div class="task-modal-content ${leftHtml ? '' : 'single'}">${leftHtml}` +
      `<section class="activity-block"><div class="activity-head"><h3>Son hareketler</h3>${commentsToggle}</div>${activityHtml}</section>` +
      `</div>` +
      `</div>` +
      `<div class="drawer-footer"><a class="gh-link" href="${Core.escapeHtml(issue.html_url)}" target="_blank" rel="noopener noreferrer">GitHub’da aç ↗</a>` +
      `<div class="claim-box">${footerAction}</div></div>${relatedTrigger}</aside>`;

    document.body.classList.add('drawer-open');
    const closeBtn = $('.drawer .icon-btn', root);
    if (closeBtn) closeBtn.focus({ preventScroll: true });
  }

  function openDrawer(number) {
    state.drawerNumber = Number(number);
    state.commentsAllOpen = false;
    state.relatedPrView = null;
    setDependencyHighlight(null);
    renderDrawer();
  }

  function closeDrawer() {
    state.drawerNumber = null;
    state.relatedPrView = null;
    const root = $('#drawerRoot');
    if (root) root.innerHTML = '';
    document.body.classList.remove('drawer-open');
    setDependencyHighlight(null);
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
      state.articles = null;
      state.articlesProject = state.activeRepo;
      state.articlesRepo = '';
      state.articlesError = null;
      state.articlesSyncedAt = '';
      closeDrawer();
      closeDepPanel();
      if (state.activeRepo) safeSetStr(LS.active, state.activeRepo);
      renderHeader();
      renderBoard();
      if (state.activeRepo) syncProject();
    });

    const projectLine = $('#projectLine');
    if (projectLine) {
      projectLine.addEventListener('click', (e) => {
        if (e.target.closest('#toggleAllTasksBtn')) {
          state.showAllPool = !state.showAllPool;
          renderBoard();
          return;
        }
        const btn = e.target.closest('[data-status-filter]');
        if (!btn) return;
        const next = btn.dataset.statusFilter;
        state.statusFilter = state.statusFilter === next ? '' : next;
        renderBoard();
      });
    }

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
      if (e.target.closest('#toggleMergedPrsBtn')) {
        state.showMergedPrs = !state.showMergedPrs;
        renderBoard();
        return;
      }
      const edge = e.target.closest('.dep-edge');
      if (edge) {
        e.stopPropagation();
        openDepPanel(Number(edge.dataset.a), Number(edge.dataset.b));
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
      const card = e.target.closest('.pool-section .task-card:not(.pr-card)');
      setDependencyHighlight(card ? card.dataset.number : null);
    });
    boardHost.addEventListener('mouseleave', () => setDependencyHighlight(null));
    boardHost.addEventListener('focusin', (e) => {
      const card = e.target.closest('.pool-section .task-card:not(.pr-card)');
      if (card) setDependencyHighlight(card.dataset.number);
    });
    boardHost.addEventListener('focusout', (e) => {
      if (!boardHost.contains(e.relatedTarget)) setDependencyHighlight(null);
    });
    boardHost.addEventListener('click', (e) => {
      const card = e.target.closest('.pool-section .task-card:not(.pr-card)');
      setDependencyHighlight(card ? card.dataset.number : null);
    });

    $('#articlesHost').addEventListener('click', (e) => {
      const readBtn = e.target.closest('.article-read-btn');
      if (readBtn) {
        toggleArticleRead(Number(readBtn.dataset.number), readBtn.dataset.read === 'true');
        return;
      }
      if (e.target.closest('#articlesRetryBtn')) loadArticles();
    });
    $('#articlesHost').addEventListener('change', (e) => {
      const sel = e.target.closest('#articlesProjectSelect');
      if (!sel || !sel.value || sel.value === state.articlesProject) return;
      state.articlesProject = sel.value;
      state.articles = null;
      state.articlesRepo = '';
      state.articlesError = null;
      state.articlesSyncedAt = '';
      loadArticles({ repo: state.articlesProject });
    });

    $('#drawerRoot').addEventListener('click', (e) => {
      if (e.target.closest('[data-close-drawer]')) { closeDrawer(); return; }
      if (e.target.closest('#relatedPrTrigger')) {
        const current = findIssue(state.drawerNumber);
        if (current) {
          const related = relatedPrsForIssue(current.number);
          const active = related.find((pr) => pr.status === 'pr-open' || pr.status === 'pr-draft') || related[0];
          if (active) {
            state.relatedPrView = { issueNumber: current.number, prNumber: active.number };
            state.commentsAllOpen = false;
            renderDrawer();
          }
        }
        return;
      }
      if (e.target.closest('#backToIssueBtn')) {
        state.relatedPrView = null;
        state.commentsAllOpen = false;
        renderDrawer();
        return;
      }
      const prBlock = e.target.closest('.related-pr-block');
      if (prBlock && state.relatedPrView) {
        state.relatedPrView = { issueNumber: state.relatedPrView.issueNumber, prNumber: Number(prBlock.dataset.number) };
        state.commentsAllOpen = false;
        renderDrawer();
        return;
      }
      const commentsToggle = e.target.closest('#toggleCommentsBtn');
      if (commentsToggle) {
        const details = Array.from(document.querySelectorAll('#drawerRoot details.comment-dropdown'));
        const anyClosed = details.some((d) => !d.open);
        details.forEach((d) => { d.open = anyClosed; });
        state.commentsAllOpen = anyClosed;
        commentsToggle.textContent = anyClosed ? 'Tümünü kapat' : 'Tümünü aç';
        return;
      }
      const depRow = e.target.closest('.task-dep-row');
      if (depRow) {
        openDrawer(Number(depRow.dataset.number));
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

    $('#depPanelRoot').addEventListener('click', (e) => {
      if (e.target.closest('#closeDepPanelBtn')) { closeDepPanel(); return; }
      const row = e.target.closest('.dep-row');
      if (row) openDrawer(Number(row.dataset.number));
    });
    $('#depPanelRoot').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('.dep-row');
      if (!row) return;
      e.preventDefault();
      openDrawer(Number(row.dataset.number));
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
