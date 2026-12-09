import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const cookieName = 'magpie_me';
const sessionAge = 30 * 24 * 60 * 60;
const pageSize = 20;
const media = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.png': 'image/png',
};
const publicDir = new URL('./public/', import.meta.url);
const assets = new Map();
for (const [path, file] of [['/me', 'index.html'], ['/app.js', 'app.js'], ['/app.css', 'app.css'], ['/cache.mjs', 'cache.mjs'],
  ...readdirSync(new URL('icons/', publicDir)).filter((file) => file.endsWith('.png')).map((file) => [`/icons/${file}`, `icons/${file}`])]) {
  assets.set(path, [media[file.slice(file.lastIndexOf('.'))], readFileSync(new URL(file, publicDir))]);
}

class HTTPError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const fields = (from, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(from, key)).map((key) => [key, from[key]]));
const list = (value) => Array.isArray(value) ? value : [];

function quotasView(data) {
  return data.data.flatMap((card) => {
    const ollama = card.provider === 'ollama-cloud' || card.provider === 'ollama';
    if (ollama && card.kind === 'balance') return [];
    return [{
      ...fields(card, ['provider', 'name', 'kind', 'plan', ...(ollama ? [] : ['balance']), 'asOf', 'readAt', 'readDeferred']),
      stale: Boolean(card.readError || card.error),
      windows: list(card.windows).filter((win) => !ollama || !Object.hasOwn(win, 'balance')).map((win) => fields(win, [
        'name', 'remaining', 'used', 'resetsAt', 'display', 'unlimited', 'text', 'amount', 'limit', 'unit', 'balance',
      ])),
    }];
  });
}

function modelContextsView(data) {
  if (!Array.isArray(data?.data)) throw new HTTPError(502, 'invalid_gateway_response');
  return data.data.flatMap((model) => (
    typeof model?.id === 'string' && Number.isSafeInteger(model.context_window) && model.context_window > 0
      ? [{ id: model.id, contextWindow: model.context_window }]
      : []
  ));
}

function requestChoices(data) {
  const choices = (dimension) => {
    const seen = new Set();
    const rows = list(data.rows).map((row) => ({ id: row?.[dimension], name: row?.[dimension === 'model' ? 'model_name' : `${dimension}Name`] }));
    return [...list(data.by?.[dimension]), ...rows].flatMap((item) => {
      const id = item?.id;
      if (typeof id !== 'string' || !id || id.length > 1024 || /[\x00-\x1f\x7f]/.test(id) || seen.has(id)) return [];
      seen.add(id);
      const name = typeof item.name === 'string' && item.name && item.name.length <= 1024 ? item.name : id;
      return [{ id, name }];
    });
  };
  return { agents: choices('agent'), providers: choices('provider'), models: choices('model') };
}

function ledgerView(data, includeChoices = false) {
  return {
    ...fields(data, ['total', 'offset', 'bucket', 'input', 'output', 'cache_read', 'cache_write', 'cache_unknown', 'cost', 'unpriced']),
    series: list(data.series).map((point) => fields(point, ['time', 'calls'])),
    rows: list(data.rows).map((row) => fields(row, [
      't', 'agent', 'agentName', 'provider', 'providerName', 'req', 'model', 'served', 'in', 'out',
      'cache_read', 'cache_write', 'cache_unknown', 'cost', 'priced', 'ttft_ms', 'ms', 'status', 'canceled',
    ])),
    ...(includeChoices && { choices: requestChoices(data) }),
  };
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readLogin(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new HTTPError(415, 'invalid_key');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 4096) chunks.push(chunk);
  }
  if (size > 4096) throw new HTTPError(413, 'invalid_key');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HTTPError(400, 'invalid_key');
  }
  const key = typeof body?.key === 'string' ? body.key.trim() : '';
  if (!/^[\x21-\x7e]{1,1024}$/.test(key)) throw new HTTPError(400, 'invalid_key');
  return { key, remember: body.remember !== false };
}

