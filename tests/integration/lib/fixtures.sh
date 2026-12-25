#!/usr/bin/env bash
#
# Image fixtures for the macOS integration scenarios.

PROFILES=/System/Library/ColorSync/Profiles
P3_PROFILE="$PROFILES/Display P3.icc"
SRGB_PROFILE="$PROFILES/sRGB Profile.icc"

# solid_svg <path> <width> <height> <fill>
solid_svg() {
    cat > "$1" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="$2" height="$3">
  <rect width="$2" height="$3" fill="$4"/>
</svg>
SVG
}

# gray_alpha_png <path>
#
# A grayscale image with an alpha channel, which is two bands rather than
# four: half of it opaque gray, half of it clear. Rendering an SVG cannot
# produce one -- it always gives RGBA -- and two bands is the case where a
# color could be reduced to its first component, so the fixture has to be
# built by hand and checked for being what it claims.
gray_alpha_png() {
    local work
    work=$(dirname "$1")

    vips black "$work/ga-base.png" 400 200 --bands 1
    vips linear "$work/ga-base.png" "$work/ga-gray.png" 1 200 --uchar
    vips black "$work/ga-patch.png" 200 200 --bands 1
    vips linear "$work/ga-patch.png" "$work/ga-opaque.png" 1 255 --uchar
    vips insert "$work/ga-base.png" "$work/ga-opaque.png" "$work/ga-alpha.png" 0 0
    vips bandjoin "$work/ga-gray.png $work/ga-alpha.png" "$1"
    rm -f "$work"/ga-*.png
}

require_tools() {
    local tool
    for tool in osascript vips vipsheader pdfcpu pdfinfo pdfimages pdftoppm qpdf tiffcp exiftool; do
        if ! command -v "$tool" >/dev/null; then
            printf 'Required macOS test tool is missing: %s\n' "$tool" >&2
            return 1
        fi
    done
    test -f "$P3_PROFILE"
    test -f "$SRGB_PROFILE"
}

# create_fixtures <workdir>
create_fixtures() {
    local work=$1

    solid_svg "$work/page10.svg" 900 600 "#235789"
    solid_svg "$work/page2.svg" 900 600 "#df2935"
    solid_svg "$work/tiny.svg" 64 64 "#3080c0"
    solid_svg "$work/red.svg" 400 400 "#E01010"

    cat > "$work/alpha.svg" <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" width="600" height="900">
  <rect width="600" height="900" fill="none"/>
  <circle cx="300" cy="450" r="180" fill="#f1d302" fill-opacity="0.55"/>
</svg>
SVG

    vips copy "$work/page10.svg" "$work/page 10 'quoted'.jpg[Q=90,keep=none]"
    vips copy "$work/page2.svg" "$work/page 2.png"
    vips copy "$work/alpha.svg" "$work/alpha image.png"
    vips copy "$work/tiny.svg" "$work/tiny.png"
    vips copy "$work/red.svg" "$work/red-srgb.png"

    # A HEIC, which is what an iPhone photo actually is, and a genuine
    # two-page TIFF, which must be refused rather than silently truncated.
    vips copy "$work/page2.svg" "$work/from iphone.heic"
    vips copy "$work/page2.svg" "$work/page-one.tif"
    vips copy "$work/page10.svg" "$work/page-two.tif"
    tiffcp "$work/page-one.tif" "$work/page-two.tif" "$work/two page scan.tif"

    # A wide-gamut source: pure sRGB red re-encoded into Display P3 and tagged.
    # This is what a modern macOS screenshot looks like. A pipeline that
    # ignores the embedded profile renders it noticeably desaturated.
    vips icc_transform "$work/red-srgb.png" "$work/wide gamut.png" \
        "$P3_PROFILE" --input-profile "$SRGB_PROFILE"
}

# write_config <path> <page> <orientation> <mode> <background> <timestamp>
write_config() {
    cat > "$1" <<JSON
{
  "paperSize": "$2",
  "orientation": "$3",
  "resolutionLimit": 72,
  "quality": 90,
  "mode": "$4",
  "background": "$5",
  "timestamp": "$6"
}
JSON
}

# create_selection_fixtures <workdir>
#
# What the selection suite selects from: a folder with a subfolder, a folder
# nobody can open, a hidden photograph, a file that is not an image, a package
# that is a folder to the shell, and two more names for one file -- a hard
# link with an extension this action does not take, and a symbolic link.
create_selection_fixtures() {
    local work=$1
    local image

    solid_svg "$work/blue.svg" 64 64 "#3080c0"
    mkdir -p "$work/album/sub" "$work/album/locked" "$work/Photos.app" \
        "$work/case" "$work/names"

    for image in album/a.png album/sub/b.png album/locked/c.png \
        album/.hidden.png Photos.app/x.png case/A.png names/image.png \
        names/extra.png; do
        vips copy "$work/blue.svg" "$work/$image"
    done

    echo "not an image" > "$work/album/notes.txt"
    ln "$work/names/image.png" "$work/names/image.backup"
    ln -s "$work/names/extra.png" "$work/names/alias.png"
}

# ultra_hdr_jpeg <path>: scRGB input is required by uhdrsave.
ultra_hdr_jpeg() {
    local work
    work=$(mktemp -d)
    vips black "$work/base.v" 64 48 --bands 3
    vips linear "$work/base.v" "$work/sdr.v" 1 '200 80 40' --uchar
    vips black "$work/patch.v" 24 16 --bands 3
    vips linear "$work/patch.v" "$work/corner.v" 1 '40 160 80' --uchar
    vips insert "$work/sdr.v" "$work/corner.v" "$work/asymmetric.v" 0 0
    vips colourspace "$work/asymmetric.v" "$work/hdr.v" scrgb
    vips uhdrsave "$work/hdr.v" "$1"
    rm -rf "$work"
    test "$(vipsheader -f vips-loader "$1")" = uhdrload
}

# Corrupt the entropy scan while preserving the JPEG header and EOI marker.
corrupt_jpeg_entropy() {
    node - "$1" "$2" <<'JS'
const fs = require('node:fs');
const source = fs.readFileSync(process.argv[2]);
const marker = source.indexOf(Buffer.from([0xff, 0xda]));
const end = source.lastIndexOf(Buffer.from([0xff, 0xd9]));
if (marker < 0 || end < 0) throw Error('generated JPEG has no scan or EOI');
const start = marker + 2 + source.readUInt16BE(marker + 2);
if (end - start < 10) throw Error('generated JPEG scan is too short');
const cut = start + Math.floor((end - start) / 2);
fs.writeFileSync(process.argv[3], Buffer.concat([source.subarray(0, cut), source.subarray(end)]));
JS
}

# Convert using a synthetic machine request with automatic placement.
beside_conversion() {
    local artifact=$1 settings=$2
    shift 2
    node "$ROOT/tests/integration/lib/beside-request.cjs" "$settings" "$@" |
        node "$artifact" machine convert --request -
}
