import http from 'node:http';
import fs from 'node:fs';
import pathMod from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { createSigner } from './xhs_signer.mjs';

const __dirname = pathMod.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 18080);
const HOST = process.env.HOST || '127.0.0.1';
const SESSION_PATH = process.env.XHS_SESSION || pathMod.join(__dirname, 'data', 'session.json');
const DS_PATH = process.env.XHS_DS || pathMod.join(__dirname, 'mnsv2_defining_script.js');
const AUTH_USER = process.env.AUTH_USER || '';
const AUTH_PASS = process.env.AUTH_PASS || '';
const AUTH_ENABLED = Boolean(AUTH_USER && AUTH_PASS);
const LOOPBACK = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';

let session;
try {
  session = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
} catch (e) {
  console.error(`[xhs-sign] failed to read session: ${SESSION_PATH}: ${e.message}`);
  process.exit(1);
}
for (const key of ['sskBase64', 'cookieHeader', 'xsCommon', 'userAgent']) {
  if (!session[key]) {
    console.error(`[xhs-sign] session is missing required field: ${key}`);
    process.exit(1);
  }
}
const signer = await createSigner({ dsPath: DS_PATH, userAgent: session.userAgent });
const INDEX_HTML = fs.readFileSync(pathMod.join(__dirname, 'index.html'), 'utf8');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function isAuthorized(req) {
  if (!AUTH_ENABLED) return true;
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Basic ')) return false;
  let decoded;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const colon = decoded.indexOf(':');
  if (colon < 0) return false;
  return safeEqual(decoded.slice(0, colon), AUTH_USER) && safeEqual(decoded.slice(colon + 1), AUTH_PASS);
}

function normalizePath(input) {
  if (!input) throw new Error('path is required');
  if (/^https?:\/\//i.test(input)) {
    const u = new URL(input);
    return u.pathname + u.search;
  }
  if (!input.startsWith('/')) throw new Error('path must start with /');
  return input;
}

function bodyToString(body) {
  if (body == null || body === '') return '';
  if (typeof body === 'string') return body;
  return JSON.stringify(body);
}

function defaultReferer(path) {
  const m = path.match(/^\/api\/sns\/web\/v1\/user\/otherinfo\?/);
  if (m) {
    const u = new URL('https://www.xiaohongshu.com' + path);
    const id = u.searchParams.get('target_user_id');
    if (id) return `https://www.xiaohongshu.com/user/profile/${id}`;
  }
  return 'https://www.xiaohongshu.com/';
}

function buildHeaders({ path, body, referer }) {
  const pathWithQuery = normalizePath(path);
  const bodyString = bodyToString(body);
  const sig = signer.sign({ path: pathWithQuery, body: bodyString, sskBase64: session.sskBase64 });
  const headers = {
    'Accept': 'application/json, text/plain, */*',
    'Referer': referer || defaultReferer(pathWithQuery),
    'User-Agent': session.userAgent,
    'X-s': sig['X-s'],
    'X-t': sig['X-t'],
    'X-S-Common': session.xsCommon,
    'x-b3-traceid': cryptoRandomHex(8),
    'x-xray-traceid': cryptoRandomHex(8),
    'Cookie': session.cookieHeader,
  };
  if (bodyString) headers['Content-Type'] = 'application/json;charset=UTF-8';
  return { path: pathWithQuery, bodyString, headers };
}

async function searchUsers({ keyword, page = 1, pageSize = 15 }) {
  const path = '/api/sns/web/v1/search/usersearch';
  const bodyString = JSON.stringify({
    search_user_request: {
      keyword,
      search_id: makeSearchId(),
      page,
      page_size: pageSize,
      biz_type: 'web_search_user',
      request_id: makeRequestId(),
    },
  });
  const { headers } = buildHeaders({ path, body: bodyString });
  const upstream = await fetch('https://edith.xiaohongshu.com' + path, {
    method: 'POST',
    headers,
    body: bodyString,
  });
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: upstream.status, data, raw: data ? undefined : text.slice(0, 4000) };
}

