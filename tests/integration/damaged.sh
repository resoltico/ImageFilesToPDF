#!/usr/bin/env bash
#
# A damaged source must be refused rather than half-converted.
#
# libvips is permissive by default: a JPEG cut off inside its image data is
# salvaged into a partial picture, vips exits zero, and every check after it
# passes -- the file exists, the page is written, the PDF validates strictly.
# Half a photograph was published as a finished conversion, and nothing in the
# unit suite can see it because none of it reaches vips.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
SCRIPT="${IFTP_TEST_CLI:-$ROOT/dist/Image-Files-to-PDF.cjs}"
WORK=$(mktemp -d -t ImageFilesToPDF-damaged)
WORK=$(cd "$WORK" && pwd -P)
trap 'rm -rf "$WORK"' EXIT

# shellcheck source=tests/integration/lib/assert.sh
source "$ROOT/tests/integration/lib/assert.sh"
# shellcheck source=tests/integration/lib/fixtures.sh
source "$ROOT/tests/integration/lib/fixtures.sh"

require_tools

# run_headless <config> <image>...
#
# Returns the exit status rather than failing the script: a refusal is the
# expected outcome here, so the status is the assertion.
run_headless() {
    beside_conversion "$SCRIPT" "$1" "${@:2}" >"$WORK/receipt" 2>"$WORK/stderr"
}

# truncate_file <source> <destination> <percent>
truncate_file() {
    local bytes
    bytes=$(stat -f%z "$1")
    dd if="$1" of="$2" bs=1 count=$((bytes * $3 / 100)) 2>/dev/null
}

# The same inputs run through the cross-platform CLI suite.
mkdir "$WORK/header-damage"
node "$ROOT/tests/integration/lib/damaged-samples.cjs" "$WORK/header-damage"
write_config "$WORK/header-config.json" A4 Portrait combined "#FFFFFF" 20261029_012345
status=0
run_headless "$WORK/header-config.json" "$WORK/header-damage/"* || status=$?
test "$status" = 1
node - "$ROOT" "$WORK/receipt" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const [root, receipt] = process.argv.slice(2);
const { parseReceipt } = require(root + "/tests/integration/lib/receipt.cjs");
const result = parseReceipt(fs.readFileSync(receipt, "utf8"));
assert.deepEqual(result.documents, []);
assert.deepEqual(Object.fromEntries(result.rejected.map(({ name, code }) => [name, code])), {
    "cut.jpg": "damaged", "cut.png": "damaged", "cut.tif": "damaged",
    "cut.webp": "damaged", "text.png": "unsupported-content"
});
NODE

solid_svg "$WORK/photo.svg" 900 600 "#235789"
vips copy "$WORK/photo.svg" "$WORK/whole.jpg[Q=90,keep=none]"
truncate_file "$WORK/whole.jpg" "$WORK/cut.jpg" 55

# A truncated JPEG must still look like a JPEG to everything that only reads
# the header, or this proves nothing about the decoding policy.
test "$(vipsheader -f width "$WORK/cut.jpg")" = 900

# This corruption produces only a libjpeg warning at the old threshold. Keep
# that negative control so the case cannot silently regress to a hard error.
corrupt_jpeg_entropy "$WORK/whole.jpg" "$WORK/entropy.jpg"
test "$(vipsheader -f width "$WORK/entropy.jpg")" = 900
vips avg "$WORK/entropy.jpg[fail-on=error]" >"$WORK/old-threshold" 2>&1
if vips avg "$WORK/entropy.jpg[fail-on=warning]" >"$WORK/warning-threshold" 2>&1; then
    fail "the generated entropy corruption did not trigger the warning threshold"
fi

# At 300 ppi this JPEG is eligible for pass-through; 72 ppi requires a resize.
for resolution in 300 72; do
    config="$WORK/entropy-$resolution.json"
    write_config "$config" A4 Portrait separate "#FFFFFF" 20260912_030303
    node - "$config" "$resolution" <<'JS'
