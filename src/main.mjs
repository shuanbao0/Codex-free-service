import { resolve } from 'node:path';
import { createAdmin } from './admin.mjs';
import { createRelay } from './server.mjs';
import { openSettings } from './settings.mjs';

const env = process.env;
const dir = resolve(env.DATA_DIR || '.data');
const settings = openSettings(dir, env.ADMIN_PASSWORD);
const stats = {};
const relay = createRelay(settings, stats, env.INGRESS_HOST || '127.0.0.1');
const admin = createAdmin(settings, stats, { secure: env.SECURE_COOKIE === 'true' });
const host = env.HOST || '127.0.0.1';
relay.listen(Number(env.PORT || 8080), host, () => console.log('Relay listening on', relay.address().port));
admin.listen(Number(env.ADMIN_PORT || 8787), host, () => console.log('Admin listening on', admin.address().port));
console.log('Configuration directory:', dir);
function shutdown() {
  admin.close();
  relay.close();
  setTimeout(() => process.exit(1), 30000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
