# Image Files to PDF

A Finder Quick Action and command-line tool that turn images into PDFs, with
one image on each page. Combine a selection into one PDF or make one PDF per
image. Both interfaces center each image without cropping or enlargement and
leave the originals untouched.

Source and releases: https://github.com/resoltico/ImageFilesToPDF

## Finder and CLI compared

| Capability | Finder Quick Action | Command line |
| --- | --- | --- |
| Platform | macOS with Shortcuts | macOS, Linux, and Windows |
| Input | Finder files and folders | Explicit paths or local file URLs |
| Folder depth | Recursive | One level by default, with optional recursion |
| Page order | Natural order by full path | Natural order by full path, or given order for explicit files |
| Eligible JPEG metadata | Stripped by default | Stripped by default |
| Destination | Folder picker with inline PDF filename, or Beside Sources | Exact filename, existing output folder, or beside sources |
| Review and reporting | Interactive preview and confirmation, with a completion summary | Advisory `plan`, unattended `convert`, and a versioned JSON interface |

Both use the same conversion engine. See [the CLI guide](HEADLESS.md) for
commands and machine results.

## Requirements

- macOS 13.5 or later with Shortcuts and Node.js 26.13.1 or later.
- libvips 8.16.1 or later with `vips` and `vipsheader`, and stable pdfcpu 0.16.4 or later.

