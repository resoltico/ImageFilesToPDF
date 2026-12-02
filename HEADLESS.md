# Command line

Install Node.js 26.13.1 or later, libvips (`vips` and `vipsheader`), and stable
pdfcpu 0.16.4 or later as described below, then install the
`image-files-to-pdf` command with npm, which comes with Node.js:

```sh
npm install -g image-files-to-pdf
```

Update with `npm install -g image-files-to-pdf@latest` and remove with
`npm uninstall -g image-files-to-pdf`. If npm reports a permission error for a
global install, follow npm's guide to
[resolving EACCES permissions errors](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

Each release also attaches `Image-Files-to-PDF.cjs`, the file npm installs as
the command. It runs as `node Image-Files-to-PDF.cjs` wherever the tools are
installed, but npm is the supported install: it puts the command on `PATH`,
adds the Windows launchers, and handles updates and removal.

Tested platforms are listed in [the platform matrix](QA.md#native-platform-matrix).
Other platforms that Node.js supports are expected to work where libvips and
pdfcpu are installed.

## Installing the tools

### macOS

- **Homebrew** supports macOS 15 and later on Apple Silicon. Run
  `brew install node vips pdfcpu`.
- **MacPorts** provides the tools with `sudo port install vips pdfcpu`.
  Use the official Node.js installer while `nodejs26` is at 26.13.0, below
  the 26.13.1 minimum.
- **Upstream** provides a [Node.js installer](https://nodejs.org/en/blog/release/v26.13.1),
  [libvips source and build instructions](https://www.libvips.org/install.html),
  and [pdfcpu binaries](https://github.com/pdfcpu/pdfcpu/releases).

Put the executable directories on `PATH`. The macOS 13.5 Finder floor is
derived from the [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.13.1/BUILDING.md#platform-list).
Finder execution on macOS 13.5–14 has not been tested.

### Linux

Use distribution packages or upstream releases for Node.js 26.13.1 or later,
libvips with the codecs you need, and stable pdfcpu 0.16.4 or later for your
architecture. Put the executable directories on `PATH`.

### Windows

Use upstream installers and binary distributions or a package manager of your
choice. Use Node.js 26.13.1 or later, the libvips **all** distribution with
the codecs you need, and stable pdfcpu 0.16.4 or later for your architecture
or supported emulation. Put the executable directories on `PATH`. The
engine uses the built-in Windows PowerShell 5.1 helper for platform queries.

npm installs a PowerShell and a Command Prompt launcher for the command.
Windows PowerShell's default `Restricted` execution policy refuses the
PowerShell launcher, as it refuses npm's own; PowerShell 7 and the
`RemoteSigned` policy run it. Through the Command Prompt launcher, Ctrl+C stops
the conversion safely and the command exits with status 1.

See [the platform matrix](QA.md#native-platform-matrix) for tested combinations.
For Finder, follow [the shortcut installation instructions](INSTALL.txt).

## Run syntax

Use `convert` to save PDFs and `plan` to inspect the proposed work. Quote
paths with spaces and use `--` before dash-prefixed paths. Options may appear
between ordinary paths and before `--`. Help and version are text.

```sh
image-files-to-pdf convert --output 'materials/converted/annex-photos.pdf' --order given -- materials/source/front.jpg materials/source/rear.jpg
image-files-to-pdf plan 'Trip photos' --mode separate --output-dir converted --recursive
image-files-to-pdf convert --beside-sources -- '-album'
image-files-to-pdf --help
```

Every run needs one destination.

| Option | Placement |
| --- | --- |
| `--output FILE.pdf` | Combined mode. Use a complete filename in an existing directory. |
| `--output-dir DIRECTORY` | Separate mode. Set `--mode separate` and choose an existing directory. |
| `--beside-sources` | Automatic placement and numbered filenames when a name is occupied. |

Relative paths, including paths inside a JSON request, resolve from the
invocation's working directory. Local file URLs support an empty or
`localhost` authority. Windows accepts ordinary relative paths and paths
such as `C:\Photos\a.jpg`. Results use native Windows path separators.
Drive-relative paths, root-relative paths, UNC shares, device namespaces,
alternate data streams and names with trailing dots or spaces are refused.

Folder inputs scan one level by default. Use `--recursive` to include
descendants. Walks skip dot-hidden names, macOS hidden items and Windows
entries with the Hidden attribute, as well as links, packages and files with
unsupported extensions. Explicitly selected hidden images and folders are
assessed individually. The scan checks each selected or discovered directory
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

By default, an input refusal prevents publication. `--allow-partial` permits
saving the admitted images and yields an incomplete result. It still requires
valid settings, setup and destination. Combined mode requires every admitted
page to prepare successfully. Separate PDFs commit independently, so a later
failure can leave earlier confirmed output.

A plan is advisory. It reports effective settings, source order, grouping
and destination intent without making PDFs, probing names in the case tree or
reclaiming workspaces. The human plan lists every effective page setting.
Separate filenames can be provisional. A read-only check reports occupied
provisional candidates as `provisional-output-occupied` diagnostics, or
`provisional-occupancy-unavailable` if the check cannot establish occupancy.
Each diagnostic records its observed candidate in `params.path`. These
diagnostics leave plan status unchanged. Conversion resolves and checks
the final names independently. Windows may
hydrate cloud placeholders during inspection. Conversion rechecks inputs and
destinations and verifies private source captures before rendering.

## Page settings

Page settings use defaults, then values from `--settings FILE`, then explicit
flags. The optional settings file is one UTF-8 JSON object without a BOM or
duplicate keys. It accepts a subset of the fields below and rejects unknown
fields and wrong types. Options are single-use.

| Field | Setting | Flag | Values | CLI default |
| --- | --- | --- | --- | --- |
| `mode` | PDF files | `--mode` | `combined`, `separate` | `combined` |
| `imageMetadata` | Image metadata | `--image-metadata` | `strip`, `preserve` | `strip` |
| `paperSize` | Paper size | `--paper-size` | `A4`, `Letter` | `A4` |
| `orientation` | Orientation | `--orientation` | `Portrait`, `Landscape` | `Portrait` |
| `resolutionLimit` | Maximum resolution | `--resolution-limit` | 72–1017 ppi | 300 |
| `quality` | JPEG quality | `--quality` | 1–100, for JPEG re-encoding | 82 |
| `background` | Page background | `--background` | Six hexadecimal digits with optional `#` | `#FFFFFF` |

With `strip`, source EXIF, GPS, XMP, IPTC and comments are removed from PDF
image payloads. Eligible JPEGs are re-encoded using the JPEG quality setting,
which can change their bytes and appearance. `preserve` embeds eligible
JPEGs byte for byte with their metadata. Images that require normalization
are still encoded without source metadata. See [Images and PDFs](README.md#images-and-pdfs).

Use `--timestamp YYYYMMDD_HHMMSS` only for combined naming beside sources.
The default is the current local time. A single admitted image uses its own
name regardless of the timestamp. Keep `timestamp` outside the page settings.

## Machine interface

Use the dedicated JSON interface from scripts. These commands expose the
installed schemas. Image Files to PDF 6.0.0 accepts request schema v1 and emits
result schema v2. Validate each independently.

```sh
image-files-to-pdf machine schema request
image-files-to-pdf machine schema result
image-files-to-pdf machine plan --request request.json
image-files-to-pdf machine convert --request - < request.json
```

Use `machine convert --request request.json` with a regular file on Windows
as well. PowerShell 7.4+ can redirect native stdout as bytes. Read
`$LASTEXITCODE` or `$?` immediately in the corresponding shell.

A request is one UTF-8 JSON object without a BOM, with at most 1 MiB of input.
Surrounding whitespace is allowed. Duplicate keys, malformed UTF-8 or JSON,
unknown fields, unsupported versions and wrong types are refused. A terminal
used as stdin is refused immediately. Stop can interrupt a pipe read.

```json
{
  "schemaVersion": 1,
  "inputs": [
    "materials/source/front.jpg",
    "materials/source/rear.jpg"
  ],
  "destination": {
    "kind": "file",
    "path": "materials/converted/annex-photos.pdf"
  },
  "order": "given"
}
```

Example requests cover [combined output](examples/combined.request.json),
[separate outputs](examples/separate.request.json), and
[automatic placement](examples/beside-sources.request.json).

Other destinations use `{"kind":"directory","path":"materials/converted"}`
with `"settings":{"mode":"separate"}`, or `{"kind":"beside-sources"}`.
Optional `settings`, `order`, `recursive`, `allowPartial` and `timestamp`
follow the rules above. The request schema checks placement and timestamp
compatibility with the effective PDF mode. For an exact file destination, the
schema accepts a `file://` prefix or checks for a nonempty filename stem
followed by `.pdf` in any letter case. The lexical check recognizes forward
slashes as separators. A backslash can be a POSIX filename byte or a Windows
separator. The runtime resolves the destination and checks the decoded
basename, byte limit, local URL authority, platform path rules and filesystem.
A structurally valid platform-specific path or file URL can therefore be
refused. The runtime also validates calendar dates. A request has no effect on
Finder preferences.

Each handled machine operation writes one newline-terminated JSON result with
`schemaVersion: 2` and `toolVersion`, the product version printed by
`--version`. Both plan and convert have required top-level selection arrays.

| Field | Contents |
| --- | --- |
| `duplicates` | `{path, admitted, kind}` maps a repeated selection to its first occurrence. |
| `skipped` | `{path, code}` identifies a folder entry skipped as `hidden`, `link`, `package`, `unsupported-format` or `recursion-disabled`. Hidden takes precedence. |
| `rejected` | Refused entries and their reasons. Visible unreadable, unexaminable and special entries are refusals. |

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
or `plan: null` if planning did not produce a description. A conversion's
`settings` is null until execution starts and then preserves the complete
normalized settings passed to execution. Confirmed saved and recovered
documents always have settings. Conversions also carry ordered document
outcomes and integer `elapsedMs` when timed. Each document identifies its
sources, prepared pages and intended target. A saved or recovered PDF has at
least one prepared page. Failed and canceled work can have zero. Use `output`
for a confirmed saved path and `recovery` for a verified recovered PDF.

Read the operation and state alongside the exit status. Issues include a
stable code, stage, optional field and parameters. A handled reporting or
shutdown fault is included in the machine result when possible. A broken
result stream or abrupt termination can prevent a complete JSON result.

For the human CLI, readable results and full saved paths go to stdout.
Diagnostics and terminal progress go to stderr. Invalid invocations and
settings leave stdout empty. Redirected output has no progress. Path text
escapes controls and literal escape syntax, and isolates right-to-left text
from surrounding wording. Use the machine result for exact path values when
the display includes escapes or direction marks.

| Exit | Meaning |
| --- | --- |
| `0` | Complete conversion or issue-free plan |
| `1` | Incomplete, stopped, strict selection refusal, occupied target or transport failure |
| `2` | Invalid invocation, request or settings |
| `3` | Required setup unavailable |

Ctrl+C stops processing at a safe checkpoint. Confirmed PDFs remain saved.
A broken stdout or abrupt termination can prevent a result from arriving.
For an exact-destination job, require exit 0, state `complete`, and the
requested document confirmed saved. An occupied path after a lost result
cannot identify who created it.

## Names and saving

Explicit file destinations keep the supplied basename. Separate names use
sanitized image stems and add the source extension where it distinguishes
otherwise equivalent names. A number distinguishes remaining collisions
within the batch. Conversion allocates those names in plan order using the
destination filesystem's actual filename equivalence. Existing entries do
not influence this allocation.

On POSIX systems, an advisory access check can refuse an exact destination
before rendering with `destination-denied`. It does not write a probe or
reserve access. The Windows preflight verifies the parent directory's
identity, and actual publication determines whether its ACL permits the
operation.

An existing file, directory or symlink at an exact target produces
`output-exists`. A known conflict prevents the exact batch from rendering.
A collision at the exclusive write affects only its document in separate
mode. Exact destinations never retry with a different public name or use
Downloads recovery. Where a PDF can be verified after an uncertain failure,
it is kept in a private workspace. The confirmed actual path can reflect
filesystem normalization.

With `--beside-sources`, images found under a selected root are placed in
that root. Explicitly selected files are placed beside the source, and the
first admitted image determines the location for a combined PDF. Combined
PDFs of two or more images use `Images YYYY-MM-DD at HH.MM.SS.pdf`. Automatic
placement retries occupied names with numbers and can recover verified PDFs
to Downloads. See [Security](SECURITY.md#file-safety-boundary).
