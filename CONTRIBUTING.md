# Contributing

## Setup and commands

Use the Node pin in `.node-version`; `mise install` reads the matching
`mise.toml` declaration. `package.json` declares the npm pin and minimum engines.
Install npm, then restore the locked development dependencies:

```sh
npm install --global "$(node --print 'require("./package.json").packageManager')"
npm ci --ignore-scripts
```

Keep optional platform packages enabled: the pinned esbuild installation uses
them. No development package is a runtime dependency of the generated JXA.

The `glob` and `minimatch` overrides in `package.json` form a compatible pair and
address GHSA-g3hv-75wg-m249, GHSA-3g3m-2fjr-6pw4, and GHSA-3924-r96c-gp9w. Update
them together and remove them when upstream ESLint and Stryker ranges exclude
the affected versions.
The `qs` override addresses GHSA-6pq8-jhm2-2vcw in `typed-rest-client`; remove it
when the version selected by Stryker no longer requests an affected `qs` version.

| Command | Purpose |
| --- | --- |
| `npm run build` | Regenerate both standalone bundles and their checksum manifest |
| `npm test` | Check the selected npm against the pin and run unit and repository tests |
| `npm run quality` | Check source, repository tests, unit coverage, fuzzing, and artifact freshness |
| `npm run test:mutation` | Run an explicit local mutation diagnostic. GitHub also runs mutation weekly and during release qualification |
| `npm run test:fuzz` | Property tests of trust-boundary parsers at 2,000 cases each; `IFTP_FC_SEED` reproduces a run |
| `npm run test:integration:macos` | Real macOS/backend/filesystem/renderer suites |
| `npm run release` | Local build followed by source quality. Hosted release qualification also requires mutation |

For macOS native integration, put Python 3 (`python3`) on `PATH`, install the
Homebrew tools used by CI, and run the pdfcpu preflight. It checks the minimum
stable version and the stateless PDF validator's image pixel limit.

```sh
brew update
brew install vips pdfcpu qpdf poppler libtiff exiftool
node tools/check-pdfcpu.mjs
```

See [QA.md](QA.md) for verification requirements and live-host checks.
Run `npm test` and the Windows integration suites in a native Windows shell.
Put the usr/bin directory from Git for Windows on PATH ahead of the Windows Bash
alias so the shell syntax tests can open native Windows paths. Run the full
source gate on Linux, macOS or WSL with the respective platform's toolchain.
The hosted source gate requires ShellCheck and actionlint. To require the
same checks locally, install both and set `IFTP_REQUIRE_STATIC_TOOLS=1`.
Commit both generated bundles and checksums alongside source changes that affect them.

## Source and ownership boundaries

- `src/core/` declares portable settings, source and output rules, outcome
  kinds, wording, previews and progress phases. Plan diagnostics group
  destination notes for both CLI and Finder.
- `src/application/` owns admission, planning, consent and finalization through one
  workflow. It sequences conversion, publication and recovery through ports.
  Its monotonic clock excludes the intervals spent awaiting review, settings
  and preview answers.
- `src/backend/` implements conversion operations and owns tool arguments, batch
  mechanics and libvips response parsing.
- `src/engine/` provides Node filesystem, process, platform and workspace ports.
- `src/cli/` owns terminal grammar, path rendering and the versioned machine schemas and results.
  `src/serve/` runs the engine's UTF-8 JSON-lines session.
- `src/finder-wire/` owns the private message grammar, framing and conversation
  states used by Finder and the engine's session adapter.
- `src/finder/` takes a snapshot of Shortcuts or Finder input. The launcher
  hands it to a separate system `/usr/bin/osascript` process. That process
  presents AppKit interfaces, remembers page settings, and invokes the embedded
  engine. Shortcuts returns after it receives the startup acknowledgment.

The production build checks compiled dependencies. It rejects peer adapter
imports and dependencies from the application to the backend. The source gate
checks host globals and nonliteral import specifiers, which lack reliable
compiled edges. The Finder client and engine share one conversation declaration.
The build hashes the ordered production source paths and bytes to pair the client
with its engine. The artifact fingerprint separately identifies the embedded
bytes. Finder writes and verifies a private engine file for each invocation.
It removes the owned file after the child and its pipes settle or when launch
is known to have failed before starting. An uncertain launch can leave its
file in temporary storage.

