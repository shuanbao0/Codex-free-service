import { isIPv6 } from 'node:net';
import { ProxyAgent, fetch } from 'undici';
import { InputError } from './settings.mjs';

function dispatcher(proxy, tls) {
  const host = isIPv6(proxy.host) ? '[' + proxy.host + ']' : proxy.host;
  const uri = new URL(proxy.protocol + '://' + host + ':' + proxy.port);
  uri.username = encodeURIComponent(proxy.username);
  uri.password = encodeURIComponent(proxy.password);
  return new ProxyAgent({
    uri: uri.href, connectTimeout: 10000, allowH2: false,
    headersTimeout: 0, bodyTimeout: 0, requestTls: tls, proxyTls: proxy.protocol === 'https' ? tls : undefined,
  });
}

// Bind the agent only at dispatch time so an in-flight stream can drain after a switch.
export function createTransport(tls) {
  let current, agent;
  return {
    send(proxy, url, init) {
      if (!proxy || url.origin !== 'https://api.openai.com') throw new Error('Missing proxy or invalid upstream');
      if (current !== proxy) {
        const next = dispatcher(proxy, tls);
        agent?.close().catch(() => {});
        current = proxy;
        agent = next;
      }
      return fetch(url, { ...init, dispatcher: agent, redirect: 'manual' });
    },
    close() { return agent?.destroy(); },
  };
}

export async function probe(proxy, tls) {
  if (!proxy) throw new InputError('请先保存代理');
  const start = Date.now();
  let agent;
  try {
    agent = dispatcher(proxy, tls);
    const response = await fetch('https://api.openai.com/v1/models', {
      signal: AbortSignal.timeout(12000), dispatcher: agent, redirect: 'manual',
    });
    await response.body?.cancel();
    // A keyless request should reach the endpoint's authentication check.
    if (response.status !== 401 && !response.ok) throw new InputError('上游返回 HTTP ' + response.status, 502);
    return { latency: Date.now() - start, status: response.status };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError('代理连接失败，请检查地址、凭据及网络', 502);
  } finally {
    await agent?.destroy();
  }
}
