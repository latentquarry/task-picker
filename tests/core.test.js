const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');

test('parseTitle strips leading bracket tag', () => {
  assert.deepEqual(Core.parseTitle('[Phase 1] Build dataset'), { tag: 'Phase 1', cleanTitle: 'Build dataset' });
  assert.deepEqual(Core.parseTitle('Plain title'), { tag: '', cleanTitle: 'Plain title' });
});

test('deriveStatus respects blocked, assignee and open state', () => {
  assert.equal(Core.deriveStatus({ state: 'closed', labels: [], assignees: [] }), 'done');
  assert.equal(Core.deriveStatus({ state: 'open', labels: ['blocked'], assignees: [{ login: 'a' }] }), 'blocked');
  assert.equal(Core.deriveStatus({ state: 'open', labels: ['status:ready'], assignees: [{ login: 'a' }] }), 'active');
  assert.equal(Core.deriveStatus({ state: 'open', labels: ['status:ready'], assignees: [] }), 'ready');
});

test('renderMarkdown escapes HTML and links only http(s)', () => {
  const html = Core.renderMarkdown('<script>alert(1)</script> **bold** `code` [x](javascript:alert(1)) [ok](https://example.com)');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('href="https://example.com"'));
});

test('groupComments maps issue numbers and sorts latest first', () => {
  const map = Core.groupComments([
    { id: 1, issue_url: 'https://api.github.com/repos/o/r/issues/7', body: 'old', created_at: '2026-01-01T00:00:00Z', user: { login: 'a', avatar_url: 'x' } },
    { id: 2, issue_url: 'https://api.github.com/repos/o/r/issues/7', body: 'new', created_at: '2026-01-02T00:00:00Z', user: { login: 'b', avatar_url: 'y' } },
    { id: 3, issue_url: 'https://api.github.com/repos/o/r/issues/8', body: 'other', created_at: '2026-01-03T00:00:00Z', user: { login: 'c', avatar_url: 'z' } },
  ]);
  assert.equal(map[7].length, 2);
  assert.equal(map[7][0].body, 'new');
  assert.equal(map[8].length, 1);
});

test('buildBoardModel builds member columns, pool, counts and latest activity', () => {
  const model = Core.buildBoardModel({
    roster: [
      { login: 'alice', avatar_url: 'https://avatars.example/a', type: 'User' },
      { login: 'bob', avatar_url: 'https://avatars.example/b', type: 'User' },
      { login: 'dependabot[bot]', avatar_url: '', type: 'Bot' },
    ],
    names: { alice: 'Alice', bob: 'Bob' },
    issues: [
      { number: 1, title: '[Phase 1] Task one', state: 'open', body: '', html_url: 'https://github.com/o/r/issues/1', updated_at: '2026-01-02T00:00:00Z', labels: ['status:ready'], assignees: [{ login: 'alice', avatar_url: 'https://avatars.example/a' }], user: { login: 'alice' }, comments: 1 },
      { number: 2, title: 'Blocked pool task', state: 'open', body: '', html_url: 'https://github.com/o/r/issues/2', updated_at: '2026-01-01T00:00:00Z', labels: ['blocked'], assignees: [], user: { login: 'bob' }, comments: 0 },
      { number: 3, title: 'Ready pool task', state: 'open', body: '', html_url: 'https://github.com/o/r/issues/3', updated_at: '2026-01-03T00:00:00Z', labels: ['status:ready'], assignees: [], user: { login: 'bob' }, comments: 0 },
      { number: 4, title: 'PR should be ignored', state: 'open', body: '', pull_request: {}, html_url: '', updated_at: '', labels: [], assignees: [], user: { login: 'bob' } },
    ],
    comments: [
      { id: 9, issue_url: 'https://api.github.com/repos/o/r/issues/1', body: 'Claiming: working on it', created_at: '2026-01-02T01:00:00Z', user: { login: 'alice', avatar_url: 'https://avatars.example/a' } },
    ],
  });
  assert.equal(model.members.length, 2);
  const alice = model.members.find((m) => m.login === 'alice');
  assert.equal(alice.name, 'Alice');
  assert.equal(alice.tasks.length, 1);
  assert.equal(alice.tasks[0].status, 'active');
  assert.equal(alice.tasks[0].latestComment.body, 'Claiming: working on it');
  const bob = model.members.find((m) => m.login === 'bob');
  assert.equal(bob.tasks.length, 0);
  assert.deepEqual(model.pool.map((i) => i.number), [3, 2]);
  assert.deepEqual(model.pool.map((i) => i.status), ['ready', 'blocked']);
  assert.equal(model.counts.ready, 1);
  assert.equal(model.counts.blocked, 1);
  assert.equal(model.counts.active, 1);
});

test('buildBoardModel includes assigned users even when not in roster', () => {
  const model = Core.buildBoardModel({
    roster: [{ login: 'alice', avatar_url: 'a', type: 'User' }],
    issues: [{ number: 1, title: 'X', state: 'open', labels: [], assignees: [{ login: 'carol', avatar_url: 'c' }], user: { login: 'alice' }, updated_at: '2026-01-01T00:00:00Z', comments: 0 }],
    comments: [],
  });
  assert.equal(model.members.length, 2);
  assert.ok(model.members.some((m) => m.login === 'carol' && m.tasks.length === 1));
});

test('formatRelativeTime basic buckets', () => {
  const now = Date.parse('2026-01-10T12:00:00Z');
  assert.equal(Core.formatRelativeTime('2026-01-10T11:59:40Z', now), 'az önce');
  assert.equal(Core.formatRelativeTime('2026-01-10T11:55:00Z', now), '5 dk önce');
  assert.equal(Core.formatRelativeTime('2026-01-10T10:00:00Z', now), '2 sa önce');
  assert.equal(Core.formatRelativeTime('2026-01-08T12:00:00Z', now), '2 gün önce');
});


