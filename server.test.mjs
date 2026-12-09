import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createApp } from './server.mjs';
import { advanceScan, cacheAnomaly, cacheHit, inputTokens } from './public/cache.mjs';

const profile = {
  name: '团队测试', readOnly: false, limits: [],
  usage: { '7d': { calls: 25, errors: 1, input: 250, output: 200, cache_read: 300, cache_write: 50, cost: 1.2 } },
  models: [{ id: 'codex/gpt-test', label: '测试模型' }],
};
const credentials = new Map([['test-scoped', 'id-a'], ['test-other', 'id-b'], ['test-unrestricted', 'id-c'], ['test-mixed', 'id-d'], ['test-empty', 'id-e'], ['test-filters', 'id-f']]);
const filterRows = [
  ...Array.from({ length: 30 }, (_, i) => ({ agent: 'client-a', provider: 'provider-a', model: 'model-a', status: i % 3 ? 200 : 500, in: 100_001, cache_read: 0, priced: true, cost: 0.25 })),
  ...Array.from({ length: 10 }, () => ({ agent: 'client-a', provider: 'provider-b', model: 'model-b', status: 200, in: 100, priced: true, cost: 0.5 })),
  ...Array.from({ length: 5 }, () => ({ agent: 'client-b', provider: 'provider-a', model: 'model-a', status: 200, in: 100, priced: true, cost: 1 })),
  ...Array.from({ length: 2 }, () => ({ agent: 'client-b', provider: 'provider-b', model: 'model-b', status: 200, in: 100, priced: false })),
].map((row) => ({ ...row, req: row.model, callerKeyId: 'id-f' }));
let lastAuth;
let lastPath;
let requestsQueried = 0;
let revoked = false;
const origin = 'https://me.example.test';
const options = { publicOrigin: origin, secret: 'test-only-secret-with-more-than-32-bytes' };
const upstream = createServer((req, res) => {
  lastAuth = req.headers.authorization?.slice(7);
  lastPath = req.url;
  const id = credentials.get(lastAuth);
  if (!id || id === 'id-a' && revoked) return res.writeHead(401).end();
  const { pathname, searchParams } = new URL(req.url, origin);
  const reply = (data) => res.end(JSON.stringify(data));
  switch (pathname) {
    case '/v1/magpie/me': return reply(profile);
    case '/v1/models': return reply({ data: [
      { id: 'codex/gpt-test', context_window: 272000, max_context_window: 1000000, pricing: { prompt: 'private' } },
      { id: 'group/unknown' },
      { id: 'group/invalid', context_window: '100000' },
    ] });
    case '/v1/magpie/limit': return reply(id === 'id-c' ? {} : { heldTo: ['accounts'] });
    case '/v1/magpie/quotas': return reply({ data: [
      { provider: 'codex', name: 'ChatGPT', plan: 'Business', balance: '$12.75', user: 'hidden@example.test', readError: 'private',
        windows: [{ name: '7 天', remaining: 98, resetsAt: '2026-12-09T11:00:00Z' }, { name: 'Credits', balance: 7, unit: 'USD' }] },
      { provider: 'ollama-cloud', name: 'Ollama Cloud', kind: 'plan', balance: '$99.00', readAt: '2026-12-02T05:00:00Z',
        windows: [{ name: 'Session', remaining: 90 }, { name: 'Weekly', remaining: 80 }, { name: 'Credits', balance: 15, unit: 'USD' }] },
      { provider: 'ollama-cloud', name: 'Ollama Cloud', kind: 'balance', balance: '$15.00', asOf: '2026-12-01T05:00:00Z', readError: 'private' },
      { provider: 'ollama-cloud', name: 'Ollama Cloud', kind: 'plan', user: 'another-private-account', windows: [{ name: 'Weekly', remaining: 50 }] },
      { provider: 'ollama-cloud', name: 'Ollama Cloud', kind: 'balance', from: 'private-peer', balance: '$2.00', windows: [{ name: 'Credits', balance: 2 }] },
      { provider: 'ollama', name: 'Ollama', kind: 'subscription', balance: '$3.00', windows: [{ name: 'Weekly', remaining: 60 }] },
      { provider: 'ollama', name: 'Ollama', kind: 'balance', balance: '$4.00' },
    ] });
    case '/v1/magpie/usage/requests': {
      requestsQueried++;
      if (id === 'id-e') return reply({ total: 0, rows: [], callerKeys: [{ callerKeyId: 'id-a' }, { callerKeyId: 'id-b' }], series: [{ calls: 42 }], by: { model: [{ id: 'private-model' }] } });
      const offset = Number(searchParams.get('offset'));
      const limit = Number(searchParams.get('limit'));
      if (id === 'id-f') {
        const matched = filterRows.filter((row) => ['agent', 'provider', 'model'].every((key) => !searchParams.get(key) || searchParams.get(key) === row[key]) && (searchParams.get('failed') !== '1' || row.status >= 400));
        return reply({ offset: Math.min(offset, matched.length), total: matched.length, rows: matched.slice(offset, offset + limit),
          cost: matched.reduce((sum, row) => sum + (row.priced ? row.cost : 0), 0), unpriced: matched.filter((row) => !row.priced).length,
          by: { agent: [{ id: 'client-a', name: '客户端 A', private: 'hidden' }, { id: 'client-b', name: '客户端 B' }],
            provider: [{ id: 'provider-a', name: '供应商 A' }, { id: 'provider-b', name: '供应商 B' }],
            model: [{ id: 'model-a', name: '模型 A' }, { id: 'model-b', name: '模型 B' }] },
          agents: [{ id: 'private-agent' }], providers: [{ id: 'private-provider' }], callerKeys: [{ callerKeyId: id }] });
      }
      const count = searchParams.get('failed') === '1' ? 1 : 25;
      const rows = Array.from({ length: Math.max(0, Math.min(limit, count - offset)) }, () => ({
        callerKeyId: id === 'id-d' ? 'id-b' : id, status: 200, req: id === 'id-b' ? 'other-model' : 'own-model',
        in: 10, out: 5, cache_read: 30, cache_write: 0, cache_unknown: false, ProviderAccount: 'upstream-identity',
      }));
      return reply({ offset, total: count, bucket: 'day', rows, cache_read: 300, cache_unknown: 9, input: 250,
        cost: searchParams.get('failed') === '1' ? 0.75 : 2.5, unpriced: searchParams.get('failed') === '1' ? 1 : 2,
        series: [{ time: '2026-12-02T00:00:00Z', calls: 7, by: { callerKey: 'private' } }],
        callerKeys: [{ callerKeyId: id }], accounts: ['private'] });
    }
    default: return res.writeHead(404).end();
  }
});
let app;
let base;
let cookie;

