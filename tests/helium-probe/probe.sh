#!/bin/sh
# No --no-sandbox: never trade away browser isolation to make the probe pass.
set -eu
export HOME=/home/demo
printf 'Helium version: '
helium --version
printf 'NoNewPrivs: '
grep '^NoNewPrivs:' /proc/self/status
printf 'Launching a sandboxed local page under Render-like resource limits...\n'
start=$(date +%s)
set +e
timeout 120s helium --headless --disable-gpu --disable-dev-shm-usage \
    --user-data-dir=/tmp/helium-profile --dump-dom \
    'data:text/html,<title>helium-probe-ok</title>' > /tmp/helium-result 2>/tmp/helium-errors
status=$?
set -e
printf 'Exit code: %s; elapsed: %s seconds\n' "$status" "$(($(date +%s) - start))"
cat /tmp/helium-errors
if [ "$status" -ne 0 ]; then exit "$status"; fi
grep -q 'helium-probe-ok' /tmp/helium-result
printf 'Sandboxed Helium rendered the local page. This is not a real Render benchmark.\n'
