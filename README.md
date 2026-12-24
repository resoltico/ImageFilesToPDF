# Image Files to PDF

A Finder Quick Action and command-line tool that turn images into PDFs, with
one image on each page. Combine a selection into one PDF or make one PDF per
image. Both interfaces center each image and scale it to fit the page within
the selected margins, without cropping or changing the originals.

[Releases](https://github.com/resoltico/ImageFilesToPDF/releases) · [Install the Finder Quick Action](#install-in-shortcuts) · [Install the command line](HEADLESS.md)

## Finder and CLI compared

| Capability | Finder Quick Action | Command line |
| --- | --- | --- |
| Platform | macOS with Shortcuts | macOS, Linux, and Windows |
| Input | Files and folders passed by Shortcuts, or the current Finder selection if none are passed | File and folder paths or local file URLs |
| Folder depth | Includes subfolders | Scans one level by default. Use `--recursive` to include subfolders. |
| Refused inputs | If usable images remain, review excluded items and choose whether to continue | Refusals prevent publication unless you allow partial conversion. Skips and duplicates are reported separately. |
| Page order | Natural order by full path | Natural order by full path, or given order for explicit files |
| Eligible JPEG metadata | **Strip image metadata** by default. Select **Keep when the original JPEG can be used** to retain it. | `strip` by default. Use `--image-metadata preserve` to retain it. |
| Destination | **Beside Sources**, or **Save to…** to pick a folder. For a combined PDF in a picked folder, enter a filename. | Explicit PDF filename for combined output, existing directory for separate PDFs, or automatic placement beside sources |
| Review and reporting | Shortcuts finishes when the conversion interface acknowledges startup. Preview, progress, and results appear in the Image Files to PDF windows. | Advisory `plan`, unattended `convert`, and versioned JSON for both operations |

Both use the same conversion engine. See [the CLI guide](HEADLESS.md) for
commands and machine results.

## Requirements

- Finder requires macOS 13.5 or later with Shortcuts. Finder and the CLI
  require Node.js 26.15.1 or later.
- For conversion, use libvips 8.19.0 or later with ICC color management
  (`vips` and `vipsheader`). ICC color management translates image colors
  to sRGB for the PDF.
- CLI planning needs Node.js, a working `vipsheader`, and a writable system
  temporary directory. Conversion also uses that directory.

HEIC, HEIF and AVIF require libvips built with libheif 1.23.2 or later and
the corresponding decoders. See [codec requirements](HEADLESS.md#codec-requirements).

The Finder floor comes from the [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.15.1/BUILDING.md#platform-list).
See the [verification scope](QA.md#scope-and-limits) for platform evidence.

## Installing the tools

### macOS

- **Homebrew** supports macOS 15 and later on Apple Silicon. In Terminal, run
  `brew install node vips`. Check the installed versions against the
  requirements above. [Homebrew macOS requirements](https://docs.brew.sh/Installation.html#macos-requirements)
- **MacPorts** offers `nodejs26` and `vips`. Check the port version
  and supported macOS versions for each tool before installing. Check
  `port info nodejs26` against the 26.15.1 minimum. Use the
  upstream distribution or build instructions below for any tool whose port
  cannot meet the requirements. [MacPorts Node.js](https://ports.macports.org/port/nodejs26/details/) · [MacPorts libvips](https://ports.macports.org/port/vips/)
- **Upstream** provides a [Node.js macOS installer](https://nodejs.org/en/blog/release/v26.15.1),
  and [libvips source and build instructions](https://www.libvips.org/install.html).
  Put the executables in a searched directory or select them with **Choose…**.

If Finder asks for a tool, select **Choose…** and pick the named program file
in its installation folder. Finder remembers the choice and checks it first
on each run. See [how Finder finds tools](#how-finder-finds-tools) for the
search order.

### Linux

For the CLI, install Node.js and libvips from distribution packages or
upstream releases that meet the requirements. Put their executable directories
on `PATH`. See [Linux CLI setup](HEADLESS.md#linux).

### Windows

For the CLI, use upstream installers and binary distributions or a package
manager of your choice. Put the executable directories on `PATH`.
See [Windows CLI setup](HEADLESS.md#windows).

## Install in Shortcuts

1. Install the [required tools for macOS](#macos). Download and
   [verify](#verify-a-download) `Image-Files-to-PDF.jxa` from the
   [latest release](https://github.com/resoltico/ImageFilesToPDF/releases/latest),
   or use `dist/Image-Files-to-PDF.jxa` from this checkout.
2. In Shortcuts, create a shortcut and enable **Use as Quick Action → Finder**
   in its details. Configure it to receive **Files** from Finder.
3. Add **Run JavaScript for Mac Automation** and replace its example code with
   the complete JXA file.
4. Name the shortcut **Image Files to PDF**.
5. If Finder omits it from Quick Actions, enable the shortcut under Finder
   extensions in System Settings. [Apple Shortcuts guide](https://support.apple.com/guide/shortcuts-mac/apd163eb9f95/mac)

When updating an existing Image Files to PDF shortcut, paste the complete
script and remove any trailing **Stop and output** action that uses the script
result. The script hands off to the conversion window, where the results
appear. The release includes [plain-text installation and removal instructions](INSTALL.txt).

## Use it

1. In Finder, select images or folders, Control-click the selection, and choose
   **Quick Actions → Image Files to PDF**. If the
   shortcut receives no files, it uses the current Finder selection. Shortcuts
   finishes when the conversion interface starts. Continue in the Image Files
   to PDF windows. Use the CLI in workflows that must wait for the output and
   consume the conversion result.
2. If some selected items cannot be included, a review lists each one with its
   reason and folder. Choose **Continue** or **Cancel**.
3. In the conversion form, choose the settings and open the **Destination** row.
   Choose **Beside Sources** for automatic placement or **Save to…** to pick
   an existing folder. When saving a combined PDF to a picked folder, enter
   the complete PDF filename in the form. A mode change clears an explicit
   destination.
4. Review the engine's proposed PDFs, page order, and metadata policy in the
   form. **Preview** checks the current draft. **Create** saves a draft the
   engine has previewed. Changing the draft switches the action back to
   **Preview**. Invalid fields are marked as you edit and disable **Preview**.
   The preview shows exact filenames, estimates for a selected directory,
   automatic names, and whether a target appears occupied. Correct any
   confirmed exact-name conflict before continuing. Saving notes are grouped
   by destination folder.
5. Progress shows how many images have been captured and checked, which image
   is being prepared, and whether the PDF is being written, validated or
   saved. **Stop** interrupts a running native command and keeps confirmed saves.
6. Completion pairs separate PDFs with their sources and counts hidden skips.
   The elapsed time excludes time spent choosing settings or reviewing the
   preview. When available, **Show in Finder** reveals saved or recovered PDFs.
   When diagnostics are available, **Details** opens them and **Back** returns
   to the summary.

Confirmed settings and chosen executable locations are remembered for the next
run in the preferences domain `com.resoltico.ImageFilesToPDF`, shared by every
installed copy of the action. If saved settings are unreadable or invalid, the
action offers **Use Defaults** or **Cancel**. The action remembers page
settings once the engine accepts them with **Create**. If the engine refuses
a setting, the action reopens the form with your choices and the reason.
Explicit destinations apply to one run. Reset page settings and chosen tools
with the following command.

```sh
defaults delete com.resoltico.ImageFilesToPDF
```

### How Finder finds tools

Finder checks remembered tool locations first. Automatic discovery reads
absolute directories from `/etc/paths`, then the files in `/etc/paths.d` in
name order, comparing numeric prefixes numerically when both names have one.
It appends `/opt/homebrew/bin`, `/usr/local/bin` and `/opt/local/bin`. It uses
the first occurrence of each directory and ignores empty and relative entries.

## Settings

Choose one combined PDF or one PDF per image when saving beside sources.
An explicit file creates a combined PDF, and an explicit folder creates separate PDFs.

| Field | Setting | Values | Default |
| --- | --- | --- | --- |
| `imageMetadata` | Image metadata | **Keep when the original JPEG can be used** (`preserve`) or **Strip image metadata** (`strip`) | `strip` |
| `paperSize` | Paper size | `A3`, `A4`, `A5`, US `Letter`, US `Legal`, or `Custom` | `A4` |
| `orientation` | Orientation | `Portrait`, `Landscape`, or `Auto` (each upright image, portrait for squares) | `Portrait` |
| `marginPercent` | Minimum margin | **0% (None)** (`"0"`) or **5%** (`"5"`) | `"0"` |
| `resolutionLimit` | Maximum resolution | 72–1017 ppi | 300 |
| `quality` | JPEG quality | 1–100; used only when an image is re-encoded as JPEG | 82 |
| `background` | Page background | `#RRGGBB`; presets White, Black, Purple `#8E79E0`, Dark blue `#204486` | `#FFFFFF` |
| `fitMode` | Image placement | Fit, Fit without enlargement, Actual size, or Fill crop | Fit with enlargement |
| `customWidthMicrometres` | Custom paper width | 25–1000 mm in Finder, only for Custom | — |
| `customHeightMicrometres` | Custom paper height | 25–1000 mm in Finder, only for Custom | — |
| `physicalPpi` | Actual size density | 72–1017 ppi, required for Actual size | — |

Each image is centered and scaled to the largest size that fits inside the
page’s margins without cropping or changing its aspect ratio. The minimum
margin is measured against the shorter side of the page and applied equally
to all four edges. Image proportions can leave extra space. Maximum resolution
caps the embedded pixel density. Small images can occupy a larger area on the page
with their original pixel count. The page background fills any space around
the image and shows through transparent pixels. A typed background color may
use either case and an optional `#`. Fit without enlargement uses at most one
point per source sample. Actual size uses the specified physical density and
refuses images that do not fit. Fill crop crops from the center before
encoding. Sampling is capped at 100 megapixels per page.

## Images and PDFs

Supported formats are JPEG, PNG, HEIC/HEIF, TIFF, WebP and AVIF. Selection
requires a supported filename extension and one decodable still image. JPEG includes
`.jpg`, `.jpeg`, `.jfif` and `.jpe`. HEIC/HEIF includes `.heic`, `.heif` and `.hif`. The
content need not match the extension, so a PNG named `photo.jpg` is accepted as
PNG. The engine checks the raster signature and applicable structure before
passing a source to libvips. HEIF files that mix ordinary image metadata and
a mini box are refused during review. JPEG admission requires an 8-bit Huffman
baseline, extended sequential or progressive frame. JPEGs using arithmetic
coding, 12-bit samples or lossless JPEG coding are refused during review.
It refuses documents, vectors, camera RAW, empty files, damaged images and
animated containers, including one-frame animations. Decoder warnings that
libvips reports count as damage. JPEG data after the primary end-of-image marker
is ignored unless it belongs to a verified MPF index. HDR JPEGs are converted
to standard range without their gain maps. Full-range HDR PNGs with supported
PQ or HLG color signals are converted to standard-range sRGB at their sample
depth. The conversion clips colors and highlights outside the sRGB range.
Supported SDR PNG `cICP` signals also take precedence over embedded ICC
profiles. These paths require a libvips build that reads PNG `cICP` metadata.
Re-export unsupported PNG color encodings as sRGB PNG.

PDF backgrounds and qualified sRGB raster paths carry an embedded sRGB
profile. Qualified sRGB grayscale PNGs use a one-channel profile; other gray,
byte-preserved JPEGs and rasters with unknown encoding use device color spaces.
HEIF and AVIF use the native decoder's interpretation where color is unresolved.
The engine refuses identified HDR and unresolved conflicting primary color
properties. It does not assign an sRGB profile to these outputs. The PDF has no OutputIntent.

Finder searches selected folders recursively. The search skips dot-hidden and
macOS-hidden entries, packages, links and regular files with unsupported
names. It reports visible pipes, sockets, devices and entries it cannot
examine. A hidden image or folder selected directly is assessed. A selected
link or package is refused. Ancestor links are resolved once and reports use
the resolved path. Overlapping selections, case aliases and hard links are
deduplicated by identity before content inspection. Preview and completion
report duplicates and skips. Finder orders pages naturally by full path, so
`2` comes before `10`.

With **Beside Sources**, images found in a selected folder produce PDFs in
that folder. PDFs for images selected directly go beside their sources. If
selected folders overlap, the outermost selected folder whose scan finds the
image determines the destination. A combined PDF uses the first image's
destination. A single image uses its own name, as in `photo.pdf`. A combined
PDF with two or more images uses `Images YYYY-MM-DD at HH.MM.SS.pdf` in local
time. Separate PDFs take their images' names.

Automatic placement and separate outputs in a selected folder use numbered
names on collision, as in `photo 2.pdf`. Generated names replace characters
that Windows and card filesystems forbid. Long stems are shortened at
grapheme boundaries to leave room for numbering. An explicit PDF file keeps
its exact basename. Saved and recovered PDFs on POSIX use the process's file
creation mask. See [Names and saving](HEADLESS.md#names-and-saving).

A standard-range RGB JPEG without an embedded color profile, upright, and no
larger than the maximum resolution allows is embedded unchanged with
`preserve`. With `strip`, those JPEGs are re-encoded at the selected quality.
Normalization rotates images upright, converts supported profiles to sRGB,
flattens transparency onto the page background, and downsamples as needed.
Untagged grayscale stays grayscale. PNG and TIFF are stored losslessly at
their normalized 8- or 16-bit depth. JPEG, HEIC/HEIF, WebP and AVIF are
re-encoded as JPEG at the chosen quality. Transparent grayscale PNG and TIFF
keep their sample depth and grayscale on white or another neutral gray.
PDF page backgrounds and rasters with established sRGB encoding carry an sRGB
profile. Grayscale and RGB images without established sRGB encoding, including
JPEGs embedded unchanged, use device color spaces. The PDF has no document-wide
output intent.

A combined PDF is saved only if every admitted image converts. In separate
mode, ordinary conversion failures affect only their image. Stop, software
faults and mandatory cleanup failures end the remaining work.

The page keeps the image’s physical aspect ratio even when downsampling a
very thin image. An axis shorter than one sample at the requested resolution
keeps one sample, so its effective ppi can exceed the limit. The embedded
raster is bounded by the selected paper size and resolution. A source is
refused before normalization if its estimated decoded raster or HDR
conversion raster exceeds 1 GiB.

## Privacy and safety

**A JPEG embedded unchanged keeps its metadata**, including any location or
camera details, inside the PDF. Re-encoding removes source image metadata.
The completion report names PDFs with pages that embed original JPEGs.

Image Files to PDF processes selected images in private workspaces and opens
inputs read-only. The conversion engine makes no network requests. Windows
may hydrate cloud placeholders through the registered provider during inspection.
On destinations such as writable FAT32 and exFAT cards, a new PDF can be
visible during the save. Wait for the final report before using the file.

If a save fails, the engine tries to recover the verified PDF to Downloads.
If Downloads is unavailable, it can keep a private copy and report its
location. Run another conversion when Downloads is available to retry
interrupted recovery. Older recovery journals and writer profiles, and PDFs
whose first read-back never completed, are retained for manual review. The
report lists confirmed locations and explains any uncertainty.
See the [recovery rules](SECURITY.md#interrupted-work-and-recovery)
for how the engine verifies existing files and handles pending cleanup.

## Command line

The [CLI guide](HEADLESS.md) covers installation from npm or a verified release
download, platform requirements, and JSON requests. Here is a plan and a conversion
for two images in your current directory.

```sh
image-files-to-pdf plan --output "annex photos.pdf" --order given front.jpg ./-rear.jpg
image-files-to-pdf convert --output "annex photos.pdf" --order given front.jpg ./-rear.jpg
```

Prefix dash-prefixed names with `./`. On Windows, the CLI expands `*.png` in
the last path component and leaves out hidden entries. A failed pattern
does not prevent the other operands from being considered with
`--allow-partial`.

This checkout's guides describe the artifacts in `dist/`. For a published
package or download, use the guides supplied with that release and check the
CLI's `--help` or the Finder report's version.

## Verify a download

Download the artifact you want and `SHA256SUMS` from the same
[release](https://github.com/resoltico/ImageFilesToPDF/releases). From the
download folder, verify the artifact's build attestation with
[GitHub CLI](https://cli.github.com/) and check its checksum. Proceed only
when both checks pass and the checksum output names your artifact.

```sh
gh attestation verify Image-Files-to-PDF.jxa --repo resoltico/ImageFilesToPDF
shasum --check --ignore-missing SHA256SUMS
```

Paste the complete verified file into Shortcuts. The script's header and
completion details state its version.

For the CLI, use `Image-Files-to-PDF.cjs` or the downloaded npm tarball as
the attestation subject. In Windows PowerShell, compare the result of
`Get-FileHash -Algorithm SHA256 .\image-files-to-pdf-8.0.0.tgz` with that
file's entry in `SHA256SUMS`. See [HEADLESS.md](HEADLESS.md) for installing
and running either artifact.

## Development and license

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, source layout and releases.
[QA.md](QA.md) defines the verification requirements and their limits.
[SECURITY.md](SECURITY.md) describes the trust boundaries and private reporting.

Image Files to PDF is licensed under the [GNU Affero General Public License, version 3
only](LICENSE) (`AGPL-3.0-only`). You may use it, including commercially, and copy,
modify and share it under those terms; it comes without any warranty. If you
distribute the script or a modified version, keep its notices and make the
corresponding source available as the license requires; the generated JXA names
the source for its version. Dependencies keep their own licenses. No separate
commercial license is currently offered through this repository; see
[LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md).
