/* Pure helpers for task-picker. No DOM, no network, no dependencies. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TaskPickerCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isBot(user) {
    if (!user) return false;
    const login = typeof user === 'string' ? user : user.login || '';
    const type = typeof user === 'object' ? user.type : '';
    return type === 'Bot' || /\[bot\]$/i.test(login);
  }

  function labelNames(issue) {
    return (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean);
  }

  function parseTitle(title) {
    const raw = String(title || '').trim();
    const m = raw.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (!m) return { tag: '', cleanTitle: raw };
    return { tag: m[1].trim(), cleanTitle: m[2].trim() || raw };
  }

  function deriveStatus(issue) {
    const labels = labelNames(issue).map((l) => l.toLowerCase());
    if (issue.state === 'closed') return 'done';
    if (labels.includes('blocked') || labels.includes('status:blocked')) return 'blocked';
    if ((issue.assignees || []).length > 0) return 'active';
    return 'ready';
  }

  const STATUS_TEXT = {
    ready: 'hazır',
    active: 'devam ediyor',
    blocked: 'bloklu',
    done: 'bitti',
  };

  function normalizeUser(user) {
    if (!user) return null;
    if (typeof user === 'string') return { login: user, avatar_url: '', html_url: '' };
    if (!user.login) return null;
    return {
      login: user.login,
      avatar_url: user.avatar_url || '',
      html_url: user.html_url || `https://github.com/${user.login}`,
      type: user.type || 'User',
    };
  }

  const DEPS_HEADING_RE = /(?:dependenc|ba[gğ][ıiİI]ml[ıiİI]l[ıiİI]k|[öo]n\s*ko[şs]ul)/iu;
  const DEPS_INLINE_RE = /(?:blocked\s+by|depends\s+on|(?:ba[gğ][ıiİI]ml[ıiİI]l[ıiİI]k(?:lar)?|[öo]n\s*ko[şs]ul(?:lar)?)(?:\s*\([^)]*\))?\s*:)/iu;

  function parseDependencies(body, selfNumber) {
    const text = String(body || '');
    const nums = new Set();
    const lines = text.split(/\r?\n/);
    let inDeps = false;
    const collect = (line) => {
      const re = /#(\d+)/g;
      let m;
      while ((m = re.exec(line))) {
        const n = Number(m[1]);
        if (n && n !== selfNumber) nums.add(n);
      }
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (/^#{2,3}\s+/.test(trimmed)) {
        inDeps = DEPS_HEADING_RE.test(trimmed);
        continue;
      }
      if (!inDeps) continue;
      collect(line);
    }
    if (!nums.size) {
      for (const line of lines) {
        const plain = line.replace(/[*_`]/g, '');
        if (!DEPS_INLINE_RE.test(plain)) continue;
        collect(line);
      }
    }
    return Array.from(nums);
  }

  function normalizeIssue(raw, commentsByNumber) {
    const comments = (commentsByNumber && commentsByNumber[raw.number]) || [];
    const normalized = {
      number: raw.number,
      title: String(raw.title || ''),
      state: raw.state || 'open',
      body: String(raw.body || ''),
      html_url: String(raw.html_url || ''),
      created_at: raw.created_at || '',
      updated_at: raw.updated_at || '',
      user: normalizeUser(raw.user),
      assignees: (raw.assignees || []).map(normalizeUser).filter(Boolean),
      labels: labelNames(raw),
      comments_count: Number(raw.comments || 0),
      comments,
      latestComment: comments.length ? comments[0] : null,
      dependencies: parseDependencies(raw.body || '', raw.number),
    };
    normalized.status = deriveStatus(normalized);
    normalized.statusText = STATUS_TEXT[normalized.status] || normalized.status;
    return normalized;
  }

  function groupComments(rawComments) {
    const byNumber = {};
    for (const c of rawComments || []) {
      const m = String((c.issue_url || '')).match(/\/issues\/(\d+)(?:$|\?)/);
      if (!m) continue;
      const n = Number(m[1]);
      const entry = {
        id: c.id,
        body: String(c.body || ''),
        created_at: c.created_at || '',
        updated_at: c.updated_at || c.created_at || '',
        html_url: String(c.html_url || ''),
        user: normalizeUser(c.user),
      };
      if (!byNumber[n]) byNumber[n] = [];
      byNumber[n].push(entry);
    }
    for (const n of Object.keys(byNumber)) {
      byNumber[n].sort((a, b) => new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0));
    }
    return byNumber;
  }

  function buildBoardModel(input) {
    const rawIssues = (input.issues || []).filter((i) => i && !i.pull_request);
    const commentsByNumber = groupComments(input.comments || []);
    const issues = rawIssues.map((i) => normalizeIssue(i, commentsByNumber));
    const names = input.names || {};

    const people = new Map();
    function addPerson(user, fromRoster) {
      const u = normalizeUser(user);
      if (!u || isBot(u)) return;
      const key = u.login.toLowerCase();
      const existing = people.get(key);
      if (!existing) {
        people.set(key, {
          login: u.login,
          avatar_url: u.avatar_url,
          html_url: u.html_url || `https://github.com/${u.login}`,
          fromRoster: !!fromRoster,
          lastActivity: '',
        });
      } else {
        if (!existing.avatar_url && u.avatar_url) existing.avatar_url = u.avatar_url;
        if (fromRoster) existing.fromRoster = true;
      }
    }

    const roster = (input.roster || []).filter((u) => u && !isBot(u));
    for (const user of roster) addPerson(user, true);

    for (const issue of issues) {
      if (issue.user) addPerson(issue.user, false);
      for (const a of issue.assignees) addPerson(a, false);
      for (const c of issue.comments) {
        if (c.user) addPerson(c.user, false);
        if (c.user) {
          const rec = people.get(c.user.login.toLowerCase());
          if (rec && c.created_at && c.created_at > rec.lastActivity) rec.lastActivity = c.created_at;
        }
      }
    }

    const assignedLogins = new Set();
    for (const issue of issues) for (const a of issue.assignees) assignedLogins.add(a.login.toLowerCase());
    let members = Array.from(people.values());
    if (roster.length > 0) {
      members = members.filter((m) => m.fromRoster || assignedLogins.has(m.login.toLowerCase()));
    }
    for (const m of members) {
      m.name = names[m.login] || m.name || m.login;
    }

    const byAssignee = new Map(members.map((m) => [m.login.toLowerCase(), []]));
    const pool = [];
    const counts = { ready: 0, active: 0, blocked: 0, done: 0, total: issues.length };

    for (const issue of issues) {
      counts[issue.status] = (counts[issue.status] || 0) + 1;
      if (issue.status === 'done') continue;
      if (issue.assignees.length === 0) {
        pool.push(issue);
      } else {
        for (const a of issue.assignees) {
          const key = a.login.toLowerCase();
          if (!byAssignee.has(key)) {
            if (roster.length === 0) {
              addPerson(a, true);
              const rec = people.get(key);
              if (rec) {
                rec.name = names[rec.login] || rec.login;
                byAssignee.set(key, []);
              }
            }
          }
          const list = byAssignee.get(key);
          if (list) list.push(issue);
        }
      }
    }

    function taskSort(a, b) {
      const order = { active: 0, blocked: 1, ready: 2, done: 3 };
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (d !== 0) return d;
      return new Date(b.updated_at || 0) - new Date(a.updated_at || 0);
    }

    const memberColumns = Array.from(byAssignee.entries())
      .map(([key, tasks]) => {
        const person = people.get(key);
        if (!person) return null;
        person.tasks = tasks.slice().sort(taskSort);
        // include recent activity from any issue assigned to this member
        let recent = person.lastActivity || '';
        for (const t of person.tasks) {
          if (t.updated_at > recent) recent = t.updated_at;
          if (t.latestComment && t.latestComment.created_at > recent) recent = t.latestComment.created_at;
        }
        person.lastActivity = recent;
        return person;
      })
      .filter(Boolean)
      .sort((a, b) => {
        const d = b.tasks.length - a.tasks.length;
        if (d !== 0) return d;
        const ld = new Date(b.lastActivity || 0) - new Date(a.lastActivity || 0);
        if (ld !== 0) return ld;
        return a.login.localeCompare(b.login);
      });

    pool.sort((a, b) => {
      const order = { ready: 0, blocked: 1, active: 2, done: 3 };
      const d = (order[a.status] ?? 9) - (order[b.status] ?? 9);
      if (d !== 0) return d;
      return new Date(b.updated_at || 0) - new Date(a.updated_at || 0);
    });

    const byNumber = new Map();
    for (const i of issues) byNumber.set(i.number, i);

    const allComments = [];
    for (const i of issues) for (const c of i.comments) allComments.push({ ...c, issue: i });
    allComments.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    return { members: memberColumns, pool, counts, issues, byNumber, recentComments: allComments.slice(0, 20) };
  }

  function phaseOfTask(task) {
    const labels = labelNames(task || {});
    for (const label of labels) {
      const m = String(label).trim().match(/^phase[-\s]?(\d+)$/i);
      if (m) return Number(m[1]);
    }
    const tag = parseTitle((task && task.title) || '').tag;
    const m = tag.match(/^phase[-\s]?(\d+)$/i);
    if (m) return Number(m[1]);
    return null;
  }

  function groupTasksByPhase(tasks) {
    const groups = new Map();
    for (const task of tasks || []) {
      const phase = phaseOfTask(task);
      const isGeneral = phase == null;
      const key = isGeneral ? 'general' : `phase-${phase}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key: isGeneral ? 'phase-unknown' : key,
          label: isGeneral ? 'Phase ?' : `Phase ${phase}`,
          order: isGeneral ? Number.MAX_SAFE_INTEGER : phase,
          tasks: [],
        });
      }
      groups.get(key).tasks.push(task);
    }
    const out = Array.from(groups.values()).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
    for (const group of out) {
      group.tasks.sort((a, b) => Number(a.number || 0) - Number(b.number || 0));
    }
    return out;
  }

  const PR_STATUS_TEXT = {
    'pr-open': 'açık',
    'pr-draft': 'taslak',
    'pr-merged': 'merge oldu',
    'pr-closed': 'kapalı',
  };

  function derivePullStatus(pr) {
    if (!pr) return 'pr-closed';
    if (pr.merged_at) return 'pr-merged';
    if (pr.state === 'closed') return 'pr-closed';
    if (pr.draft) return 'pr-draft';
    return 'pr-open';
  }

  function linkedIssueNumbers(pr) {
    const nums = new Set();
    const body = String((pr && pr.body) || '');
    const re = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(#[\d\s,#]+)/gi;
    let m;
    while ((m = re.exec(body))) {
      for (const part of m[1].match(/#(\d+)/g) || []) {
        const n = Number(part.slice(1));
        if (n > 0) nums.add(n);
      }
    }
    const branch = String((pr && pr.head && pr.head.ref) || '');
    const bm = branch.match(/(?:issue|issues)[-_/#]?(\d+)/i);
    if (bm) {
      const n = Number(bm[1]);
      if (n > 0) nums.add(n);
    }
    return Array.from(nums);
  }

  function normalizePullRequest(raw, comments) {
    const status = derivePullStatus(raw);
    const list = (comments || []).slice().sort((a, b) => new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0));
    return {
      kind: 'pr',
      isPull: true,
      number: raw.number,
      title: String(raw.title || ''),
      state: raw.state || 'open',
      draft: Boolean(raw.draft),
      merged_at: raw.merged_at || '',
      created_at: raw.created_at || '',
      updated_at: raw.updated_at || '',
      html_url: String(raw.html_url || ''),
      body: String(raw.body || ''),
      user: normalizeUser(raw.user),
      assignees: (raw.assignees || []).map(normalizeUser).filter(Boolean),
      labels: labelNames(raw),
      head: { ref: (raw.head && raw.head.ref) || '' },
      base: { ref: (raw.base && raw.base.ref) || '' },
      linkedIssues: linkedIssueNumbers(raw),
      comments_count: Number(raw.comments || 0),
      comments: list,
      latestComment: list.length ? list[0] : null,
      status,
      statusText: PR_STATUS_TEXT[status] || status,
    };
  }

  function formatRelativeTime(iso, nowMs) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return '';
    const now = nowMs == null ? Date.now() : nowMs;
    const diff = Math.max(0, now - t);
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'az önce';
    if (min < 60) return `${min} dk önce`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h} sa önce`;
    const d = Math.floor(h / 24);
    if (d < 30) return `${d} gün önce`;
    return new Date(t).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  }

  function truncate(str, maxLen) {
    const s = String(str || '').replace(/\s+/g, ' ').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
  }

  function stripMarkdown(str) {
    return String(str || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_>#]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function renderInline(escaped) {
    return escaped
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function renderMarkdown(md) {
    const src = String(md || '').replace(/\r\n/g, '\n');
    if (!src.trim()) return '';
    const rawLines = src.split('\n');
    const out = [];
    let inCode = false;
    let listType = null;
    let detailsDepth = 0;
    const closeList = () => {
      if (listType) {
        out.push(`</${listType}>`);
        listType = null;
      }
    };
    for (const rawLine of rawLines) {
      if (/^```/.test(rawLine)) {
        closeList();
        if (!inCode) {
          out.push('<pre><code>');
          inCode = true;
        } else {
          out.push('</code></pre>');
          inCode = false;
        }
        continue;
      }
      if (inCode) {
        out.push(escapeHtml(rawLine));
        continue;
      }
      const trimmedRaw = rawLine.trim();
      const detailsOpen = trimmedRaw.match(/^<details(\s+open)?>\s*(?:<summary>(.*?)<\/summary>)?$/i);
      if (detailsOpen) {
        closeList();
        const isOpen = Boolean(detailsOpen[1]);
        out.push(`<details class="md-details"${isOpen ? ' open' : ''}>`);
        detailsDepth += 1;
        if (detailsOpen[2] !== undefined) out.push(`<summary>${renderInline(escapeHtml(detailsOpen[2]))}</summary>`);
        continue;
      }
      if (/^<\/details>$/i.test(trimmedRaw)) {
        closeList();
        if (detailsDepth > 0) {
          out.push('</details>');
          detailsDepth -= 1;
        }
        continue;
      }
      if (/^<summary>/i.test(trimmedRaw)) {
        const sm = trimmedRaw.match(/^<summary>(.*?)<\/summary>$/i);
        if (sm) {
          closeList();
          out.push(`<summary>${renderInline(escapeHtml(sm[1]))}</summary>`);
          continue;
        }
      }

      const line = escapeHtml(rawLine).replace(/\s+$/, '');
      if (!line.trim()) {
        closeList();
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(4, heading[1].length);
        out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
        continue;
      }
      if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
        closeList();
        out.push('<hr>');
        continue;
      }
      const task = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
      if (task) {
        if (listType !== 'ul') {
          closeList();
          out.push('<ul class="task-list">');
          listType = 'ul';
        }
        const checked = task[1].toLowerCase() === 'x';
        out.push(`<li class="task-item"><span class="checkbox">${checked ? '✓' : ''}</span><span>${renderInline(task[2])}</span></li>`);
        continue;
      }
      const bullet = line.match(/^\s*[-*]\s+(.*)$/);
      if (bullet) {
        if (listType !== 'ul') {
          closeList();
          out.push('<ul>');
          listType = 'ul';
        }
        out.push(`<li>${renderInline(bullet[1])}</li>`);
        continue;
      }
      const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ordered) {
        if (listType !== 'ol') {
          closeList();
          out.push('<ol>');
          listType = 'ol';
        }
        out.push(`<li>${renderInline(ordered[1])}</li>`);
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        closeList();
        out.push(`<blockquote>${renderInline(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
        continue;
      }
      closeList();
      out.push(`<p>${renderInline(line)}</p>`);
    }
    closeList();
    if (inCode) out.push('</code></pre>');
    while (detailsDepth > 0) {
      out.push('</details>');
      detailsDepth -= 1;
    }
    return out.join('\n');
  }

  return {
    escapeHtml,
    isBot,
    labelNames,
    parseTitle,
    deriveStatus,
    renderMarkdown,
    formatRelativeTime,
    truncate,
    stripMarkdown,
    groupComments,
    normalizeIssue,
    parseDependencies,
    buildBoardModel,
    phaseOfTask,
    groupTasksByPhase,
    PR_STATUS_TEXT,
    derivePullStatus,
    linkedIssueNumbers,
    normalizePullRequest,
    STATUS_TEXT,
  };
});
