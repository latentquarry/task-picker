const test = require('node:test');
const assert = require('node:assert/strict');
const Server = require('../server.js');

function testConfig(overrides) {
  const config = Server.loadConfig({
    PORT: '3000',
    BASE_URL: 'https://panel.example.test',
    GITHUB_CLIENT_ID: 'Iv1.test',
    GITHUB_CLIENT_SECRET: 'secret',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    ALLOWED_REPOS: 'latentquarry/demo',
  });
  return Object.assign(config, overrides || {});
}

test('parseRepos normalizes, dedupes and rejects invalid entries', () => {
  assert.deepEqual(
    Server.parseRepos('owner/one, OWNER/One  /bad owner/two bad'),
    ['owner/one', 'owner/two']
  );
});

test('parseLogins lowercases and strips @', () => {
  assert.deepEqual(Server.parseLogins('@Alice, bob ALICE'), ['alice', 'bob']);
});

test('session encryption round-trips and rejects wrong secrets', () => {
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const session = { login: 'alice', token: 'ghu_x', expiresAt: Date.now() + 10000 };
  const enc = Server.encryptSession(session, secret);
  assert.ok(!enc.includes('ghu_x'));
  assert.deepEqual(Server.decryptSession(enc, secret), session);
  assert.equal(Server.decryptSession(enc, secret + 'x'), null);
  assert.equal(Server.decryptSession('garbage', secret), null);
});

test('cookie serialize/parse handles options and encoding', () => {
  const cookie = Server.serializeCookie('tp_session', 'a.b.c', { maxAge: 60, secure: true, path: '/' });
  assert.ok(cookie.includes('HttpOnly'));
  assert.ok(cookie.includes('SameSite=Lax'));
  assert.ok(cookie.includes('Secure'));
  assert.ok(cookie.includes('Max-Age=60'));
  assert.deepEqual(Server.parseCookies('a=1; tp_session=x%2Ey; b=2'), { a: '1', tp_session: 'x.y', b: '2' });
});

test('allowlists for repos, logins, origin and claim input', () => {
  const config = testConfig({ allowedLogins: ['alice'] });
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://panel.example.test' } }, config), true);
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://alt.example.test' } }, config), false);
  assert.equal(Server.findAllowedRepo(config, 'LATENTQUARRY/DEMO'), 'latentquarry/demo');
  assert.equal(Server.findAllowedRepo(config, 'other/repo'), null);
  assert.equal(Server.isAllowedLogin(config, 'Alice'), true);
  assert.equal(Server.isAllowedLogin(config, 'bob'), false);
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://panel.example.test' } }, config), true);
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://evil.test' } }, config), false);
  assert.equal(Server.sameOrigin({ headers: { referer: 'https://panel.example.test/' } }, config), true);
  assert.deepEqual(Server.validateClaimBody({ number: 12, note: '  hi  ' }), { number: 12, note: 'hi', repo: '' });
  assert.ok(Server.validateClaimBody({ number: 0 }).error);

  const multi = testConfig({ altBaseUrls: ['https://alt.example.test/'] });
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://alt.example.test' } }, multi), true);
  assert.equal(Server.sameOrigin({ headers: { referer: 'https://alt.example.test/tasks?x=1' } }, multi), true);
  assert.equal(Server.sameOrigin({ headers: { origin: 'https://evil.test' } }, multi), false);
  assert.equal(Server.requestBaseUrl({ headers: { host: 'panel.example.test' } }, multi), 'https://panel.example.test');
  assert.equal(Server.requestBaseUrl({ headers: { host: 'alt.example.test' } }, multi), 'https://alt.example.test');
  assert.equal(Server.requestBaseUrl({ headers: { host: 'evil.test' } }, multi), 'https://panel.example.test');
});

