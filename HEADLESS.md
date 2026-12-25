# Command line

[Install](#install-the-command) · [First conversion](#first-conversion) ·
[Page settings](#page-settings) · [JSON requests and results](#machine-interface) ·
[Troubleshooting](#diagnose-an-installation)

## Install the command

The CLI runs on macOS, Linux, and Windows. Install Node.js 26.15.1 or later.
The upstream Node.js installer includes npm, which you need for the npm
installation options below.

Both `plan` and `convert` need a writable system temporary directory and
`vipsheader` from libvips 8.19.0 or later. `convert` also needs `vips` with
ICC color management. See [tool setup for your platform](#installing-the-tools)
and [codec requirements](#codec-requirements) for the images you convert.

Install the published CLI from [npm](https://www.npmjs.com/package/image-files-to-pdf).

```sh
npm install -g image-files-to-pdf
image-files-to-pdf --version
```

To install a specific [GitHub release](https://github.com/resoltico/ImageFilesToPDF/releases),
[verify the downloaded tarball](README.md#verify-a-download). From the
download directory, run `npm install -g ./TARBALL.tgz`, replacing
`TARBALL.tgz` with the downloaded filename. Remove either installation with
`npm uninstall -g image-files-to-pdf`, using the same prefix you installed to.

On macOS and Linux, if npm's global directory is not writable, use a prefix
you own. In `sh`, Bash or Zsh:

```sh
npm install -g --prefix "$HOME/.local" image-files-to-pdf
export PATH="$HOME/.local/bin:$PATH"
image-files-to-pdf --version
```

To keep the command available, add the `PATH` entry in your shell's startup
configuration. In fish, use `fish_add_path "$HOME/.local/bin"`. Use
`npm uninstall -g --prefix "$HOME/.local" image-files-to-pdf` to remove it from
that prefix. See npm's [permissions guide](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

To run without npm, [verify the standalone download](README.md#verify-a-download)
and run `node Image-Files-to-PDF.cjs --version` from the download directory.
For the other examples, replace `image-files-to-pdf` with
`node "/path/to/Image-Files-to-PDF.cjs"`, using the path to your verified file.

This guide describes the artifact in this checkout. For an installed release,
consult the guide shipped with the npm package or the source tag for that
release. `image-files-to-pdf --help` and the machine schema commands report
the installed executable's interface. See the [verification matrix](QA.md#native-platform-matrix)
for the required platforms and filesystems.

## First conversion

These commands work in a macOS or Linux shell, Command Prompt, or PowerShell.
In your terminal, go to a directory containing two JPEGs named `front.jpg`
and `rear.jpg`. Use a directory where you can save a PDF and where
`annex photos.pdf` does not already exist.

```sh
image-files-to-pdf doctor
image-files-to-pdf plan --output "annex photos.pdf" --order given -- front.jpg rear.jpg
image-files-to-pdf convert --output "annex photos.pdf" --order given -- front.jpg rear.jpg
```

`doctor` checks conversion setup. The plan lists the proposed PDF and source
order. If both checks pass, run `convert` to save the PDF. The final report
gives its actual location. In PowerShell, if execution policy blocks the npm
`.ps1` launcher, substitute `image-files-to-pdf.cmd`.

## Installing the tools

Conversion on macOS, Linux and Windows requires libvips built with Little CMS 2
(LCMS2) for ICC color management, even for images without an embedded profile.
Put the tool directories on `PATH`. To select specific executables for the
CLI, set `IMAGE_FILES_TO_PDF_VIPS` and `IMAGE_FILES_TO_PDF_VIPSHEADER` to their
full paths. If `doctor` reports that ICC color management is unavailable, use
an ICC-capable build.

### macOS

See the [macOS tool installation options](README.md#macos) for Homebrew,
MacPorts, and upstream builds. If you use the MacPorts Node.js port and
install the CLI through npm, install npm separately.

### Linux

Use distribution packages or upstream builds that meet the
[runtime requirements](#install-the-command).
Official Linux Node.js binaries require the `libatomic` runtime (often packaged
as `libatomic1` or `libatomic`). See the [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.15.1/BUILDING.md#official-binary-platforms-and-toolchains).

The base `libvips-tools` packages in [Debian 13](https://packages.debian.org/trixie/libvips-tools)
and [Ubuntu 24.04](https://packages.ubuntu.com/noble/libvips-tools), and the
8.18.0 base package in [Ubuntu 26.04](https://packages.ubuntu.com/resolute/libvips-tools),
are below the required version. Security backports alone do not establish
8.19.0 or PNG `cICP` support. Use a qualifying ICC-capable build or build
libvips from upstream source. Install `liblcms2-dev` before configuring Meson
and pass `-Dlcms=enabled` so configuration fails if LCMS2 is missing.

### Windows

Use upstream installers and binary distributions or a package manager of your
choice. Use the ICC-capable libvips **all** distribution for your architecture.
The engine uses the built-in Windows PowerShell 5.1 for platform queries,
regardless of which shell launches the CLI.

npm installs `.ps1` and `.cmd` launchers. On a Windows console, Ctrl+C stops
conversion through the `.cmd` launcher and returns exit 1.

### Codec requirements

Install the codecs for the formats you convert. PNG inputs with supported
HDR or SDR `cICP` signals require a libvips build that reads those signals.

HEIC, HEIF and AVIF require libvips built with libheif 1.23.2 or later and
the corresponding decoders. libvips marks the loader untrusted when built
against older libheif versions, and the engine blocks untrusted loaders. The
Windows **all** build may lack an HEVC decoder for HEIC.
HEIF files using the `mini` box layout are refused.

For HEIF and AVIF files from untrusted sources, use decoder packages with the
security fixes in upstream libheif 1.23.7 or equivalent vendor fixes. Check
the libheif included with a bundled libvips distribution as well as any
separately installed decoder packages. [libheif security release](https://github.com/strukturag/libheif/releases/tag/v1.23.7) · [Debian security advisory](https://lists.debian.org/debian-security-announce/2026/msg00629.html)

See [the platform matrix](QA.md#native-platform-matrix) for tested combinations.
For Finder, follow [the shortcut installation instructions](INSTALL.txt).

## Run syntax

Use `convert` to save PDFs and `plan` to inspect the proposed work. Quote paths
with spaces. Options can appear between paths. After `--`, every argument is
an input path. Prefix dash-prefixed paths with `./` if you put them before
`--`. `image-files-to-pdf --help` lists the installed command's options.

```sh
image-files-to-pdf plan "Trip photos" --output-dir converted --recursive
image-files-to-pdf convert --beside-sources --mode separate -- "Trip photos"
```

These examples assume that `Trip photos` and `converted` are existing folders.
Every run needs one destination.

| Option | Placement |
| --- | --- |
| `--output FILE.pdf` | Combined mode. Use a complete filename in an existing directory. |
| `--output-dir DIRECTORY` | Separate PDFs in an existing directory, with numbering when a name is occupied. |
| `--beside-sources` | Automatic placement and numbered filenames when a name is occupied. |

`--beside-sources` defaults to combined output. Use `--mode separate` for one
PDF per image. To set the timestamp in the generated name of a combined
beside-source PDF, use `--timestamp YYYYMMDD_HHMMSS` (year `0001` or later).
The default is the current local time. A single admitted image uses its own
name regardless of the timestamp. See [Names and saving](#names-and-saving).

### Input paths and selection

Relative paths, including paths inside a JSON request, resolve from the
invocation's working directory. Local file URLs support an empty or
`localhost` authority. A file URL cannot include a raw query or fragment. Encode
literal `?` and `#` in a filename as `%3F` and `%23`. Windows accepts ordinary relative paths and paths
such as `C:\Photos\a.jpg`. Results use native Windows path separators.
Drive-relative paths, root-relative paths, UNC shares, device namespaces,
alternate data streams and names with trailing dots or spaces are refused.
On Windows, dotted names such as `photo.png:stream` and path spellings with an
explicit `:$DATA` stream type receive an alternate-stream refusal. A typed stream
such as `file:thumb.png:$DATA` is a path spelling. Explicit URL forms still
follow their URL rules when their payload ends with those characters. Bare spellings
such as `photo:stream` could be either a path or a URI. Prefix local paths with
`./` to clarify them. Explicit URLs such as `https://example.com/photo.png` and
`file:` URLs, as well as `data:` and `mailto:` URI spellings, keep their URI
meaning. Win32 can normalize away a preceding component before `..`.
Use an ordinary path without redundant components when identifying a file.

The human plan displays PDF grouping under Destination. The conversion report
pairs separate PDFs with their source paths, counts hidden skips, and gives
the reason when a destination blocks the save before conversion starts.

Folder inputs scan one level by default. Use `--recursive` to include
descendants. Walks skip dot-hidden names, macOS hidden items and Windows
entries with the Hidden attribute, as well as links, packages and files with
unsupported extensions. Explicitly selected hidden images and folders are
assessed individually. The engine resolves ancestor links once at admission
and reports resolved paths. It refuses a link selected as an input leaf.
Path characters that cannot name a file are reported as
`invalid-path-characters`. The scan checks each selected or discovered directory
against the identity and metadata observed before entry. Each listing binds
its children to that directory. The scan checks identities and metadata while
inspecting names and refreshes native policy for the active directory chain
at entry, before consuming a listing and before accepting its candidates.
A discovered ancestor verified as newly hidden is skipped. A changed
directory is refused and an unavailable directory is reported as unreadable.
A failed check stops that branch and discards its tentative image candidates.
Skips and refusals already observed remain in the report. An unaffected
branch or separately selected path keeps its own observation. These are
handoff checks and do not provide an atomic filesystem snapshot.
Natural order sorts full paths with an ordinal tie-break. `--order given`
requires explicit file operands and uses the first admitted occurrence of
each identity. Repeated folders and admitted image identities, including hard
links and folder overlap, can omit operands without failing the run.
For overlapping folders, verified directory observations give a selected ancestor
priority for images its scan finds. This applies when the ancestor and child use
different spellings. Equivalent folder operands keep the spelling of the first operand.

On Windows, human CLI operands expand `*` and `?` in the last path
component, ignoring case and excluding hidden entries. Square brackets and
braces are literal. Under `--order given`, matching names sort in ordinal
order in the pattern's position. A pattern with invalid literal characters,
an unreadable folder, or no visible matches is refused as one input. With
`--allow-partial`, the other operands are still considered. Machine requests
take literal paths.

Directory scans and UTF-8 machine requests accept a genuine U+FFFD in a name.
Use a percent-encoded file URL for such a name on the command line. A literal
U+FFFD in an argument is ambiguous and produces an `ambiguous-path` refusal.
An observed name that cannot be represented is an `unrepresentable-name`
refusal. It reports the containing directory in `path` and hexadecimal name
bytes in `name`. It counts as an input refusal under strict and partial rules.
On Windows, a directory whose complete native listing exceeds the
transport limit produces a `folder-too-large` refusal. Other selected
branches remain eligible under partial rules.
Windows names with a reserved device spelling, a trailing dot or space, or
other unsupported syntax are refused by name. The filename limit is 255
UTF-16 code units on Windows and 255 UTF-8 bytes on macOS and Linux.

By default, an input refusal prevents publication. `--allow-partial` permits
saving the admitted images and yields an incomplete result. It still requires
valid settings, setup and destination. Combined mode requires every admitted
page to prepare successfully. Separate PDFs commit independently, so a later
failure can leave earlier confirmed output.

A plan is advisory. It inspects image headers and structure, then reports
effective settings, source order, grouping, and destination intent. Full image
decoding and the exclusive claim to save a PDF take place during conversion.
An explicit destination folder must exist and allow read, search, and write
access. Plans and conversions check those permissions without writing a file
in the destination. On Windows, they request permission to add a file to an
explicit destination folder. Automatic beside-source paths stay in the plan
and are tried individually during conversion.

### Temporary directory

Plans and conversions check `vipsheader` against a private PNG in the system
temporary directory before inspecting your images. If setup cannot use that
directory, create a writable local directory and set `TMPDIR` on macOS or
Linux to its path. On Windows, set both `TEMP` and `TMP` to the same folder.
With both variables set, Node uses `TEMP` for the
tool check and Windows PowerShell uses `TMP` for helper compilation.
The helper treats empty `TMP` as unset and uses a configured `TEMP` instead.
If `TMP` is unset and `TEMP` is explicitly empty, set `TEMP` to a writable local
folder or unset it before running the CLI.
Windows setup refuses whitespace-only values and forbidden Windows characters
such as literal double quotes or wildcards in `TEMP` and `TMP`. Use the
directory path itself, including any spaces in its name.
Use ordinary directory paths without namespace prefixes or alternate data
streams. Directory names in these paths cannot end in a dot or space. Relative
paths and ordinary dot and dot-dot components are allowed.
The helper can create a missing `TMP` directory and its parents. It removes
its private scratch directory after compilation and leaves the configured
directory and its parents in place. When Windows supplies its protected
`SystemTemp` directory to a helper running as LocalSystem, the helper uses
that directory instead of `TMP`.
If a file blocks the temporary path, the setup error identifies the variable
and the blocking path component.
Windows PowerShell 5.1 compiles the native helper in a private folder there.
The path can contain spaces and Unicode characters. The .NET Framework compiler
also needs room for its own filenames. If compilation fails with a long path,
set both `TEMP` and `TMP` to the same shorter, writable local folder and retry.

### Interpreting a plan

Plans leave destination names and conversion workspaces untouched. Windows may
hydrate cloud placeholders during source inspection. Conversion checks both
libvips tools, rechecks inputs and destinations, and verifies private source
captures before rendering.

An `exact-file` target uses the requested path. An `exact-directory` target
estimates a name in the selected directory. Conversion checks filesystem
equivalence when assigning the batch's final names. An `automatic` target is
the initial beside-source path. Occupancy is `available`, `occupied`, or `unknown` at the time
of observation. Occupied automatic targets and estimated batch names are
advisory. An occupied explicit file is refused. Generated names are candidates and may repeat within a plan.

## Page settings

Page settings use defaults, then values from `--settings FILE`, then explicit
flags. Options are single-use. `--settings` reads a UTF-8 JSON file with an
optional leading BOM and no duplicate or unknown keys. The file is unchanged.
Print its schema with `image-files-to-pdf machine schema settings`.

```json
{"schemaVersion":1,"settings":{"quality":90}}
```

Both the file and flag layers must contain valid values. If either layer sets
a custom dimension, it must set both. The merged settings must include the
dimensions exactly when `paperSize` is `Custom`, and `physicalPpi` exactly
when `fitMode` is `actual-size`. A [machine request](#machine-interface)
supplies one inline settings object and has no flag or settings-file layer.

| Field | Setting | Flag | Values | CLI default |
| --- | --- | --- | --- | --- |
| `imageMetadata` | Image metadata | `--image-metadata` | `strip`, `preserve` | `strip` |
| `paperSize` | Paper size | `--paper-size` | `A3`, `A4`, `A5`, `Letter`, `Legal`, `Custom` | `A4` |
| `orientation` | Orientation | `--orientation` | `Portrait`, `Landscape`, `Auto` | `Portrait` |
| `marginPercent` | Minimum margin | `--margin-percent` | `"0"`, `"5"` | `"0"` |
| `resolutionLimit` | Maximum resolution | `--resolution-limit` | 72–1017 ppi | 300 |
| `quality` | JPEG quality | `--quality` | 1–100, for JPEG re-encoding | 82 |
| `background` | Page background | `--background` | Six hexadecimal digits with optional `#` | `#FFFFFF` |
| `fitMode` | Image placement | `--fit-mode` | `fit`, `fit-no-enlargement`, `actual-size`, `fill-crop` | `fit` |
| `customWidthMicrometres` | Custom paper width | `--custom-width-mm` | 25–1000 mm as a flag; 25,000–1,000,000 µm in JSON | — |
| `customHeightMicrometres` | Custom paper height | `--custom-height-mm` | 25–1000 mm as a flag; 25,000–1,000,000 µm in JSON | — |
| `physicalPpi` | Actual size density | `--physical-ppi` | 72–1017 ppi on both axes | — |

The margin is a percentage of the shorter page side, applied equally to each
edge. Use JSON strings for the two presets. Use integer micrometres in JSON
(100 mm is 100000 µm) and up to three decimal places in millimetre flags.
Portrait puts the shorter edge horizontally; `Auto` chooses orientation per
upright image, with squares in portrait. Actual size refuses an image that
does not fit. Fill crop re-encodes the centered crop. The 100 megapixel raster
budget may reduce sampling while preserving the physical placement.

```sh
image-files-to-pdf convert --output photos.pdf --margin-percent 5 photo.jpg
```

Save a copy of the [custom-paper settings example](examples/custom-paper.settings.json)
as `custom-paper.settings.json` next to `front.jpg`. It sets a 100 × 150 mm page
with actual-size placement at 300 ppi. Override that density with a flag:

```sh
image-files-to-pdf convert --output print.pdf --settings custom-paper.settings.json --physical-ppi 600 -- front.jpg
```

### Image metadata

The default, `strip`, removes source image metadata such as EXIF (including
GPS), XMP, IPTC and comments from the image embedded in the PDF. Re-encoding a
JPEG at the selected quality can change its appearance. With `preserve`, an
eligible JPEG is embedded byte for byte through its primary end-of-image
marker. Its metadata can include camera and location information. Appended
data, such as a motion-photo video, is not included in that embedding.

To qualify, the JPEG must use PDF-compatible YCbCr coding and be an upright,
standard-range image without an ICC profile. It must also fit the selected
layout without cropping or resampling, including any reduction due to the
resolution limit or raster budget. Images that need normalization are
re-encoded without source metadata. See [Images and PDFs](README.md#images-and-pdfs)
and [machine page evidence](#page-evidence).

## Diagnose an installation

Run `image-files-to-pdf doctor` to exercise the conversion setup probes in
private scratch. Use `--plan` to check planning setup with `vipsheader` only,
or `--cicp` to add PNG cICP header and native color checks to the conversion
probes. These options are mutually exclusive. `--settings FILE` validates a
settings file. `--destination DIRECTORY` checks that the directory is readable;
it does not check whether a PDF can be saved there.
The command creates no PDF and does not change settings or recover abandoned
work. Use `--json` for the report and `machine schema doctor` for its schema.
Exit status is 0 for passed checks, 1 for an unhealthy or unconfirmed check,
and 2 for invalid options. `--show-paths` includes local paths.
On Windows, a `windows-platform` failure identifies a problem with helper
startup or tool protection. Checks that the failure prevented stay unconfirmed.
If the command starts on a Node version the startup check can refuse, `--json`
reports the failed runtime check without running the native tools.

On Windows, Win32 launch error 4551 means an Application Control policy
blocked the launch. The number alone does not identify Smart App Control as
the policy. Node can report `UNKNOWN` or `-4094` for a failed native launch;
neither supplies the original Windows reason. To investigate a suspected
policy block, open **Event Viewer → Applications and Services Logs →
Microsoft → Windows → CodeIntegrity → Operational**. Find event 3077 for
the failed launch and check its `PolicyName` or `PolicyId`.
See [Microsoft's Application Control troubleshooting guide](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/app-control-for-business/operations/appcontrol-debugging-and-troubleshooting).

### Verify installed CLI bytes

`doctor` checks runtime health. For an npm installation, use
`image-files-to-pdf --version` to identify the matching release and
[verify its tarball](README.md#verify-a-download). Compare the SHA-256 of
`Image-Files-to-PDF.cjs` in the verified archive's `package` directory with
the SHA-256 of the installed file. Find the installed file in
`image-files-to-pdf` under the directory printed by `npm root -g`. If you
installed with `--prefix`, pass that same prefix to `npm root -g`.

### Source refusals

The [source and color rules](README.md#images-and-pdfs) apply to both
interfaces. The engine verifies raster signatures and source structure before
using header-tool results. Unsupported JPEG coding produces
`unsupported-jpeg-coding`. Decoder warnings that libvips reports count as damage.

Structural inspection refuses an image when it reaches the applicable limit
before completing its safety check. JPEG uses `jpeg-header-budget` at 4,096
header records, including fill bytes and the start of scan. It uses
`jpeg-scan-budget` at 4,096 scan-structure records and `jpeg-fill-budget`
above 4,096 fill bytes between post-scan markers. WebP and HEIF/AVIF use
`webp-chunk-budget` and `heif-box-budget` at 4,096 chunks or boxes.
PNG uses `png-chunk-budget` at 131,072 chunks.

## Machine interface

Use the dedicated JSON interface from scripts. The running command exposes its
request and result schemas. It accepts request schema v3 with
`contract: "image-files-to-pdf/request/page-layout"` and emits result schema v4
with `contract: "image-files-to-pdf/result/page-evidence"`. Validate both
`schemaVersion` and `contract` at each boundary. Get the schemas from the same
executable that will run the request. `machine --help`, `machine -h`, and
`machine help` show text help.

```sh
image-files-to-pdf machine schema request
image-files-to-pdf machine schema result
```

### Request file

A request is one UTF-8 JSON object with an optional leading BOM and at most
1 MiB of input.
Surrounding whitespace is allowed. Duplicate keys, malformed UTF-8 or JSON,
unknown fields, unsupported versions, missing or unsupported contract identifiers, and wrong types are refused. An unreadable request file or terminal used as stdin produces `invalid-request` and exit 2. Stop can interrupt a pipe read.

Save this example as `request.json` next to the two JPEGs from the
[first conversion](#first-conversion). Adjust the paths to your own files.
The output directory must exist and `machine-photos.pdf` must be unused.

```json
{
  "schemaVersion": 3,
  "contract": "image-files-to-pdf/request/page-layout",
  "inputs": ["front.jpg", "rear.jpg"],
  "destination": {"kind": "file", "path": "machine-photos.pdf"},
  "order": "given",
  "settings": { "marginPercent": "5" }
}
```

Use a regular request file in any supported shell:

```sh
image-files-to-pdf machine plan --request request.json
image-files-to-pdf machine convert --request request.json
```

In a POSIX shell, use this alternative to send the request to standard input
and save the receipt to a file. If the previous conversion already saved a
PDF, change the destination in `request.json` before running it again.

```sh
image-files-to-pdf machine convert --request - < request.json > receipt.json
```

On Windows, use `--request request.json` rather than a text pipeline.
Windows PowerShell 5.1's text pipeline can replace non-ASCII request
characters, and its default `>` writes UTF-16LE. PowerShell 7.4 or later can
redirect native stdout as bytes. Read the exit status immediately after the
command: `$LASTEXITCODE` in PowerShell, `%ERRORLEVEL%` in Command Prompt, or
`$?` in a POSIX shell. See the
[PowerShell redirection documentation](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection#redirecting-output-from-native-commands).

Example requests cover [combined output](examples/combined.request.json),
[separate outputs](examples/separate.request.json), and
[automatic placement](examples/beside-sources.request.json).

Other destinations use `{"kind":"directory","path":"materials/converted"}`
or `{"kind":"beside-sources","mode":"combined"}`.
Beside-source placement requires `mode` and accepts `timestamp` only with
`"combined"`. An exact PDF file implies combined output. An existing output
directory implies separate PDFs. Optional `settings`, `order`, `recursive`
and `allowPartial` follow the rules above. Machine `settings` contains only
page rendering fields; choosing `Custom` or `actual-size` requires the
corresponding dimensions or density in that object. For an exact file
destination, the schema accepts a `file://` prefix or checks for a nonempty
filename stem followed by `.pdf` in any letter case. The lexical check recognizes forward
slashes as separators. A backslash can be a POSIX filename byte or a Windows
separator. The runtime resolves the destination and checks the decoded
basename, filename limit, local URL authority, platform path rules and filesystem.
A structurally valid platform-specific path or file URL can therefore be
refused. The runtime also validates calendar dates. A request has no effect on
Finder preferences. Destination validation names the offending field. Setup
issues can carry the environment variable, path and filesystem class, or the
executable and its check cause. Check causes distinguish `missing`,
`not-executable`, `not-started`, `timed-out`, `unrecognized-output`, `too-old`
and `failed`.
The `too-old` cause includes the detected and minimum releases. When conversion
setup confirms that `vips` lacks ICC color management, it returns exit 3 and
reports `params.cause: "failed"` with `params.capability: "icc-color-management"`.
The issue gives the selected executable in `params.path` for automatic
discovery or in `params.value` with `params.variable` for a CLI override.
Raw native messages and tool output appear in diagnostics.

### Results

Each handled machine operation writes one newline-terminated JSON result.
Its `toolVersion` is the product version printed by `--version`.
`provenance` records the build identifier, running Node version, and results
of tool probes that ran. A version string identifies what the tool reported;
the probes test specific capabilities on this invocation. Both plan
and convert have top-level selection arrays. A plan includes destination
intent and effective page settings. A conversion receipt reports destination
and effective page settings together once execution starts. Before execution,
both fields are null. The result names the parsed `operation` as `plan` or
`convert`. Usage errors without a recognized operation use `operation: null`
and omit plan and conversion fields.

| Field | Contents |
| --- | --- |
| `duplicates` | `{path, admitted, kind}` maps a repeated selection to its first occurrence. |
| `skipped` | `{path, code}` identifies a folder entry skipped as `hidden`, `link`, `package`, `unsupported-format` or `recursion-disabled`. Hidden takes precedence. |
| `rejected` | Refused entries with a code and reason. `changed` or `missing` tracks source changes after selection. `unknown` identifies an unclassified libvips read failure. |

For `kind: "image"`, `admitted` is the path of the first admitted image
identity. For `kind: "folder"`, `admitted` is the path of the first folder
selection considered, even if it yielded no admitted images or was refused.
Repeated folders are recorded once per repeated operand.

These arrays describe decisions made in that operation. Early failures and
Stop may leave some entries unexamined. Empty arrays mean no such decisions
were recorded. Duplicates and skips are informational, so exit 0 means the
admitted selection completed. If every supplied operand must appear in the
PDFs, use explicit files and check the conversion's confirmed source lists
and omission arrays. A separate advisory plan can differ if sources change.

A plan contains effective settings, ordered documents and destination intent,
or `plan: null` if planning did not produce a description. Each planned
document has `sources` and a `target` object with `kind`, `path` and `occupancy`.
A conversion's
`settings` is null until execution starts and then preserves the complete
normalized settings passed to execution. Confirmed saved and recovered
documents always have settings. Conversions also carry ordered document
outcomes and monotonic integer `elapsedMs` when timed. It measures conversion
work from start to receipt, including setup and source inspection, while excluding
time spent waiting for the user in Finder review, settings and preview. Each document identifies its
sources, prepared pages and `target` with `kind` and `path`. Use `output`
for a confirmed saved path and `recovery` for a verified recovered PDF. A saved
or recovered PDF has at least one prepared page. Failed and canceled work can
have zero. In a saved or recovered PDF, `embeddedSourceMetadata` counts pages
that embed eligible source JPEGs, whether or not a particular image contains
metadata tags. Documents without a confirmed PDF report zero. The human CLI
and Finder show a notice when a PDF embeds eligible source JPEGs.

### Page evidence

`pageFacts` on fresh confirmed outputs contains ordered, zero-based source
indices, PDF point geometry, embedded sample dimensions and depth, and measured
horizontal and vertical ppi. `samplingBounds` gives the maximum sample counts
used during preparation; the embedded raster can be smaller. A thin axis may
need one sample above its resolution ceiling.

`treatment` describes the captured source and preparation, including JPEG
retention or re-encoding. For JPEG, `metadata` compares recognized EXIF and XMP
application markers and comment markers within the primary JPEG stream.
It reports `absent` if neither stream contained a matching marker, `removed`
if the marker is absent from the re-encoded JPEG, and `byte-equal` if the
primary JPEG bytes were kept. GPS and IPTC are always `unknown` in this
evidence, even when the image was re-encoded. Metadata of non-JPEG sources
is also unverified. No metadata values or trailer contents are included.
Recovery after an interrupted earlier invocation cannot report the earlier
preparation history.

For example, a saved document can contain these fields (page evidence omitted):

```json
{
  "state": "saved",
  "sources": ["/materials/source/front.jpg"],
  "target": { "kind": "exact-file", "path": "/materials/converted/annex-photos.pdf" },
  "pages": 1,
  "embeddedSourceMetadata": 1,
  "issues": [],
  "output": "/materials/converted/annex-photos.pdf"
}
```

### Exit status and terminal output

Read the operation and state alongside the exit status. Issues include a
stable code, stage, optional field and parameters. A handled reporting or
shutdown fault is included in the machine result when possible. A broken
result stream or abrupt termination can prevent a complete JSON result.

For the human CLI, readable results and full saved paths go to stdout. A destination that blocks conversion is described in the first stdout line.
Diagnostics and terminal progress go to stderr. Invalid invocations and
settings leave stdout empty. An interactive terminal updates one status line.
With `TERM=dumb`, stderr shows one line per phase change. Redirected
stderr has no progress. Path text
escapes controls and literal escape syntax, and isolates right-to-left text
from surrounding wording. Use the machine result for exact path values when
the display includes escapes or direction marks.

| Exit | Meaning |
| --- | --- |
| `0` | Complete conversion or issue-free plan |
| `1` | Incomplete, stopped, strict selection refusal, occupied target or transport failure |
| `2` | Invalid invocation, request or settings |
| `3` | Required setup unavailable |

Ctrl+C interrupts the running native command. The CLI handles `SIGINT` and
`SIGHUP` on all platforms, `SIGTERM` and `SIGQUIT` on POSIX, and `SIGBREAK` on
Windows. Confirmed PDFs remain saved. Reporting after a terminal closes is
best effort.
For an exact-destination job, require exit 0, state `complete`, and the
requested document confirmed saved. An occupied path after a lost result
cannot identify who created it.

## Names and saving

An explicit file uses its exact basename. An occupied file, directory or link
at that path produces `output-exists`. If another process claims the path after
preflight, the validated PDF follows the [recovery rule](#interrupted-and-failed-saves).
Separate PDFs in a selected folder use sanitized image stems and add a number
after a verified collision. Automatic placement uses the same numbering rule.
Generated stems replace Windows-forbidden characters, C0/C1 controls and
bidirectional formatting controls on every platform.
The filesystem determines which names collide. The advisory `claimHint`
reports `exclusive-create-expected` for
macOS FAT32 and exFAT, and `unknown` when the strategy cannot be predicted.
Writable FAT32 and exFAT volumes can save PDFs on the volume; a new file can
be visible during copying. When an atomic claim is unavailable, including if
staging creation or writing is refused, the engine uses exclusive create for
the final name. Confirmed paths use the observed stored spelling. Machine
document diagnostics record the claim strategy for a confirmed save.

With `--beside-sources`, images found under a selected root are placed in
that root. Explicitly selected files are placed beside the source, and the
first admitted image determines the location for a combined PDF. Combined
PDFs of two or more images use `Images YYYY-MM-DD at HH.MM.SS.pdf`.

### Interrupted and failed saves

When an ordinary save fails, the engine tries to recover the verified PDF to
Downloads under the intended name. When adding a number, it shortens the stem
at a grapheme boundary if needed to fit the [platform filename limit](#input-paths-and-selection).
This applies to every destination kind. If Downloads is unavailable, a verified
PDF can remain in private storage after a failed save. Check the report for the
confirmed saved or recovered path and any pending cleanup.
Stop discards unsaved PDFs when it can verify safe cleanup. A settled unsaved document has state `canceled`
without a `recovery` field. A confirmed output remains `saved`.
On POSIX, saved and recovered PDFs use `0666 & ~umask`.
A `publication-uncertain` issue reports an unconfirmed claim and preserves possible public and private copies for inspection.
A later conversion can validate interrupted work again. It can confirm a save
at the original name or recover the PDF to Downloads. An unavailable
destination or a lookup error can leave recovery or cleanup pending while the
new conversion continues. Unsupported journals and PDFs with unconfirmed
initial validation, an unrecognized writer profile or a conflicting recorded
page count stay private for manual review. A verified current-profile PDF
with an unreadable recovery record can be recovered as `Recovered PDF.pdf`,
with a number added if needed. See the
[interrupted-work and recovery rules](SECURITY.md#interrupted-work-and-recovery).
