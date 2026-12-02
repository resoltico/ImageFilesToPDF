#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
owned=$(mktemp -d -t ImageFilesToPDF-suite)
passed=0
cleanup() {
    if [ "$passed" = 1 ]; then rm -rf "$owned"; else printf 'Native suite evidence: %s\n' "$owned" >&2; fi
}
trap cleanup EXIT
NODE=$(node -p process.execPath)
# Keep the selected npm on PATH while pinning Node even after a fixture changes cwd.
mkdir "$owned/bin"
ln -s "$NODE" "$owned/bin/node"
export PATH="$owned/bin:$PATH"
original_home="$HOME"
export HOME="$owned"
mkdir "$HOME/Downloads"
for suite in macos background selection publication volumes cards damaged form cli hdr naming; do
    if [ "$suite" = form ]; then
        HOME="$original_home" bash "$ROOT/tests/integration/$suite.sh"
    else
        bash "$ROOT/tests/integration/$suite.sh"
    fi
done
node "$ROOT/tests/integration/finder-engine.cjs"
node "$ROOT/tests/integration/finder-pipe.cjs"
node "$ROOT/tests/integration/native-cli.cjs"
node "$ROOT/tests/integration/redesign.cjs"
python3 "$ROOT/tests/integration/posix-process.py"
node --test "$ROOT/tests/native/**/*.test.cjs"
# A coverage run puts the source in the artifact's place; the npm route installs
# the packed artifact, so it runs only when the artifact is the real one.
if [ -z "${NODE_V8_COVERAGE:-}" ]; then
    mkdir "$owned/npm"
    node "$ROOT/tests/integration/npm-route.cjs" "$(node "$ROOT/tools/npm-package.mjs" "$owned/npm")"
fi
passed=1
