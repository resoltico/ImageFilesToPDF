#!/usr/bin/env bash
set -euo pipefail
if [ "$#" -ne 0 ] && { [ "$#" -ne 1 ] || [ "$1" != "--source-coverage" ]; }; then
    printf 'Usage: macos-suite.sh [--source-coverage]\n' >&2
    exit 1
fi
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export IFTP_TEST_CLI="${IFTP_TEST_CLI:-$ROOT/dist/Image-Files-to-PDF.cjs}"
export IFTP_TEST_FINDER="${IFTP_TEST_FINDER:-$ROOT/dist/Image-Files-to-PDF.jxa}"
owned=$(mktemp -d -t ImageFilesToPDF-suite)
owned=$(cd "$owned" && pwd -P)
mode=artifact
if [ "$#" -ne 0 ]; then mode=source-coverage; fi
summary=${GITHUB_STEP_SUMMARY:-}
active_suite=
suite_started=0

append_summary() {
    if [ -n "$summary" ] && ! printf '%s\n' "$1" >> "$summary"; then
        printf 'Could not write the macOS suite summary; timings are in the log.\n' >&2
        summary=
    fi
}

finish_suite() {
    local status=$1 outcome=passed elapsed=$((SECONDS - suite_started))
    if [ "$status" -ne 0 ]; then outcome="failed (exit $status)"; fi
    printf 'macOS %s: %s — %s, %s s\n' "$mode" "$active_suite" "$outcome" "$elapsed" >&2
    append_summary "- $active_suite — $outcome, $elapsed s"
    active_suite=
}

run_suite() {
    active_suite=$1
    shift
    suite_started=$SECONDS
    printf 'macOS %s: %s started\n' "$mode" "$active_suite" >&2
    "$@"
    finish_suite 0
}

cleanup() {
    local status=$?
    if [ "$status" -eq 0 ]; then
        rm -rf "$owned"
    else
        # Leave the command under errexit and report its original status here.
        if [ -n "$active_suite" ]; then finish_suite "$status"; fi
        printf 'Native suite evidence: %s\n' "$owned" >&2
    fi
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
append_summary "### macOS native suites ($mode)"
append_summary ""
for suite in macos background selection publication volumes cards damaged form cli hdr naming; do
    if [ "$suite" = form ]; then
        if [ "$mode" = artifact ]; then
            HOME="$original_home" run_suite "$suite" bash "$ROOT/tests/integration/$suite.sh"
        fi
    else
        run_suite "$suite" bash "$ROOT/tests/integration/$suite.sh"
    fi
done
run_suite staging-recovery python3 "$ROOT/tests/integration/staging-recovery.py"
if [ "$mode" = artifact ]; then
    run_suite finder-launch node "$ROOT/tests/integration/finder-launch.cjs"
    run_suite finder-engine node "$ROOT/tests/integration/finder-engine.cjs"
    run_suite finder-pipe node "$ROOT/tests/integration/finder-pipe.cjs"
else
    run_suite finder-pipe node "$ROOT/tests/integration/finder-pipe.cjs" --source-pairing-only
fi
run_suite native-cli node "$ROOT/tests/integration/native-cli.cjs" --case-set full
run_suite redesign node "$ROOT/tests/integration/redesign.cjs"
run_suite foundations node --test --test-reporter=spec "$ROOT/tests/integration/foundations.cjs"
run_suite posix-process python3 "$ROOT/tests/integration/posix-process.py"
run_suite native-adapters node --test --test-reporter=spec "$ROOT/tests/native/**/*.test.cjs"
# Source coverage runs the native suites, while the npm route installs a tarball.
verify_npm_route() {
    local tarball=${IFTP_TEST_TARBALL:-}
    if [ -z "$tarball" ]; then
        mkdir "$owned/npm"
        tarball=$(node "$ROOT/tools/npm-package.mjs" "$owned/npm")
    fi
    node "$ROOT/tests/integration/npm-route.cjs" "$tarball"
}
if [ "$mode" = artifact ]; then
    run_suite npm-route verify_npm_route
fi
