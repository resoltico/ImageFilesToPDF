#!/usr/bin/env bash
# Publication and exclusive names on real FAT32 and exFAT camera cards.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
WORK=$(mktemp -d -t ImageFilesToPDF-cards)
WORK=$(cd "$WORK" && pwd -P)
# A FAT label is eleven characters at most; a longer one is dropped and
# the volume mounts as NO NAME.
FAT_NAME=IMGPDFTEST
FAT_VOLUME="$WORK/mount-FAT32"
EXFAT_NAME=IMGPDFEXF
EXFAT_VOLUME="$WORK/mount-exFAT"

cleanup() {
    if [ -f "$WORK/$FAT_NAME.dmg" ]; then
        detach_test_volume "$FAT_VOLUME" "$WORK/$FAT_NAME.dmg" || return 1
    fi
    if [ -f "$WORK/$EXFAT_NAME.dmg" ]; then
        detach_test_volume "$EXFAT_VOLUME" "$WORK/$EXFAT_NAME.dmg" || return 1
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT
SCRIPT="${IFTP_TEST_CLI:-$ROOT/dist/Image-Files-to-PDF.cjs}"

# shellcheck source=tests/integration/lib/assert.sh
source "$ROOT/tests/integration/lib/assert.sh"
# shellcheck source=tests/integration/lib/fixtures.sh
source "$ROOT/tests/integration/lib/fixtures.sh"
# shellcheck source=tests/integration/lib/volume.sh
source "$ROOT/tests/integration/lib/volume.sh"

require_tools
solid_svg "$WORK/blue.svg" 64 64 "#3080c0"
vips copy "$WORK/blue.svg" "$WORK/photo.png"

run() {
    local stamp=$1 mode=$2
    shift 2
    write_config "$WORK/config.json" A4 Portrait "$mode" "#FFFFFF" "$stamp"
    RUN_STATUS=0
    beside_conversion "$SCRIPT" "$WORK/config.json" "$@" \
        >"$WORK/receipt.json" 2>"$WORK/error.txt" || RUN_STATUS=$?
}

# The place a publication makes for itself is hidden and named for the attempt
# that made it, so a folder still holding one afterwards means a publication
# that did not finish tidying up after itself.
assert_nothing_left_behind() {
    test -z "$(find "$1" -maxdepth 1 -name '.ImageFilesToPDF-*')" ||
        fail "a staging place was left in $1: $(ls -a "$1")"
}

assert_publication() {
    local format=$1 label=$2 volume=$3 source_before
    attach_test_volume "$format" "$label" "$volume" || fail "Could not attach the required $format volume"
    cp "$WORK/photo.png" "$volume/"
    source_before=$(shasum -a 256 < "$volume/photo.png")

    node "$SCRIPT" plan --beside-sources "$volume/photo.png" > "$WORK/plan.txt"
    grep -q 'the PDF can be seen while it is being written' "$WORK/plan.txt" ||
        fail "$format plan did not describe when the PDF may become visible"
    test ! -e "$volume/photo.pdf" || fail "$format plan created an output file"
    assert_nothing_left_behind "$volume"

    run 20260907_050505 combined "$volume/photo.png"
    test "$RUN_STATUS" = 0 || fail "$format combined publication failed: $(cat "$WORK/receipt.json" "$WORK/error.txt")"
    assert_valid_pdf "$volume/photo.pdf"
    assert_nothing_left_behind "$volume"

    printf 'existing combined document' > "$volume/PHOTO 2.PDF"
    run 20260907_060606 combined "$volume/photo.png"
    test "$RUN_STATUS" = 0 || fail "$format numbered combined publication failed"
    test "$(cat "$volume/PHOTO 2.PDF")" = "existing combined document" ||
        fail "$format replaced an occupied combined name"
    assert_valid_pdf "$volume/photo 3.pdf"

    printf 'existing separate document' > "$volume/PHOTO 4.PDF"
    run 20260907_060607 separate "$volume/photo.png"
    test "$RUN_STATUS" = 0 || fail "$format separate publication failed"
    test "$(cat "$volume/PHOTO 4.PDF")" = "existing separate document" ||
        fail "$format replaced an occupied separate name"
    assert_valid_pdf "$volume/photo 5.pdf"
    assert_nothing_left_behind "$volume"
    test "$source_before" = "$(shasum -a 256 < "$volume/photo.png")" || fail "$format source image changed"
    if [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 27 ]; then
        # The coverage collector reads the two suite summaries from stdout.
        IFTP_TEST_CLAIM_VOLUME="$volume" IFTP_TEST_CLI="$SCRIPT" node --test \
            --test-reporter=spec --test-reporter-destination=stderr "$ROOT/tests/native/cli/claim-settlement.test.cjs"
    fi
    detach_test_volume "$volume" "$WORK/$label.dmg"
}

assert_publication "MS-DOS FAT32" "$FAT_NAME" "$FAT_VOLUME"
assert_publication "ExFAT" "$EXFAT_NAME" "$EXFAT_VOLUME"
printf 'macOS camera card integration passed\n'
