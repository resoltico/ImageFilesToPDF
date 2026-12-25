# Verification contract

## Scope and limits

The Finder action requires macOS 13.5 or later and Node.js 26.15.1 or later.
The JXA client has an ES2022 syntax ceiling and targets Safari 16.6, the
JavaScriptCore that macOS 13.5 ships. The compiled Finder graph determines
which sources receive syntax and built-in checks. The embedded engine runs in Node.
The [Node.js platform requirements](https://github.com/nodejs/node/blob/v26.15.1/BUILDING.md#platform-list)
set the macOS floor. Finder execution on macOS 13.5–14 remains unverified. The
MacPorts installation route remains unverified on a host with MacPorts. The CLI
also requires Node.js 26.15.1 or later.

Unit tests establish portable rules, application sequencing and adapter calls.
Native suites establish behavior for the actual generated artifact and host used.
Offscreen form captures cover geometry and rendering. Live acceptance covers
physical keyboard and pointer interaction, Shortcuts permissions, fallback on a
host lacking form capability, and the macOS 13.5 floor. The interactive action
uses an AppKit progress panel with a native Stop button.

## Automated gates

```sh
npm test
npm run quality
npm run test:integration:macos
```

The unit gate checks the selected npm version against `packageManager` before
creating scratch space or discovering tests. Select the pinned executable on
`PATH` or through `npm_execpath`.
Quality CI also runs `npm test` on native Windows with Git for Windows' Bash.
The native engine process-budget test counts helpers from the test process and
can run without administrator privileges.
Run the Windows console Stop and Shim scenarios from an interactive PowerShell
window. Their preflight checks that the console delivers Ctrl+C before starting
conversion. Run the relocated Downloads recovery script only on CI or with a
throwaway account.
Unit fixtures require the temporary directory supplied by the gate; the helper
checks that it is the active `TMPDIR` before creating a fixture. The mutation
runner gives each campaign its own temporary directory and removes it when the
workers finish. Direct unowned invocations refuse to create these fixtures.

`quality` checks syntax, executable registry, host globals, dynamic imports,
toolchain and metadata consistency, document links and settings tables,
ShellCheck and actionlint, ESLint, unit and repository tests, unit coverage,
fuzzing, distribution bytes, and compiled dependency boundaries.
Local lint allows absent static tools unless `IFTP_REQUIRE_STATIC_TOOLS=1`.
The shared PR and tag source gate requires both tools. The repository tests add forbidden imports to isolated
copies and require the production builder to reject peer and application-to-backend dependencies.
On Linux, Stryker needs `ps` for both the repository self-test and mutation
campaigns. Install `procps` when using a minimal Debian environment.
The source gate rejects AppKit globals outside Finder and dynamic imports
that would escape the compiled graph. The test import gate checks both `tests/` and `tools/tests/` and rejects
imports of adapter copies, including unlisted modules in the tooling tree.
Native harnesses may import the declared artifact reader. The export gate checks the importing module and
binding, including declared build and native probe entry points. It never rebuilds first: stale committed output must fail. Use
`npm run build` to regenerate intentionally. Inspect discovered tests and all skips.

Run timing-sensitive native suites separately from other long checks that share
the same host, VM disks or process budget. Check available storage before running
an instrumented suite or a disposable guest. Keep the failed log when a check
hits a deadline, and rerun the affected suite with its original limits on a
quiet host. A retry supplies new evidence for that suite and snapshot.

Machine requests and results use the schemas emitted by the installed
command. Validate real results, early refusals, diagnostics and nested stack
omission. Keep private Finder pairing and message validation independent.

The [coverage scope declaration](tools/pure-modules.mjs) defines the shared
unit coverage and mutation scope: pure modules, the Finder action and its
Shortcuts entry. Both gates run the declared unit test set. Repository tests
run in `npm test` and do not count toward either gate. Unit tests measure Finder
code through the fakes in `tests/unit/ports`. The [unit coverage gate](tools/coverage.mjs)
requires 100% line, branch and function coverage for every file in the scope,
including files missing from Node's lcov report. The mutation gate requires a
Stryker score of 100. Review survivors, uncovered mutants, timeouts and runtime
errors separately. Stryker can report a timeout when its instrumentation hits
an execution limit. Check the report before attributing a timeout to the
runner's wall-clock deadline. A module-load exception before TAP output is a
runtime error. Simplify the code that admits an equivalent mutant. The catalog
tests check issue construction and explicit progress phase identifiers at the
application boundary.

The opt-in local mutation gate (`npm run test:mutation`) independently checks the selected sources, tests,
runner configuration and complete mutant inventory before accepting its score.
It accepts only the optional `--concurrency N` setting. Each run that produces
a report keeps its available outputs and an evidence record in a fresh
`reports/mutation/local-*` directory. Use the directory printed by that run.
Successful runs remove their owned scratch files. An interrupted or
incomplete run supplies no passing verdict.
The baseline verifies that every selected test file executes its tests on the
pinned Node without skips. Hosted verification retains a complete merged report
after a score failure without publishing passing evidence.

The fuzz gate (`npm run test:fuzz`) runs the property tests at 2,000 cases each.
They cover trust-boundary inputs including the serve protocol, the platform
helper's replies, settings values, `/etc/paths`
files, file signatures, `vipsheader` output, timestamps, colours and Windows
path syntax. Any input must yield the declared result or a catalog refusal.
Every test process takes one seed, from `IFTP_FC_SEED` or the commit, which the
unit gates print; mutation campaigns use their own fixed seed. A counterexample
becomes an explicit case before its fix. A malformed protocol or helper line
is refused in the catalog's words; the gate fails if JavaScript's own
`SyntaxError` escapes either decoder. Adapter checks exercise the production artifacts and native tools on
each host.

Unit, coverage and fuzz qualification set their own test selection and report
destinations. An inherited filter, preload or coverage destination cannot
shorten these checks or redirect their evidence. They verify completion for
each discovered file and reject empty runs. Run Node's test runner directly
for a deliberate filtered diagnostic.
Unit coverage also rejects duplicate, truncated, or internally inconsistent
LCOV records.

The native coverage gate requires every in-scope file, executable line, function,
decision outcome and V8-observed branch range. The testing hook records both
outcomes of conditional and loop tests, binary short-circuit expressions and
optional member receivers. For `for…in` and `for…of`, it distinguishes a loop
that runs its body from one that finishes without entering it. For `switch`, it
records each case selected by comparison and fallback after no match, including
when a switch has no default arm. Fall-through does not count as dispatch.
Directory validation checks the selected directory after its optional ancestors.
The engine writer sends each required first packet or frame before streaming any
continuation. The iteration probes measure these optional sequences.
For logical assignments and defaults, a separate
completion counter proves a skipped initializer when completed evaluations
outnumber initializer entries. This can leave an outcome unproven when a
default runs and evaluation subsequently throws. It preserves the protocol,
method receivers, assignment targets, initializer names and argument counts.
The inventory refuses optional chain forms or destructuring defaults that
cannot be instrumented with those guarantees.

A separate pass measures the engine, CLI and serve modules that use native I/O,
excluding their pure modules in the unit scope. The
[coverage matrix](tools/native-matrix.mjs) uses macOS arm64, Linux arm64 and
x86-64, and the Windows arm64 artifact, arguments, cards and console suites.
Windows x86-64 and the packed npm routes provide artifact evidence. The
collector explicitly selects `--source-coverage` for the macOS suite, which
omits the packed npm route.
The preload records the V8 inspector's hash
of each compiled script and binds those hashes to the exact coverage dump.
The gate compares the compiled hash with the candidate's original or
instrumented source before merging ranges. A same-length fixture replacement
with the same URL cannot provide coverage evidence for the candidate.
The negative controls also test a true-only conditional, an uncalled
offset-zero function and a missing in-scope file.

Each producer runs `node tools/native-coverage.mjs collect PRODUCER RUN_DIR`.
The collector requires the exact Node version in `.node-version`, creates a
fresh run directory, fixes the suite commands for
that producer, and records successful completion, Node test counts, and the
completed native CLI cases. Review reported Node skips against the host's
platform conditions before claiming those cases were exercised. The collector
supplies the CLI case set explicitly and clears inherited project and Node
test selectors. The
preload binds each raw V8 proof to the run and qualification snapshot. The
collector verifies those bindings before it writes `coverage.json` in the
run directory.
The snapshot covers source, suites, shared fixtures, bundles, toolchain inputs,
and producer workflows. The merge checks every producer, its suite results,
and the shared snapshot before combining ranges and decision evidence.
The merge requires test results and raw captures from the declared invocation,
including when another invocation used identical source.

For a diagnostic sample, run `source RUNNER` to create the source runner and
its `RUNNER.subject.json`. Set `IFTP_COVERAGE_RUN` to the contents of that
file, set `NODE_V8_COVERAGE` to a new scratch directory, and use the native
coverage preload when invoking the probe. Run `diagnose RAW REPORT RUNNER`
to read the sample. Diagnostic reports cannot qualify a producer.

Successful collection removes temporary raw data after verifying it. Supply
`--keep-raw` when an independent audit needs the original files. A failed
collection retains raw evidence it has available and supplies no producer
record. A non-interactive POSIX collector terminates its test-owned process
group on interruption. A collector attached to a terminal preserves its
normal terminal behavior and signals its direct child. Separately detached
processes and Windows descendants require their own containment.

`tools/eslint/rules.mjs` is the one register of ESLint exceptions: rules off
everywhere, rules off in a named area, and inline directives. Every inline
directive names its rules and gives a `-- reason`; ESLint fails on unused
directives and on any warning. A documented override must resolve outside
the affected range while a dependent still permits an affected version. Workflow
actions are pinned by commit and runner images by name. The source gate reads
workflow YAML to check job and step references and literal runner labels.
The native matrix producer applies the same label policy before emitting
either the artifact or coverage matrix. The source gate checks both modes.
Other runner expressions receive actionlint syntax checks. The gate also
checks composite steps with actionlint and verifies nested action pins. Dependency and
toolchain pins live in package.json, package-lock.json, .node-version and
mise.toml; clean restores use `npm ci --ignore-scripts` with the declared npm
version. Hosted QA uses a private pinned npm installation for each job and
disables the Actions package cache. Its clean dependency restore uses a
temporary npm download cache. Linux native image builds refresh apt layers.

The [Quality workflow](.github/workflows/quality.yml) runs on pull requests,
pushes to `main`, a weekly schedule, and manual dispatch. Source checks use
clean dependency restores. Native artifact jobs exercise the generated bundles
for the run's source tree. Separate native coverage jobs run against the
corresponding source. Local runs provide preflight and diagnostic evidence.
On macOS, one hosted runner executes both suites after `source-quality` passes.
The `macos-coverage` check requires the coverage artifact from the successful
macOS job.
Link to the hosted run and attempt for each candidate when reporting completion
of the recurring matrix. To recover from a macOS cancellation, rerun
`macos-integration` by job ID in the same Quality run. Its downstream checks
reuse retained Linux and Windows coverage from their original successful
executions. The gate checks GitHub job history, archive IDs and digests, and
the coverage report's source binding. If the Mac already passed its artifact
suite and uploaded the checkpoint, a retry can reuse it for the same checkout,
bundle and npm tarball bytes, macOS build and toolchain. A later failed artifact
suite, missing or expired checkpoint, or changed inputs requires the full suite.
Source coverage still runs on the new Mac. Start a new Quality run to test all
stages afresh.

Rerun a coverage producer if its artifact is missing or expired. The Release
coverage gate also supports same-run recovery from verified successful producer
executions; see [release recovery](CONTRIBUTING.md#documentation-and-releases).
Package and release candidate consumers download the producer's exact artifact
ID. Mutation reports must still come from one workflow attempt.

The [Mutation workflow](.github/workflows/mutation.yml) runs weekly on the
default branch and can be dispatched for a candidate branch. Hosted release qualification also calls
it on the merged commit before tagging. It splits whole files among four
Ubuntu ARM64 jobs, each running the full unit test set with the same Stryker
settings. Its verifier independently instruments the full scope and checks
that every report matches the exact inventory, sources, tests, toolchain, and
workflow attempt. The gate requires a score of 100 with zero wall-clock or
unclassified timeouts. Instrumentation hit-limit detections are counted
separately. The workflow retains one merged report. An interrupted or incomplete shard
fails the campaign; rerun the whole workflow to keep reports in one attempt.
Pull requests and default local `npm run quality` do not run mutation.

[Branch protection](https://github.com/resoltico/ImageFilesToPDF/settings/branches)
tracks the required Quality workflow checks on `main`. The top-level
`source-quality` job uses the same source qualification action as the release
workflow. Required checks cover source quality, macOS integration and
coverage, Linux arm64 and x86-64 artifacts and coverage, Windows arm64
artifact, cards, arguments and console checks and their coverage counterparts,
the Windows arm64 npm and x86-64 artifact jobs, and the merged native coverage
gate. `native-cli / package` builds the npm test artifact.
`native-coverage / package` retains its required context and skips all
packaging. GitHub accepts a skipped job for a required check. The active
[ruleset](https://github.com/resoltico/ImageFilesToPDF/rules) also requires
CodeQL results. The release workflow independently reproduces the committed
bundles and qualifies one digest-bound candidate. Native coverage is collected
from the same source and checked against the candidate before publication.
See [release instructions](CONTRIBUTING.md#documentation-and-releases).

## Native platform matrix

| Target | Native tools and filesystem | Required checks |
| --- | --- | --- |
| macOS arm64 | macOS 26 CI and current macOS, local APFS, Homebrew libvips and independent pdfcpu and qpdf validators | Committed Node bundle, APFS variants, a second volume, Apple-only HFS+/FAT/exFAT and JXA native probes |
| Linux arm64 | Debian 13 Docker image at the libvips floor, with HEIF plugins and the PDF validators installed by [the image](tests/integration/linux-native.Dockerfile) | Committed Node bundle on overlay and a distinct tmpfs device, terminal and crash lifecycle, npm route with the image's npm |
| Linux x86-64 | The Debian 13 image with native PDF validators, plus an LCMS-disabled build at the same libvips version | The Linux arm64 checks and the pinned no-LCMS setup and planning check |
| Windows arm64 | Windows 11 ARM runner, NTFS, PowerShell 7, the ARM64 libvips "all" build, native qpdf and x64 pdfcpu under emulation as [the tools script](tests/integration/windows-tools.ps1) pins them | Node from `.node-version`, PowerShell argv and encoding, console Ctrl+C, NTFS ownership and publication, cross-volume NTFS, FAT32 and exFAT publication, npm route and launchers |
| Windows x86-64 | Windows Server 2025 runner, NTFS, PowerShell 7, the x64 libvips "all" build, qpdf and pdfcpu as the tools script pins them | Native CLI suite and npm launchers, PowerShell Unicode arguments and UTF-8 redirection, oversized open-stdin refusal, private workspace ACL and identity, direct-console Ctrl+C |

The pinned Windows variant lacks HEVC. Its negative HEIC case must keep the
source intact and publish no PDF. The Linux variant lacks the Ultra HDR loader.
The HDR and orientation
fixture suite runs on macOS. Additional architectures and filesystem combinations
need their own native evidence. The Windows arm64 artifact job mounts a fresh
NTFS test VHD to verify cross-volume publication. A separate job formats fresh
FAT32 and exFAT VHDs. The console test starts a new console and emits a native
Ctrl+C event to it.

`native-cli.cjs` invokes the committed artifact with strict pdfcpu validation,
qpdf structure and page counts, source-byte checks, occupied names, 12
two-process races for each PDF mode, invalid requests, bad overrides and a
broken receipt stream. Pass `--second-volume` with a directory on another
device to add the cross-volume checks. The Windows matrix schedules the
restricted `cross-volume` and `windows-arguments` case sets explicitly.
`posix-process.py` checks terminal Ctrl+C, a writer surviving SIGKILL, dead idle
reclamation, source replacement and native header-argument batching, using
the Python standard library.

The Linux deadline harness contains and reaps test-owned descendants, including
detached native tools. The macOS and Windows fallback manages the direct child.
Use a disposable containment boundary or ownership-verified cleanup for a
forced stall involving a detached tool on those platforms. The production crash
test intentionally lets a guarded writer survive its CLI long enough to verify
that a later startup preserves its private workspace.

## Truncated image diagnostics

Admission reads the signature through an identity- and version-checked
read-only handle and checks native structure before using header-tool
results. Preparation uses the bytes collected while making the private copy.
Native fixtures require damage codes for structurally incomplete inputs and
the TIFF, JPEG, PNG and WebP truncation cases. The source admission fixtures
also cover arithmetic JPEG, 12-bit JPEG, lossless JPEG, animated AVIF, a
truncated HEIF container, and scans of the added extensions.

## Required native checks

`npm run test:integration:macos` runs the native suites listed below in sequence.
The source-coverage pass omits the artifact-only rows and runs only the direct
source handshake in `finder-pipe.cjs`. Unqualified paths are relative to
`tests/integration/`.

| Script | Coverage |
| --- | --- |
| `macos.sh` | Actual production entry, dimensions, placement, compression, validation and source integrity |
| `background.sh` | Alpha flattening, page background and color-profile behavior |
| `selection.sh` | Folder traversal, overlap, identity, links, packages, explicit selections and refusal codes |
| `publication.sh` | Occupied entries, permissions, ownership and recoverable failures |
| `volumes.sh` | CLI across required APFS and HFS+ test volumes in both modes |
| `cards.sh` | Required FAT32 and exFAT publication in both modes with occupied-name protection and valid PDFs |
| `damaged.sh` | Damaged-source refusal, JPEG entropy warnings in pass-through/re-encode, and combined/separate behavior |
| `form.sh` | Artifact pass only: native AppKit layout and accessibility, conditional controls and draft retention, live edits and Return, Unicode path copying, modal scrolling, Stop feedback and invalid-control rendering in both appearances |
| `cli.sh` | CLI grammar/statuses, settings reader, refusal corpus, unusable header overrides, German caller locale, names, JPEG streams, placement, actual INT/TERM/repeats, HEIC/excluded-loader/FIFO refusals and closed/broken stream integrity |
| `hdr.sh` | Synthetic Ultra HDR in both modes, SDR JPEG streams, ICC conversion, orientations 6/8, damage and unmapped-loader diagnostics |
| `naming.sh` | Case and normalization namespaces, folder aliases, hard links, raw stored-basename bytes, long-name/collision budgets and occupied-name protection on local, APFS, APFSX, HFS+, HFSX, FAT32 and exFAT volumes |
| `staging-recovery.py` | Recovery and staging ownership across detach, remount with a changed device number, and replacement volumes |
| `finder-engine.cjs` | Artifact pass only: macOS osascript client through the embedded engine, package parity, invocation file ownership, tampering, concurrent build identities, executable discovery and persistence, and scripted stepwise settings after an unusable form |
| `finder-launch.cjs` | Artifact pass only: installed-script launcher with a controlled worker, selection handoff, startup acknowledgment, and private descriptor cleanup |
| `finder-pipe.cjs` | Source engine identity handshake in both passes; artifact pass also checks engine SIGKILL during review and progress, exit and stderr diagnostics, restored SIGPIPE state and helper exit |
| `redesign.cjs` | Synthetic exact destination, protected rerun and race, strict inputs, advisory planning, machine schemas and transport, separate naming and extracted JPEG metadata |
| `native-cli.cjs` | Native CLI format, strict PDF, collision race, source integrity and receipt checks |
| `foundations.cjs` | Native path, destination, permission and publication controls |
| `posix-process.py` | Native Stop, crash, writer guard, helper exit, source replacement and argv batching |
| `tests/native/` | Serve and the CLI as real processes, and the engine's adapters on the real filesystem with injected faults; also run on Linux and Windows |
| `npm-route.cjs` | Artifact pass only: packed npm tarball in a private prefix, version, help, machine examples, settings, doctor, recovery, missing-tool refusal and uninstall |

ExifTool edits only synthetic HDR fixture metadata; the action does not use it.

Install the native tools and run the pdfcpu preflight listed in
[CONTRIBUTING.md](CONTRIBUTING.md#setup-and-commands). Volume tests
need permission to create and attach disk images. `volumes.sh`, `cards.sh` and
`naming.sh` fail if a required volume cannot attach. `cards.sh` and
`naming.sh` compare card publication with the native rename probes for free and occupied
destinations. Supported drivers must pass publication and collision checks;
unsupported drivers must leave final names untouched and produce validated
recoveries matching the primitive's error. Unexpected probe errors fail the suite.

Volume cleanup resolves the owned image's current whole device through DiskImages,
including when its mount path is gone. It verifies image detachment after bounded
retries and a forced attempt; unreadable state or a still-attached image fails the
suite and preserves its working directory.

Published PDFs require exact page counts and strict pdfcpu validation; qpdf
structure checks and Poppler rendering and pixel assertions check them
independently of pdfcpu. Derive all eight EXIF orientations from an asymmetric
source and check dimensions and corner positions for each. Source hashes must
remain unchanged.

Probe entrypoints import production modules and are built by
`tools/build-probe.mjs` using the production scoped bundler. Conversion tests invoke the CLI. The
native Finder harness drives the run handler with synthetic inputs and the
actual embedded engine. Use independent fixtures,
expected results and positive controls, and assert that every fault injection ran.

Required lifecycle cases:

- Supported still formats, loader and type checks, animated and multi-image
  refusal, corrupt or unknown metadata, EXIF orientation, ICC profiles, alpha and
  scaling.
- Required header fields use one scalar request when the full header is
  ambiguous. A missing optional field leaves its default, and incomplete
  required responses refuse the image.
- A corrupt compressed TIFF strip reports damage during preparation. Its
  intact counterpart converts.
- A HEIF file with both ordinary image metadata and a mini box is refused
  before a native header read.
- HDR PNG PDF samples follow the CICP signal, including when a fallback ICC
  profile is present. Verify sample depth and opacity independently.
- Strict settings types, unknown fields, timestamp presence, canonical defaults
  and equal results from the form and the command line. Finder retry probes
  verify field highlighting, draft retention, and persistence after acceptance.
- Custom paper dimensions, image placement, actual-size refusal before
  writing, center cropping, and the sampling budget. Check PDF point geometry,
  extracted samples and fresh page evidence against independent expectations.
- Source changes before, during and after capture; inspection and rendering must
  use identical private bytes.
- The writer consumes one prepared raster at a time with at most one 256 KiB
  raster block in flight. Its cross-reference offsets cost 32 bytes per page.
  Native faults exercise short writes, a stalled sink, a rejected write, lost
  close acknowledgement, SIGINT during a write and abrupt engine death.
- The POSIX fixture observes actual header batches for 205 candidates and
  checks the admitted 40-page PDF with qpdf. Independent raster checks inspect
  embedded matte and vector margin separately, verify 16-bit samples and JPEG
  bytes, and check physical rectangles and 105 distinct ordered sources.
- At least 12 two-process publication rounds per mode, with unique actual paths,
  complete valid PDFs and occupied entries preserved.
- Faults at workspace registration, validation, release, disposal and reporting;
  after a confirmed validation, the reported recovery must exist with the validated
  bytes in both modes, including after an earlier separate-mode save.
- Stop before and after a save, including destination reads that fail after Stop.
  Expect a canceled document without a recovery path if the save did not happen.
  A confirmed save remains saved. Unverifiable publication can retain a private
  copy. Inject Stop and process death after exclusive open, during copying and
  after a complete copy on macOS, Linux and Windows. On macOS 27, repeat on real
  FAT32 and exFAT volumes.
  Check retained saved and recovered records, truthful
  not-started work and bounded faults from optional observers.
- Fresh Linux and macOS restores with `npm ci --ignore-scripts`, identical
  generated bytes and actual JXA execution with Node discovered at an approved absolute path.

Set `IFTP_FORM_PREVIEWS` to an external directory to retain native captures.
Inspect normal, correction, deep-path, multiple-destination and large-detail states
in Aqua and Dark Aqua. Controls and actions must fit within 744 points; complete
variable detail must be selectable and scrollable.

## Platform helpers and recovery

Native command controls use inert processes to verify Stop, deadlines and
cleanup after an abrupt engine exit. They distinguish delayed clean pipe closure
from an output pipe that stays open, while Stop keeps its shorter deadline.
The non-raster admission check witnesses whether a native reader received a source path.

The macOS JPEG regression compares conversion with the installed libvips
`fail-on=warning` result for the synthetic
[decoder warning fixture](tests/integration/fixtures/jpeg-warning-not-forwarded.jpg).
The fixture has extraneous scan data. Some decoder builds accept it silently,
so the check derives the expected refusal from the installed decoder's response.

The engine uses one persistent PowerShell helper on Windows and one persistent
osascript helper on macOS. The Windows process-budget check counts process
starts during a 20-image separate run. Native lifecycle checks cover Ctrl+C,
helper exit and workspace retention
after a forced termination.
Windows native CLI checks cover helper compilation under ASCII and Unicode
temporary paths, a real missing-DLL loader status, wildcard and destination
ACL denials, and isolated recovery for a blocked beside-source save.
The command tests hold Windows job registration beyond the tool's execution
budget, verify that arguments wait for registration, and exercise both the
execution deadline and the helper's separate registration deadline.
On normal Windows shutdown, the engine waits up to five seconds for PowerShell
to exit and close its pipes after EOF. A native test delays that exit past one
second after a completed reply. An unresponsive helper still has a bounded shutdown.

The durable workspace root is `~/Library/Application Support/Image Files to PDF/Workspaces`
on macOS, `${XDG_STATE_HOME:-$HOME/.local/state}/image-files-to-pdf/workspaces`
on Linux, and `%LOCALAPPDATA%\Image Files to PDF\Workspaces` on Windows.
Recovery uses the system Downloads folder under the intended name for every
destination kind when available. Convert can adopt dead workspaces
exclusively, retry validation, and remove recorded staging directories by
identity. Native controls cancel before dispatch and kill the engine after
destination staging opens, including before its identity is recorded. Tests verify
that an unverified stage remains intact, a valid PDF reaches Downloads once, and
cleanup status is reported, including after a staging lookup I/O error. Tests
check a broken PDF header and page tree, a missing candidate with pending
staging, and a valid candidate deferred after an operational lookup or validator
failure. The lookup control verifies that new PDFs are saved during the fault
and the earlier PDF is recovered once after the fault clears. Real HFS+, FAT32,
and exFAT images verify mounted-root cleanup and cleanup after detach and
reattach with an independently observed device-number change. The test crashes
after journaling the complete staging PDF, then verifies the volume UUID and
recorded entries after remount. Additional controls distinguish true absence on
the original volume and preserve an unrelated entry on a replacement volume.
Crash controls replace the staging file before and after the writer records its
identity. Recovery keeps either unrelated occupant while the private PDF is
recovered once. Recovery tests distinguish one adopter from concurrent
conversions and verify that each retained PDF has its own record. A scoped Downloads fault
checks that the new stage stays recorded until cleanup succeeds, including
after the already-cleaned destination goes offline. A paired test leaves
another PDF deferred, checks the pending staging notice, and verifies cleanup
of the recovered candidate after a private-file removal failure. Hard-link
controls cover edited and unchanged public bytes, a replacement private entry,
and an unavailable public name. Tests also remove or replace the public name
while the private bytes remain unchanged, using both a hard link and an
independent copy. Copy controls also truncate or corrupt the public PDF in
place and verify that cleanup resumes when its original bytes are restored. A real
HFS+ published copy also exercises offline, wrong-volume, and changed-device
returns after all staging is settled. Native tests
verify recovery after a late exact-file collision with free and occupied
at-limit Downloads names, including a multibyte boundary. The engine keeps
verified private work when Downloads is absent.
Journal v9 must record `validationPending` before opening the staged PDF for
writing. Interrupt a fresh read-back and check that neither the current run
nor later recovery publishes its closed candidate. An unsupported journal
version must leave its workspace and record intact. A structurally valid
candidate whose page count disagrees with the journal, or whose writer profile
is unknown, must remain private. An unreadable record in an adopted dead
workspace can recover a verified current-profile `staged-*.pdf` to a numbered
`Recovered PDF.pdf` name without assuming a page count. Generated stems must replace
Windows-forbidden characters and C0/C1 controls on every platform; explicit
PDF basenames stay exact.

Linux first tries an exclusive hard link. macOS and Windows can also use
exclusive rename from an owned staging copy. If the atomic primitives report
unsupported, the engine writes through an exclusive-create file handle and
verifies the resulting name and file. Native fault injection exercises that
route on all three platforms, including refused staging creation, file open and file write. The macOS card
tests require publication on real
FAT32 and exFAT volumes, including when FSKit declines both atomic primitives.
Windows also tests both filesystems through its no-replace same-volume move.
The engine compares the final file to the held descriptor because the FAT file
ID can change during a move or after the first write.

The Windows artifact job creates dehydrated PNG and JPEG placeholders through
the Cloud Files API and hydrates them through a local test provider. It checks
the initial and final on-disk data sizes, fetch callbacks, source hashes and
the saved two-page PDF. Windows hydrates confirmed Cloud Files placeholders
before taking the admission snapshot because hydration can change NTFS change
time. Capture still checks the admitted identity, version and image metadata.
OneDrive remains unverified.

## Preparation bounds

The engine starts up to four verified source captures per group, capped by
the available processor count minus one with a minimum of one. Metadata
inspection batches the closed private captures under separate byte and
argument limits. The capture
phase shows no individual filename. During ordered page preparation it shows the
image being encoded, and the PDF phases clear that detail. The engine admits
encoded pages in plan order. The PDF 1.7 writer copies the compressed JPEG
or normalized PNG image data with bounded reads and writes. The decoded
source budget is 1 GiB. Full JPEG verification for passthrough runs one at a
time, independently of overlapping byte capture. Normalization uses one libvips operation at a time
with two libvips workers and a 32 MiB disk threshold. Those settings govern
the raster estimate and working strategy. Process RSS also includes codec
scratch space, pipes, runtime allocations and the operating system.
Scratch, private workspaces, publication staging and Downloads may use
different volumes. The encoded size and decoder scratch are not known upfront,
and quotas or other writers can change available space. Exercise a real
write-time refusal and confirm the verified PDF can still recover when the
recovery volume has room.
The PDF writer guard remains until close is known, including cancellation.
An uncertain writer leaves its guard in place for inspection. The engine reads
back the closed staging file before publication, checking the writer's PDF
profile and comparing fresh pages against the ordered placement and raster
evidence recorded during preparation. Interrupted recovery checks structure and
compares a recorded page count when available. An unrecognized writer profile
or a count conflict remains pending for inspection. Only a conclusive
invalidity finding on the same owned bytes allows discarding a candidate as
invalid. JPEG checks include frame and scan component declarations and a
terminal EOI; the reader does not decode JPEG samples. Flate checks include
exact compressed input consumption, expanded row sizes and PNG row selectors.
The chosen 1017 ppi ceiling is separate from the 100 megapixel cap on each
placed raster (up to 600 MB of RGB16 samples before encoding). Native PNG
normalization removes a completed intermediate after its successor settles.

QA checks published PDFs with strict pdfcpu and with qpdf; a qpdf warning
status fails the check. Native PDF tests extract 16-bit RGB image samples with
qpdf and compare a non-HDR, ICC-tagged Display P3 input against independently
calculated sRGB values. These sample checks provide color evidence separately
from PDF structure and raster framing.
The writer uses the CC0 [Compact ICC Profiles sRGB-v2-micro profile](src/engine/pdf-profile.js)
for backgrounds and proven sRGB image samples. Check its declaration separately
from raster pixels. Qualifying sRGB grayscale PNG samples use a D50 gray
profile with the sRGB transfer; other grayscale uses DeviceGray. No OutputIntent
is written. With four objects per page and six other xref entries including
both ICC profiles, 126 pages fit one 512-entry block and 127 require a second block.

## Setup and runtime refusals

Native CLI tests restrict executable discovery and assert setup receipt shape
and platform-specific installation guide references. The installed POSIX CLI
converts with only Node and both libvips tools on `PATH`; a second run makes a
failing pdfcpu sentinel available and checks that it was never called.
The installed POSIX CLI and the Finder engine harness also recover a real
interrupted publication using only the runtime tools, then validate the
recovered file independently.
The installed POSIX CLI and Finder engine harness exercise older runtimes only
when `IFTP_REJECTED_NODE` lists their executable paths, separated by colons.
Hosted jobs do not supply this list. Use Node.js 26.15.0 for the adjacent
refusal, and supply older lines to extend coverage. For each supplied version,
the CLI must give exit 3 and a schema-valid machine refusal; `doctor --json`
must give exit 1 and the detected version. Finder checks both discovery
adapters against registered and conventional directories, remembered paths,
failed capability probes and reselection.

Plans qualify `vipsheader` against a private PNG before reading user images.
Native tests check a version-only header reader, unavailable temporary
storage, and planning without `vips`. Conversion checks the
bounded thumbnail for the fixed probe's non-interlaced, 1×1 RGB8 PNG header
and its critical chunk layout (IHDR, consecutive IDAT chunks, IEND). It
permits ancillary metadata such as an ICC profile and checks chunk framing
and checksums. Independent PDF tests check pixel colors.

The Linux x86-64 artifact job also builds the same pinned Docker image with
`--build-arg VIPS_LCMS=disabled` and runs `tests/integration/linux-no-lcms.cjs`
against the selected CLI artifact. That check requires a successful plan,
exit 3 with actionable setup guidance from both conversion transports, a
valid machine receipt, and no PDF. The main native image enables LCMS.

Check missing, unrunnable, timed-out, unrecognized, below-minimum and failed
tool probes separately. For unavailable setup directories, check the selected
environment variable and filesystem class. Native Finder tests verify malformed
UTF-8, an unterminated frame and messages out of turn each give exit 1 and
one protocol issue. Check matching destination fields across CLI arguments and
JSON requests, and keep numeric help examples usable across locales.

## npm distribution

`tools/npm-package.mjs` reproduces the committed distribution before deriving
the public manifest from `package.json` and packing the CLI, guides and license.
A valid checksum or version alone does not establish that the launcher matches
the current source. Npm writes into a private directory on the destination
volume. The packer places the tarball at its requested path only after it accepts
the pack report. A failed pack leaves an earlier tarball intact. The
[native CLI workflow](.github/workflows/native-cli.yml) shares one tarball
between its Linux and Windows artifact jobs. Linux uses the npm shipped in
the Node image. The macOS integration suite packs the same committed inputs
locally and installs the resulting tarball into its own private prefix.
The POSIX installed command checks the three [packaged machine requests](HEADLESS.md#machine-interface)
against its request schema, plans and converts them in a synthetic tree, and
checks the receipts against its result schema and the PDFs with independent validators.
For a direct Windows pack, put the pinned npm's `npm.cmd` on `PATH` or set
`npm_execpath` to the pinned installation's `npm-cli.js`. The helper also
uses `npm_execpath` when called from an npm script.

The Windows launcher suite checks conversion through `.cmd` with only Node,
libvips and the system directory on `PATH`. It tests PowerShell execution
policies and Ctrl+C through `.cmd`. It ends its `cmd.exe` child if it continues to hold the
redirected receipt open.

`tools/prepare-candidate.mjs` uses the same reproduced CLI bytes for the
standalone candidate and its tarball. `tools/release-candidate.mjs verify`
checks the prepared files and digest without installed build dependencies.
The canonical packer is the Ubuntu x64 [release build job](.github/workflows/release.yml)
using the upstream Node.js distribution pinned in `.node-version` and npm
pinned in `package.json`. Node builds with a different zlib can
produce different gzip bytes from identical tar contents. Compare inflated
tar bytes when investigating those builds. Release qualification uses the
original compressed bytes and their SHA-256. The release workflow attests
that one tarball and sends it to GitHub and npm staging. See [release publication](CONTRIBUTING.md#documentation-and-releases).

## Exact-destination and stdin checks

Exact-destination checks use generated PNG and PDF fixtures. The native
CLI suite covers the installed schema constraints, exact-target races and
occupied-target refusal on Windows runners as well as POSIX. A successful
conversion initializes the workspace before the warm publication race. On
Windows, four additional combined-mode races use fresh workspace roots and
require a saved PDF
and an `output-exists` result with Downloads recovery when the loser finished a PDF. Native tests verify ACLs, reject existing
nonprivate or reparse roots, and interrupt creation after the filesystem
call to check that the next process can use the private root. The native
CLI tests also hold an oversized stdin writer open and require the child
to exit before EOF. On unprivileged POSIX hosts they use a read-only
directory to verify that plan and conversion refuse known denial before
rendering. Late denial is checked separately by verifying recovery in
Downloads or private retention when Downloads is unavailable.

## Integrated field acceptance

Run the quality and macOS integration commands on the delivered commit.
Record the commit, both bundle digests and the Linux and Windows CI evidence.
Run the field corpus against the built CLI in an isolated home and temporary
directory using synthetic inputs. Compare before and after inventories of the
host's Downloads entries and `iftp-*` temporary directories. After the run,
verify that its native helper processes have exited. Interrupt a test gate
after its workers start and verify that the gate removes its scratch directory.
Count `iftp-request-test-*` folders before and after `npm run quality` and an
explicit `npm run test:mutation`; neither count may grow.

Use inert mismatched input to verify refusal before the image reader. Use
controlled helper stand-ins to verify Stop and engine-death cleanup. Check that
Stop discards unsaved PDFs, keeps confirmed saves, and removes verified partial
claims. On the next conversion, verify that an interrupted run's complete claim
is reported at its destination and that unsaved work is recovered to Downloads.
Verify saved and recovered paths and page counts on disk. Check the original metadata in any
embedded source independently of the reported count.

Use the delivered Finder bundle for the
[installed Quick Action acceptance](#installed-finder-quick-action-acceptance).
Record any keyboard-only or VoiceOver checks still due.

## Installed Finder Quick Action acceptance

Run this manual acceptance before publishing a release that changes the Finder
workflow, installation, permissions, or supported macOS floor.
Run on the affected operating-system versions and installation routes. This
check exercises invocation from Finder through an installed Shortcuts Quick Action.
Hosted macOS CI verifies the launcher, UI process handoff, paired engine, and
native form probes.

Use an isolated macOS login. Install a disposable Quick Action using the
[Finder setup instructions](README.md#install-in-shortcuts) and the complete
candidate JXA. Keep Shortcuts iCloud sync disabled in that login.
Use synthetic inputs and keep personal shortcuts and settings out of the
test. Back up and restore preferences if a local probe uses the product
preference domain.

If testing an upgrade, follow the
[shortcut update instructions](README.md#install-in-shortcuts) and verify that
Shortcuts finishes without a result or an error when the conversion window starts.

In both modes, select **Save to…** and choose an existing folder. Verify the
folder's full absolute path in the form, including its parent directories.
Check the source order and metadata policy in each preview.

- In combined mode, enter a free filename including `.pdf` in the inline
  **PDF filename** field. Select **Preview** and verify the full absolute
  output path, including the exact filename, before selecting **Create**.
  Verify the saved PDF at that path and check its page count. In a separate
  run, enter the name of an occupied file in the same folder. Record its
  SHA-256 before preview, verify the refusal identifies the full absolute
  path and withholds **Create**, then confirm the checksum is unchanged.
- In separate mode, verify the **PDF filename** field is hidden. Check that
  each estimated output path has the intended absolute folder as its parent.
  Select **Create**, then verify each reported PDF is in that folder and
  check its page count. The generated filename may acquire a number if
  a file already occupies the estimated path.

Edit the combined filename after an accepted preview. Verify **Create**
returns to **Preview**, and request a new preview before authorizing output.
In both modes, edit **Minimum margin** after Preview. Verify the explanation
remains visible, the chosen destination stays selected, and **Preview** replaces
**Create**. Request a fresh preview and check the new percentage before
selecting **Create**. On a small supported screen, test keyboard access and
VoiceOver for the margin control, explanation and preview. In the stepwise
fallback, check that the margin choice and effective preview percentage are
also accessible.

On a small supported screen, use the keyboard and VoiceOver to select
**Custom** and verify both dimension fields are reachable and announced with
their units. Select **Actual size** and check **Actual size density** the same
way. Enter invalid values while the controls are active and verify the
explanations are accessible and **Preview** is disabled. Switch to a preset
paper size and **Fit (allow enlargement)**: inactive controls must leave
keyboard navigation, no longer block **Preview**, and keep their draft values
when reactivated. Edit an active field after an accepted preview, confirm that
**Preview** replaces **Create**, and verify the revised dimensions and
placement in the saved PDF. In the stepwise fallback, verify that it prompts
for dimensions and density only when their choices require them.

Switch modes after choosing a destination and verify the explicit destination
is cleared and the preview reflects **Beside Sources**. Cancel the chooser
and check keyboard focus and the retained preview. Cancel the review and check
that no PDF appears.

In separate runs, reselect the current exact destination and reselect
**Beside Sources** when it is already selected. Each action must leave the form
open with its preview and produce no PDF. Confirm that accepted preferences
exclude explicit paths.

The panel applies each accepted change to visible progress regardless of pipe
read boundaries. A brief phase can fall between screen refreshes. For live phase
verification, use an isolated test fixture that keeps each phase observable.
The native form probe posts an AppKit event to check delivery through the
progress panel’s run loop. Physical Stop remains part of installed acceptance.

Check Finder selection and running without files, the
selection review, all page settings and grouping, keyboard navigation, Maximum resolution `1018`,
JPEG quality `101` and background `purple` reported together with other choices
kept, the form note opening at its first line, Preview/Create/Cancel, remembered settings,
visible progress/Stop with disabled “Stopping…” feedback, document-level PDF
phases without an image name, one headline above selectable details, Details then Back,
no Details for a plain Stop,
and Show in Finder revealing every saved and recovered PDF. Repeat with no images,
only refused items and a mixed selection. Test unreadable saved settings, **Use
Defaults**, and **Cancel** retaining the original record. Confirm no text-result files are returned
to Shortcuts.

During a deliberately slow run, measure from a physical click on **Stop**
to the first visible frame showing the disabled **Stopping…** button in the
installed Finder workflow. The interval must be at most 250 milliseconds.
Confirm Shortcuts finishes while the UI process remains active, the UI process
starts Node, and Node starts its macOS platform helper. Check that the run's
three processes have exited after completion and after Stop.

Force an unwritable destination in the installed Finder action and verify the
reported PDF in the system Downloads folder or durable workspace. Test the
form fallback where native form capability is unavailable. Remove disposable test Shortcuts, or
retain a clearly named harness with its inputs for repeatable retesting. Record
a helper access timeout as an unperformed check.

Record this candidate's commit, both bundle SHA-256 digests, the operating-system
build and architecture, and the installation route and login isolation used in
the release preparation record. Include the hosted run link or the local
command, log, or witnessed steps, with outcomes and skips. Identify the base
commit and tested snapshot for uncommitted inputs.

A native Stop test keeps an active POSIX writer alive until the Stop request, then
checks that its host acknowledges settlement. A lost acknowledgement still retains
private work.

## Findings and reports

Check that the machine receipt keeps every skipped entry and that the human
report counts hidden skips. Check source-to-PDF pairs for separate output,
destination and page settings in plans, the first line for a blocked exact
save, and elapsed time including source inspection but excluding waits for
Finder review, settings and preview. Native PDF checks measure
the embedded channel count and sample depth of 8-bit and 16-bit grayscale
images on white, neutral gray and colored mattes.

In Finder, check the Destination row, the capture counter after Create, and
the completion buttons for saved, stopped and failed runs. Technical Details
separates diagnostic records with a blank line.

## Foundations acceptance

Check strict and partial CLI requests and the paired Finder consent workflow with
the same images. Use real directory aliases, missing components before parent
traversals, Arabic-Indic digit runs and a filename with a decomposed grapheme at
the byte limit. Check recorded paths and inspect rendered PDFs independently.

Exercise the actual filesystem for occupied explicit files, generated filename
reuse, cross-volume claims, unwritable source directories, recoveries and
ambiguous acknowledgements. Check every split position of the final Finder
frame with a pending Stop, plus truncated output and abnormal exit. Inspect the
installed package's local contents and documentation links.

Verify the image container and PDF payload independently for MPO, Ultra HDR,
regular JPEG, animation and still formats. Inspect practical platform and codec
skips against the matrix. Use actual V8 output for the offset-zero uncalled
function and called control.
