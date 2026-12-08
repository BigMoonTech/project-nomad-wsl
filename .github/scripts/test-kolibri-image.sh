#!/usr/bin/env bash
set -euo pipefail
image=${1:?Usage: test-kolibri-image.sh IMAGE}
name="nomad-kolibri-smoke-$(date +%s)-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# No host storage or Docker socket; the entire device lives in disposable RAM.
docker run -d --name "$name" --network none --memory=1g --cpus=2 \
  --tmpfs /kolibri:rw,size=512m -e KOLIBRI_ZIP_CONTENT_PORT=8311 "$image" >/dev/null
ready=false
for ((attempt=0; attempt<120; attempt++)); do
  if docker exec "$name" python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8080/", timeout=2)' >/dev/null 2>&1; then
    ready=true; break
  fi
  sleep 2
done
if [[ "$ready" != true ]]; then docker logs "$name"; exit 1; fi
docker exec -i "$name" python - <<'PY'
import gzip, json, pathlib, urllib.request, urllib.error, kolibri
p = pathlib.Path(kolibri.__file__).parent / 'plugins/learn'
name = 'kolibri.plugins.learn.app-0.19.5-nomad1.js'
stats = json.loads((p / 'build/kolibri.plugins.learn.app_stats.json').read_text())
assert name in stats['assets']
assert any(chunk['name'] == name for chunk in stats['chunks']['kolibri.plugins.learn.app'])
asset = p / 'static/kolibri.plugins.learn.app' / name
expected = asset.read_bytes()
assert expected == gzip.decompress(asset.with_name(name + '.gz').read_bytes())
assert b'name:"ContentUnavailablePage",mixins:[nH],components:' in expected
url = 'http://127.0.0.1:8080/static/kolibri.plugins.learn.app/' + name
for encoding in ['identity', 'gzip']:
    with urllib.request.urlopen(urllib.request.Request(url, headers={'Accept-Encoding': encoding}), timeout=10) as response:
        data = response.read()
        if response.headers.get('Content-Encoding') == 'gzip': data = gzip.decompress(data)
        assert data == expected, 'HTTP asset differs from patched bundle'
# The separate zip server should answer even when no channels are installed.
try:
    response = urllib.request.urlopen('http://127.0.0.1:8311/', timeout=10)
    assert response.status == 200
except urllib.error.HTTPError as error:
    assert error.code == 404, error
print('Kolibri web boot, patched asset (plain/gzip), and zip-content listener passed')
PY
