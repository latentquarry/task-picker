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
