# Verification evidence

The [verification contract](QA.md) defines the standing checks. The sections
below record specific runs and earlier observations. A result applies to its
recorded inputs and environment.

## Hosted baseline before the redesign

The [passing pull request run](https://github.com/resoltico/ImageFilesToPDF/actions/runs/46458681939)
for `f18d3d8b26d57b79a33860f7c5e7228f3bc1c4fa` and the
[subsequent push run](https://github.com/resoltico/ImageFilesToPDF/actions/runs/46465865461)
for `e81132428b7ff03b8becb256760965953734ae5c` used the same tree,
`2d6ebb02bcaa3c6c10571c5057b82f6ea3484569`. Its bundle SHA-256 digests were
`7c8609fb39a4873a242f8fb4549d466074f0eedb5c67837c1678f8df9f84064f` for JXA
and `9915ca75dcc8a4fdf63ed1125a7d77cd4f3bd2ddce893e2ecac16508b526e0b0` for CLI.
In the push run, the source, Linux and Windows jobs passed. Both macOS jobs
were canceled before any test steps ran, and the merged native coverage
gate was skipped. The pull request run had passed all required Quality checks.

## Truncated image diagnostics

The same 16-byte PNG prefix produces a VIPS `not enough data` warning on
macOS and Windows (libvips 8.18.7), and `pngload: end of stream` on Debian
(libvips 8.16.1). The truncated TIFF reports a TIFF directory read error on
macOS and Debian. Windows can report `is not a known file format` for the same
TIFF bytes.

## Windows process budget

Windows ARM measurements were 7.13, 7.42 and 9.00 seconds for 20 documents,
with one PowerShell process in each run.

## macOS FAT32 and exFAT

The macOS 27.2.1 arm64 driver returned errno 45 on both filesystems, and both PDF modes recovered
valid PDFs. Successful exclusive rename on a supporting macOS FAT32 driver
remains unverified.

## Cloud Files hydration

On the Windows 11 ARM runner, both synthetic PNG and JPEG placeholders
hydrated on their first fetch, retained their placeholder state and kept
their source bytes.

## Preparation measurements

On macOS 27.2.1 arm64 with Node.js 26.13.1, libvips 8.18.7 and pdfcpu 0.16.4,
a synthetic corpus of 80 distinct 3000 × 2000 PNGs took 36.78 seconds on the
original sequential artifact, 33.95 seconds on the sequential async engine, and
28.68 seconds with bounded concurrent preparation. Each run used combined A4
portrait output at 300 ppi. All three produced the same PDF name and 80 pages in
natural order. Strict validation passed, and Poppler renders matched for every
page.

## npm packing

Two packs of the same commit gave the same SHA-256. The packed CLI matched
the corresponding artifact in `dist/` byte for byte.

## Windows npm launchers

On both Windows architectures, Windows PowerShell 5.1 refused npm's `.ps1`
launcher under the `Restricted` execution policy and ran it under `RemoteSigned`
and `Bypass`. The `.cmd` launcher ran the command, a conversion and a
missing-tool refusal. A console Ctrl+C through the `.cmd` launcher stopped the
run at its checkpoint with a canceled receipt and exit 1 from Node, and
`cmd.exe` exited with status 1 within 3 seconds, without a batch-job prompt.

## npm registry

The staging route still awaits its first release. Version 5.0.0 was published
from its attested release tarball with
the owner's two-factor approval; the registry's copy has the same SHA-1, an
install from the registry ran a conversion on macOS, and npm renders the
README's relative links as links to the GitHub repository.

## Installed Quick Action history

The November 24, 2026 results are historical. On macOS 27.2.1 arm64, the
results recorded in `516f73a` covered selection, settings correction and recall,
keyboard navigation, completion, Stop, Downloads recovery and Show in Finder.
The measured Stop feedback was 184 ms. The results recorded in `1cc4721`
covered engine death during review and progress, helper exit, and reselection
of the remembered Node executable.

On November 30, 2026, ShortcutsMacHelper launched Node and its osascript
child from the earlier JXA committed at `95c90b7`. The running engine matched the
embedded engine byte for byte. The first interaction attempt timed out.
A retry on the same build verified Finder selection, settings correction and
recall, completion, Downloads recovery, and Stop during image preparation.
The 250 ms Stop target and live document-phase labels remain unverified on this
build. Live form fallback and execution on macOS 13.5–14 also remain unverified.

## Local follow-up verification

The December 1, 2026 review used these SHA-256 digests.

```text
47b4e82a2aae3da8648e32f422412741eea4bf3327116bffeda98d7720fe9e8b  Image-Files-to-PDF.jxa
8e8fdb1c524351471f964672161b2cced835688cd7ce3c025c8b1ecfd7539f0a  Image-Files-to-PDF.cjs
```

The macOS arm64 integration and npm suites passed. The paired Finder harness
reselected both destination types and checked for the absence of the PDF
before Create, then checked cancellation and successful publication.
Installed Shortcuts acceptance remains unverified.

The rebuilt CLI passed the Linux arm64 native and npm checks and the
Windows ARM64 warm and four fresh-root publication races. Windows ARM64
also passed the ACL and interruption tests, the serial native suite, and
the npm launcher suite under PowerShell 7.5.4.

On Linux x64, the aggregate run failed in the publication-race harness
with exit 1 and no receipt. An isolated retry passed the exact destination,
schema, stdin and race checks, then timed out during an input-order plan.
The full Linux x64 suite and Windows x64 remain unverified.

The pinned mutation gate reported 96.99% with 242 survivors and seven
uncovered mutants against the 100% threshold. Artifact freshness passed
in a separate invocation.

### CLI diagnostic follow-up

The rebuilt artifacts have these SHA-256 digests.

```text
a9e80eb77e904d67c014292147b3b7365a1ea78493e3b9e3262f91e15437a0a4  Image-Files-to-PDF.jxa
3282df5da62a8dda76907fa67a837961f5ac7923838863cd4e9a16ef6bf5ee7d  Image-Files-to-PDF.cjs
```

On macOS 27.2.1 arm64, the paired JXA engine, CLI redesign and npm
package checks passed. The native Node suite passed 78 tests with 10
platform skips. Its injected serialization fault exited 1 with a stderr
diagnostic and no receipt. Its teardown fault exited 1, preserved the
receipt and sent one stderr diagnostic. Both exercised the rebuilt CLI.
The native CLI suite passed 12 publication races per mode. The volume,
media, Unicode naming and POSIX process checks passed. The repository
suite passed all 1,360 tests with an isolated npm home.

The macOS AppKit form probe failed twice because it did not observe the
native Save to… panel. A standalone `osascript` control that only
initialized `NSSavePanel` also stalled in the constructor for 120
seconds. After the host recovered, the standalone control observed the
panel and the full AppKit probe passed chooser cancellation and retained
focus. The installed Quick Action still needs an exact save,
unchanged-destination consent, cancellation, conflict and focus checks
in an isolated login.

The Linux race harness keeps the publication mode, round and contender in
failures, along with elapsed time, numeric exit status, signal, captured
streams and output entries. On Linux it also samples the child and its
immediate children. The original CLI inputs, concurrency and deadlines
are preserved. The exact-file race and immediate-folder plan collect
equivalent diagnostics.

In the emulated Linux x64 run, a warm exact-file race reached the
90-second harness deadline. One contender was observed with a running
`vips` child, the contender produced an empty receipt stream and the
destination directory stayed empty. A separate exact-file plan was
killed by SIGTERM at its 60-second deadline. The POSIX process check also
reported a 30-second timeout. The last-resort CLI failure handler now
reports exceptions on stderr. These runs did not identify that handler
as the cause of the earlier empty exit, and native Linux x64 remains
unverified. Docker returned HTTP 500 before the focused beside-source
race could restart.

The Linux arm64 container reproduced the empty exit in separate mode.
Both contenders recorded exit 1, no terminating signal and
`killed: true` after roughly 851 seconds of observed wall time.
One still had a `vipsheader` child. The destination listing preserved
the occupied directory and showed two PDFs for the other source. A
synthetic control showed that Node's `execFile` closes both read pipes
on its timeout before delivering SIGTERM. A child that exits 1 after
the signal can therefore leave both streams empty. With the pipes kept
open, the control delivered both late writes. This explains the empty
receipts for the observed deadline case. The reason for the Docker
stall and the original x64 exit remain unverified.

After Docker recovered, Linux arm64 passed the native CLI, redesign,
POSIX process and unprivileged recovery suites on the current digest.
The native Node suite passed 72 tests with 16 platform skips. A
separate unprivileged test refused read-only exact destinations before
work in both modes. The npm install and launcher check passed after
the fixture archive was supplied under its versioned filename.

The emulated native Node run also encountered an incidental runtime
`.cache` directory in the oversized-stdin fixture. The corrected test
checks the case tree and explicit private-state paths and runs the
bundled CLI. It passed on macOS with and without a runtime-cache
control. When the Docker API recovered, emulated Linux x64 passed the
same test and all 24 focused beside-source races. The full emulated
matrix still has failed or incomplete stages, and no native Linux x64
matrix ran.

The previous Windows ARM64 evidence above is tied to its earlier digest.
The disposable ARM64 guest initially failed command-agent staging.
A retry verified the current CLI digest inside the guest, but the
13-minute host command deadline expired before any current test
result was returned. No Windows x64 host or isolated macOS login
for an installed Shortcuts acceptance run was available.

With the repository Node and npm pins, lint, unit coverage and fuzz
passed. The full mutation run scored 97.83% against the required 100%.
It reported 180 survivors, 86 mutant timeouts, zero uncovered mutants
and zero runtime errors. Grammar initialization and invalid schema
compilation now fail inside named TAP tests. Confirmed-PDF retention
after a late execution fault is checked through the real executor.
Artifact freshness passed separately.

### Deadline harness recheck

The CLI and Finder artifact digests above also identify this run. The
beside-source and exact-file race harnesses and the immediate-folder plan
now keep both streams open when sending SIGTERM at the existing deadline.
Expiry is recorded separately from the child exit status. Settlement has
a five-second grace period, followed by forced termination of the owned
child if needed, with bounded pipe drainage. An expired run fails even if
an expected status or valid receipt follows the deadline.

A synthetic child returned exit 1 and a canceled result after SIGTERM.
The harness retained both streams and refused the expired run. A second
child ignored SIGTERM and was reaped after SIGKILL. A control on the
bundled CLI used a real `vipsheader` wrapper that delayed one synthetic
image. At the same three-second deadline, `execFile` discarded both
streams and the replacement retained a schema-valid canceled v1
receipt. The plan created no PDF. The application allows native work to
reach a safe checkpoint before reporting Stop. A longer control that
blocked that checkpoint tested forced termination and produced no receipt.

The 1,365 repository tests and macOS native CLI races, redesign and native
Node suite passed. The native Node suite passed 80 tests with 10 platform
skips. The macOS npm route passed. The paired Finder probe timed out in
the settings fallback on its first run and passed on retry after mutation
testing finished. Linux arm64 passed the native CLI race and redesign stages before
Docker disconnected during the process suite. Docker host logs recorded
shutdown or restart activity. The second launch also lost the daemon, and
neither emulated x64 matrix reached the executable. Docker did not
remain ready long enough for the final supplemental retry. The earlier
focused x64 evidence still applies to its recorded scope. A native Linux
x64 host was unavailable.

A supplemental independent Linux arm64 recheck verified both artifact
digests above and passed the POSIX process suite, unprivileged recovery
and both deadline controls. This completes the checks interrupted on
arm64 in the aggregate run.

The disposable Windows ARM64 guest's command agent failed staging with
unavailable-agent and RPC timeout errors. The earlier Windows test passes
still belong to the digest previously recorded above. The Windows x64
matrix and installed Shortcuts acceptance in an isolated macOS login
remain open.

Pinned lint, unit coverage and fuzz passed. The full mutation gate failed
at 98.41% against 100%, with 132 survivors, 65 timeouts, zero uncovered
mutants and zero runtime errors. Finder destination survivors fell from
28 to 2, workflow survivors from 18 to 11, and settings survivors from 16
to 1. The fake Foundation run loop raised an assertion in a controlled
nonsettling task and still restored observers and SIGPIPE. Finder engine
child timeouts fell from 27 to 4. Some remaining mutants remove polling
work or leave dialogue promises unsettled and still rely on the runner
timeout. Artifact freshness passed separately on the same bytes.

### Detached tool containment

The CLI and Finder artifact digests above also identify this run. On Linux
the test harness starts each supervised command under a dedicated Python
child subreaper. When the CLI exits, detached tools it leaves behind
become children of that supervisor. The supervisor checks that each PID
is a child it can wait on and sends signals through pidfds so a reused
numeric PID cannot redirect cleanup. It reports verified cleanup only
after it has reaped all descendants. The harness fails if cleanup is
unverified or an otherwise timely result needed forced descendant
cleanup. The CLI's stdout and stderr stay separate from supervisor status.

The bundled Linux test kept a detached synthetic `vipsheader` tool busy
past the deadline. The harness returned a failed, escalated run after
the tool had been reaped. An unrelated sibling was still alive. The same
control passed as an unprivileged user. The late-receipt and direct-child
escalation controls also passed. macOS and Windows currently use only
the direct child for escalation and report that detached descendants
are outside this fallback. The macOS control checked that diagnostic.
These changes affect the test harness. The refreshed Linux arm64 POSIX
process suite still verified that a native writer may survive a CLI
crash with its workspace guarded.

All 1,379 repository tests passed. The macOS race and redesign suites
passed, along with 80 native Node tests and 11 platform skips. The full
Linux arm64 matrix passed on the recorded digests, including 75 native
Node tests with 16 skips, the POSIX process suite, unprivileged recovery
and installation of the packed CLI. The latest containment controls
passed separately. A supplemental arm64 rerun stalled after the setup and
damage checks. Its host deadline expired before the additional early-exit
control. Docker initially stopped responding to cleanup, then recovered
and removed the owned container.

Emulated Linux x64 verified the digests and reached combined race round
four. Both contenders expired and returned SIGKILL after escalation.
Their containment status was verified, with no remaining descendant to
terminate. Neither contender produced a receipt or PDF. The elapsed
diagnostic was about 208 seconds per contender against a 90-second
deadline. Read-only Docker diagnostics and the synthetic fixture copy
also timed out. The owned container was stopped when the subsequent
redesign stage stalled. This run establishes a deadline failure and
cleanup outcome under emulation. The cause of the stall remains open.
No native Linux x64 host was available.

The disposable Windows arm64 guest fetched the bootstrap script, then
the guest agent timed out on RPC before tooling or tests ran. The guest
was stopped. Earlier Windows verification remains tied to its recorded
artifact. No Windows x64 host or isolated macOS login was available for
the Windows matrix or the installed Shortcuts acceptance run.

Pinned lint, unit coverage and fuzz passed. The full mutation gate failed
at 99.07% against 100%, with 77 survivors, 55 timeouts, zero uncovered
mutants and zero runtime errors. Compared with 98.41% above, surviving
mutants fell from 16 to 6 in the conversion form, 15 to 5 in admission,
13 to 4 in grammar, 12 to 5 in schemas, 11 to 4 in planning and 11 to 2
in request validation. The workflow fixture now bounds repeated mock
settings requests and workflow timeouts fell from nine to one.
The dialogue tests require pending answers to settle before the next
event-loop turn. Both former dialogue timeouts became test failures for
the mutants. Artifact freshness passed separately on the recorded
digests.

### Affirmative Finder consent

The rebuilt artifacts have these SHA-256 digests.

```text
5688f7ae1eb91cd2926ed8dd761d780a77cd777a5b1420b944fe8d8b32d99804  Image-Files-to-PDF.jxa
d9f4f6164283750752f2549ab21e110cf82f52ae5e0d1438affb310ff0e1b621  Image-Files-to-PDF.cjs
```

The Finder adapter sends Create only for an affirmative decision. It
stops if it receives no valid decision. A real paired-engine probe with
the preview handler removed returned a canceled outcome with no
documents and left the exact target absent. Synthetic unit dialogue
also checks that a declined preview requests another destination.

The macOS and Windows deadline fallback still manages the direct child
only. Forced stalls involving a detached native tool require a disposable
boundary or fixture-specific, ownership-verified cleanup. The macOS
Finder pipe probe signals through a private fixture marker and its
instrumented engine terminates itself. No PID from a file is used to
send a termination signal. The crash probe on POSIX allows its guarded
native writer to survive the CLI long enough to verify that startup
preserves its private workspace. It then releases the writer through
the fixture's own marker and waits for confirmation after the tool
actually finishes.

On macOS arm64, native CLI races, redesign, the 80-test native run
with 11 platform skips, the paired Finder probe, crash-pipe scenarios,
and npm installation passed. The aggregate macOS suite stalled in the
AppKit form probe after its first light-mode snapshots. The owned probe
was stopped. CLI, HDR and filename suites passed when run separately.
The revised POSIX process suite also passed on macOS.

The Linux arm64 matrix verified both digests. Its first native CLI run
expired during the link-refusal scenario and retained the late canceled
receipt with verified containment. The native CLI suite passed on retry.
Redesign, POSIX process checks, native Node tests, unprivileged recovery
and npm installation passed in the first matrix run. A separate run
using the revised fixture reached the stale-workspace check before its
30-second command timeout. It had completed the crash-guard steps.

No native Linux x64 or Windows x64 host was available. The only Windows
arm64 guest previously failed at guest-agent RPC. Those logs remain
separate from these rebuilt artifacts. There was no isolated macOS
login available for installed Quick Action acceptance. The paired
Finder probe is recorded as engine integration evidence.

### Simplified planning and approval

The locally tested redesign artifacts, later committed in `3a5e069`, have
these SHA-256 digests.

```text
773bd3977729cd7e095d8ec2c18679c9b221cd86cce72be7caafb9c34118236c  Image-Files-to-PDF.jxa
252ca1184c09b3326604ebe0f4c3edf0425c5bcbdee15b99a1bff7ed8080f229  Image-Files-to-PDF.cjs
```

Planning uses the selected name namespace and shares the automatic
destination default. The conversion form handles a draft refresh and an
affirmative submit separately. An absent preview decision stops the
engine, and a form preview without its issue list cannot enable Create.
Tests exercise the supported path and refusal boundaries separately.

On macOS arm64, native CLI races, redesign, the 80-test native run
with 11 platform skips, the paired Finder probe, crash-pipe scenarios,
POSIX process checks and npm installation all passed on the current
digests. The probes kept their settings and inputs isolated from the
installed Quick Action. An independent standalone AppKit form probe
also passed on macOS 27.2.1 arm64. A later `npm run test:integration:macos`
rerun completed successfully on that host, including AppKit, the four
crash-pipe scenarios with no residual children, and the npm route. The
earlier aggregate AppKit stall remains recorded above. Installed Quick
Action acceptance remains open.

Local logs include the standalone AppKit probe
(`/tmp/iftp-wx1-pass7-appkit.log`), the successful aggregate
(`/tmp/iftp-final-qualification-macos.log`) and the earlier stalled aggregate
(`/tmp/iftp-finalgate-macos-suite.log`).

The full Linux arm64 matrix passed on the current digests. It covered
native CLI races, redesign, the POSIX process suite, 75 native tests
with 16 platform skips, unprivileged recovery and npm installation.
The prior Linux stall and emulated x64 deadline remain separate
observations. No native Linux x64 or Windows x64 runner was available
locally. The only Windows arm64 guest previously failed at guest-agent
RPC and has no qualifying run on these digests. No isolated macOS
login was available for installed Quick Action acceptance.

All 1,403 repository tests passed. The full pinned quality command,
including artifact freshness, passed at the unchanged 100% threshold.
The local logs are `/tmp/iftp-wx1-pass7-tests.log` and
`/tmp/iftp-finalgate-quality-complete.log`.
Stryker reported 8,238 killed mutants, 41 timeouts, zero survivors, zero
uncovered mutants and zero runtime errors. The last two survivors from
the preceding run were covered by assertions for the JPEG quality
description and the stage of a workspace cleanup fault. A line-scoped
rerun killed both before the final full gate.

The test fixtures bound repeated tool choices, engine polling and
assembly where they can observe the expected interaction. Compared
with the preceding 99.07% full run, timeout counts fell from seven to
one in Finder main, five to one in the engine client, six to five in
completion, and five to two in assembly. The remaining timeouts are
runner outcomes reported separately from assertion failures.