async function start(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}
const call = (path, config = {}) => fetch(base + path, config);
const headers = (value = cookie) => ({ Cookie: value });
const login = (key, { remember = true, source = origin } = {}) => call('/api/session', {
  method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify({ key, remember }),
});
const cookieOf = (response) => response.headers.get('set-cookie').split(';')[0];
before(async () => {
  options.upstream = await start(upstream);
  app = createApp(options);
  base = await start(app);
  cookie = cookieOf(await login('test-scoped'));
});
after(() => { app.close(); upstream.close(); });

test('cache anomalies use total input, strict thresholds and reported cache data', () => {
  const row = (fresh, read, write = 0, unknown = false) => ({ in: fresh, cache_read: read, cache_write: write, cache_unknown: unknown });
  assert.equal(inputTokens(row(60_000, 39_999, 1)), 100_000);
  assert.equal(cacheAnomaly(row(60_000, 39_999, 1)), false);
  assert.equal(cacheAnomaly(row(60_001, 39_999, 1)), true);
  assert.equal(cacheAnomaly(row(60_001, 40_000)), true);
  assert.equal(cacheAnomaly(row(60_003, 40_002)), false);
  assert.equal(cacheAnomaly(row(100_001, 0, 0, true)), false);
  assert.equal(cacheAnomaly(row(100_001, 0)), true);
  assert.equal(cacheHit(row(100_001, 0, 0, true), 100_001), null);
});

