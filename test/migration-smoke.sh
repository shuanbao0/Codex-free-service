#!/usr/bin/env bash
# Verify the documented v0.1.1 volume export using a disposable legacy instance.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && ! -e data && ! -e .env ]]
old=shuanbaoai/codex-free-service@sha256:eb65d6ddc612f9092fbb03b3f960b9c80a409e09d54c2ad8b35d549f78385423
docker volume create legacy-settings
id=$(docker run -d --network none -v legacy-settings:/data "$old")
trap 'docker compose down; docker rm "$id"; docker volume rm legacy-settings' EXIT
for i in {1..30}; do
  if docker exec "$id" test -s /data/admin-password; then break; fi
  sleep 1
done
docker stop "$id"
mkdir -m 700 data
docker cp "$id:/data/." ./data/
sha256sum data/settings.json data/admin-password > "$RUNNER_TEMP/legacy.sha256"
docker compose up -d --no-build --pull never --wait --wait-timeout 90
sha256sum -c "$RUNNER_TEMP/legacy.sha256"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const base = 'http://127.0.0.1:8787/admin/';
const headers = { 'content-type': 'application/json', 'x-admin-request': '1' };
const password = readFileSync('data/admin-password', 'utf8').trim();
const login = await fetch(base + 'login', {
  method: 'POST', headers, body: JSON.stringify({ username: 'admin', password }),
});
assert.equal(login.status, 200);
headers.cookie = login.headers.get('set-cookie').split(';')[0];
const update = await fetch(base + 'limits', {
  method: 'POST', headers, body: JSON.stringify({ revision: 0, timeoutMs: 5000, maxBodyMB: 7 }),
});
assert.equal(update.status, 200);
assert.equal(JSON.parse(readFileSync('data/settings.json', 'utf8')).maxBodyMB, 7);
console.log('Legacy login and write access to the migrated bind directory verified.');
JS