The Finder floor comes from the [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.13.1/BUILDING.md#platform-list).
Finder execution on macOS 13.5–14 has not been tested.
The action is a single JavaScript for Automation (JXA) file with the embedded
conversion engine. Setup checks all three backend commands before inspecting images.
Setup reports a missing or unrunnable executable, a timed-out check, unrecognized
output, a below-minimum version or another failed check. A remembered executable
is identified by path.

## Installing the tools

### macOS

- **Homebrew** supports macOS 15 and later on Apple Silicon. Run
  `brew install node vips pdfcpu`. [Homebrew macOS requirements](https://docs.brew.sh/Installation.html#macos-requirements)
- **MacPorts** provides the backends with `sudo port install vips pdfcpu`.
  Check `port info nodejs26` against the 26.13.1 minimum. Use the
  upstream Node.js installer if the port is below the minimum or unavailable
  for your macOS version. [MacPorts nodejs26](https://ports.macports.org/port/nodejs26/)
- **Upstream** provides a [Node.js macOS installer](https://nodejs.org/en/blog/release/v26.13.1),
  [libvips source and build instructions](https://www.libvips.org/install.html),
  and [pdfcpu release binaries](https://github.com/pdfcpu/pdfcpu/releases).
  Put the executables in a searched directory or select them with **Choose…**.

Finder reads absolute directories from `/etc/paths`, then from the individual
`/etc/paths.d` files in name order, with numeric prefixes ordered numerically
when both names have one. It ignores empty and relative entries, including
paths starting with `~`. It appends `/opt/homebrew/bin`, `/usr/local/bin` and
`/opt/local/bin` and keeps the first occurrence of each directory. Setup offers
**Choose…** for each missing or unusable executable. Finder remembers the
chosen path and checks it first on every run. If the check fails, Finder reports
the path and offers **Choose…** again.

### Linux

For the CLI, install Node.js, libvips and pdfcpu from distribution packages or
upstream releases that meet the requirements. Put their executable directories
on `PATH`. See [Linux CLI setup](HEADLESS.md#linux).

### Windows

For the CLI, use upstream installers and binary distributions or a package
manager of your choice. Put the executable directories on `PATH`.
See [Windows CLI setup](HEADLESS.md#windows).

## Install in Shortcuts

1. Download `Image-Files-to-PDF.jxa` from a
   [release](https://github.com/resoltico/ImageFilesToPDF/releases), or use
   `dist/Image-Files-to-PDF.jxa` from a source checkout.
2. In Shortcuts, create a shortcut and enable **Use as Quick Action → Finder**
   in its details. Configure it to receive **Files** from Finder.
3. Add **Run JavaScript for Mac Automation** and replace its example code with
   the complete JXA file.
4. Name the shortcut **Image Files to PDF**.
5. If Finder omits it from Quick Actions, enable the shortcut under Finder
   extensions in System Settings. [Apple Shortcuts guide](https://support.apple.com/guide/shortcuts-mac/apd163eb9f95/mac)

To install a newer build, replace the entire pasted script.
[INSTALL.txt](INSTALL.txt) has plain-text steps for verifying a download,
installing and removing the action.

## Use it

1. Select images or folders in Finder and run **Image Files to PDF**. If the
   shortcut receives no files, it uses the current Finder selection.
2. If some selected items cannot be included, a review lists each one with its
   reason and folder; choose **Continue** or **Cancel**.
3. In the conversion form, choose the settings and open the **Destination** row.
   Choose **Beside Sources** or **Save to…**, which opens the native folder picker. In combined
   mode, enter the complete PDF filename in the form. A mode change clears an
   explicit destination.
4. Review the engine's proposed PDFs, page order, and metadata policy in the
   form. **Preview** checks the current draft. **Create** saves a draft the
   engine has previewed. Changing the draft switches the action back to
   **Preview**. Invalid fields are marked as you edit and disable Preview until corrected. The preview identifies exact
   filenames, estimated names in a selected directory, and automatic names
   that conversion can number. It also shows observed occupancy. A confirmed
   exact-name conflict requires correction. Conversion checks the final names
   again. Preview groups saving notes by destination folder. The completion
   time counts conversion work and excludes time spent choosing settings or
   reviewing the preview.
5. Progress shows how many images have been captured and checked, the current image during preparation, and the PDF phase during
   writing, validation and saving. **Stop** interrupts a running native command
   and keeps every PDF already saved.
6. Completion pairs separate PDFs with their source images and summarizes hidden skips as a count.
   **Show in Finder** reveals every saved or recovered PDF; **Details** shows
   technical diagnostics when available, and **Back** returns to the summary. The dialog offers each action only when it can be used.

Confirmed settings and chosen executable locations are remembered for the next
run in the preferences domain `com.resoltico.ImageFilesToPDF`, shared by every
installed copy of the action. If saved settings are unreadable or invalid, the
action offers **Use Defaults** or **Cancel**. This includes the previous preference format, which could save the old keep-metadata default automatically. Choose **Keep** in the new form to opt in again. The action saves the current record only
after the engine accepts the settings submitted with **Create**. If the engine
refuses a setting, the action reopens your submitted choices and shows the
reason. Explicit destinations are per-run choices. Reset both preferences with the
following command.

```sh
defaults delete com.resoltico.ImageFilesToPDF
```

## Settings

Choose one combined PDF or one PDF per image when saving beside sources.
An explicit file creates a combined PDF, and an explicit folder creates separate PDFs.

| Field | Setting | Values | Default |
| --- | --- | --- | --- |
| `imageMetadata` | Image metadata | `preserve` for eligible JPEGs, or `strip` | `strip` |
| `paperSize` | Paper size | `A4` (595.28 × 841.89 pt) or `Letter` (US Letter, 612 × 792 pt) | `A4` |
| `orientation` | Orientation | `Portrait` or `Landscape` | `Portrait` |
| `resolutionLimit` | Maximum resolution | 72–1017 ppi | 300 |
| `quality` | JPEG quality | 1–100; used only when an image is re-encoded as JPEG | 82 |
| `background` | Page background | `#RRGGBB`; presets White, Black, Purple `#8E79E0`, Dark blue `#204486` | `#FFFFFF` |

Each image is placed at one pixel per point and scaled down to fit the page,
never up. Maximum resolution caps the pixel density an image is stored at; a
larger image is downsampled, a smaller one is left as it is. The page background
fills the margins and any transparent pixels; it does not recolor opaque image
content. A typed background color may use either case and an optional `#`.

## Images and PDFs

Supported formats are JPEG, PNG, HEIC/HEIF, TIFF, WebP and AVIF. Selection
requires a supported filename extension and one decodable still image. JPEG includes
`.jpg`, `.jpeg`, `.jfif` and `.jpe`. HEIC/HEIF includes `.heic`, `.heif` and `.hif`. The
content need not match the extension, so a PNG named `photo.jpg` is accepted as
PNG. The engine checks the raster signature and applicable structure before
passing a source to libvips. JPEG admission requires an 8-bit Huffman
baseline, extended sequential or progressive frame. JPEGs using arithmetic
coding, 12-bit samples or lossless JPEG coding are refused during review.
It refuses documents, vectors, camera RAW, empty files, damaged images and
animated containers, including one-frame animations. Decoder warnings that
libvips reports count as damage. JPEG data after the primary end-of-image marker
is ignored unless it belongs to a verified MPF index. HDR JPEGs are converted
to standard range without their gain maps.

Selected folders are searched recursively. The search skips dot-hidden and
macOS-hidden entries,
packages, links and regular files with unsupported names. It reports visible
pipes, sockets and devices, and entries it cannot read or examine. A
hidden image or folder selected directly is assessed. A selected link or
package is refused. Ancestor links are resolved once and the reported path uses the resolved folder. Overlapping selections, case aliases and hard links are
deduplicated by identity before content inspection. Preview and completion list duplicates and skipped
entries. Pages follow the full path in natural order, so `2` comes before
`10`, whatever order the items were selected in.

With **Beside Sources**, a PDF made from images found in a selected folder is saved in that folder; one
made from an image selected directly is saved beside it. With overlapping selected folders,
the outermost selected folder whose scan finds the image owns that output, including
when the folders were selected through different spellings. A combined PDF goes where
the first image's PDF would go. When exactly one image can be included, either
mode names the PDF after it, as in `photo.pdf`, with no date-time suffix. A combined
PDF of two or more images is named `Images YYYY-MM-DD at HH.MM.SS.pdf` in local
time. Separate PDFs take their images' names. Generated names replace characters forbidden by Windows and card filesystems on every platform. Beside Sources and selected folders use numbered names when an exclusive claim finds an existing entry, as in `photo 2.pdf`. Long stems are shortened at grapheme boundaries to leave room for numbering. An explicit PDF file keeps its exact basename. On POSIX, saved and recovered PDFs use the process's file creation mask. See [Names and saving](HEADLESS.md#names-and-saving).

A standard-range RGB JPEG without an embedded color profile, upright, and no
larger than the maximum resolution allows is embedded unchanged with `preserve`. With `strip`, those JPEGs are re-encoded at the selected quality. Images requiring normalization are rotated upright,
converted from their color profile to sRGB (untagged grayscale stays grayscale),
flattened onto the page background where transparent, and downsampled where
needed. PNG and TIFF are then stored losslessly at their normalized 8- or 16-bit depth; JPEG, HEIC/HEIF, WebP and AVIF
are re-encoded as JPEG at the JPEG quality setting. Transparent grayscale PNG and TIFF keep their normalized sample depth and grayscale when flattened onto white or another neutral gray. A combined PDF is saved only
if every image converts. In separate mode, ordinary conversion failures affect
only their image; Stop, software faults and mandatory cleanup failures end the
remaining work.

The page keeps the image’s physical aspect ratio even when downsampling a
very thin image. An axis shorter than one sample at the requested resolution
keeps one sample, so its effective ppi can exceed the limit. The embedded
raster is bounded by the selected paper size and resolution. A source
estimated to exceed 1 GiB when decoded is refused before normalization.

## Privacy and safety

**A JPEG embedded unchanged keeps its metadata**, including any location or
camera details, inside the PDF. Re-encoded images carry no metadata into the PDF.
The completion report names PDFs with pages that embed original JPEGs.

Image Files to PDF processes selected images in private workspaces and opens
inputs read-only. The conversion engine makes no network requests. Windows
may hydrate cloud placeholders through the registered provider during inspection.
Writable FAT32 and exFAT destinations can save PDFs on the volume. When the
filesystem lacks a usable atomic claim, the engine can write the verified PDF
through an exclusively claimed final name if staging creation or writing is refused. The new file can be
visible while the copy is in progress.
When a save fails, the engine attempts verified recovery in Downloads under the
intended name. If that name is taken, the engine adds a number and shortens the
stem if needed to fit. If Downloads is unavailable, the
verified PDF can stay in the private workspace. Stop discards unsaved work and
keeps confirmed saves. An unconfirmed save can keep a private copy for recovery.
Completion shows the recovery location or explains what could not be confirmed.
If Downloads is unavailable, completion names the waiting PDF and tells you
how to retry after Downloads returns.
On the next conversion, a complete PDF found at the original destination counts
as saved. The app removes a partial PDF it can verify and recovers the finished
PDF to Downloads. It reports any files left in place. If the
destination is offline or has been replaced, the cleanup record stays until
the original destination can be verified. Recovery discards a conclusively
invalid private PDF and defers unreadable candidates while the new conversion
continues. When an earlier recovery record cannot be read, the next conversion
checks its PDFs, recovers valid ones to Downloads as `Recovered PDF.pdf` with
numbering, and reports the result once. [SECURITY.md](SECURITY.md) describes
the file-safety rules in full.

## Command line

The `image-files-to-pdf` command runs the same engine on macOS, Linux and
Windows. Install Node.js 26.13.1 or later, libvips 8.16.1 or later, and stable pdfcpu
0.16.4 or later as described in [Installing the tools](#installing-the-tools),
then install the command with npm, which comes with Node.js:

```sh
npm install -g image-files-to-pdf
```

Update with `npm install -g image-files-to-pdf@latest` and remove with
`npm uninstall -g image-files-to-pdf`. If npm reports a permission error for a
global install, follow npm's guide to
[resolving EACCES permissions errors](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

```sh
image-files-to-pdf convert --output "annex photos.pdf" --order given -- front.jpg rear.jpg
image-files-to-pdf machine plan --request request.json
```

See [HEADLESS.md](HEADLESS.md) for platform setup, settings and machine results.

## Verify a download

Each release carries a checksum manifest and GitHub build attestations. From the
download folder, with GitHub CLI installed:

```sh
gh attestation verify Image-Files-to-PDF.jxa --repo resoltico/ImageFilesToPDF
shasum --check --ignore-missing SHA256SUMS
```

The checksum verifies the downloaded file, not a copy pasted into Shortcuts. The
script's header and completion details state its version.

Verify the command-line file `Image-Files-to-PDF.cjs` the same way; it is the
command npm installs, described in [HEADLESS.md](HEADLESS.md).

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