export function createApp({ upstream, publicOrigin, secret }) {
  const gateway = new URL(upstream);
  const origin = new URL(publicOrigin);
  const secure = origin.protocol === 'https:';
  if (!secure && (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))) {
    throw new Error('PUBLIC_ORIGIN must use HTTPS, except for loopback development');
  }
  if (!['http:', 'https:'].includes(gateway.protocol) || gateway.username || gateway.password) {
    throw new Error('MAGPIE_UPSTREAM must be an HTTP(S) origin without credentials');
  }
  if (secret && Buffer.byteLength(secret) < 32) throw new Error('SESSION_SECRET must contain at least 32 bytes');
  if (secure && !secret) throw new Error('SESSION_SECRET is required for HTTPS');

  const sessionKey = secret ? createHash('sha256').update(secret).digest() : randomBytes(32);
  const name = secure ? `__Host-${cookieName}` : cookieName;
  function cookie(value, age) {
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${age === undefined ? '' : `; Max-Age=${age}`}`;
  }
  function seal(key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
    const payload = Buffer.from(JSON.stringify({ key, until: Date.now() + sessionAge * 1000 }));
    const sealed = Buffer.concat([cipher.update(payload), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
  }
  function open(req) {
    const value = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
    if (!value || value.length > 2048) return '';
    try {
      const raw = Buffer.from(value, 'base64url');
      if (raw.toString('base64url') !== value) return '';
      const decipher = createDecipheriv('aes-256-gcm', sessionKey, raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      const payload = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
      return payload.until > Date.now() ? payload.key : '';
    } catch {
      return '';
    }
  }
  async function get(req, key, path) {
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), req.responseSignal]);
    let response;
    try {
      response = await fetch(new URL(path, gateway), {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal, redirect: 'error', cache: 'no-store',
      });
    } catch {
      throw new HTTPError(502, 'gateway_unavailable');
    }
    if (!response.ok) {
      if (response.body) await response.body.cancel();
      if ([401, 403, 429, 503].includes(response.status)) {
        const code = { 401: 'invalid_key', 403: 'forbidden', 429: 'try_later', 503: 'try_later' }[response.status];
        throw new HTTPError(response.status, code);
      }
      throw new HTTPError(502, 'gateway_unavailable');
    }
    try {
      return await response.json();
    } catch {
      throw new HTTPError(502, 'invalid_gateway_response');
    }
  }
  async function me(req, key) {
    const profile = await get(req, key, '/v1/magpie/me');
    if (!profile || !Array.isArray(profile.models) || !profile.usage) throw new HTTPError(502, 'invalid_gateway_response');
    return fields(profile, ['name', 'readOnly', 'limits', 'usage', 'models']);
  }
  async function requests(req, key, params) {
    const permissions = await get(req, key, '/v1/magpie/limit');
    if (!list(permissions?.heldTo).some((scope) => ['budget', 'models', 'accounts'].includes(scope))) {
      throw new HTTPError(403, 'unscoped_requests');
    }
    const period = params.get('period') ?? 'today';
    const offset = params.get('offset') ?? '0';
    if (!['today', '7d', '30d'].includes(period) || !/^\d{1,7}$/.test(offset)) throw new HTTPError(400, 'invalid_filters');
    // Held keys override this impossible key ID. If restrictions are lifted between calls, the query still matches no rows.
    const limit = params.get('cache_scan') === '1' ? 500 : pageSize;
    const query = new URLSearchParams({ period, offset, limit, callerKey: '__magpie_me_self__' });
    for (const name of ['agent', 'provider', 'model']) {
      const value = params.get(name);
      if (!value) continue;
      if (value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) throw new HTTPError(400, 'invalid_filters');
      query.set(name, value);
    }
    if (params.get('failed') === '1') query.set('failed', '1');
    const includeChoices = params.get('choices') === '1' && !['agent', 'provider', 'model', 'failed'].some((name) => query.has(name));
    const data = await get(req, key, `/v1/magpie/usage/requests?${query}`);
    if (!data || !Number.isSafeInteger(data.total) || data.total < 0 || !(Array.isArray(data.rows) || data.rows === null)) {
      throw new HTTPError(502, 'invalid_gateway_response');
    }
    const callers = list(data.callerKeys);
    const owner = callers.length === 1 ? callers[0]?.callerKeyId : undefined;
    if ((data.total > 0 && !owner) || data.rows?.some((row) => !owner || row.callerKeyId !== owner)) {
      throw new HTTPError(502, 'invalid_gateway_response');
    }
    if (data.total === 0) {
      return { total: 0, offset: 0, rows: [], series: [], ...(includeChoices && { choices: requestChoices({}) }) };
    }
    return ledgerView(data, includeChoices);
  }
  return createServer({ requestTimeout: 30_000 }, async (req, res) => {
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    req.responseSignal = abort.signal;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      const url = new URL(req.url, origin);
      const { pathname: path } = url;
      if (['GET', 'HEAD'].includes(req.method)) {
        if (path === '/') {
          res.writeHead(302, { Location: '/me' }).end();
          return;
        }
        const asset = assets.get(path);
        if (asset) {
          res.writeHead(200, { 'Content-Type': asset[0], 'Content-Length': asset[1].length });
          res.end(req.method === 'HEAD' ? undefined : asset[1]);
          return;
        }
        if (path === '/healthz') {
          json(res, 200, { ok: true });
          return;
        }
      }
      if (req.method === 'POST' && ['/api/session', '/api/logout'].includes(path)) {
        if (req.headers.origin !== origin.origin) throw new HTTPError(403, 'forbidden');
        if (path === '/api/logout') {
          res.setHeader('Set-Cookie', cookie('', 0));
          json(res, 200, { ok: true });
          return;
        }
        const { key, remember } = await readLogin(req);
        const profile = await me(req, key);
        res.setHeader('Set-Cookie', cookie(seal(key), remember ? sessionAge : undefined));
        json(res, 200, profile);
        return;
      }
      if (req.method !== 'GET' || !['/api/me', '/api/model-contexts', '/api/quotas', '/api/requests'].includes(path)) throw new HTTPError(404, 'not_found');
      const key = open(req);
      if (!key) throw new HTTPError(401, 'invalid_key');
      if (path === '/api/me') json(res, 200, await me(req, key));
      if (path === '/api/model-contexts') json(res, 200, modelContextsView(await get(req, key, '/v1/models')));
      if (path === '/api/quotas') {
        const data = await get(req, key, '/v1/magpie/quotas?kept=1');
        if (!Array.isArray(data?.data)) throw new HTTPError(502, 'invalid_gateway_response');
        json(res, 200, quotasView(data));
      }
      if (path === '/api/requests') json(res, 200, await requests(req, key, url.searchParams));
    } catch (error) {
      if (res.destroyed) return;
      if (error.status === 401 && req.method === 'GET') res.setHeader('Set-Cookie', cookie('', 0));
      if (!(error instanceof HTTPError)) console.error('Request failed', error.name);
      json(res, error.status ?? 500, { error: error.code ?? 'internal_error' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3440);
  const app = createApp({
    upstream: process.env.MAGPIE_UPSTREAM || 'http://127.0.0.1:3425',
    publicOrigin: process.env.PUBLIC_ORIGIN || `http://127.0.0.1:${port}`,
    secret: process.env.SESSION_SECRET,
  });
  app.listen(port, process.env.BIND_HOST || '127.0.0.1', () => console.log(`Magpie Me listening on port ${port}`));
}