test('loadConfig parses ALT_BASE_URLS safely', () => {
  const config = Server.loadConfig({
    PORT: '3000',
    BASE_URL: 'https://panel.example.test/',
    ALT_BASE_URLS: 'https://alt.example.test/, http://second.example.test, not-a-url, https://panel.example.test',
    DEFAULT_REPO: 'owner/default',
    GITHUB_CLIENT_ID: 'Iv1.test',
    GITHUB_CLIENT_SECRET: 'secret',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    ALLOWED_REPOS: 'latentquarry/demo',
  });
  assert.equal(config.baseUrl, 'https://panel.example.test');
  assert.deepEqual(config.altBaseUrls, ['https://alt.example.test', 'http://second.example.test']);
  assert.equal(config.defaultRepo, 'owner/default');
  assert.equal(config.secure, true);
});

test('http server: static allowlist, security headers and auth gates', async () => {
  const config = testConfig({ baseUrl: 'http://127.0.0.1', secure: false });
  const server = Server.createServer(config);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.ok((home.headers.get('content-security-policy') || '').includes("script-src 'self'"));
    const html = await home.text();
    assert.ok(html.includes('/auth/github'));

    for (const path of ['/server.js', '/deploy.local.env', '/.env', '/../server.js', '/README.md']) {
      const res = await fetch(base + path, { redirect: 'manual' });
      assert.equal(res.status, 404, path);
    }

    const me = await fetch(base + '/api/me');
    assert.equal(me.status, 401);
    assert.deepEqual(await me.json(), { authenticated: false });

    const board = await fetch(base + '/api/board?repo=latentquarry%2Fdemo');
    assert.equal(board.status, 401);

    const claim = await fetch(base + '/api/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'latentquarry/demo', number: 1 }),
    });
    assert.equal(claim.status, 401);

    const login = await fetch(base + '/auth/github', { redirect: 'manual' });
    assert.equal(login.status, 302);
    const loc = login.headers.get('location');
    assert.ok(loc.startsWith('https://github.com/login/oauth/authorize?'));
    const u = new URL(loc);
    assert.equal(u.searchParams.get('client_id'), 'Iv1.test');
    assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1/auth/github/callback');
    assert.ok(u.searchParams.get('state'));
    assert.ok((login.headers.get('set-cookie') || '').includes('tp_oauth_state='));

    const health = await fetch(base + '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});


test('parseArticleAnalysis extracts phases and priorities from article_analysis.md table', () => {
  const md = [
    '| # | Makale | PDF | Faz | Karar | Öncelik | Gerekçe |',
    '|---|---|---|---|---|---|---|',
    '| `#17` | τ-bench | `papers/x.pdf` | Faz 0 | Kesinlikle Okunmalı | **P0** | **Önemli** gerekçe |',
    '| `#13` | DeepSeek-R1 | `papers/y.pdf` | Faz 2 / 3 | Kesinlikle Okunmalı | **P1** | reason |',
    '| `#1` | Attention | `papers/z.pdf` | Atla | Atlanmalı | Atla | reason |',
    '### FAZ 0 — Sandbox & Baseline',
    '#### `#17` — τ-bench — **P0 | Kesinlikle Okunmalı**',
    '- **Okunacak Bölümler:** `Sec. 3` and `Sec. 4`.',
    '- **Somut Mühendislik Kararı:**',
    '  - `configs/eval/zero_shot.yaml`: use `pass^k`.',
  ].join('\n');
  const parsed = Server.parseArticleAnalysis(md);
  assert.deepEqual(parsed.phasesByNumber[17], ['Phase 0']);
  assert.deepEqual(parsed.phasesByNumber[13], ['Phase 2', 'Phase 3']);
  assert.equal(parsed.phasesByNumber[1], undefined);
  assert.equal(parsed.priorityByNumber[17], 'P0');
  assert.equal(parsed.priorityByNumber[13], 'P1');
  assert.equal(parsed.summaryByNumber[17].decision, 'Kesinlikle Okunmalı');
  assert.equal(parsed.summaryByNumber[17].reason, 'Önemli gerekçe');
  assert.equal(parsed.phaseTitles['Phase 0'], 'Sandbox & Baseline');
  assert.deepEqual(parsed.detailsByNumber[17].map((s) => s.heading), ['Okunacak Bölümler', 'Somut Mühendislik Kararı']);
  assert.ok(parsed.detailsByNumber[17][0].body.includes('Sec. 3'));
});
