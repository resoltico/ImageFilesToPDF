#!/usr/bin/env bash
#
# macOS integration gate.
#
# Runs the distributed Node CLI exactly as a caller would,
# then checks the produced PDFs with pdfcpu, qpdf and Poppler.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
SCRIPT="${IFTP_TEST_CLI:-$ROOT/dist/Image-Files-to-PDF.cjs}"
WORK=$(mktemp -d -t ImageFilesToPDF-integration)
WORK=$(cd "$WORK" && pwd -P)
trap 'rm -rf "$WORK"' EXIT

# shellcheck source=tests/integration/lib/assert.sh
source "$ROOT/tests/integration/lib/assert.sh"
# shellcheck source=tests/integration/lib/fixtures.sh
source "$ROOT/tests/integration/lib/fixtures.sh"

require_tools
create_fixtures "$WORK"

# A pre-schema configuration must block normal pdfcpu use, but never the action.
# Keep this isolated from the user's actual configuration.
export PDFCPU_CONFIG_ROOT="$WORK/config-root"
mkdir -p "$PDFCPU_CONFIG_ROOT/pdfcpu"
printf 'validationMode: relaxed\n' >"$WORK/config-before.yml"
cp "$WORK/config-before.yml" "$PDFCPU_CONFIG_ROOT/pdfcpu/config.yml"
if pdfcpu validate --mode=strict "$WORK/absent.pdf" >"$WORK/config.err" 2>&1; then
    fail "the incompatible configuration negative control unexpectedly passed"
fi
grep -q "configuration reset required" "$WORK/config.err" ||
    fail "configuration schema check not reached: $(cat "$WORK/config.err")"

# run_headless <config> <image>...
run_headless() {
    beside_conversion "$SCRIPT" "$1" "${@:2}" >/dev/null
}

# ---------------------------------------------------------------------------
# Combined PDF, A4 portrait, white background, natural page order
# ---------------------------------------------------------------------------

write_config "$WORK/combined.json" A4 Portrait "combined" "#FFFFFF" 20260904_010203
run_headless "$WORK/combined.json" \
    "$WORK/page 10 'quoted'.jpg" "$WORK/page 2.png"

# Reject a previously supported release even when it reports a normal version.
cat >"$WORK/pdfcpu-old" <<'SH'
#!/bin/sh
printf 'version: v0.16.3\n'
SH
chmod +x "$WORK/pdfcpu-old"
if IMAGE_FILES_TO_PDF_PDFCPU="$WORK/pdfcpu-old" \
    beside_conversion "$SCRIPT" "$WORK/combined.json" \
    "$WORK/page 2.png" >"$WORK/old.out" 2>"$WORK/old.err"; then
    fail "an unsupported pdfcpu release was accepted"
fi
grep -q "Version 0.16.4 or later is required" "$WORK/old.out" ||
    fail "the release refusal did not explain the requirement"
test ! -e "$WORK/Images 2026-09-04 at 01.02.03 2.pdf"

COMBINED="$WORK/Images 2026-09-04 at 01.02.03.pdf"
assert_valid_pdf "$COMBINED"
test "$(pdfinfo "$COMBINED" | awk '/^Pages:/ {print $2}')" = 2
assert_page_size "$COMBINED" "595.276 x 841.89 pts (A4)" "combined PDF is not exactly A4"

pdftoppm -f 1 -singlefile -r 10 -png "$COMBINED" "$WORK/first" >/dev/null 2>&1
assert_pixel "$WORK/first.png" 30 42 223 41 53 28 \
    "natural order (page 2 must precede page 10, so page one is red)"

# ---------------------------------------------------------------------------
# Separate PDFs, Letter landscape, alpha flattening. What color ends up on a
# page is background.sh; this is about the mode and the paper.
# ---------------------------------------------------------------------------

write_config "$WORK/separate.json" Letter Landscape "separate" "c7dae8" 20260904_020304
run_headless "$WORK/separate.json" "$WORK/alpha image.png"

SEPARATE="$WORK/alpha image.pdf"
assert_valid_pdf "$SEPARATE"
assert_page_size "$SEPARATE" "792 x 612 pts" "separate PDF is not Letter landscape"

