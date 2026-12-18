import { createServer } from 'node:http';
import { lookup } from 'node:dns/promises';
import { pipeline } from 'node:stream/promises';
import { createCleanFetch } from '../lib/adapter.mjs';
import { createTransport } from './transport.mjs';

export function fail(res, status, message) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  const type = status === 401 ? 'authentication_error' : status < 500 ? 'invalid_request_error' : 'relay_error';
  res.end(JSON.stringify({ error: { message, type } }));
}

async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if ((size += chunk.length) > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function matches(peer, expected) {
  if (peer === expected) return true;
  const addresses = await lookup(expected, { all: true }).catch(() => []);
  return addresses.some(({ address }) => address === peer);
}

export function createRelay(settings, stats, ingressHost, tls) {
  const transport = createTransport(tls);
  stats.ingress = ingressHost;
  stats.total = 0;
  stats.pending = 0;
  async function handle(req, res) {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, configured: Boolean(settings.active) }));
    }
    if (!req.url.startsWith('/v1/') || /[\\#]|(?:^|\/)\.{1,2}(?:\/|$)/.test(req.url)) return fail(res, 404, 'Unknown endpoint');
    const peer = req.socket.remoteAddress.replace(/^::ffff:/, '');
    if (!await matches(peer, ingressHost)) return fail(res, 403, 'Untrusted ingress');
    const key = req.headers.authorization?.match(/^Bearer ([!-~]+)$/i)?.[1];
    if (!key) return fail(res, 401, 'Bearer API key required');
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    stats.total++;
    stats.pending++;
    let proxy;
    try {
      if (!settings.active) return fail(res, 503, 'No active outbound proxy');
      const { timeoutMs, maxBodyMB } = settings.data;
      const body = req.method === 'POST' ? await readBody(req, maxBodyMB * 1024 * 1024) : undefined;
      if (body === null) return fail(res, 413, 'Body exceeds configured limit');
      proxy = settings.active;
      if (!proxy) return fail(res, 503, 'No active outbound proxy');
      const forward = createCleanFetch(() => ({ type: 'api', key }), { timeoutMs, maxBodyMB },
        (url, init) => transport.send(proxy, url, init));
      const response = await forward('https://api.openai.com' + req.url, {
        method: req.method, body, headers: req.headers, signal: controller.signal,
      });
      for (const [name, value] of response.headers) {
        if (/^(content-type|cache-control|x-request-id|retry-after|retry-after-ms|openai-processing-ms|x-ratelimit-.+)$/.test(name)) {
          res.setHeader(name, value);
        }
      }
      res.setHeader('x-accel-buffering', 'no');
      res.writeHead(response.status);
      if (response.body) await pipeline(response.body, res);
      else res.end();
    } finally {
      stats.pending--;
      stats.last = { peer, at: Date.now(), code: res.destroyed && !res.writableFinished ? 0 : res.statusCode, proxy: proxy?.name };
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => fail(res, 502, 'Relay interrupted'));
  });
  server.on('close', () => transport.close());
  return server;
}
