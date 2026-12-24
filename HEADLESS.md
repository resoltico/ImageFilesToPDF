# Command line

## Install the command

Install Node.js 26.15.1 or later. The upstream Node.js installer includes npm.
For conversion, install ICC-capable libvips 8.19.0 or later (`vips` and
`vipsheader`). For advisory planning, you need
only `vipsheader` at the libvips minimum and a writable system temporary
directory in addition to Node.js. See [tool setup](#installing-the-tools).

Install the published CLI from [npm](https://www.npmjs.com/package/image-files-to-pdf).

```sh
npm install -g image-files-to-pdf
image-files-to-pdf --version
```

To install a specific [GitHub release](https://github.com/resoltico/ImageFilesToPDF/releases),
[verify](README.md#verify-a-download) its tarball and run
`npm install -g ./image-files-to-pdf-8.0.0.tgz` from the download directory,
using the actual tarball name. Remove either npm installation with
`npm uninstall -g image-files-to-pdf`.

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

You can run the verified `Image-Files-to-PDF.cjs` directly with
`node Image-Files-to-PDF.cjs`. Installing with npm puts the command on
`PATH`, adds the Windows launchers, and handles removal.

This guide describes the artifact in this checkout. For an installed release,
consult the guide shipped with the npm package or the source tag for that
release. `image-files-to-pdf --help` and the machine schema commands report
the installed executable's interface. See the [verification matrix](QA.md#native-platform-matrix)
for the required platforms and filesystems.

## Installing the tools

Conversion on macOS, Linux and Windows requires libvips built with Little CMS 2
(LCMS2) for ICC color management, even for images without an embedded profile.
If setup reports that ICC color management is unavailable, install an
ICC-capable build or select one you already have. For example, set
`IMAGE_FILES_TO_PDF_VIPS=/opt/vips/bin/vips` to use that executable in the CLI.
Set `IMAGE_FILES_TO_PDF_VIPSHEADER` to select a `vipsheader` executable.
In Finder, choose the executable when prompted.

### macOS

- **Homebrew** supports macOS 15 and later on Apple Silicon. Run
  `brew install node vips`.
- **MacPorts** offers Node.js and libvips. See [macOS setup](README.md#macos)
  for checking tool requirements and choosing an installation route. If you
  use the MacPorts Node.js port, install npm separately. [MacPorts nodejs26](https://ports.macports.org/port/nodejs26/details/)
- **Upstream** provides a [Node.js installer](https://nodejs.org/en/blog/release/v26.15.1),
  and [libvips source and build instructions](https://www.libvips.org/install.html).

Put the executable directories on `PATH`.

### Linux

Use distribution packages or upstream releases for Node.js 26.15.1 or later
and ICC-capable libvips 8.19.0 or later. Put the executable directories on
`PATH`.

The base `libvips-tools` packages in [Debian 13](https://packages.debian.org/trixie/libvips-tools)
and [Ubuntu 24.04](https://packages.ubuntu.com/noble/libvips-tools), and the
8.18.0 base package in [Ubuntu 26.04](https://packages.ubuntu.com/resolute/libvips-tools),
are below the required version. Security backports alone do not establish
8.19.0 or PNG `cICP` support. Use a qualifying ICC-capable build or build
libvips from upstream source. Install `liblcms2-dev` before configuring Meson
and pass `-Dlcms=enabled` so configuration fails if LCMS2 is missing.

### Windows

Use upstream installers and binary distributions or a package manager of your
choice. Use Node.js 26.15.1 or later and the ICC-capable libvips **all**
distribution for your architecture. Put the executable directories on `PATH`. The
engine uses the built-in Windows PowerShell 5.1 helper for platform queries.

npm installs `.ps1` and `.cmd` launchers. Use `image-files-to-pdf.cmd` in
PowerShell if its execution policy blocks the `.ps1` launcher. On a Windows
console, Ctrl+C stops conversion through the `.cmd` launcher and returns exit 1.

### Codec requirements

Install the codecs for the formats you convert. PNG inputs with supported
HDR or SDR `cICP` signals require a libvips build that reads those signals.

HEIC, HEIF and AVIF require libvips built with libheif 1.23.2 or later and
the corresponding decoders. libvips marks the loader untrusted when built
against older libheif versions, and the engine blocks untrusted loaders. The
Windows **all** build may lack an HEVC decoder for HEIC.

For HEIF and AVIF files from untrusted sources, use decoder packages with the
security fixes in upstream libheif 1.23.7 or equivalent vendor fixes. Check
the libheif included with a bundled libvips distribution as well as any
separately installed decoder packages. [libheif security release](https://github.com/strukturag/libheif/releases/tag/v1.23.7) · [Debian security advisory](https://lists.debian.org/debian-security-announce/2026/msg00629.html)

See [the platform matrix](QA.md#native-platform-matrix) for tested combinations.
For Finder, follow [the shortcut installation instructions](INSTALL.txt).

## Run syntax

Use `convert` to save PDFs and `plan` to inspect the proposed work. Quote
paths with spaces and prefix dash-prefixed names with `./`. Options may appear
between ordinary paths and before `--`. Help and version are text. The machine
command also accepts `--help`, `-h` and `help`.

```sh
image-files-to-pdf convert --output 'materials/converted/annex-photos.pdf' --order given -- materials/source/front.jpg materials/source/rear.jpg
image-files-to-pdf plan 'Trip photos' --output-dir converted --recursive
image-files-to-pdf convert --beside-sources ./-album
image-files-to-pdf --help
```

Every run needs one destination.

| Option | Placement |
| --- | --- |
| `--output FILE.pdf` | Combined mode. Use a complete filename in an existing directory. |
| `--output-dir DIRECTORY` | Separate PDFs in an existing directory, with numbering when a name is occupied. |
| `--beside-sources` | Automatic placement and numbered filenames when a name is occupied. |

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
other unsupported syntax are refused by name. Windows measures the 255-unit
filename limit in UTF-16 code units. Other platforms measure it in UTF-8 bytes.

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
and are tried individually during conversion. If a save fails, the engine
tries Downloads for that PDF.

Plans qualify `vipsheader` by checking its version and reading a private PNG
in the system temporary directory before inspecting your images. If setup
cannot use the temporary directory, create a writable local directory and
set `TMPDIR` on macOS or Linux to its path. On Windows, set both `TEMP` and
`TMP` to the same folder. With both variables set, Node uses `TEMP` for the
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
directory and its parents in place.
This temporary-directory requirement also applies to conversion. If a file
blocks the temporary path, the setup error identifies the variable and the
blocking path component.
Windows PowerShell 5.1 compiles the native helper in a private folder there.
The path can contain spaces and Unicode characters. The .NET Framework compiler
also needs room for its own filenames. If compilation fails with a long path,
set both `TEMP` and `TMP` to the same shorter, writable local folder and retry.
On the Windows x64 field host, conversion passed with a 229-UTF-16-unit
temporary path. At 230 units, the tool check could no longer create its
test directory. The helper compiler itself reached its path limit at 241
units.
Plans leave destination names and conversion workspaces untouched. Windows may
hydrate cloud placeholders during source inspection. Conversion qualifies both
libvips tools, rechecks inputs and destinations, and verifies private source
captures before rendering.

An `exact-file` target uses the requested path. An `exact-directory` target
estimates a name in the selected directory. Conversion checks filesystem
equivalence when assigning the batch's final names. An `automatic` target is
the initial beside-source path. Existing filenames can be numbered. If saving fails, the engine tries Downloads. Occupancy is `available`, `occupied` or `unknown` at the time
of observation. Occupied automatic targets and estimated batch names are
advisory. An occupied explicit file is refused. Generated names are candidates and may repeat within a plan.

## Page settings

Page settings use defaults, then values from `--settings FILE`, then explicit
flags. The optional settings file is a UTF-8 JSON envelope, for example
`{"schemaVersion":1,"settings":{"quality":90}}`, with an optional leading BOM
and no duplicate or unknown keys. Wrap an older flat file's object in `settings`
and add `schemaVersion: 1` at the top level. The command leaves the file unchanged.
Print the schema with `image-files-to-pdf machine schema settings`.
Each supplied layer must be valid before precedence applies. Machine requests
still use their own inline `settings` object without an extra envelope.
Options are single-use. Use `--mode` with `--beside-sources` to choose `combined`
(the default) or `separate`. In a machine request, set `destination.mode`.
Supply `--timestamp` in `YYYYMMDD_HHMMSS` form, starting with year `0001`.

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
edge. Use JSON strings for the two presets. Custom paper needs both dimensions
in the same layer. Use integer micrometres in JSON (100 mm is 100000 µm) and
up to three decimal places in millimetre flags. Portrait puts the shorter
edge horizontally; `Auto` chooses orientation per upright image, with squares in portrait. Actual size
requires `physicalPpi` and refuses an image that does not fit. Fill crop
re-encodes the centered crop. The 100 megapixel raster budget may reduce
sampling while preserving the physical placement.

```sh
image-files-to-pdf convert --output photos.pdf --margin-percent 5 photo.jpg
```

Use [the custom-paper settings file](examples/custom-paper.settings.json) as a
starting point for a 100 × 150 mm page with explicit print density. A flag can
replace that density: `--settings custom-paper.settings.json --physical-ppi 600`.

## Diagnose an installation

Run `image-files-to-pdf doctor` to exercise the conversion setup probes in
private scratch. `--plan` tests only the header tool; `--cicp` also checks the
PNG cICP header and native color operation. `--settings FILE` validates a
settings file; `--destination DIRECTORY` observes a readable directory.
The command creates no PDF and does not change settings or recover abandoned
work. Use `--json` for the report and `machine schema doctor` for its schema.
Exit status is 0 for passed checks, 1 for an unhealthy or unconfirmed check,
and 2 for invalid options. `--show-paths` includes local paths.
If the command starts on a Node version the startup check can refuse, `--json`
reports the failed runtime check without running the native tools.

`doctor` reports current runtime health. To verify installed CLI bytes, first
[verify the matching release download](README.md#verify-a-download), then
compare the installed `Image-Files-to-PDF.cjs` with the file of the same name
in the verified npm tarball's `package` directory. Use `npm root -g` with
the installation's prefix to locate the installed package. The downloaded Finder JXA
can also be verified; the installed Shortcuts paste has no equivalent
in-place verification. Finder's engine pairing checks that its two parts
belong together.

The [source and color rules](README.md#images-and-pdfs) apply to both
interfaces. The engine verifies raster signatures and source structure before
using header-tool results. It refuses animated PNG and WebP files and
HEIF/AVIF sequences, including one-frame animations. HEIF files with
competing ordinary metadata and mini-box layouts are also refused.
Unsupported JPEG coding produces `unsupported-jpeg-coding` during admission.
Decoder warnings that libvips reports count as damage. A JPEG can carry
a trailer such as a motion-photo video. Data after its primary end-of-image
marker stays out of the PDF unless it belongs to a verified MPF index.

Structural inspection refuses an image when it reaches the applicable limit
before completing its safety check. JPEG uses `jpeg-header-budget` at 4,096
header records, including fill bytes and the start of scan. It uses
`jpeg-scan-budget` at 4,096 scan-structure records and `jpeg-fill-budget`
above 4,096 fill bytes between post-scan markers. WebP and HEIF/AVIF use
`webp-chunk-budget` and `heif-box-budget` at 4,096 chunks or boxes.
PNG uses `png-chunk-budget` at 131,072 chunks.

With `strip`, source EXIF, GPS, XMP, IPTC and comments are removed from PDF
image payloads. Eligible JPEGs are re-encoded using the JPEG quality setting,
which can change their bytes and appearance. `preserve` embeds eligible
primary JPEG images byte for byte with their metadata. Images that require normalization
are still encoded without source metadata. See [Images and PDFs](README.md#images-and-pdfs).

Use `--timestamp YYYYMMDD_HHMMSS` only for combined naming beside sources.
The default is the current local time. A single admitted image uses its own
name regardless of the timestamp. Keep `timestamp` outside the page settings.

## Machine interface

Use the dedicated JSON interface from scripts. The running command exposes its
request and result schemas. It accepts request schema v3 with
`contract: "image-files-to-pdf/request/page-layout"` and emits result schema v4
with `contract: "image-files-to-pdf/result/page-evidence"`. Validate both
`schemaVersion` and `contract` at each boundary.

Save the example below as `request.json` and set its inputs and destination
to paths on your machine before running a plan or conversion.

```sh
image-files-to-pdf machine schema request
image-files-to-pdf machine schema result
image-files-to-pdf machine plan --request request.json
image-files-to-pdf machine convert --request - < request.json
```

Take the schema and results from the same artifact when testing unreleased
builds. Earlier local v4 candidates used a different result contract identifier.

Use `machine convert --request request.json` with a regular file on Windows.
Windows PowerShell 5.1's default text pipeline can replace non-ASCII request
characters, and its default `>` redirection writes UTF-16LE. PowerShell 7.4 or
later can redirect native stdout as bytes. Read
`$LASTEXITCODE` immediately in PowerShell, `%ERRORLEVEL%` in Command Prompt,
or `$?` in a POSIX shell.
[PowerShell redirection documentation](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection#redirecting-output-from-native-commands)

A request is one UTF-8 JSON object with an optional leading BOM and at most
1 MiB of input.
Surrounding whitespace is allowed. Duplicate keys, malformed UTF-8 or JSON,
unknown fields, unsupported versions, missing or unsupported contract identifiers, and wrong types are refused. An unreadable request file or terminal used as stdin produces `invalid-request` and exit 2. Stop can interrupt a pipe read.

```json
{
  "schemaVersion": 3,
  "contract": "image-files-to-pdf/request/page-layout",
  "inputs": [
    "materials/source/front.jpg",
    "materials/source/rear.jpg"
  ],
  "destination": {
    "kind": "file",
    "path": "materials/converted/annex-photos.pdf"
  },
  "order": "given",
  "settings": { "marginPercent": "5" }
}
```

Example requests cover [combined output](examples/combined.request.json),
[separate outputs](examples/separate.request.json), and
[automatic placement](examples/beside-sources.request.json).

Other destinations use `{"kind":"directory","path":"materials/converted"}`
or `{"kind":"beside-sources","mode":"combined"}`.
Beside-source placement requires `mode` and accepts `timestamp` only with
`"combined"`. An exact PDF file implies combined output. An existing output
directory implies separate PDFs. Optional `settings`, `order`, `recursive`
and `allowPartial` follow the rules above. Machine `settings` contains only
page rendering fields. For an exact file destination, the
schema accepts a `file://` prefix or checks for a nonempty filename stem
followed by `.pdf` in any letter case. The lexical check recognizes forward
slashes as separators. A backslash can be a POSIX filename byte or a Windows
separator. The runtime resolves the destination and checks the decoded
basename, byte limit, local URL authority, platform path rules and filesystem.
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
primary JPEG bytes were kept. Unverified classes are `unknown`, including
individual GPS and IPTC contents and metadata of non-JPEG sources. No metadata
values or trailer contents are included. Recovery after an interrupted earlier
invocation cannot report the earlier preparation history.

For example, one document from a completed conversion can read:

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
A broken stdout or abrupt termination can prevent a result from arriving.
For an exact-destination job, require exit 0, state `complete`, and the
requested document confirmed saved. An occupied path after a lost result
cannot identify who created it.

## Names and saving

An explicit file uses its exact basename. An occupied file, directory or link
at that path produces `output-exists`. If another process claims the path after
preflight, the validated PDF follows the Downloads recovery rule. An explicit
directory stays fixed while
each PDF uses the sanitized image stem and retries with a number after a verified
collision. Automatic placement uses the same numbering rule. Generated stems
replace Windows-forbidden characters, C0/C1 controls and bidirectional
formatting controls on every platform.
An explicit `--output` basename keeps its exact spelling. The filesystem
determines which names collide. Exclusive publication determines whether the
verified parent permits saving. Plans check the target folders without creating
probe files. The advisory `claimHint` reports `exclusive-create-expected` for
macOS FAT32 and exFAT, and `unknown` when the strategy cannot be predicted.
Writable FAT32 and exFAT volumes can save PDFs on the volume; a new file can
be visible during copying. When an atomic claim is unavailable, including if
staging creation or writing is refused, the engine uses exclusive create for
the final name. Confirmed paths use the observed stored spelling. Machine
document diagnostics record the claim strategy for a confirmed save.

When an ordinary save fails, the engine tries to recover the verified PDF to
Downloads under the intended name. When adding a number, it shortens the stem
at a grapheme boundary if needed to fit the 255-byte filename limit. This
applies to explicit and beside-source destinations. If Downloads is unavailable,
a verified PDF can remain in private storage after a failed save.
Stop discards unsaved PDFs when it can verify safe cleanup. A settled unsaved document has state `canceled`
without a `recovery` field. A confirmed output remains `saved`.
On POSIX, saved and recovered PDFs use `0666 & ~umask`.
A `publication-uncertain` issue reports an unconfirmed claim and preserves possible public and private copies for inspection.
A later conversion can adopt an interrupted workspace and validate its PDF
again before recovering it to Downloads. For exclusive create, it compares the
destination file in the recorded parent with the verified PDF. A complete
match counts as a save at the original destination. A shorter byte prefix is
removed before recovery. Other files are left in place and reported.
Staging cleanup can be reported separately
while the verified PDF is recovered. A private PDF is discarded as corrupt
only when the read-back establishes that the same owned bytes are invalid.
Operational lookup and validation failures defer interrupted recovery while the
new conversion continues. A PDF whose fresh read-back was never confirmed stays
private for manual review, as does a PDF from an unrecognized writer profile or
one whose page count disagrees with the recovery record. Earlier or otherwise
unsupported journal versions stay intact in their original directories.
When a private PDF is absent, any unresolved staging
entries stay recorded until cleanup can finish, including when a destination
is offline or a different volume occupies its path. Plans leave workspaces
untouched. An adopted workspace with an unreadable recovery record can recover
verified current-profile PDFs to Downloads as `Recovered PDF.pdf` with numbering.
The reader checks structure without assuming a count from the unreadable record.

With `--beside-sources`, images found under a selected root are placed in
that root. Explicitly selected files are placed beside the source, and the
first admitted image determines the location for a combined PDF. Combined
PDFs of two or more images use `Images YYYY-MM-DD at HH.MM.SS.pdf`. Automatic
placement retries occupied names with numbers and can recover verified PDFs
to Downloads. See [Security](SECURITY.md#file-safety-boundary).
