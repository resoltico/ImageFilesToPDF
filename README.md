# Image Files to PDF

A Finder Quick Action and command-line tool that turn images into PDFs, with
one image on each page. Combine a selection into one PDF or make one PDF per
image. By default, images are centered and scaled to fit the page without
cropping. **Fill crop** can crop the image to fill the page. Your original
files are never changed.

[Releases](https://github.com/resoltico/ImageFilesToPDF/releases) · [Install the Finder Quick Action](#install-in-shortcuts) · [Try it with two photos](#use-it) · [Install the command line](HEADLESS.md)

## Finder and CLI compared

For a quick combined PDF with no extra setup, try [Finder’s built-in **Create PDF**](https://support.apple.com/guide/mac-help/mchl21ac2368/mac),
which puts files in the order you select them. Use Image Files to PDF to set
paper size and margins, make one PDF per photo, include subfolders, or choose
whether to keep photo details such as GPS location. Use the command line for
automation or on Linux and Windows.

| Capability | Finder Quick Action | Command line |
| --- | --- | --- |
| Platform | macOS with Shortcuts | macOS, Linux, and Windows |
| Input | Files and folders selected in Finder or passed by Shortcuts | File and folder paths or local file URLs |
| Folder depth | Includes subfolders when you select a folder | Scans one level by default. Use `--recursive` to include subfolders. |
| Unusable items | If usable images remain, review what was left out and choose whether to continue | Refused inputs prevent saving unless you allow partial conversion. Skips and duplicates are reported separately. |
| Page order | By the full folder and file name (`2` before `10`) | Same default, or use the given order for individually listed files |
| Image metadata | **Strip image metadata** by default. **Keep when the original JPEG can be used** can retain details such as GPS on some JPEGs. | `strip` by default. Use `--image-metadata preserve` to keep metadata on eligible JPEGs. |
| Destination | Choose one PDF or separate PDFs, then **Beside Sources** or **Save to…**. For one PDF in a picked folder, enter its filename. | Give a PDF filename for one PDF or an existing folder for separate PDFs, or save beside sources. |
| Review and reporting | Review with **Preview**, save with **Create**, and see progress and results in Image Files to PDF windows. | `plan` checks without saving; `convert` runs unattended. Both support JSON for other programs. |

Both use the same conversion engine. See the [command-line guide](HEADLESS.md).

## Requirements

- Finder requires macOS 13.5 or later with Shortcuts. Finder and the CLI
  require Node.js 26.15.1 or later.
- For conversion, use libvips 8.19.0 or later with ICC color management
  (`vips` and `vipsheader`). ICC color management translates image colors
  to sRGB for the PDF.
- CLI planning needs Node.js, a working `vipsheader`, and a writable system
  temporary directory. Conversion also uses that directory.

For HEIC photos, and for HEIF or AVIF files, libvips must include libheif
1.23.2 or later and the corresponding decoders. If your setup can't open a
photo in one of these formats, export a JPEG or PNG copy and try that file.
See [codec requirements](HEADLESS.md#codec-requirements).

The Finder floor comes from the [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.15.1/BUILDING.md#platform-list).
See the [verification scope](QA.md#scope-and-limits) for platform evidence.

## Installing the tools

### macOS

- **Homebrew** supports macOS 15 and later on Apple Silicon. If you have
  Homebrew, open Terminal and run `brew install node vips`.
  [Homebrew installation and requirements](https://docs.brew.sh/Installation.html#macos-requirements)
- **MacPorts** offers `nodejs26` and `vips`. Check the port version
  and supported macOS versions for each tool before installing. Check
  `port info nodejs26` against the 26.15.1 minimum. Use the
  upstream distribution or build instructions below for any tool whose port
  cannot meet the requirements. [MacPorts Node.js](https://ports.macports.org/port/nodejs26/details/) · [MacPorts libvips](https://ports.macports.org/port/vips/)
- **Upstream** provides a [Node.js macOS installer](https://nodejs.org/en/blog/release/v26.15.1),
  and [libvips source and build instructions](https://www.libvips.org/install.html).

Check the tools in Terminal with `node --version`, `vips --version`, and
`vipsheader --version` and compare them with the minimum versions above. If
Image Files to PDF asks for a tool, select **Choose…** and pick the named
program file (`node`, `vips`, or `vipsheader`) in its installation folder. The
action remembers the choice. See [how Finder finds tools](#how-finder-finds-tools)
for the folders it checks automatically.

### Linux

For the CLI, install Node.js and libvips from distribution packages or
upstream releases that meet the requirements. Put their executable directories
on `PATH`. The official Node.js Linux downloads require the `libatomic`
runtime, usually packaged as `libatomic1` or `libatomic`.
See [Linux CLI setup](HEADLESS.md#linux).

### Windows

For the CLI, use upstream installers and binary distributions or a package
manager of your choice. Put the executable directories on `PATH`.
See [Windows CLI setup](HEADLESS.md#windows).

## Install in Shortcuts

1. Install the [required tools for macOS](#macos). On the
   [release page](https://github.com/resoltico/ImageFilesToPDF/releases),
   expand **Assets** for the release you want. Download
   `Image-Files-to-PDF.jxa` and `SHA256SUMS` from that release and
   [verify the download](#verify-a-download).
2. Open Shortcuts. In **Shortcuts → Settings → Advanced**, turn on
   **Allow Running Scripts**. See [Apple’s script settings guide](https://support.apple.com/guide/shortcuts-mac/apdfeb05586f/mac).
3. Create a shortcut named **Image Files to PDF**. In its **Details**, turn
   on **Use as Quick Action** and select **Finder**. Set the shortcut to
   receive **Files** from Finder.
4. Open the verified `.jxa` file in a plain-text editor such as TextEdit and
   copy all the text. In Shortcuts, add **Run JavaScript for Mac Automation**,
   select all its sample code, and paste the copied text. Make this the final
   action in the shortcut; results appear in the conversion window.
5. If the shortcut is missing from Finder’s **Quick Actions** menu, search
   System Settings for **Extensions** and turn on the shortcut under
   **Finder**. See [Apple’s Quick Actions guide](https://support.apple.com/guide/shortcuts-mac/apd163eb9f95/mac).

See [plain-text installation and removal instructions](INSTALL.txt) for a
copy you can keep with the download.

## Use it

1. Try two JPEG photos in a folder on your Mac. In Finder, hold Command while
   clicking both files, then Control-click the selection and choose
   **Quick Actions → Image Files to PDF**. Shortcuts finishes when the
   Image Files to PDF window starts; continue in that window.
2. Choose **One PDF — one image per page**. Open **Destination**, choose
   **Save to…**, and pick an existing folder where you can save files. Type
   `Test.pdf` in **PDF filename**. Pick a folder that does not already contain
   a file with that name.
3. Click **Preview**. Check the photo list, page order, and where the PDF will
   go. Check that the preview says image metadata will be stripped if you
   plan to share the PDF without details such as GPS location. Click
   **Create**. If you change a setting, filename, or destination, review the
   new preview before saving.
4. Wait for the final report. Click **Show in Finder**, open `Test.pdf`, and
   check that it has two pages.

For more photos, select files or folders in Finder. A selected folder includes
its subfolders. Page order follows folder and file names, so `photo 2.jpg`
comes before `photo 10.jpg` in the same folder. If some items can't be used,
read the reasons and choose **Continue** to use the remaining images or
**Cancel** to start over.

To make one PDF per photo, choose **Separate PDFs — one page per image**.
With **Beside Sources**, the action chooses the names and locations; see
[Images and PDFs](#images-and-pdfs) for the rules. Changing between one PDF
and separate PDFs switches the destination back to **Beside Sources**.
Closing the folder picker without a new choice or selecting the same
destination keeps the current preview. If settings appear as a series of
dialogs, **Save to…** is offered only when the Mac folder picker is available.

During a run, **Stop** keeps PDFs already confirmed as saved and stops the
rest. For workflows that must wait for the files, use the
[command line](HEADLESS.md).

The action remembers accepted page settings and chosen tool locations, but a
folder chosen with **Save to…** applies only to that run. If saved settings
can't be read or used, choose **Use Defaults** or **Cancel**. To reset page
settings and chosen tools for all installed copies, run this command in
Terminal. It clears the shared preferences domain `com.resoltico.ImageFilesToPDF`.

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

In Finder, choose one combined PDF or one PDF per image before choosing
where to save. On the command line, `--output` names a combined PDF and
`--output-dir` chooses an existing folder for separate PDFs.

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

By default, each image is centered and scaled to the largest size that fits
inside the page’s margins without cropping or stretching. The minimum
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
passing a source to libvips. HEIF-family files that use a mini box are refused,
even if ordinary image metadata is also present. JPEG admission requires
an 8-bit Huffman baseline, extended sequential or progressive frame. JPEGs
using arithmetic coding, 12-bit samples or lossless JPEG coding are refused
during review.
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
profile. Qualified sRGB grayscale PNGs use a one-channel profile when the
output stays gray and the RGB profile when flattened onto a colored matte.
Other gray, byte-preserved JPEGs and rasters with unknown encoding use device color spaces.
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

With `preserve`, an upright, standard-range color JPEG can be embedded
without re-encoding if it uses PDF-compatible YCbCr, has no embedded color
profile or HDR gain map, and needs no cropping or resampling to fit the
resolution and per-page sampling limits. Only the primary JPEG through its
end-of-image marker is embedded; auxiliary MPF images are left out. With
`strip`, those JPEGs are re-encoded at the selected quality.
Normalization rotates images upright, converts supported profiles to sRGB,
flattens transparency onto the page background, and downsamples as needed.
Untagged grayscale without transparency stays grayscale. PNG and TIFF are stored losslessly at
their normalized 8- or 16-bit depth. JPEG, HEIC/HEIF, WebP and AVIF are
re-encoded as JPEG at the chosen quality. Transparent grayscale PNG and TIFF
keep their sample depth and grayscale on white or another neutral gray.
PDF page backgrounds and rasters with established sRGB encoding carry an sRGB
profile. Grayscale and RGB images without established sRGB encoding, including
JPEGs embedded unchanged, use device color spaces. The PDF has no document-wide
output intent.

An image with unknown color encoding uses the viewer's device color space.
In a viewer that assigns that space a different profile, its flattened
transparency can appear different from the color-managed page background.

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

The action reads your originals without changing them. **Strip image
metadata** is the default: it leaves details such as GPS location and camera
information out of the new PDF. If you select **Keep when the original JPEG
can be used**, a JPEG copied unchanged into the PDF can bring those details
with it. The final report identifies PDFs that contain these JPEGs.

Image Files to PDF converts images locally without uploading them. Windows
may ask your cloud storage provider to download a file that is only available
online. Wait for the final report before using a new PDF: it can appear on
some memory cards while it is still being saved.

## If something goes wrong

- **The shortcut is missing or won’t start.** Check the Finder extension and
  **Allow Running Scripts** in the [setup steps](#install-in-shortcuts). If
  asked for a program file, check [the macOS tools](#macos). If the shortcut
  has no input, it uses the current Finder selection.
- **No photos can be used.** Read the reasons shown and try again with
  supported still image files. If your photos are in the Photos app, export
  copies to a folder and select those files in Finder.
- **Preview says the PDF filename is taken.** Choose a different name or
  folder. The action doesn’t replace an existing file. Names chosen
  automatically can get a number, such as `photo 2.pdf`.
- **A PDF is missing from the folder you chose.** Read the final report
  before retrying. Use **Show in Finder** when offered. If the save failed,
  the report may point to a recovered PDF in Downloads or a copy kept in a
  private folder. Another conversion can retry interrupted recovery when
  Downloads is available. See the [recovery rules](SECURITY.md#interrupted-work-and-recovery).
  If you share report text or **Details** for help, check it for personal file
  and folder names first. **Back** returns to the summary.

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

Download the file you want and `SHA256SUMS` from the same
[release](https://github.com/resoltico/ImageFilesToPDF/releases) into one
folder. Install [GitHub CLI](https://cli.github.com/) and sign in by running
`gh auth login` and following the prompts. On a Mac, open Terminal and run
`cd ~/Downloads` if both files are in Downloads. If they’re elsewhere, type
`cd` and a space, drag the folder into Terminal, and press Return.

For the Finder download, run these one at a time:

```sh
gh attestation verify Image-Files-to-PDF.jxa --repo resoltico/ImageFilesToPDF
shasum --check --ignore-missing SHA256SUMS
```

The first check confirms the file came from this project’s GitHub build; look
for `Verification succeeded!`. The second compares the downloaded file with
the release’s checksum; look for `Image-Files-to-PDF.jxa: OK`. Continue only
if both checks pass for the file you intend to use. If either check fails,
check that the filenames are unchanged and that both downloads are from the
same release. The script’s header and the final report show its version.

For the command line, replace `Image-Files-to-PDF.jxa` in the first command
with `Image-Files-to-PDF.cjs` or the npm tarball you downloaded. On Linux,
use `sha256sum --check --ignore-missing SHA256SUMS` for the second check.
In Windows PowerShell, use `Get-FileHash -Algorithm SHA256 .\image-files-to-pdf-9.0.0.tgz`
(substitute the actual filename) and compare the hash with that file’s entry
in `SHA256SUMS`. See [the command-line guide](HEADLESS.md) for installation.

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
