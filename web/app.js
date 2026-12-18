'use strict';
const byId = id => document.getElementById(id);
const form = byId('edit');
const dialog = byId('editor');
const options = byId('options');
const tests = new Map();
let state, editing, timer;

function notice(text, error = false) {
  const toast = byId('toast');
  toast.textContent = text;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { toast.hidden = true; }, 4000);
}

function signIn(message = '') {
  dialog.close();
  byId('login').reset();
  byId('change').reset();
  form.reset();
  tests.clear();
  state = undefined;
  byId('console').hidden = true;
  byId('signin').hidden = false;
  byId('login-error').textContent = message;
  showPassword(false);
}

function showPassword(visible) {
  byId('pass').type = visible ? 'text' : 'password';
  const button = byId('reveal');
  button.title = visible ? '隐藏密码' : '显示密码';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(visible));
}

async function api(action, payload) {
  const response = await fetch('/admin/' + action, {
    method: payload ? 'POST' : 'GET',
    headers: { 'x-admin-request': '1', 'content-type': 'application/json' },
    body: payload && JSON.stringify({ ...payload, revision: state?.revision }),
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && action !== 'login') signIn(state ? '登录已过期，请重新登录' : '');
    throw new Error(data.error);
  }
  return data;
}

function bind(id, handler, errorTarget) {
  const el = byId(id);
  el.addEventListener(el.tagName === 'FORM' ? 'submit' : 'click', async event => {
    event.preventDefault();
    const button = event.submitter || el;
    button.disabled = true;
    if (errorTarget) byId(errorTarget).textContent = '';
    try { await handler(el); }
    catch (error) {
      if (errorTarget) byId(errorTarget).textContent = error.message;
      else notice(error.message, true);
    } finally { button.disabled = false; }
  });
}

function page(id) {
  for (const tab of document.querySelectorAll('[data-page]')) {
    const selected = tab.dataset.page === id;
    if (selected) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
    byId(tab.dataset.page).hidden = !selected;
  }
  if (id !== 'account') byId('change').reset();
}

function openEditor(proxy) {
  editing = proxy;
  form.reset();
  for (const field of ['name', 'protocol', 'host', 'port', 'username']) {
    if (proxy) form.elements[field].value = proxy[field];
  }
  byId('edit-title').textContent = proxy ? '编辑代理' : '添加代理';
  byId('edit-error').textContent = '';
  byId('proxy-hint').textContent = proxy?.hasPassword
    ? '留空保留密码。更换地址或账号时，请重填密码。清空用户名可移除认证。'
    : '无需认证时，用户名和密码均可留空。';
  dialog.showModal();
}

function render(data) {
  if (state && data.revision < state.revision) return;
  state = data;
  const { activeId, proxies, stats } = state;
  const active = proxies.find(p => p.id === activeId);
  byId('count').textContent = proxies.length;
  byId('empty').hidden = proxies.length > 0;
  byId('pause').hidden = !active;
  byId('state').classList.toggle('active', Boolean(active));
  byId('state').textContent = active ? '已启用' : proxies.length ? '已暂停' : '待配置';
  byId('exit-name').textContent = active?.name || '未启用';
  byId('entry').textContent = stats.ingress;
  byId('peer').textContent = stats.last ? '最近来源 ' + stats.last.peer : '等待首个请求';
  byId('total').textContent = stats.total;
  byId('pending').textContent = stats.pending;
  byId('code').textContent = stats.last ? stats.last.code || '已中断' : '—';
  byId('last').textContent = stats.last
    ? new Date(stats.last.at).toLocaleString('zh-CN') + ' · ' + (stats.last.proxy || '未转发')
    : '服务启动后暂无请求';
  options.elements.timeout.value = state.timeoutMs / 1000;
  options.elements.maxBodyMB.value = state.maxBodyMB;
  const list = byId('list');
  list.replaceChildren();
  for (const proxy of proxies) {
    const row = byId('row').content.firstElementChild.cloneNode(true);
    const selected = activeId === proxy.id;
    row.querySelector('h3').textContent = proxy.name;
    row.querySelector('.badge').hidden = !selected;
    row.querySelector('[data-action=activate]').hidden = selected;
    const host = proxy.host.includes(':') ? '[' + proxy.host + ']' : proxy.host;
    row.querySelector('code').textContent = proxy.protocol.toUpperCase() + ' · ' + host + ':' + proxy.port;
    const result = row.querySelector('.result');
    const tested = tests.get(proxy.id);
    result.textContent = tested?.message || '';
    result.classList.toggle('error', Boolean(tested?.error));
    row.addEventListener('click', async event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const action = button.dataset.action;
      if (action === 'edit') return openEditor(proxy);
      if (action === 'delete' && !confirm('删除“' + proxy.name + '”？' + (selected ? '转发将暂停。' : ''))) return;
      button.disabled = true;
      try {
        if (action === 'probe') {
          result.classList.remove('error');
          result.textContent = '正在通过此代理连接 OpenAI…';
          const { latency } = await api('probe', { id: proxy.id });
          result.textContent = '上游可达 · ' + latency + ' ms · 未使用 API Key';
          tests.set(proxy.id, { message: result.textContent });
        } else {
          const updated = await api(action, { id: proxy.id });
          if (action === 'delete') tests.delete(proxy.id);
          render(updated);
          notice(action === 'delete' ? '代理已删除' : '已切换出口，新请求立即生效');
        }
      } catch (error) {
        if (action === 'probe') {
          result.textContent = error.message;
          result.classList.add('error');
          tests.set(proxy.id, { message: error.message, error: true });
        } else notice(error.message, true);
      } finally { button.disabled = false; }
    });
    list.append(row);
  }
}

async function load() {
  const data = await api('state');
  render(data);
  byId('signin').hidden = true;
  byId('console').hidden = false;
}
for (const tab of document.querySelectorAll('[data-page]')) tab.onclick = () => page(tab.dataset.page);
byId('reveal').onclick = () => showPassword(byId('pass').type === 'password');
bind('login', async el => {
  await api('login', Object.fromEntries(new FormData(el)));
  el.reset();
  page('proxies');
  await load();
}, 'login-error');
bind('logout', async () => { await api('logout', {}); signIn(); });
bind('add', () => openEditor());
bind('reload', async () => { await load(); notice('已刷新'); });
bind('pause', async () => {
  if (confirm('暂停转发后，新请求将收到 HTTP 503。确定暂停？')) {
    render(await api('activate', { id: null }));
    notice('已暂停转发');
  }
});
for (const id of ['cancel', 'close']) byId(id).onclick = () => dialog.close();
dialog.onclose = () => form.reset();
bind('edit', async el => {
  const proxy = Object.fromEntries(new FormData(el));
  proxy.id = editing?.id;
  proxy.port = Number(proxy.port);
  if (editing?.hasPassword && proxy.username && !proxy.password) delete proxy.password;
  const data = await api('proxy', { proxy });
  tests.delete(proxy.id);
  render(data);
  dialog.close();
  notice('代理已保存');
}, 'edit-error');
bind('options', async el => {
  const timeoutMs = Number(el.elements.timeout.value) * 1000;
  const maxBodyMB = Number(el.elements.maxBodyMB.value);
  render(await api('limits', { timeoutMs, maxBodyMB }));
  notice('设置已保存');
});
bind('change', async el => {
  const { current, next, repeat } = Object.fromEntries(new FormData(el));
  if (next !== repeat) throw new Error('两次输入的新密码不一致');
  await api('password', { current, next });
  signIn();
  notice('密码已修改，请重新登录');
});
load().catch(error => { if (byId('signin').hidden) signIn(error.message); });