Finder and the engine exchange bounded UTF-8 JSON lines. Each frame has a
1 MiB byte limit. Individual events can span ordered chunks up to 32 Mi UTF-16
code units. Final reports stream document outcomes before their remaining
details. An outcome-start frame signifies that executable work has closed. The report budgets technical diagnostics separately and marks omissions.
If the connection closes during reporting, Finder preserves every confirmed
path received and marks the result incomplete. Malformed or out-of-turn client
messages end with an incomplete receipt, a `protocol` issue and exit 1. The
request parser and Finder destination drafts share the core destination validator.

The macOS helper reads native package and alias properties and performs
exclusive rename. The Windows helper supplies hidden attributes, drive type,
known Downloads, workspace ACLs, process start times and exclusive move.
Helper lifetimes follow the process and its input stream. Linux needs
no platform helper.
Windows PowerShell invokes the .NET Framework C# compiler with direct Unicode
path arguments and removes its private compilation files after loading the
assembly.

Native helper requests and replies are limited to 8 MiB per frame. macOS
package attributes are joined from bounded batches. Windows refuses a directory
observation if the complete reply exceeds the frame limit. The refusal applies
to that directory and the helper continues serving other branches.

The workspace guard exists before the engine starts a native writer. It stays
until the writer and its streams close. During parallel source work it
covers all active commands, and uncertain settlement leaves the guard in place.
Retention and release follow the artifact rules in `src/core/artifacts.js`.
An adopted unreadable recovery record is replaced with a current record
before publication. Its null page count means structural PDF validation
without an earlier expected count; `src/engine/workspace-journal.js` validates
the durable shape.
Published and recovered paths become authoritative after exclusive claim
and verification of identity, size and stored basename.

Only an exclusive claim in the actual destination namespace allocates a name.
Exclusive-create settlement compares the destination bytes with the verified
private PDF for Stop, failure and dead-workspace adoption. See
[SECURITY.md](SECURITY.md) for the ownership and cleanup rules.
A hard link or exclusive move is preferred. If unsupported, an exclusively
created final file is copied, flushed and verified using its descriptor. Source capture verifies the handle and the named path before and
after copying. Inspection and rendering work from the same private bytes.
Admission distinguishes changes after selection, structural refusals and
header-tool failures using the core refusal codes.
See [SECURITY.md](SECURITY.md) for the file-safety boundary.

## Interface wording