test('cache scan preserves page boundaries when newer requests arrive', () => {
  const row = (id, anomalous, cost, priced) => ({ id, in: anomalous ? 100_001 : 100, cache_read: 0, cost, priced });
  const [a, b, c, d, added] = [row('a', true, 2.5, true), row('b', false, 99, true), row('c', true, 1.25, true), row('d', true, 10, false), row('new', true, 100, true)];
  const original = [a, b, c, d];
  const updated = [added, ...original];
  const page = (records, offset, limit) => ({ offset, total: records.length, rows: records.slice(offset, offset + limit) });
  const scan = { rows: [], cost: 0, unpriced: 0, scanned: 0, total: null, complete: false, offset: 0, previousTotal: null, boundary: null };
  advanceScan(scan, page(original, 0, 2));
  assert.equal(scan.cost, 2.5);
  assert.equal(scan.unpriced, 0);
  advanceScan(scan, page(updated, 1, 3));
  advanceScan(scan, page(updated, 3, 3));
  assert.equal(scan.cost, 3.75);
  assert.equal(scan.unpriced, 1);
  assert.equal(scan.complete, true);
  assert.equal(scan.scanned, 4);
  assert.deepEqual(scan.rows.map((item) => item.id), ['a', 'c', 'd']);
  assert.ok(!scan.rows.includes(added));

  const changed = { rows: [], cost: 0, unpriced: 0, scanned: 0, total: null, complete: false, offset: 0, previousTotal: null, boundary: null };
  advanceScan(changed, { offset: 0, total: 4, rows: [a, b] });
  assert.throws(() => advanceScan(changed, { offset: 1, total: 4, rows: [c, d] }), /记录发生变化/);
});

test('cache amounts exclude unpriced and missing costs but keep priced zero', () => {
  const scan = { rows: [], cost: 0, unpriced: 0, scanned: 0, total: null, complete: false, offset: 0, previousTotal: null, boundary: null };
  const rows = [
    { in: 100_001, priced: true, cost: 0 },
    { in: 100_001, priced: false, cost: 8 },
    { in: 100_001, priced: true },
    { in: 99_999, priced: true, cost: 12 },
  ];
  advanceScan(scan, { offset: 0, total: rows.length, rows });
  assert.equal(scan.cost, 0);
  assert.equal(scan.unpriced, 2);
  assert.equal(scan.rows.length, 3);
});

test('the public page loads while all data requires a session', async () => {
  const page = await call('/me');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /请求明细/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const module = await call('/cache.mjs');
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /^text\/javascript/);
  for (const path of ['/api/me', '/api/model-contexts', '/api/requests', '/api/quotas']) assert.equal((await call(path)).status, 401);
});

test('cookie is encrypted, persistent, secure and can be restored across processes', async () => {
  const res = await login('test-scoped');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-magpie_me=/);
  assert.match(setCookie, /HttpOnly; SameSite=Lax; Secure; Max-Age=2592000/);
  assert.doesNotMatch(setCookie, /test-scoped/);
  assert.doesNotMatch(JSON.stringify(await res.json()), /test-scoped/);
  const another = createApp(options);
  try {
    const newBase = await start(another);
    const restored = await fetch(`${newBase}/api/me`, { headers: headers(cookieOf(res)) });
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).models[0].id, 'codex/gpt-test');
  } finally {
    another.close();
  }
  assert.doesNotMatch((await login('test-scoped', { remember: false })).headers.get('set-cookie'), /Max-Age/);
  assert.equal((await call('/api/me', { headers: headers(`${cookie}x`) })).status, 401);
});

test('login and logout require a same-origin request, invalid keys cannot open sessions', async () => {
  assert.equal((await login('test-scoped', { source: 'https://other.example.test' })).status, 403);
  assert.equal((await login('bad-key')).status, 401);
  assert.equal((await call('/api/logout', { method: 'POST', headers: { Origin: 'https://other.example.test', ...headers() } })).status, 403);
  assert.match((await call('/api/logout', { method: 'POST', headers: { Origin: origin, ...headers() } })).headers.get('set-cookie'), /Max-Age=0/);
});

test('model contexts are fetched with the current key and expose only known window sizes', async () => {
  const other = cookieOf(await login('test-other'));
  const res = await call('/api/model-contexts', { headers: headers(other) });
  assert.equal(res.status, 200);
  assert.equal(lastAuth, 'test-other');
  assert.equal(lastPath, '/v1/models');
  assert.deepEqual(await res.json(), [{ id: 'codex/gpt-test', contextWindow: 272000 }]);
});