const fs = require('node:fs');
const path = process.argv[2];
const settings = JSON.parse(fs.readFileSync(path, 'utf8'));
settings.resolutionLimit = Number(process.argv[3]);
fs.writeFileSync(path, JSON.stringify(settings));
JS
    if run_headless "$config" "$WORK/entropy.jpg"; then
        fail "entropy corruption was accepted at $resolution ppi"
    fi
    node - "$WORK/receipt" "$WORK/entropy.jpg" "$resolution" <<'JS'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const receipt = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const failed = receipt.documents.find((document) => document.sources.includes(process.argv[3]));
assert.equal(failed?.state, 'failed');
assert.equal(failed.issues[0].code, 'damaged');
assert.equal(failed.issues[0].stage, 'preparation');
const operation = process.argv[4] === '300' ? "'avg'" : "'thumbnail'";
assert.ok(JSON.parse(failed.issues[0].diagnostic.command).includes(operation.replace(/'/gu, "")));
JS
    test ! -e "$WORK/entropy.pdf" || fail "a damaged entropy scan was published"
done

# ---------------------------------------------------------------------------
# Combined: one damaged image fails the run, and no PDF is published
# ---------------------------------------------------------------------------

write_config "$WORK/combined.json" A4 Portrait "combined" "#FFFFFF" 20260912_010101
if run_headless "$WORK/combined.json" "$WORK/whole.jpg" "$WORK/entropy.jpg"; then
    fail "a combined run published a PDF from an image with damaged pixels"
fi

test ! -e "$WORK/Images 2026-09-12 at 01.01.01.pdf" ||
    fail "a PDF was published from a run that failed"

grep -q "image is damaged" "$WORK/receipt" ||
    fail "the failure does not say what was wrong with the file"
node - "$WORK/receipt" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const issue = result.documents[0]?.issues[0];
assert.equal(issue?.stage, "preparation", JSON.stringify(result));
assert.ok(issue.diagnostic.command, "Retain the command that refused damaged pixels.");
NODE

# ---------------------------------------------------------------------------
# Separate: the damaged image is reported, and its valid sibling still converts
# ---------------------------------------------------------------------------

write_config "$WORK/separate.json" A4 Portrait "separate" "#FFFFFF" 20260912_020202
if run_headless "$WORK/separate.json" "$WORK/whole.jpg" "$WORK/cut.jpg"; then
    fail "a run that could not convert everything reported success"
fi

assert_valid_pdf "$WORK/whole.pdf"
test ! -e "$WORK/cut.pdf" ||
    fail "a PDF was published for the truncated image"

node - "$WORK/receipt" "$WORK/cut.jpg" <<'NODE'
const fs = require("node:fs");
const receipt = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const refused = receipt.rejected.find((entry) => entry.path === process.argv[3]);
if (!refused || refused.stage !== "inspection" || refused.code !== "damaged") {
    throw new Error("the receipt does not map the damaged source to its failure");
}
NODE

# The name belongs to the record, not to the message as well.
if grep -q '"message":"cut.jpg:' "$WORK/receipt"; then
    fail "the failure names the file twice: $(cat "$WORK/receipt")"
fi

# ---------------------------------------------------------------------------
# A timestamp that is not one is refused before anything is converted
# ---------------------------------------------------------------------------

# In a folder of its own, so what is there afterwards is only what this run
# put there.
mkdir "$WORK/stamped"
cp "$WORK/whole.jpg" "$WORK/stamped/only.jpg"

write_config "$WORK/escaping.json" A4 Portrait "combined" "#FFFFFF" "../../elsewhere"
if run_headless "$WORK/escaping.json" "$WORK/stamped/only.jpg"; then
    fail "a timestamp that is a path was accepted"
fi

grep -q "YYYYMMDD_HHMMSS" "$WORK/receipt" ||
    fail "the refusal does not say what a timestamp must be"

unexpected_pdf=$(find "$WORK/stamped" -name '*.pdf' -print -quit)
if [[ -n "$unexpected_pdf" ]]; then
    fail "a run refused for its timestamp still produced a PDF"
fi

test ! -e "$WORK/elsewhere.pdf" || fail "a PDF escaped the output folder"

echo "macOS damaged-source integration passed"
