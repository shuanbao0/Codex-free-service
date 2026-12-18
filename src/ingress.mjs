import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { fail } from './server.mjs';

// A fixed-destination HTTP forward proxy. No CONNECT, arbitrary destinations or admin paths.
export function createIngress(destination = 'http://codex-free-service:8080') {
  const target = new URL(destination);
  if (target.protocol !== 'http:' || target.origin !== destination) throw new Error('Invalid relay origin');
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return res.end('ok');
    if (!req.url.startsWith(target.origin + '/v1/') || req.headers.host !== target.host) {
      return fail(res, 403, 'Only the configured relay API is allowed');
    }
    const headers = {};
    for (const key of ['authorization', 'content-type', 'content-encoding', 'content-length']) {
      if (req.headers[key]) headers[key] = req.headers[key];
    }
    const relay = request({
      hostname: target.hostname, port: target.port || 80,
      path: req.url.slice(target.origin.length), method: req.method, headers,
    }, upstream => {
      res.writeHead(upstream.statusCode, upstream.headers);
      pipeline(upstream, res).catch(() => res.destroy());
    });
    relay.on('error', () => fail(res, 502, 'Relay unreachable'));
    res.on('close', () => relay.destroy());
    req.on('error', () => relay.destroy());
    req.pipe(relay);
  });
  server.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createIngress(process.env.RELAY_ORIGIN);
  server.listen(3128, process.env.HOST || '127.0.0.1', () => console.log('HTTP ingress proxy on :3128'));
  process.on('SIGTERM', () => server.close());
}