pdftoppm -f 1 -singlefile -r 10 -png "$SEPARATE" "$WORK/custom" >/dev/null 2>&1
assert_pixel "$WORK/custom.png" 0 0 199 218 232 6 \
    "a typed page background, with alpha flattening"

# No-clobber: a second run must not overwrite the first.
run_headless "$WORK/separate.json" "$WORK/alpha image.png"
test -s "$WORK/alpha image 2.pdf"

# ---------------------------------------------------------------------------
# Color management: a Display P3 source must be ICC-converted, not passed
# through. The source encodes sRGB #E01010 (224,16,16); ignoring the profile
# renders it around (206,48,36), so green and blue are the discriminators.
# ---------------------------------------------------------------------------

write_config "$WORK/color.json" A4 Portrait "combined" "#FFFFFF" 20260904_030405
run_headless "$WORK/color.json" "$WORK/wide gamut.png"

COLOR="$WORK/wide gamut.pdf"
test -s "$COLOR"
pdftoppm -f 1 -singlefile -r 72 -png "$COLOR" "$WORK/color" >/dev/null 2>&1
assert_pixel "$WORK/color.png" 297 421 224 16 16 18 \
    "Display P3 source must be ICC-converted, not passed through"

# ---------------------------------------------------------------------------
# A small square reaches both side edges and keeps its original pixel count.
# ---------------------------------------------------------------------------

write_config "$WORK/tiny.json" A4 Portrait "combined" "#FFFFFF" 20260904_040506
run_headless "$WORK/tiny.json" "$WORK/tiny.png"

TINY="$WORK/tiny.pdf"
test -s "$TINY"
pdftoppm -f 1 -singlefile -r 72 -png "$TINY" "$WORK/tiny-page" >/dev/null 2>&1
assert_pixel "$WORK/tiny-page.png" 0 421 48 128 192 10 \
    "a small square reaches the page edge"
assert_pixel "$WORK/tiny-page.png" 298 100 255 255 255 10 \
    "the page keeps the top gap required by the square aspect ratio"
pdfimages -png "$TINY" "$WORK/tiny-embedded"
test "$(vipsheader -f width "$WORK/tiny-embedded-000.png")" = 64
test "$(vipsheader -f height "$WORK/tiny-embedded-000.png")" = 64

# ---------------------------------------------------------------------------
# Accept iPhone HEIC; refuse multi-page TIFF instead of losing pages.
# ---------------------------------------------------------------------------

write_config "$WORK/heic.json" A4 Portrait "combined" "#FFFFFF" 20260904_070809
run_headless "$WORK/heic.json" "$WORK/from iphone.heic"
assert_valid_pdf "$WORK/from iphone.pdf"

if beside_conversion "$SCRIPT" "$WORK/heic.json" \
    "$WORK/two page scan.tif" >"$WORK/multipage.receipt" 2>"$WORK/multipage.err"
then
    fail "a two-page TIFF was accepted; page two would have been lost silently"
fi
grep -q "contains 2 images" "$WORK/multipage.receipt" ||
    fail "the refusal did not say how many images: $(cat "$WORK/multipage.receipt")"
node - "$WORK/multipage.receipt" <<'NODE'
const assert = require("node:assert/strict");
const fs = require("node:fs");
const receipt = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
assert.deepEqual(receipt.documents, []);
assert.equal(receipt.rejected[0].code, "multiple-images");
NODE

# ---------------------------------------------------------------------------
# Single-image naming in combined mode
# ---------------------------------------------------------------------------

write_config "$WORK/plain.json" A4 Portrait "combined" "#FFFFFF" 20260904_050607
beside_conversion "$SCRIPT" "$WORK/plain.json" "$WORK/page 2.png" >/dev/null
test -s "$WORK/page 2.pdf"

# The source images must be untouched.
test "$(vipsheader -f width "$WORK/tiny.png")" = 64
test "$(vipsheader -f width "$WORK/page 2.png")" = 900

cmp "$WORK/config-before.yml" "$PDFCPU_CONFIG_ROOT/pdfcpu/config.yml"
printf 'Node image/PDF integration passed\n'
