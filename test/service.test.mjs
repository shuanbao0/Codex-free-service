import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
import { openSettings } from '../src/settings.mjs';
import { createAdmin } from '../src/admin.mjs';
import { createRelay } from '../src/server.mjs';

const password = 'test-admin-password';
const proxy = { name: '测试出口', protocol: 'http', host: '127.0.0.1', port: 12345, username: 'test', password: 'secret' };
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-relay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, settings: openSettings(dir, password) };
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('login, CSRF checks, proxy CRUD, persistent limits, credential protection and session revocation', async t => {
  const { settings, dir } = setup(t);
  const base = await listen(t, createAdmin(settings, {}));
  let cookie = '';
  const call = (path, data, extra) => fetch(base + '/admin/' + path, {
    method: data ? 'POST' : 'GET',
    headers: { cookie, 'content-type': 'application/json', 'x-admin-request': '1', ...extra },
    body: JSON.stringify(data),
  });
  assert.equal((await call('state')).status, 401);
  const credentials = { username: 'admin', password };
  assert.equal((await call('login', credentials, { origin: 'https://other.example' })).status, 403);
  assert.equal((await call('login', { username: 'admin', password: 'bad' })).status, 401);
  const login = await call('login', credentials);
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const state = await (await call('state')).json();
  assert.equal(state.activeId, null);
  assert.equal((await call('proxy', { proxy, revision: 0 }, { 'x-admin-request': '' })).status, 403);
  const result = await call('proxy', { proxy, revision: 0 });
  assert.equal(result.status, 200);
  const saved = await result.json();
  const id = saved.proxies[0].id;
  assert.equal(saved.activeId, id);
  assert.ok(!JSON.stringify(saved).includes('secret'));
  assert.equal((await call('delete', { id, revision: 0 })).status, 409);
  const edit = { ...proxy, id, name: '更新', password: undefined };
  assert.equal((await call('proxy', { proxy: { ...edit, host: 'example.org' }, revision: 1 })).status, 400);
  assert.equal((await call('proxy', { proxy: edit, revision: 1 })).status, 200);
  assert.equal((await call('limits', { timeoutMs: 0, maxBodyMB: 3, revision: 2 })).status, 400);
  assert.equal((await call('limits', { timeoutMs: 5000, maxBodyMB: 3, revision: 2 })).status, 200);
  const reopened = openSettings(dir);
  assert.equal(reopened.data.timeoutMs, 5000);
  assert.equal(reopened.data.proxies[0].password, 'secret');
  assert.equal(statSync(join(dir, 'settings.json')).mode & 0o777, 0o600);
  assert.ok(!readFileSync(join(dir, 'settings.json'), 'utf8').includes(password));
  assert.equal((await call('activate', { id: null, revision: 3 })).status, 200);
  assert.equal((await call('delete', { id, revision: 4 })).status, 200);
  assert.equal((await call('password', { current: password, next: 'new-secret-password', revision: 5 })).status, 200);
  assert.equal((await call('state')).status, 401);
  assert.equal((await call('login', credentials)).status, 401);
  assert.equal((await call('login', { username: 'admin', password: 'new-secret-password' })).status, 200);
});

test('relay fails closed, checks TCP peer and rejects invalid bodies and unknown destinations', async t => {
  const { settings } = setup(t);
  const status = {};
  const auth = { authorization: 'Bearer test-key', 'content-type': 'application/json' };
  const url = await listen(t, createRelay(settings, status, '127.0.0.1'));
  const other = await listen(t, createRelay(settings, {}, '192.0.2.1'));
  assert.equal((await fetch(other + '/v1/models', { headers: { ...auth, 'x-forwarded-for': '192.0.2.1' } })).status, 403);
  assert.equal((await fetch(url + '/health')).status, 200);
  assert.equal((await fetch(url + '/v1/models')).status, 401);
  assert.equal((await fetch(url + '/v1/models', { headers: auth })).status, 503);
  settings.apply('proxy', { proxy, revision: 0 });
  const send = body => fetch(url + '/v1/responses', { method: 'POST', body, headers: auth });
  assert.equal((await send('{')).status, 400);
  assert.equal((await fetch(url + '/v1/unknown', { headers: auth })).status, 400);
  assert.equal((await fetch(url + '/admin/state')).status, 404);
  settings.apply('limits', { maxBodyMB: 1, timeoutMs: 2000, revision: 1 });
  assert.equal((await send('x'.repeat(1048577))).status, 413);
  assert.equal(status.last.peer, '127.0.0.1');
});

test('protects bootstrap credentials, expires sessions on logout and throttles login attempts', async t => {
  const { dir } = setup(t);
  const settings = openSettings(join(dir, 'new'));
  const path = join(dir, 'new', 'admin-password');
  const initial = readFileSync(path, 'utf8').trim();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const base = await listen(t, createAdmin(settings, {}, { secure: true }));
  const post = (name, body, cookie = '') => fetch(base + '/admin/' + name, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-admin-request': '1' },
    body: JSON.stringify(body),
  });
  const login = password => post('login', { username: 'admin', password });
  const first = await login(initial);
  assert.match(first.headers.get('set-cookie'), /Secure/);
  const token = first.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('logout', {}, token)).status, 200);
  assert.equal((await post('limits', { revision: 0 }, token)).status, 401);
  const second = await login(initial);
  const updated = await post('password', { current: initial, next: password, revision: 0 }, second.headers.get('set-cookie').split(';')[0]);
  assert.equal(updated.status, 200);
  assert.throws(() => statSync(path), { code: 'ENOENT' });
  for (let i = 0; i < 8; i++) assert.equal((await login('wrong')).status, 401);
  assert.equal((await login('wrong')).status, 429);
});

test('rejects ambiguous server names and cannot transfer a stored password to a different proxy', t => {
  const { settings } = setup(t);
  for (const host of ['example.org/path', '127.0.0.1:8080', 'invalid:pass@example.org', '999.999.999.999', '']) {
    assert.throws(() => settings.apply('proxy', { proxy: { ...proxy, host }, revision: 0 }));
  }
  settings.apply('proxy', { proxy, revision: 0 });
  assert.throws(() => settings.apply('proxy', {
    proxy: { ...proxy, id: settings.active.id, host: 'example.org', password: null }, revision: 1,
  }));
  assert.equal(settings.active.host, '127.0.0.1');
});