function cryptoRandomHex(n) {
  return [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
}

function makeSearchId() {
  const n = (BigInt(Date.now()) << 64n) + BigInt(Math.floor(Math.random() * 2147483646));
  return n.toString(36).toUpperCase();
}

function makeRequestId() {
  return `${Math.floor(Date.now() / 1000)}-${Date.now()}`;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function json(res, status, obj) {
  const data = JSON.stringify(obj, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url !== '/health' && !isAuthorized(req)) {
      const body = JSON.stringify({ error: 'unauthorized' });
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="xhs-sign", charset="UTF-8"',
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(INDEX_HTML);
      return;
    }

    if (req.method === 'GET' && req.url === '/health') {
      return json(res, 200, {
        ok: true,
        mnsv2: true,
        auth: AUTH_ENABLED,
        ssk: Boolean(session.sskBase64),
        xsCommon: Boolean(session.xsCommon),
        cookie: Boolean(session.cookieHeader),
      });
    }

    if (req.method === 'POST' && req.url === '/sign') {
      const input = await readJson(req);
      const { path, headers } = buildHeaders(input);
      return json(res, 200, {
        path,
        'X-s': headers['X-s'],
        'X-t': headers['X-t'],
        'X-S-Common': headers['X-S-Common'],
        'Cookie': session.cookieHeader,
      });
    }

    if (req.method === 'POST' && req.url === '/search-user') {
      const input = await readJson(req);
      const keyword = String(input.keyword || input.red_id || '').trim();
      if (!keyword) return json(res, 400, { error: 'keyword is required' });
      const page = Math.max(1, Math.floor(Number(input.page) || 1));
      const pageSize = Math.min(20, Math.max(1, Math.floor(Number(input.pageSize) || 15)));
      const out = await searchUsers({ keyword, page, pageSize });
      const users = (out.data?.data?.users || []).map(u => ({
        id: u.id,
        red_id: u.red_id,
        name: u.name,
        fans: u.fans,
        note_count: u.note_count,
        xsec_token: u.xsec_token,
        image: u.image,
        sub_title: u.sub_title,
        red_official_verified: u.red_official_verified,
        exact: u.red_id === keyword || u.name === keyword,
      })).sort((a, b) => Number(b.exact) - Number(a.exact));
      return json(res, 200, {
        status: out.status,
        path: '/api/sns/web/v1/search/usersearch',
        code: out.data?.code,
        success: out.data?.success,
        msg: out.data?.msg,
        users,
        data: out.data,
        raw: out.raw,
      });
    }

    if (req.method === 'POST' && req.url === '/proxy') {
      const input = await readJson(req);
      const method = String(input.method || 'GET').toUpperCase();
      const { path, bodyString, headers } = buildHeaders(input);
      const init = { method, headers };
      if (method !== 'GET' && method !== 'HEAD' && bodyString) init.body = bodyString;
      const upstream = await fetch('https://edith.xiaohongshu.com' + path, init);
      const text = await upstream.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      return json(res, 200, {
        status: upstream.status,
        path,
        data: parsed,
        raw: parsed ? undefined : text.slice(0, 4000),
      });
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[xhs-sign]', req.method, req.url, '-', String(e.message || e));
    return json(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[xhs-sign] listening on http://${HOST}:${PORT}`);
  console.log(`[xhs-sign] mnsv2 ready, ssk=${session.sskBase64.length} chars, xsCommon=${session.xsCommon.length} chars`);
  if (AUTH_ENABLED) {
    console.log('[xhs-sign] basic auth enabled');
  } else {
    console.warn('[xhs-sign] WARNING: basic auth disabled');
    if (!LOOPBACK) console.warn('[xhs-sign] WARNING: listening on non-loopback without auth; do not expose this service publicly');
  }
  if (!AUTH_ENABLED && (AUTH_USER || AUTH_PASS)) {
    console.warn('[xhs-sign] AUTH_USER and AUTH_PASS must both be set; auth disabled');
  }
  try {
    const mode = fs.statSync(SESSION_PATH).mode & 0o777;
    if (process.platform !== 'win32' && (mode & 0o077)) {
      console.warn(`[xhs-sign] WARNING: ${SESSION_PATH} is accessible by group/other (mode ${mode.toString(8)})`);
    }
  } catch {}
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => {
      signer.close();
      process.exit(0);
    });
  });
}