test('request pages use the current key, keep totals and timeline, ignore a supplied caller filter', async () => {
  const res = await call('/api/requests?period=7d&offset=20&callerKey=id-b', { headers: headers() });
  assert.equal(res.status, 200);
  assert.equal(lastAuth, 'test-scoped');
  assert.match(lastPath, /period=7d/);
  assert.match(lastPath, /callerKey=__magpie_me_self__/);
  const data = await res.json();
  assert.equal(data.total, 25);
  assert.equal(data.rows.length, 5);
  assert.equal(data.rows[0].req, 'own-model');
  assert.equal(data.cache_unknown, 9);
  assert.equal(data.cost, 2.5);
  assert.equal(data.unpriced, 2);
  assert.deepEqual(data.series, [{ time: '2026-12-02T00:00:00Z', calls: 7 }]);
  assert.doesNotMatch(JSON.stringify(data), /callerKey|other-model|upstream-identity|private/);
  const other = cookieOf(await login('test-other'));
  const failed = await call('/api/requests?failed=1', { headers: headers(other) });
  assert.match(lastPath, /period=today/);
  assert.match(lastPath, /failed=1/);
  const failedData = await failed.json();
  assert.deepEqual(failedData.rows.map((row) => row.req), ['other-model']);
  assert.equal(failedData.cost, 0.75);
  assert.equal(failedData.unpriced, 1);
});

test('cache scanning reads larger pages with the same caller scope and filters', async () => {
  const res = await call('/api/requests?period=7d&cache_scan=1&callerKey=id-b', { headers: headers() });
  assert.equal(res.status, 200);
  assert.match(lastPath, /limit=500/);
  assert.match(lastPath, /callerKey=__magpie_me_self__/);
  const data = await res.json();
  assert.equal(data.total, 25);
  assert.equal(data.rows.length, 25);
  assert.ok(data.rows.every((row) => row.req === 'own-model'));
  const failed = await call('/api/requests?cache_scan=1&failed=1', { headers: headers() });
  assert.equal((await failed.json()).rows.length, 1);
  assert.match(lastPath, /failed=1/);
  assert.match(lastPath, /limit=500/);
});

test('request filters combine across pages and cache scans with scoped totals', async () => {
  const scoped = cookieOf(await login('test-filters'));
  const filter = new URLSearchParams({ period: '7d', agent: 'client-a', provider: 'provider-a', model: 'model-a', callerKey: 'id-b' });
  const first = await call(`/api/requests?${filter}`, { headers: headers(scoped) });
  const firstData = await first.json();
  assert.equal(first.status, 200);
  assert.equal(firstData.total, 30);
  assert.equal(firstData.rows.length, 20);
  assert.equal(firstData.cost, 7.5);
  assert.ok(firstData.rows.every((row) => row.agent === 'client-a' && row.provider === 'provider-a' && row.model === 'model-a'));
  let forwarded = new URL(lastPath, origin).searchParams;
  assert.equal(forwarded.get('callerKey'), '__magpie_me_self__');
  assert.equal(forwarded.get('agent'), 'client-a');
  assert.equal(forwarded.get('provider'), 'provider-a');
  assert.equal(forwarded.get('model'), 'model-a');

  filter.set('offset', '20');
  const second = await call(`/api/requests?${filter}`, { headers: headers(scoped) });
  assert.equal((await second.json()).rows.length, 10);
  filter.set('offset', '0');
  filter.set('cache_scan', '1');
  filter.set('failed', '1');
  const failed = await call(`/api/requests?${filter}`, { headers: headers(scoped) });
  const failedData = await failed.json();
  assert.equal(failedData.total, 10);
  assert.equal(failedData.cost, 2.5);
  assert.equal(failedData.rows.length, 10);
  assert.ok(failedData.rows.every((row) => row.status === 500));
  forwarded = new URL(lastPath, origin).searchParams;
  assert.equal(forwarded.get('limit'), '500');
  assert.equal(forwarded.get('callerKey'), '__magpie_me_self__');
  for (const key of ['agent', 'provider', 'model', 'failed']) assert.equal(forwarded.get(key), filter.get(key));

  const injected = new URLSearchParams({ agent: 'client-a&callerKey=id-b' });
  const empty = await call(`/api/requests?${injected}`, { headers: headers(scoped) });
  assert.equal((await empty.json()).total, 0);
  forwarded = new URL(lastPath, origin).searchParams;
  assert.equal(forwarded.get('agent'), 'client-a&callerKey=id-b');
  assert.equal(forwarded.get('callerKey'), '__magpie_me_self__');
  const invalid = await call(`/api/requests?${new URLSearchParams({ model: 'x\u0000y' })}`, { headers: headers(scoped) });
  assert.equal(invalid.status, 400);
});

