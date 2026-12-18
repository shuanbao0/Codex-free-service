import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const derive = promisify(scrypt);
function hash(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new InputError('管理密码长度应为 12 至 128 个字符');
  }
  const salt = randomBytes(16).toString('hex');
  return { salt, digest: scryptSync(password, salt, 64).toString('hex') };
}

function integer(n, min, max, name) {
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new InputError(name + '应为 ' + min + ' 至 ' + max + ' 的整数');
  return n;
}

function limits({ timeoutMs, maxBodyMB }) {
  return {
    timeoutMs: integer(timeoutMs, 1000, 3600000, '超时毫秒数'),
    maxBodyMB: integer(maxBodyMB, 1, 512, '请求体上限'),
  };
}

function validHost(host) {
  if (isIP(host)) return !host.includes('%');
  if (host.length > 253 || /^(?:0x[\da-f]+|\d+)$/.test(host.split('.').at(-1))) return false;
  return host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function parseProxy(input, old) {
  if (!input || typeof input !== 'object') throw new InputError('缺少代理配置');
  const { protocol, port, username = '' } = input;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const host = typeof input.host === 'string' ? input.host.trim().toLowerCase() : '';
  if (!name || name.length > 48) throw new InputError('请填写代理名称，最多 48 个字符');
  if (!['http', 'https', 'socks5'].includes(protocol)) throw new InputError('不支持的代理协议');
  if (!validHost(host)) {
    throw new InputError('请填写 IP 地址或主机名，不含协议和端口');
  }
  integer(port, 1, 65535, '端口');
  if (old?.password && input.password == null &&
      (old.host !== host || old.port !== port || old.protocol !== protocol || old.username !== username)) {
    throw new InputError('更改地址、协议或用户名时需重新填写代理密码');
  }
  const password = input.password ?? old?.password ?? '';
  if ([username, password].some(v => typeof v !== 'string' || Buffer.byteLength(v) > 255 || /[\x00-\x1f\x7f]/.test(v) || !v.isWellFormed()) ||
      username.includes(':') || Boolean(username) !== Boolean(password)) {
    throw new InputError('代理用户名与密码需同时填写或同时留空，用户名不能含冒号');
  }
  return { id: old?.id ?? randomUUID(), name, protocol, host, port, username, password };
}

export function openSettings(dir, initialPassword) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'settings.json');
  const bootstrap = join(dir, 'admin-password');
  let data;
  function save(next) {
    const temp = path + '.tmp';
    writeFileSync(temp, JSON.stringify(next) + '\n', { mode: 0o600, flush: true });
    renameSync(temp, path);
    data = next;
  }
  if (existsSync(path)) {
    data = JSON.parse(readFileSync(path, 'utf8'));
    limits(data);
    for (const p of data.proxies) parseProxy(p, p);
    if (data.activeId !== null && !data.proxies.some(p => p.id === data.activeId)) throw new Error('出口配置损坏');
  } else {
    const password = initialPassword || randomBytes(18).toString('base64url');
    if (!initialPassword) writeFileSync(bootstrap, password + '\n', { mode: 0o600 });
    save({ admin: hash(password), revision: 0, proxies: [], activeId: null, timeoutMs: 600000, maxBodyMB: 32 });
  }

  return {
    get data() { return data; },
    get active() { return data.proxies.find(p => p.id === data.activeId); },
    snapshot() {
      const { proxies, admin, ...view } = data;
      return { ...view, proxies: proxies.map(({ password, ...p }) => ({ ...p, hasPassword: Boolean(password) })) };
    },
    async verify(password) {
      if (typeof password !== 'string' || password.length > 128) return false;
      const { admin } = data;
      const check = await derive(password, admin.salt, 64);
      return admin === data.admin && timingSafeEqual(check, Buffer.from(admin.digest, 'hex'));
    },
    apply(action, payload) {
      if (payload.revision !== data.revision) throw new InputError('配置已更新，请刷新页面再试', 409);
      const next = { ...data, proxies: [...data.proxies], revision: data.revision + 1 };
      const id = action === 'proxy' ? payload.proxy?.id : payload.id;
      const index = next.proxies.findIndex(p => p.id === id);
      switch (action) {
        case 'proxy': {
          if (id && index < 0) throw new InputError('找不到该代理');
          const proxy = parseProxy(payload.proxy, next.proxies[index]);
          if (index >= 0) next.proxies[index] = proxy;
          else {
            if (next.proxies.length >= 100) throw new InputError('最多保存 100 个代理');
            next.proxies.push(proxy);
            if (next.proxies.length === 1) next.activeId = proxy.id;
          }
          break;
        }
        case 'activate':
          if (id !== null && index < 0) throw new InputError('找不到该代理');
          next.activeId = id;
          break;
        case 'delete':
          if (index < 0) throw new InputError('找不到该代理');
          next.proxies.splice(index, 1);
          if (id === next.activeId) next.activeId = null;
          break;
        case 'limits':
          Object.assign(next, limits(payload));
          break;
        case 'password':
          next.admin = hash(payload.next);
          break;
        default: throw new InputError('未知操作', 404);
      }
      save(next);
      if (action === 'password') rmSync(bootstrap, { force: true });
    },
  };
}
