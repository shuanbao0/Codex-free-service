import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSettings } from '../src/settings.mjs';
import { createRelay } from '../src/server.mjs';
import { createIngress } from '../src/ingress.mjs';
import { probe } from '../src/transport.mjs';

function certs(dir) {
  const config = join(dir, 'openssl.cnf');
  writeFileSync(config, '[req]\ndistinguished_name = dn\nx509_extensions = ext\n[dn]\n[ext]\nsubjectAltName=DNS:api.openai.com,DNS:localhost,IP:127.0.0.1\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', config,
    '-subj', '/CN=api.openai.com', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' });
  return { key: readFileSync(join(dir, 'key')), cert: readFileSync(join(dir, 'cert')) };
}

async function listen(t, server) {
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  return server.address().port;
}

function tunnel(client, port, reply) {
  const upstream = net.connect(port, '127.0.0.1', () => {
    client.write(reply);
    client.pipe(upstream).pipe(client);
  });
  client.on('error', () => upstream.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
}

test('Sub2API-style HTTP proxy → relay → authenticated CONNECT / SOCKS5 → local TLS server', { timeout: 20000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cfs-chain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = openSettings(dir);
  assert.ok(await settings.verify(readFileSync(join(dir, 'admin-password'), 'utf8').trim()));
  const cert = certs(dir);
  const tls = { ca: cert.cert };
  const requests = [];
  const streaming = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const origin = await listen(t, https.createServer(cert, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    requests.push({ headers: req.headers, path: req.url, body });
    if (!req.headers.authorization) return res.writeHead(401).end();
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'req-123', 'set-cookie': 'bad' });
      res.write('data: {"type":"response.created"}\n\n');
      if (body.input === 'abort') return res.on('close', () => aborted.resolve());
      await streaming.promise;
      return res.end('data: {"type":"response.completed","usage":{"input_tokens":1}}\n\n');
    }
    if (body.input === 'limit') return res.writeHead(429, { 'retry-after': '5' }).end('{"error":"limited"}');
    if (body.input === 'wait') return;
    res.end('{"ok":true}');
  }));
  const seen = [];
  const connect = (req, socket) => {
    seen.push({ host: req.url, auth: req.headers['proxy-authorization'] });
    tunnel(socket, origin, 'HTTP/1.1 200 Connection Established\r\n\r\n');
  };
  const port = await listen(t, http.createServer().on('connect', connect));
  const proxy = { protocol: 'http', host: '127.0.0.1', port, name: 'A', username: 'user', password: 'p@ss:/%' };
  settings.apply('proxy', { proxy, revision: 0 });
  const stats = {};
  const base = 'http://127.0.0.1:' + await listen(t, createRelay(settings, stats, '127.0.0.1', tls));
  const ingress = await listen(t, createIngress(base));
  async function send(path, data = {}, host = base) {
    const req = http.request({
      hostname: '127.0.0.1', port: ingress, method: 'POST', path: host + path,
      headers: { host: new URL(host).host, authorization: 'Bearer synthetic', 'content-type': 'application/json',
        'proxy-authorization': 'Basic entrance', cookie: 'private' },
    });
    req.end(JSON.stringify(data));
    return (await once(req, 'response'))[0];
  }
  async function read(res) {
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }
  assert.equal((await send('/admin/login')).statusCode, 403);
  assert.equal((await send('/v1/responses', {}, 'http://example.org')).statusCode, 403);
  const res = await send('/v1/responses?trace_id=drop', { stream: true, input: 'hello', metadata: { private: true } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['x-request-id'], 'req-123');
  assert.ok(!res.headers['set-cookie']);
  assert.match(String((await once(res, 'data'))[0]), /response.created/);
  res.pause();
  assert.deepEqual(seen[0], { host: 'api.openai.com:443', auth: 'Basic ' + Buffer.from('user:p@ss:/%').toString('base64') });
  assert.deepEqual(requests[0].body, { stream: true, input: 'hello' });
  assert.equal(requests[0].headers.authorization, 'Bearer synthetic');
  assert.equal(requests[0].headers['proxy-authorization'], undefined);
  assert.equal(requests[0].headers.cookie, undefined);
  assert.equal(requests[0].path, '/v1/responses');
  streaming.resolve();
  assert.match(await read(res), /response.completed/);
  const limited = await send('/v1/responses', { input: 'limit' });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '5');
  assert.equal(await read(limited), '{"error":"limited"}');
  const stream = await send('/v1/responses', { stream: true, input: 'abort' });
  stream.destroy();
  await aborted.promise;
  assert.equal((await probe(settings.active, tls)).status, 401);
  assert.equal(requests.at(-1).headers.authorization, undefined);
  const httpsPort = await listen(t, https.createServer(cert).on('connect', connect));
  const secured = { ...proxy, host: 'localhost', protocol: 'https', port: httpsPort };
  assert.equal((await probe(secured, tls)).status, 401);
  let socksTarget;
  const socksPort = await listen(t, net.createServer(socket => {
    socket.once('data', greeting => {
      assert.equal(greeting[0], 5);
      assert.ok(greeting.subarray(2).includes(2));
      socket.write(Buffer.from([5, 2]));
      socket.once('data', auth => {
        assert.equal(auth.subarray(2, 2 + auth[1]).toString(), proxy.username);
        assert.equal(auth.subarray(3 + auth[1]).toString(), proxy.password);
        socket.write(Buffer.from([1, 0]));
        socket.once('data', msg => {
          socksTarget = msg.subarray(5, 5 + msg[4]).toString() + ':' + msg.readUInt16BE(msg.length - 2);
          tunnel(socket, origin, Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]));
        });
      });
    });
  }));
  const socks = { ...proxy, protocol: 'socks5', name: 'B', port: socksPort };
  settings.apply('proxy', { proxy: socks, revision: 1 });
  settings.apply('activate', { id: settings.data.proxies[1].id, revision: 2 });
  assert.equal(await read(await send('/v1/responses/compact')), '{"ok":true}');
  assert.equal(socksTarget, 'api.openai.com:443');
  assert.equal(stats.last.proxy, 'B');
  settings.apply('limits', { timeoutMs: 1000, maxBodyMB: 1, revision: 3 });
  assert.equal((await send('/v1/responses', { input: 'wait' })).statusCode, 504);
  const reject = await listen(t, http.createServer().on('connect', (_req, socket) => socket.end('HTTP/1.1 407 Denied\r\n\r\n')));
  settings.apply('proxy', { proxy: { ...proxy, id: settings.active.id, port: reject }, revision: 4 });
  const count = requests.length;
  assert.equal((await send('/v1/responses')).statusCode, 502);
  assert.equal(requests.length, count);
});
