#!/usr/bin/env bash
# Run only on a clean, disposable GitHub runner. Never touch a user's deployment.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && ! -e data && ! -e .env ]]
test "$(docker compose config --services)" = codex-free-service
image=$(docker compose config --images)
trap 'docker compose down' EXIT

docker compose up -d --no-build --pull never --wait --wait-timeout 90
docker compose ps
id=$(docker compose ps -q codex-free-service)
test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}}:{{.Source}}{{end}}{{end}}' "$id")" = "bind:$PWD/data"
sudo test -s data/settings.json
sudo test -s data/admin-password
test "$(sudo stat -c %u data/settings.json)" != 0
sudo sha256sum data/settings.json data/admin-password > "$RUNNER_TEMP/relay-settings.sha256"
curl -fsS http://127.0.0.1:8787/ | grep -q 'Codex Relay'
curl -fsS http://127.0.0.1:8788/health | grep -q '"configured":false'

# A disposable client stands in for Sub2API on the shared network.
docker run --rm --pull never --network codex-entry --user node -i "$image" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const base = 'http://codex-free-service:8080/v1';
assert.equal((await fetch(base + '/models')).status, 401);
const response = await fetch(base + '/responses', {
  method: 'POST',
  headers: { authorization: 'Bearer smoke-test', 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'test', input: 'hi', stream: true }),
  signal: AbortSignal.timeout(10000),
});
assert.equal(response.status, 503);
assert.equal((await response.json()).error.message, 'No active outbound proxy');
console.log('Direct Base URL reached the relay. No active proxy, no upstream request.');
JS

docker compose up -d --force-recreate --no-build --pull never --wait --wait-timeout 90
sudo sha256sum -c "$RUNNER_TEMP/relay-settings.sha256"
