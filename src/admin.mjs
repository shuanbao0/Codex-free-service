import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { InputError } from './settings.mjs';
import { probe } from './transport.mjs';

const assets = new Map([
  ['/', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css'], ['/mark.svg', 'image/svg+xml'],
].map(([path, type]) => [path, {
  type, body: readFileSync(new URL('../web' + (path === '/' ? '/index.html' : path), import.meta.url)),
}]));

async function readJSON(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InputError('需要 JSON 请求', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) throw new InputError('请求过大', 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new InputError('请求格式无效');
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function createAdmin(settings, stats, { secure = false, tls } = {}) {
  const sessions = new Map();
  const attempts = new Map();
  function setSession(res, value) {
    res.setHeader('set-cookie', 'cfs_admin=' + value + '; HttpOnly; SameSite=Strict; Path=/admin/; Max-Age=' +
      (value ? 28800 : 0) + (secure ? '; Secure' : ''));
  }
  async function handle(req, res) {
    const path = req.url.split('?')[0];
    const asset = assets.get(path);
    if (asset && req.method === 'GET') {
      res.writeHead(200, { 'content-type': asset.type + '; charset=utf-8' });
      return res.end(asset.body);
    }
    if (!path.startsWith('/admin/')) throw new InputError('页面不存在', 404);
    const action = path.slice('/admin/'.length);
    if (req.method !== (action === 'state' ? 'GET' : 'POST')) throw new InputError('请求方法错误', 405);
    const { origin, host, cookie } = req.headers;
    if (req.headers['x-admin-request'] !== '1' ||
        (origin && !['http://' + host, 'https://' + host].includes(origin))) throw new InputError('来源校验失败', 403);
    const now = Date.now();
    for (const [token, until] of sessions) if (until <= now) sessions.delete(token);
    const token = cookie?.match(/(?:^|;\s*)cfs_admin=([A-Za-z0-9_-]+)/)?.[1];
    if (!sessions.has(token) && action !== 'login') throw new InputError('请登录管理台', 401);
    const payload = action === 'state' ? {} : await readJSON(req);
    if (action !== 'login' && !(sessions.get(token) > Date.now())) throw new InputError('登录已过期', 401);
    if (action === 'login' || action === 'password') {
      for (const [ip, attempt] of attempts) if (attempt.until <= now) attempts.delete(ip);
      const ip = req.socket.remoteAddress;
      const attempt = attempts.get(ip) ?? { count: 0, until: now + 60000 };
      if (++attempt.count > 8 || attempts.size >= 1024) throw new InputError('尝试次数过多，请稍后再试', 429);
      attempts.set(ip, attempt);
      if (action === 'login') {
        if (!await settings.verify(payload.password) || payload.username !== 'admin') throw new InputError('账号或密码错误', 401);
        const id = randomBytes(32).toString('base64url');
        if (sessions.size >= 16) sessions.delete(sessions.keys().next().value);
        sessions.set(id, now + 28800000);
        setSession(res, id);
      } else {
        if (!await settings.verify(payload.current)) throw new InputError('当前密码错误');
        settings.apply(action, payload);
        sessions.clear();
        setSession(res, '');
      }
      attempts.delete(ip);
      return json(res, { ok: true });
    }
    if (action === 'logout') {
      sessions.delete(token);
      setSession(res, '');
      return json(res, { ok: true });
    }
    if (action === 'probe') {
      const proxy = settings.data.proxies.find(p => p.id === payload.id);
      return json(res, await probe(proxy, tls));
    }
    if (action !== 'state') settings.apply(action, payload);
    json(res, { ...settings.snapshot(), stats });
  }

  return createServer((req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    handle(req, res).catch(error => {
      if (error instanceof InputError) json(res, { error: error.message }, error.status);
      else json(res, { error: '服务内部错误，请检查配置目录及权限' }, 500);
    });
  });
}
