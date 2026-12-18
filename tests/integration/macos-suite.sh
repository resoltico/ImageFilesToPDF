#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export IFTP_TEST_CLI="${IFTP_TEST_CLI:-$ROOT/dist/Image-Files-to-PDF.cjs}"
export IFTP_TEST_FINDER="${IFTP_TEST_FINDER:-$ROOT/dist/Image-Files-to-PDF.jxa}"
owned=$(mktemp -d -t ImageFilesToPDF-suite)
owned=$(cd "$owned" && pwd -P)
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
python3 "$ROOT/tests/integration/staging-recovery.py"
node "$ROOT/tests/integration/finder-launch.cjs"
node "$ROOT/tests/integration/finder-engine.cjs"
node "$ROOT/tests/integration/finder-pipe.cjs"
node "$ROOT/tests/integration/native-cli.cjs" --case-set full
node "$ROOT/tests/integration/redesign.cjs"
node --test --test-reporter=spec "$ROOT/tests/integration/foundations.cjs"
python3 "$ROOT/tests/integration/posix-process.py"
node --test --test-reporter=spec "$ROOT/tests/native/**/*.test.cjs"
# Source coverage runs the native suites, while the npm route installs a tarball.
if [ -z "${NODE_V8_COVERAGE:-}" ]; then
    tarball=${IFTP_TEST_TARBALL:-}
    if [ -z "$tarball" ]; then
        mkdir "$owned/npm"
        tarball=$(node "$ROOT/tools/npm-package.mjs" "$owned/npm")
    fi
    node "$ROOT/tests/integration/npm-route.cjs" "$tarball"
fi
passed=1