test('filter choices contain only scoped dimensions and do not expose private metadata', async () => {
  const scoped = cookieOf(await login('test-filters'));
  const response = await call('/api/requests?choices=1', { headers: headers(scoped) });
  const data = await response.json();
  assert.equal(data.total, 47);
  assert.deepEqual(data.choices, {
    agents: [{ id: 'client-a', name: '客户端 A' }, { id: 'client-b', name: '客户端 B' }],
    providers: [{ id: 'provider-a', name: '供应商 A' }, { id: 'provider-b', name: '供应商 B' }],
    models: [{ id: 'model-a', name: '模型 A' }, { id: 'model-b', name: '模型 B' }],
  });
  assert.doesNotMatch(JSON.stringify(data), /private|callerKey/);
  const filtered = await call('/api/requests?choices=1&agent=client-a', { headers: headers(scoped) });
  assert.equal(Object.hasOwn(await filtered.json(), 'choices'), false);
  const emptyCookie = cookieOf(await login('test-empty'));
  const empty = await call('/api/requests?choices=1', { headers: headers(emptyCookie) });
  assert.deepEqual((await empty.json()).choices, { agents: [], providers: [], models: [] });
});

test('unrestricted keys never query the global ledger and mixed responses fail closed', async () => {
  const fullCookie = cookieOf(await login('test-unrestricted'));
  const before = requestsQueried;
  const unscoped = await call('/api/requests', { headers: headers(fullCookie) });
  assert.equal(unscoped.status, 403);
  assert.equal((await unscoped.json()).error, 'unscoped_requests');
  assert.equal(requestsQueried, before);
  assert.equal((await call('/api/requests?cache_scan=1', { headers: headers(fullCookie) })).status, 403);
  assert.equal((await call('/api/requests?choices=1', { headers: headers(fullCookie) })).status, 403);
  assert.equal(requestsQueried, before);
  const mixedCookie = cookieOf(await login('test-mixed'));
  const mixed = await call('/api/requests', { headers: headers(mixedCookie) });
  assert.equal(mixed.status, 502);
  assert.equal((await call('/api/requests?cache_scan=1', { headers: headers(mixedCookie) })).status, 502);
  assert.equal((await call('/api/requests?choices=1', { headers: headers(mixedCookie) })).status, 502);
  const emptyCookie = cookieOf(await login('test-empty'));
  const empty = await call('/api/requests', { headers: headers(emptyCookie) });
  assert.deepEqual(await empty.json(), { total: 0, offset: 0, rows: [], series: [] });
});

test('quotas only read cached data and omit private metadata; revoked keys clear cookies', async () => {
  const res = await call('/api/quotas', { headers: headers() });
  assert.equal(res.status, 200);
  assert.equal(lastPath, '/v1/magpie/quotas?kept=1');
  const data = await res.json();
  assert.equal(data[0].balance, '$12.75');
  assert.equal(data[0].windows[0].remaining, 98);
  assert.deepEqual(data[0].windows[1], { name: 'Credits', balance: 7, unit: 'USD' });
  const [subscription, anotherAccount] = data.filter((card) => card.provider === 'ollama-cloud');
  const [ollama] = data.filter((card) => card.provider === 'ollama');
  assert.equal(data.length, 4);
  assert.equal(Object.hasOwn(subscription, 'balance'), false);
  assert.deepEqual(subscription.windows, [{ name: 'Session', remaining: 90 }, { name: 'Weekly', remaining: 80 }]);
  assert.equal(subscription.readAt, '2026-12-02T05:00:00Z');
  assert.equal(subscription.stale, false);
  assert.equal(anotherAccount.windows[0].remaining, 50);
  assert.equal(Object.hasOwn(ollama, 'balance'), false);
  assert.deepEqual(ollama.windows, [{ name: 'Weekly', remaining: 60 }]);
  assert.doesNotMatch(JSON.stringify(data), /hidden@example|private|\$99\.00|\$15\.00|\$2\.00|\$3\.00|\$4\.00/);
  revoked = true;
  const denied = await call('/api/me', { headers: headers() });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('set-cookie'), /Max-Age=0/);
});