test('groupTasksByPhase groups by phase label, title tag fallback and Genel', () => {
  const groups = Core.groupTasksByPhase([
    { number: 1, title: '[Infra] Setup', labels: [] },
    { number: 2, title: '[Phase 2] SFT', labels: ['phase-2'] },
    { number: 3, title: '[Inference] Strategy', labels: ['phase-1', 'eval'] },
    { number: 4, title: '[Phase 3] Train', labels: [] },
    { number: 5, title: 'Plain task', labels: ['phase-1'] },
  ]);
  assert.deepEqual(groups.map((g) => g.label), ['Phase 1', 'Phase 2', 'Phase 3', 'Phase ?']);
  assert.deepEqual(groups[0].tasks.map((t) => t.number), [3, 5]);
  assert.deepEqual(groups[1].tasks.map((t) => t.number), [2]);
  assert.deepEqual(groups[2].tasks.map((t) => t.number), [4]);
  assert.deepEqual(groups[3].tasks.map((t) => t.number), [1]);

  const unordered = Core.groupTasksByPhase([
    { number: 30, title: '[Phase 3] C', labels: [] },
    { number: 8, title: '[Phase 3] A', labels: [] },
    { number: 22, title: '[Phase 3] B', labels: [] },
  ]);
  assert.deepEqual(unordered[0].tasks.map((t) => t.number), [8, 22, 30]);
});


test('normalizePullRequest derives PR status and attaches latest comments', () => {
  const base = { number: 41, title: '[Phase 1] PR', state: 'open', draft: false, merged_at: null, updated_at: '2026-01-02T00:00:00Z', user: { login: 'a' } };
  assert.equal(Core.normalizePullRequest(base, []).status, 'pr-open');
  assert.equal(Core.normalizePullRequest({ ...base, draft: true }, []).statusText, 'taslak');
  assert.equal(Core.normalizePullRequest({ ...base, merged_at: '2026-01-03T00:00:00Z', state: 'closed' }, []).status, 'pr-merged');
  assert.equal(Core.normalizePullRequest({ ...base, state: 'closed' }, []).status, 'pr-closed');
  const pr = Core.normalizePullRequest(base, [
    { id: 1, body: 'old', created_at: '2026-01-01T00:00:00Z', user: { login: 'a' } },
    { id: 2, body: 'new', created_at: '2026-01-02T00:00:00Z', user: { login: 'b' } },
  ]);
  assert.equal(pr.comments.length, 2);
  assert.equal(pr.latestComment.body, 'new');
});


test('parseDependencies reads issue numbers from Dependencies section and blocked-by lines', () => {
  assert.deepEqual(
    Core.parseDependencies('## Goal\nUses #99\n\n## Dependencies\nBlocked by #19, #20 (and #9 tooling).\nNone else.'),
    [19, 20, 9]
  );
  assert.deepEqual(
    Core.parseDependencies('Some text\nBlocked by #30. Also depends on serving.'),
    [30]
  );
  const normalized = Core.normalizeIssue({ number: 33, title: 'T', body: '## Dependencies\nBlocked by #30, #26', labels: [], assignees: [] }, {});
  assert.deepEqual(normalized.dependencies, [30, 26]);
});


test('parseDependencies supports Turkish headings, inline prerequisites and ignores self-references', () => {
  assert.deepEqual(
    Core.parseDependencies('## Amaç\nİlgili #99\n\n## Başlama Koşulu / Bağımlılıklar\n- **#6** sahiplenir, **#4** ve **#3** beklenir.', 6),
    [4, 3]
  );
  assert.deepEqual(
    Core.parseDependencies('### Ön Koşullar\n- #12 ve #15 tamamlanmalı.\n\n### Kabul Kriterleri\n- #88 ile test.'),
    [12, 15]
  );
  assert.deepEqual(
    Core.parseDependencies('> **Ön Koşul (Blocked):** Yalnızca #7 ve #8 sonrası başlar.'),
    [7, 8]
  );
  assert.deepEqual(
    Core.parseDependencies('Bağımlılıklar: #2, #5'),
    [2, 5]
  );
  const normalized = Core.normalizeIssue(
    { number: 6, title: 'T', body: '## Bağımlılıklar\n- #6, #5, #4', labels: [], assignees: [] },
    {}
  );
  assert.deepEqual(normalized.dependencies, [5, 4]);
});


test('renderMarkdown renders safe <details> dropdowns and escapes malicious HTML', () => {
  const md = 'Human summary **bold**\n\n<details>\n<summary>Detaylı AI çıktısı</summary>\n\n- item <script>alert(1)</script>\n\n```\n<details>\n```\n</details>';
  const html = Core.renderMarkdown(md);
  assert.ok(html.includes('<details class="md-details">'));
  assert.ok(html.includes('<summary>Detaylı AI çıktısı</summary>'));
  assert.ok(html.includes('</details>'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;details&gt;'));
  assert.ok(html.includes('<strong>bold</strong>'));
});


test('linkedIssueNumbers reads Closes/Fixes and issue branch names', () => {
  assert.deepEqual(Core.linkedIssueNumbers({ body: 'Closes #40\nFixes #12, #13', head: { ref: 'exp/issue-40-baselines' } }), [40, 12, 13]);
  assert.deepEqual(Core.linkedIssueNumbers({ body: 'no refs', head: { ref: 'docs/foo' } }), []);
});