Image Files to PDF and its sibling [Stamp Images](https://github.com/resoltico/StampImages)
are Finder Quick Actions on the same stack, used by the same people, so they share
one set of interface conventions and one document layout. When coordinating a vocabulary change, review both applications. Sibling repository changes require their own authorization.

- Use US English as the source language. Human output uses the selected English
  locale for numeric formatting and falls back to en-US. Machine values are
  locale invariant. Preference domains identify the application. Incompatible
  records use separate keys.
- Selected files are *images*; outputs are *PDFs* (*stamped copies* in the sibling).
  Buttons are `Create`, `Cancel`, `Continue`, `Stop`, `OK`, `Show in Finder`,
  `Details` and `Back`. If saved settings cannot be used, offer `Use Defaults`
  and `Cancel` before opening the form.
- The conversion form keeps **Save to…**, **Beside Sources** and the engine
  preview alongside the page controls. **Create** requires the current
  settings and destination to match an accepted preview. Range hints use an
  en dash and a unit (`72–1,017 ppi` in en-US). Editable numeric values use
  ungrouped digits.
- Selection review: `<N items> in your selection cannot be included.`, then
  `Not included:` with `<name>: <reason sentence>` and `in <folder>`, ending
  `Continue with <N images>?`.
- Completion: `Created …` or `No … was created.`, prefixed `Finished with issues.`
  or `Stopped.`; PDFs saved elsewhere are counted in the headline, and refusals
  agreed to in the review do not add `Finished with issues.`. The detail lists the counts the headline has yet to report, `Saved to:`, failed-only `Could not convert:`, `Saved elsewhere:`
  with one-line causes, `Other issues:`, `Not started`,
  `Not included from your selection:`, `Elapsed:` and, in the dialog only, the
  version. Hidden skips are summarized in human views and preserved in machine results.
  Presentation takes an explicit rendering locale and defaults to en-US for invalid or unsupported locales. `Show in Finder` reveals every saved or recovered PDF. `Details` shows
  `key: value` lines with blank lines between records. `Back` returns to the summary.
- Command line uses separate human and machine transports. Human results go
  to stdout and diagnostics to stderr, with escaped control characters.
  Machine plan and convert emit one schema-versioned result without stack
  keys. Discover the schemas with the installed command. See [HEADLESS.md](HEADLESS.md).

## Tests and build

Tests that inject ports/fixtures belong in `tests/unit/`; tests that inspect the
real checkout belong in `tools/tests/repository/`. Unit test directories follow the outermost
production layer they import (`core`, `backend`, `application`, then `engine`, `cli`, `serve` or `finder`); inner
layer values may serve as fixtures. A repository test enforces placement for
`require()`, `require.resolve()` and dynamic `import()`. Mutation testing runs unit files. All
production sources and applicable build rules must remain discoverable by their
gates. Unit coverage and the hosted mutation campaigns both require 100% for the unit scope in the
[coverage scope declaration](tools/pure-modules.mjs): pure modules, the Finder
action and its Shortcuts entry. Finder tests use the fakes in `tests/unit/ports`. The
engine, command line and serve modules that use native I/O require line and
function coverage, both outcomes of instrumented decisions, and coverage of
V8-observed branch ranges across the declared producers. [QA.md](QA.md#automated-gates)
describes the scope and the controls for missing evidence. Tests in
`tests/native/` (`npm run test:native`) run the real processes
and filesystem on each platform; a mock may inject only a fault the platform
cannot produce on cue, such as a race or a device error, and the macOS and
Windows helpers may be stand-ins where a test is about what they answer. Keep
behavioral expectations independent of implementation calculations.

ESLint uses `js.configs.all`; exceptions and tuned rules are justified in
`tools/eslint/rules.mjs`. Group modules by responsibility and lifetime, respecting
the active ESLint limits: 25 statements, 80 lines per function, 400 lines per
module and four parameters. Split by responsibility, not implementation order.

Normalization writes private `.v` intermediates for operations that need a
separate raster, such as flattening transparency and converting HDR PNG colors.
The final PNG preserves the normalized sample depth. JPEG re-encoding uses the
quality setting. Eligible pass-through JPEGs retain the primary stream through
its end-of-image marker. See [embedded image metadata](SECURITY.md#embedded-image-metadata).

`tools/scoped-bundle.mjs` uses the pinned esbuild to build both distributions.
The Finder JXA bundle exports `run(input, parameters)` to Shortcuts. It embeds
the JXA interface, which embeds the Node engine. Both JXA programs target
Safari 16.6 JavaScriptCore on the macOS 13.5 floor
(`tools/finder-floor.mjs`). The Finder and CLI require Node.js 26.15.1 or later. The CLI
preamble checks the runtime before parsing the Node bundle, whose external
imports are limited to Node built-ins. The two artifacts
have a shared checksum manifest.

Native JXA probes import production modules through `tools/build-probe.mjs`.
The terminal tests invoke an explicit CJS input and validate its PDFs independently.
The default is the checkout's committed CLI. Source coverage selects a
temporary runner. Release tests select the downloaded candidate.
Tests use owned fixtures, temporary workspaces and test-only tool overrides.
See the native test commands and required environments in [QA.md](QA.md).

Qualify build/toolchain changes with independent clean Linux/macOS restores and
compare bytes.

`package.json` owns the product's name, version, project address and Node
floor (`engines.node`, written `>=x.y.z`). `src/core/product.js` reads them
from it, and a bundle carries only those fields, so a development change to the
manifest does not change what ships. Where the data lives is a separate fact,
owned by `src/core/data-locations.js`.

CI tests the toolchain floors described in the [verification matrix](QA.md#native-platform-matrix).
`.node-version`, `mise.toml` and the Linux test image run the Node floor
itself. Linux CI builds the libvips floor (`MINIMUM_VIPS_VERSION`) from
upstream source. Windows uses a pinned libvips build for its supported architectures.
Linux and Windows CI also pin the independent PDF validator qualified by
`tools/check-pdfcpu.mjs`; it is a QA tool.
Run fixture-bearing unit tests through `npm test` or `npm run test:unit`, and
mutation tests through `npm run test:mutation`. Their runners own and remove
worker temporary files, including after interrupted workers. A direct test or
Stryker run without an owned temporary directory refuses to create fixtures.
`packageManager` pins npm and `engines.npm` holds installs to it.
`tools/lint/consistency.mjs` holds these, and every floor the documents state,
to their owners. Homebrew on macOS CI stays unpinned, as a compatibility probe.

## Documentation and releases

Keep Finder guidance and the interface comparison in [README.md](README.md),
CLI operation and the machine contract in
[HEADLESS.md](HEADLESS.md), verification in [QA.md](QA.md), and security boundaries
in [SECURITY.md](SECURITY.md). `INSTALL.txt` is a plain-text release asset; retain
its version heading, installation and removal instructions, and absolute links
to the corresponding release's guides.
Keep operational docs about supported current behavior. Store run-specific logs,
artifact hashes, audit narratives and superseded evidence outside these guides.

`tools/banner.mjs` derives version, repository and license notices from metadata
and refuses a license other than `AGPL-3.0-only`, which its notice states.
First-party source, tests, tools and docs are covered by the canonical root
`LICENSE` (`AGPL-3.0-only`). Preserve third-party notices. Each generated artifact retains
its license and corresponding-source notice, and releases include the complete
license.

Release publication requires separate authorization. Prepare one release
commit with the version declarations, rebuilt distribution and dated changelog
section. Leave an empty `Unreleased` heading for subsequent work. Use the exact
commit on `main` when dispatching the [release workflow](.github/workflows/release.yml).
Supply the matching `v<version>` tag and full commit SHA. The workflow qualifies
the candidate before it creates the tag.

Release qualification includes mutation, source quality, native artifact
tests, and merged native coverage. The jobs qualify one prepared candidate and
verify its digest at each handoff.

If GitHub cannot assign the macOS runner, or a native coverage producer is
interrupted, rerun the affected job in the same Release run with
`gh run rerun --job JOB_ID`. The macOS job is **Qualify the release candidate
on macOS**; rerunning it repeats both artifact tests and coverage. The coverage
gate verifies the retained records from the original successful producer
executions. Rerun a producer if its coverage artifact is missing or expired.
This recovery uses the original prepared candidate by artifact ID and digest,
and the completed mutation campaign from its own single attempt.

If the candidate artifact is unavailable, the mutation campaign was incomplete,
or another qualification job failed transiently, rerun the entire workflow.
When fixing a qualification failure, keep the planned version and dispatch the
workflow for the corrected commit on `main`.

After qualification succeeds, the workflow attests the candidate,
creates the immutable tag, and publishes its artifacts. If publication fails
after qualification, rerun the failed publication jobs. They reuse the
qualified candidate by artifact ID.

When `NPM_TRUSTED_PUBLISHING` is `enabled`, the workflow stages the same
tarball on npm after the GitHub release is public. A package maintainer reviews
and approves the staged version with two-factor authentication. Verify the
public GitHub tag and npm dist-tag. Verify the downloaded tarball from each
service against the candidate digest. [npm staged publishing](https://docs.npmjs.com/staged-publishing/)

Set up the npm trusted publisher close to a release. npm expires a new connection
if its first publish does not succeed within two days. If staging fails with
`E401`, check the connection status in the npm package settings. Replace an
expired connection with a stage-only connection for the same workflow. If the
GitHub release succeeded, rerun the failed jobs on the existing release run and
approve the staged version after npm's automated review. [npm trusted publisher expiry](https://docs.npmjs.com/trusted-publishers/#trusted-publisher-configuration-expiry)

Release notes are extracted from `CHANGELOG.md`. Follow its writing rules in
`AGENTS.md`. Keep the changelog as the single source for the public release summary.

## Contribution terms

By submitting a contribution (code, documentation, tests or other material) to
this repository, you:

- confirm that you wrote it or otherwise have the right to submit it on these
  terms;
- license it to everyone under this repository's public license,
  `AGPL-3.0-only`; and
- also grant Ervins Strauhmanis a perpetual, worldwide, non-exclusive,
  royalty-free, irrevocable license to use, reproduce, modify, distribute and
  sublicense it, and to license it under other terms, including the commercial
  terms described in [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md).

You keep the copyright in your contribution. Do not submit material you cannot
license on these terms; third-party components keep their own licenses. Each
pull request confirms these terms with the checkbox in its template.
