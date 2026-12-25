# Changelog

## [Unreleased]

### Contributors

- macOS Quality waits for source checks, and macOS qualification runs Finder-only probes once while retaining instrumented source coverage.

## [9.0.0] - 2026-12-25

### Action required

- Upgrade to Node.js 26.15.1 or later for the fix for [CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).
- Review layouts that rely on small images staying at their original size. Images now fit the page at the largest size their aspect ratio allows, without cropping.
- Wrap flat `--settings` files in a version 1 envelope. [Page settings](HEADLESS.md#page-settings)
- Use request v3 and result v4 with the new contract identifiers, effective settings, tool provenance and confirmed page facts. [Machine interface](HEADLESS.md#machine-interface)
- Send `destination.kind` as a string; machine requests reject array-valued destination kinds before writing any output.
- Choose Use Defaults when Finder reports older saved settings, then review your choices before creating PDFs.
- Give CLI plans a writable system temporary directory so they can check that `vipsheader` reads a PNG. [Planning and conversion](HEADLESS.md#run-syntax)
- Remove `IMAGE_FILES_TO_PDF_PDFCPU` from conversion scripts and pdfcpu setup issues from receipt-handling rules. Conversion and recovery verify PDFs without pdfcpu.
- Review retained PDFs manually if they use an older writer profile or recovery journal, or if they pass structural checks but fresh read-back was never confirmed.
- Re-export images with unsupported channel layouts, such as five-band TIFFs, to a supported layout before converting. Planning and conversion now give the same refusal.
- Re-export PNGs with unsupported `cICP` color signaling as sRGB PNG. Planning and conversion refuse encodings the engine cannot interpret.
- Re-export HEIF or AVIF images with identified HDR or unresolved conflicting primary color declarations as SDR sRGB PNG.
- Replace Windows `TEMP` or `TMP` values that use namespaces, streams, or directory names ending in dots or spaces with ordinary folder paths. [Setup](HEADLESS.md#run-syntax)

### Changes

- Choose a 0% or 5% minimum margin in Finder or the CLI. The percentage is measured against the shorter page side and applied equally to every edge. [Settings](README.md#settings)
- Choose A3, A5, Legal or custom paper, per-image auto orientation, fit without enlargement, actual size or centered fill crop.
- Run `doctor` to check an installed CLI's native tools and scratch directory without creating a PDF. [Diagnostics](HEADLESS.md#diagnose-an-installation)
- Confirmed PDF pages in machine receipts include placement, effective ppi, sample bounds and primary JPEG metadata dispositions without metadata values.
- The Windows CLI expands final-component `*` and `?` patterns. Dash-prefixed paths can use a relative prefix across shells and launchers.
- UTF-8 settings and machine requests may start with one byte-order mark.
- PDF backgrounds and qualified RGB and gray rasters carry color profiles. Unqualified gray and unchanged JPEGs keep device color spaces.
- Tagged sRGB gray-alpha images keep a matching sRGB matte on colored pages. Untagged rasters can show a seam in viewers that apply a different device profile.
- Actual Size accepts an exact fit inside the printable area, including at zero margin.
- Finder fits the conversion form within 744 points, applies only active settings, and keeps Destination usable while you correct other fields.
- Finder shows an occupied exact destination before preview details and explains how to enter a decimal point in custom paper dimensions.
- PNG conversion honors supported SDR cICP signals, including Display P3, even when the file contains a conflicting ICC profile.

### Fixed

- Convert linear scRGB TIFF samples to the sRGB transfer before embedding them.
- Preserve eligible JPEGs byte for byte when their fitted size lands exactly at the maximum resolution.
- A source locked by another program reports `in-use` and leaves other eligible PDFs to convert when partial conversion is allowed.
- Windows names the missing folder or the file blocking path traversal, and measures filenames in UTF-16 units.
- Windows distinguishes alternate streams from ambiguous bare colon spellings in inputs, wildcard operands and destinations.
- Windows folder scans refuse reserved names, trailing dots or spaces, and invalid Unicode one entry at a time.
- Windows wildcard operands get individual refusals for unreadable folders or invalid filename patterns.
- Windows accepts quoted PATH directories and reports a platform helper failure separately from the results of tool checks.
- Setup explains a missing Windows DLL or reports the available launch error code and links to the installation guide.
- The Windows helper uses short private compiler paths, accepts Unicode temporary folder names, and waits for the compiler even when PowerShell does not report its exit status.
- Windows setup identifies the existing entry blocking a path configured in `TEMP` or `TMP`.
- Windows setup names the temporary directory and variable when permissions prevent compiler scratch creation.
- Windows identifies an overlong temporary path when the tool check cannot create its scratch directory.
- An empty `TMP` uses `TEMP` for the Windows helper. Setup names the missing path component when a temporary drive is unavailable.
- Windows setup explains how to correct an explicitly empty `TEMP` when `TMP` is unset or empty.
- Windows setup refuses whitespace-only or invalid characters in temporary paths before creating scratch. Either temporary variable now names an unavailable drive.
- The Windows CLI reports an invalid destination before checking temporary-directory setup.
- Machine setup and native timeout receipts preserve their diagnostics and validate against the exported result schema.
- Conversion names the missing decoder when libvips reports an unavailable codec, such as HEVC.
- Windows checks add-file permission for explicit destinations. Each blocked beside-source save can recover to Downloads independently.
- `machine --help` prints usage, and plans with no documents print the refusals without page settings.
- CLI and Finder setup identify the selected libvips executable and give an installation remedy when its build lacks ICC color management.
- CLI plans reject a header tool that reports a supported version but fails to read the setup PNG.
- Conversion setup checks the size, RGB8 header, critical chunks and checksums of the one-pixel PNG it asks libvips to produce.
- JPEGs truncated in a marker length are reported as damaged images.
- The Doctor schema rejects reports whose health flag disagrees with their check statuses.
- Fit and Fill keep embedded samples within the resolution limit on custom paper without changing image placement.

### Contributors

- Restore the refreshed development dependencies with `npm ci --ignore-scripts`. Stryker 10.2.0 also tests bitwise operators.
- Hosted source QA installs checksummed ShellCheck 0.12.0 and actionlint binaries.
- Linux and Windows QA use qpdf 12.4.4 for upstream security fixes.
- The coverage gate rejects incomplete records. Mutation verifies that the baseline executes its tests and retains complete failed reports in CI.
- Windows unit coverage matches file paths in Node's LCOV reports. The Hidden-path fixture uses the spelling recorded on disk.
- macOS qualification requires both cross-volume publication checks and the npm route in artifact mode. Windows x64 checks the pdfcpu validator before testing.
- Quality retries can reuse passed macOS artifact tests within the same run. Release retries can retain verified native coverage from successful producers.
- Run the unit and repository tests on native Windows with Git for Windows' Bash on PATH. The Windows Quality job runs the same tests. [Setup](CONTRIBUTING.md)
- Linux QA checks the pinned libvips build with LCMS disabled. The macOS coverage guard reports an unsuccessful producer or missing artifact ID. [QA](QA.md#automated-gates)

## [8.0.0] - 2026-12-18

### Action required

- Install Node.js 26.15.0 or later before using the CLI or Finder action. [Installation](README.md#installing-the-tools)
- Run any steps that use the PDF after conversion finishes. The Shortcuts action now returns when the conversion interface starts.

### Fixed

- Finder’s forms and final report run in a separate system process to keep them responsive.
- Stop in the Finder progress panel accepts mouse clicks during conversion.
- Finder reports diagnostic failures even when a run is stopped or finds no usable images.
- On Windows, allow the platform helper time to exit after a completed conversion before reporting a shutdown failure.

### Contributors

- Use the Node.js 26.15.0 toolchain and restore the refreshed development dependencies with `npm ci --ignore-scripts`.
- Upgrade the locked development dependencies to pick up the minimatch fix for [GHSA-x3pc-7mcg-p4r2](https://github.com/isaacs/minimatch/security/advisories/GHSA-x3pc-7mcg-p4r2).
- Local and hosted mutation gates reject wall-clock and unclassified timeouts. [QA](QA.md#automated-gates)
- Hosted Quality uses one macOS runner for integration and coverage. Targeted retries reuse verified native coverage from other jobs in the same run. [QA](QA.md#automated-gates)
- Native artifact retries use the package or release candidate from the original upload.

## [7.0.1] - 2026-12-08

### Action required

- Use request v2 with `contract: "image-files-to-pdf/request/destination"` and result v3 with `contract: "image-files-to-pdf/result/destination"`. [Machine interface](HEADLESS.md#machine-interface)
- Move machine grouping and timestamps into `destination`. Read each planned or converted document's `target` instead of its previous destination fields.
- Remove `mode` from CLI settings files and omit `--mode` with `--output` or `--output-dir`. Use `--mode` with `--beside-sources` to choose grouping.
- Handle `operation: null` for unrecognized machine operations and exit 2 for unreadable machine requests.
- Interpret `elapsedMs` as active conversion time, including setup and inspection but excluding time spent choosing settings.
- Replace earlier Finder Quick Actions with the complete JXA. If prompted about older preferences, choose Use Defaults to continue or Cancel to keep them for review.
- Choose Keep in Finder if eligible JPEG metadata is needed. Strip is now the default in Finder.
- Read confirmed output paths for generated names. Images with the same stem now receive numeric suffixes even when their extensions differ.
- Use reported Downloads recovery paths for failed explicit saves. Explicit destinations now use Downloads recovery.
- Use Stop to discard unsaved PDFs. Confirmed saves stay in place.
- Install libvips 8.19.0 or later for decoder fixes including CVE-2026-35590, CVE-2026-35591 and CVE-2026-69242. [Installation](README.md#installing-the-tools)
- Use libvips built with libheif 1.23.2 or later and the required decoders for HEIC, HEIF and AVIF. [Codec requirements](HEADLESS.md#codec-requirements)
- Re-export JPEGs with arithmetic coding, 12-bit samples or lossless JPEG coding as a supported still image.
- Re-export HDR PNGs as sRGB if the decoder cannot read their color signals or the HDR encoding is unsupported. [Images and PDFs](README.md#images-and-pdfs)
- Re-export HEIF files with conflicting ordinary metadata and mini boxes as a single still image in a supported format.
- Use smaller sources when an image is estimated to exceed 1 GiB during decoding or HDR color conversion.
- Export a simpler image if a JPEG, WebP, HEIF, AVIF or PNG exceeds its structural inspection limit. The refusal identifies the limit.

### Changes

- Accept `.jfif`, `.jpe` and `.hif` sources.
- Inspect repeated source identities once per run.
- Normalize and write large PDFs one page at a time.
- Report changed, missing and unreadable sources distinctly.
- Count pages that embed source metadata in machine receipts and mention their PDFs in human reports.
- Salvage a verified PDF from an unreadable recovery record to Downloads as `Recovered PDF.pdf`, with numbering if occupied. An earlier public copy may also exist.
- Check explicit destination folders before rendering and identify missing, non-folder, read-only and unwritable destinations.
- Save to writable FAT32 and exFAT cards even when some save methods are unavailable. A file created in place may be visible during the write.
- Update one progress line on interactive CLI terminals.
- Pair separate PDFs with sources, count hidden skips and explain blocked destinations in human reports.
- Report the reason an executable or setup directory is unusable, including the detected and required tool versions when applicable.
- Qualify only `vipsheader` for CLI plans and all three required tools for conversions.
- Accept genuine U+FFFD in directory scans, UTF-8 machine requests and percent-encoded file URLs.
- Handle terminal hangup and quit signals as Stop.
- Include guidance and examples for the installed version in the npm package.
- Choose the destination in the Finder settings form and show a note for each destination in preview.
- Count captured images in Finder and offer available completion actions.
- Explain refusals, recovery and Stop with next-step guidance shared across Finder and the CLI.

### Fixed

- Accept JPEG trailers without embedding them in PDFs.
- Convert supported HDR PNG colors to standard-range sRGB while preserving sample depth.
- Composite transparency over the chosen matte and preserve transparent grayscale on neutral mattes.
- Retain normalized 16-bit samples in lossless PDF images.
- Report corrupt compressed TIFF pixel data as image damage when the decoder identifies it.
- Preserve the physical proportions of very thin images.
- Resolve ancestor links for source and destination paths and deduplicate folder aliases by identity.
- Sort decimal digits naturally across writing systems.
- Use the outermost selected folder for images it finds, including when a child selection uses another path spelling.
- Replace Windows-forbidden characters and C0/C1 or bidirectional formatting controls in generated names.
- Recover a verified PDF under its intended name whenever Downloads is available, adding collision numbers and shortening stems as needed.
- Restore valid PDFs from interrupted runs once, discard invalid copies and keep unreadable private PDFs eligible for retry.
- Preserve confirmed saves and recovery paths through later source, close, reporting or shutdown faults.
- Report completed interrupted saves at their confirmed destinations and remove only verified partial copies.
- Retry deferred cleanup when Downloads or the destination volume returns and preserve changed destination entries.
- Keep a verified private PDF when its public copy is missing, replaced or no longer matches.
- Allow clean native exits time to drain output without false setup failures.
- Give Windows native tools their full execution budget for the first image inspection.
- Name the file that contains a rejected settings value.
- Refuse a Windows folder whose native listing exceeds the transport limit and continue checking other branches.
- Mark Finder field errors while editing and require consent for the current preview.
- Report Finder protocol failures as incomplete results and preserve final paths already received.

### Security

- Check raster signatures and source structure before invoking image decoders.
- Keep native loader limits enabled for source reads even when the environment sets `VIPS_UNLIMITED`.
- Refuse JPEGs with multiple primary images and detect animations before rendering, including single-frame APNG.
- Refuse directory entries that cannot be represented in UTF-8 without changing their names.
- Reject a Finder engine file that changes before launch and clear the private engine file after confirmed shutdown.
- Keep private work guarded while native writers may still be active.

### Contributors

- Run source and native checks on pull requests and full mutation testing weekly, on demand and before tagging releases.
- Qualify releases against one artifact digest and require complete, same-attempt native coverage and mutation results.
- Restore hosted QA dependencies in clean environments and reject stale bundles when packing.
- Run unit and mutation tests through the repository scripts to qualify npm, own fixture scratch and detect incomplete runs.
- Use minimatch 11.0.11 in development tooling to address GHSA-2mvf-44v5-7m6v.
- Use qpdf 12.4.3 in Windows QA to address GHSA-248r-xqc3-9538 and GHSA-xx67-gh88-599v.

## [6.0.0] - 2026-12-02

- Use `convert` or `plan` with an explicit destination. For JSON, switch scripts to `machine convert` or `machine plan` with request v1 and result v2. See [Command line](HEADLESS.md).
- Move the timestamp out of the settings file. Use `--timestamp` or the top-level machine request field for combined PDFs saved beside sources.
- Read `toolVersion`, duplicates, skips and refusals in machine results. Conversion receipts include intended targets, settings once execution starts, and integer `elapsedMs` when timed.
- CLI folders scan one level unless recursive. Input refusals block publication unless partial conversion is allowed. Given order requires explicit files.
- The CLI strips source image metadata by default and re-encodes eligible JPEGs. Opt into preserve for byte-for-byte embedding. Finder keeps preserve as its default.
- Plans report effective settings, source order and intended paths without writing PDFs or filename probes. A separate-output plan reports occupied provisional names as advice.
- Save to an exact PDF filename or existing output directory. Known exact collisions refuse the request. Beside-source placement keeps automatic naming and Downloads recovery.
- Finder and human CLI reports escape unsafe path text and preserve ordinary Unicode paths for copying. Invalid human requests exit 2 with diagnostics on stderr and empty stdout.
- Folder scans report hidden entries and other omissions, discard tentative images from changed branches, and identify the first occurrence of a repeated folder selection.
- Finder offers native Save to… choosers and asks for Create after preview. Editing a setting refreshes the action to Preview until the edited draft is reviewed.
- Finder remembers accepted page settings. If a preference record is incompatible or unreadable, choose Use Defaults or Cancel.
- Finder completion counts PDFs, refused inputs, duplicates and skips separately.
- Finder requires the paired embedded engine before sending the selection. Late connection faults preserve any confirmed result received from the engine.
- Finder renders progress changes even when the engine sends them together. A complete receipt takes priority over a Stop requested during the same read.
- Ordinary saves and Downloads recovery use the same claim verification. Confirmed paths remain reportable even if the private original changes during cleanup.
- Stop during publication reports only a verified saved or recovered path. If neither path can be verified, the receipt preserves the cancellation and the verification fault.
- Keep workspace diagnostics on empty selections and preserve confirmed PDFs, elapsed time and diagnostics through late failures.
- Direct local npm packing on Windows uses the selected npm installation. Contributors use npm 12.2.3 and restore development dependencies with `npm ci --ignore-scripts`.

## [5.0.0] - 2026-11-28

- The CLI runs on macOS, Linux and Windows with Node.js 26.13.1+. Install it with `npm install -g image-files-to-pdf` and replace osascript commands with `image-files-to-pdf`.
- Setup receipts emit a separate `install-hint` with package names. Read that issue in place of the removed tool issue parameters `problem` and `hint`.
- Tool-override issue parameters use `name` and the raw `value`. The minimum version appears only when pdfcpu fails its version check.
- Runtime refusals carry the detected Node.js version in CLI receipts and the examined executable paths and versions in Finder results.
- Finder now requires Node.js 26.13.1+ and macOS 13.5+. Run `brew install node vips pdfcpu` and replace the pasted action with the complete JXA file.
- Usage and settings refusals use receipt state `invalid-request` (exit 2). Setup failures use `setup-failed` (exit 3). Windows receipts and reports use backslash paths.
- Use `-h` for help. `--` is optional before ordinary source paths. See [HEADLESS.md](HEADLESS.md).
- Separate PDFs add source extensions only when they distinguish colliding names. Two `inner.png` images produce `inner.pdf` and `inner 2.pdf`.
- Setup reports every missing or unusable tool and names only the packages affected by automatic discovery.
- Finder reports a failed conversion session when its Node engine dies during review or progress.
- Recognized PNG and TIFF truncation is reported as damage. Current workspace notes appear in the human report.
- Windows accepts long local drive paths and uses one PowerShell helper per run. The installed libvips build determines codec support.
- Windows can save to FAT32 and exFAT with an exclusive move. Failed publication uses system Downloads or retains a verified PDF in a durable private workspace.
- Combined PDFs prepare source images concurrently while preserving PDF names, page order, and validation before saving.

## [4.0.0] - 2026-11-15

- Licensed under AGPL-3.0-only instead of MPL-2.0: distributing the script or a modified version requires offering its corresponding source; see [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md).
- Contributions are accepted under the [contribution terms](CONTRIBUTING.md#contribution-terms), which also let Ervins Strauhmanis license them commercially.
- Contributors must use Node 26.13.1 and npm 12.2.2; restore refreshed development dependencies with `npm ci --ignore-scripts`.
- Receipts omit `stack` fields at every depth; read issue messages, rejection reasons and other diagnostic details instead.
- Command-line `SIGINT` and `SIGTERM` request a safe Stop and a canceled receipt with exit 1, including during setup. `SIGKILL` remains abrupt.
- Tool setup refusals now use receipt state `invalid` with exit 3 and identify unusable overrides by variable and value.
- Single-image PDFs now use the image name in both modes, including after refusals. Update receipt consumers to read actual output/recovery paths; see [HEADLESS.md](HEADLESS.md).
- Name verification needs read/search access to destination folders; unavailable or ambiguous listings preserve files and report uncertainty.
- Prefix relative filenames that look like URI schemes, such as `photo:one.jpg`, with `./` when selecting a local file.
- Under supported filename extensions, recognized excluded content uses `unsupported-content` and `diagnostic.loader`; truncated HEIC is `damaged`.
- Visible special files in selected folders are `special-file` refusals; such runs are incomplete.
- The command-line settings file accepts local `file://` URLs with percent-encoded spaces and Unicode; remote or malformed settings URLs are refused.
- The stderr report precedes its receipt. Failed stdout completion gets a plain error when stderr is available; transport failures keep created PDFs and exit nonzero.
- Reports name retained, unreadable or safely reclaimed stale workspaces, so unfinished temporary work remains visible.
- Receipts and reports use the actual stored output and recovery basenames, including Unicode normalization changes made by the filesystem.
- Filename-inspection cleanup failures retain validated work and stop remaining PDFs, including when another publication failure occurs first.
- Recovered PDFs have a `Saved elsewhere` section with a one-line cause; `Could not convert` lists failures only and other issues remain visible.
- Missing input paths are reported before format filtering; non-local URI schemes and remote file URLs are classified as remote URLs.
- Command-line settings errors name the JSON key and distinguish missing fields from wrong JSON types.
- Every invalid setting control receives the same visible error tint, including numeric fields previously marked only by a red hint.
- PDF creation, assembly, validation and saving progress no longer names the last image; `elapsed` describes processing time and excludes dialogs.
- Progress Stop is an accessible push button; after activation it says “Stopping…” and is disabled until the run ends.
- Stops that made nothing use one headline. Plain stops no longer offer empty Details, and technical details omit empty values.
- Scrollable form notes, selection reviews and completion details open at their first line in both light and dark appearances.
- Backend commands use a fixed C locale, so conversion works independently of the caller's language settings.
- JPEG decoder warnings now refuse corrupt images as damaged, including byte-preserving and re-encoded JPEG paths.
- Ultra HDR JPEG photos are accepted and converted as standard-range images; gain maps are never embedded in PDFs.
- `--help` lists required settings in documented order and includes a complete JSON example instead of suggesting omitted fields receive defaults.

## [3.0.0] - 2026-11-05

- Receipt state and issue code `cancelled` is now `canceled`; settings issue code `colour` is now `color`. Update receipt consumers; no aliases are provided.
- Selection refusals replace `selection-refused` with specific codes such as `unsupported-format`, `link` and `empty-folder`; see [HEADLESS.md](HEADLESS.md).
- The `no-images` issue message is now one sentence; read the refused items from `rejected` instead of the message.
- Usage errors name the one problem and show the run line instead of the full help; `--help` lists numeric hints after the default.
- The stderr report lists only non-zero counts, drops the version line and ends with `Elapsed: …`; the dialog ends with the elapsed time and then the version.
- Symbolic links and special files (pipes, sockets, devices) are now refused with separate reasons.
- Interface text, receipt messages and docs use US English; for example, the cancellation message now reads "User canceled.".
- Completion offers Show in Finder whenever a PDF was saved or recovered and reveals all of them; Details now has Back, which returns to the summary.
- Incomplete runs say "Finished with issues."; a PDF recovered elsewhere is counted in the headline instead of "No PDF was created."; stopped runs begin with "Stopped.".
- Settings corrections say which settings to correct and list each problem at the top of the scrollable note; the stepwise resolution prompt shows its unit.
- The selection review lists each item left out by name and reason, with its containing folder on the next line; without AppKit its count leads the text.
- The settings form's note opens at its first line instead of partway down when its text overflows.
- Report suspected vulnerabilities privately through GitHub private vulnerability reporting, as described in [SECURITY.md](SECURITY.md).

## [2.0.0] - 2026-10-30

- Require stable pdfcpu 0.16.4 or later; run `brew update` and `brew upgrade pdfcpu`. Invalid explicit backend overrides fail setup.
- Replace headless `dpi` with required `resolutionLimit` (ppi, default 300); use the six typed settings and current mode values in [HEADLESS.md](HEADLESS.md).
- Settings remembered by earlier versions are not recalled; choose them once in the settings window and they are remembered again.
- CLI string-array input is always noninteractive; use `--help`, `--version` or `--headless`. Exit codes are 0 complete, 1 incomplete/stopped, 2 invalid and 3 setup.
- Combined PDFs use `Images YYYY-MM-DD at HH.MM.SS.pdf`; separate PDFs use source stems. Existing-name collisions use Finder-style ` 2` suffixes.
- Separate files add source extensions when names coincide in their actual destination namespace, including case-insensitive and normalized-name conflicts.
- Receipts expose document states, source mappings, actual saved/recovery paths and structured issues; update consumers to the [active contract](HEADLESS.md).
- Embed image-sized rasters on vector backgrounds without enlargement; PNG/TIFF stay lossless. Eligible JPEGs keep exact bytes, including embedded metadata.
- Normalize orientation, profiles, alpha and excess resolution; JPEG quality defaults to 82 and affects only JPEG encoding. Lossless WebP is re-encoded as JPEG.
- Inspect candidates before settings, refuse unreadable, empty, disguised and multi-image sources, and report decode damage against the original path.
- Running the action without files, for example from Shortcuts or the menu bar, converts Finder's current selection instead of reporting that no images were selected.
- Recovery first publishes and confirms the intended filename in Downloads, then tries a confirmed temporary copy. Completion names the actual location and offers Show in Finder.
- Record workspace owners and retain validation candidates; the next conversion reclaims unretained dead-owner work while leaving retained or unreadable work for inspection.
- Use one progress panel with Stop and a live settings summary; dialogs show one headline, grouped saved paths, failures, not-started counts and optional copyable diagnostics.
- Paged fallback completion offers Show in Finder alongside Details when both actions are available.
- Read UTF-8 settings natively and resolve relative CLI paths from the working directory; invalid requests report their cause without an osascript error wrapper.
- Keep confirmed outputs across cancellation and reporting faults; validate exact page counts, assemble bounded batches and never publish a combined subset after failure.

## [1.5.4] - 2026-10-05

### Changed

- Starting with 1.5.4, first-party project files are licensed under Mozilla
  Public License 2.0 (`MPL-2.0`). Earlier published versions remain under MIT;
  dependencies retain their own licenses. Distributors must preserve notices
  and make covered source and modifications available as required by MPL 2.0.
- The standalone JXA header includes the MPL notice and a link to the source
  for its version. Releases include the full `LICENSE` as an attested asset.
- pdfcpu 0.16.1 or later is required. Older releases and prerelease
  builds are unsupported; run `brew update` and `brew upgrade pdfcpu` to upgrade.
- the maximum resolution is now 1017 DPI, reduced from 1041,
  to fit pdfcpu's stateless 100,000,000-pixel image limit. Settings above the
  new ceiling must be lowered before conversion.
- PDF creation, page counting and strict validation use pdfcpu's stateless
  `--conf disable` mode. Personal pdfcpu settings, fonts and certificates are
  no longer loaded.

### Fixed

- An incompatible personal pdfcpu configuration no longer produces a false
  "installed but too old" setup error. Setup checks the supported release floor
  without loading configuration and includes an upgrade command when needed.
- Setup recognizes Homebrew in its standard installation locations when
  Shortcuts provides a minimal PATH.

## [1.5.3] - 2026-09-27

### Changed

- The output choice now reads **One PDF — one image per page** or **Separate
  PDFs — one page per image**. It is the first setting. Every image still gets
  its own page, and the choice never changes that.
- The settings window says how many images you selected, or how many were
  found in the folders you selected. It also says what each choice would
  create, in files and pages, where the PDFs will be saved, and the page order.
  Its button is now **Create**.
- Items in your selection that cannot be converted are listed before the
  settings, and you can cancel there instead of finding out afterwards.
- When the stepwise dialogs stand in for the settings window, they end by asking
  you to confirm the settings before anything is created, and they keep the
  answers you had already corrected in the window. Settings are remembered only
  once you confirm them.
- The completion message counts PDFs and pages actually saved, says "No PDF was
  created." when none was, and lists images that failed to convert separately
  from selected items that were not included.
- Every setting in the settings window has an accessible name and description.

### Fixed

- A PDF missing pages could be published when all its pages were added in one
  step, which includes every single-image PDF. The page count of every PDF is
  now checked before it is saved, and a count that cannot be read fails the
  conversion.
- Malformed output from `vipsheader`, such as `2junk` for a size or an
  orientation outside 1–8, now fails the image. Previously it could be taken
  as a number and place the image wrongly on the page.

## [1.5.2] - 2026-09-19

### Added

- Instructions for removing the action. INSTALL.txt now ends with how to take
  it off your Mac and what it leaves there: one preferences entry, holding the
  page setup of your last run.

### Internal

- Property-based tests for file ordering and byte-length handling, and a
  revised quality record.

## [1.5.1] - 2026-09-14

### Fixed

- No more stray text files beside your PDFs. The action handed the list of
  PDFs it made back to Shortcuts, which wrote each path out as a file of its
  own — `:Users:you:Pictures:output_20260907_010101.txt` and one for every
  other PDF in the run. It hands back nothing now; the PDFs and the completion
  message are the whole of what a run produces. If you have collected some,
  they are safe to delete.

## [1.5.0] - 2026-09-13

### Added

- A panel that shows what the action is doing while it does it: the file being
  prepared, the count of images, a bar, and then creating, validating and
  saving the PDF. It floats above the window you started from, never takes
  focus, and is gone before the message that says what was produced.
- The tool check and the search for images are now reported too. A selection
  of folders can take a while to read, and it used to be the longest a run
  could go without saying anything.

### Changed

- A run that finishes in a moment puts no window up at all, and neither does a
  quick conversion after a slow answer to the settings — there is no point
  flashing one up on the way past. The panel also steps out of the way while
  the settings are being asked.
- Progress is still written to JavaScript for Automation's own progress
  object, which Script Editor, a script applet and the system script menu
  display in their own way. It is no longer the only place it is written: a
  Shortcut displays none of it, so a conversion said nothing for its entire
  length.
- The panel changes nothing for a headless run: nothing is displayed and
  nothing is built. Other changes below do affect one, and say so.

### Fixed

- A damaged image is now refused instead of being half-converted. A photograph
  cut short — an interrupted download, a failing card — used to be salvaged
  into whatever could be read from it, and that partial picture was laid out,
  written into a PDF and reported as a finished conversion, with nothing said.
  It is now reported as a failure, by name. In Separate PDFs mode the rest of
  the selection still converts.
- A request to stop the run is now acted on. Pressing Stop — in a host that
  offers one; a Shortcut does not — used to be discarded, and the conversion
  ran to the end, or reported a file as missing that had never been written.
  It now takes effect at each point where the action says what it is about to
  do next, so nothing further is written into your folder after you stop and
  no PDF is ever left half saved.
- A stopped run says what it produced. The PDFs already saved are listed,
  including one that was saved at the very moment you stopped; a stop that
  arrived before anything had been made says nothing at all, as a cancellation
  always has; a headless run that was stopped part way reports that it did not
  do everything it was asked; and a run that had in fact finished every image
  by the time the stop arrived is reported as the complete run it was.
- A failure now names the file once. Every per-image failure used to read
  "photo.jpg: photo.jpg: ..." in the message and in the headless receipt.
- A `timestamp` in a headless configuration file must now be `YYYYMMDD_HHMMSS`.
  Anything else is refused before a single image is converted, and says what
  is expected. A value containing a `/` used to be accepted and put the PDF in
  a folder nobody asked for.
- A file URL the action cannot read is now reported as something that could
  not be converted, rather than guessed at. One naming a host other than this
  Mac used to be read as a path relative to wherever the action happened to be
  running, and one whose escapes are malformed used to be read as a literal
  filename — so a malformed address and a correctly written one for a file
  whose name really contains `%20` meant the same thing, and the wrong
  photograph could be picked silently.
- Separate PDFs mode no longer keeps every page it has made until the run is
  over, including pages left behind by the check that rejected them. A long
  run used temporary space in proportion to the number of images converted; it
  now uses it for one image at a time.
- In Separate PDFs mode, an image that could not be converted now counts
  towards the progress. Only a saved PDF used to move the count, so three
  images with the second failing stopped at two of three, three failures
  stopped at none of three, and the file counter beside it went on to "3 of 3"
  regardless.
- The later stages of a combined run no longer report themselves beside a
  filename they have nothing to do with. "Creating PDF" now says how many
  images were prepared, instead of naming whichever one happened to be last.
- The headless failure message no longer says "0 not converted" for a run that
  left images unconverted. That count is of files refused before conversion
  began, and it is now named as such.

## [1.4.0] - 2026-09-09

### Added

- The settings you chose last time are what the next run opens on — all six of
  them, not just some. Every value is shown before anything is converted, so
  nothing is applied that you have not seen, and changing one is the same as
  it ever was.
- If the settings are asked one question at a time, they are remembered there
  too, including a colour of your own: the list opens on "Custom colour..."
  with your colour already in the prompt behind it.

### Changed

- Headless runs are unaffected in both directions. A configuration file says
  everything about the run it describes, so it neither reads what you chose in
  a window nor changes it.

### Fixed

- A headless configuration file that is valid JSON but is not a set of
  settings — `null`, a number, a string, a list — now says so, instead of
  failing later with a message about the failure rather than about the file.

## [1.3.0] - 2026-09-09

### Added

- The page background can be any colour, not only the four that were offered.
  The control is a list you can also type into: pick one of the presets, or
  write a colour of your own. `#C7DAE8`, `c7dae8` and `C7DAE8` are all
  accepted, and six hexadecimal digits is the whole rule; colours with
  transparency are not supported. The control says `or type #RRGGBB` beside
  itself, and a value that is not a colour is reported with everything else
  that needs correcting, with your other answers left in place.
- Headless configurations accept the same colours, written the same way. The
  four existing values keep working exactly as before.

### Changed

- The background control shows colours rather than names. Its list holds
  `#FFFFFF`, `#000000`, `#8E79E0` and `#204486`, and the field shows the one
  in force, with `or type #RRGGBB` beside it; the names are above the form
  instead. Showing "White (#FFFFFF)"
  made a control you can type into look like one you can only choose from, and
  editing what it put there was refused even when what you had written was a
  perfectly good colour.
- The colour swatches beside each preset are gone with the names. A control
  you can type into cannot carry them, and a swatch that stayed put while you
  typed a different colour would be showing you the wrong one.
- Where the settings are asked one question at a time — the fallback used when
  the form cannot be shown — the background list ends with "Custom colour...",
  which asks for the colour you want.

### Fixed

- A value typed into the form and submitted without first leaving the field is
  no longer read as the value it replaced. This affected the resolution and
  quality fields as well.
- Where the settings are asked one question at a time, a rejected answer comes
  back for you to correct instead of being replaced by the default, which
  looked as though it had been accepted. The reason is shown in the dialog
  that asks again rather than in a separate one before it. This covers the
  resolution and quality prompts as well as a colour of your own.

## [1.2.7] - 2026-09-08

### Fixed

- A save that fails no longer guesses why. It says what could not be done and
  then quotes the system's own explanation, so a folder that denies permission
  and a drive that cannot do the job are told apart. Both used to produce the
  same sentence, blaming the drive — including on a disk that was perfectly
  capable and a folder that simply would not accept a new file.
- Saving into a folder on another drive now works in cases where it used to
  fail outright. The PDF is put onto its name there by the ordinary method
  first, so a drive that supports it no longer depends on a system feature
  that some hosts do not provide.

## [1.2.6] - 2026-09-08

### Changed

- Saving into a folder on an exFAT drive now stops rather than working around
  what the drive cannot do. Nothing is written to the drive, the message says
  the drive cannot take the output name in one step, and the finished PDF is
  kept — the message says where. Putting the name on such a drive meant
  creating it and then filling it, and a name that exists before your document
  is in it can be left empty by an interrupted run, or taken by something else
  in between. Some large camera cards are formatted this way; every other
  drive, including FAT-formatted cards, is unaffected.
- A failed save reads in the order you need it: what went wrong in plain words
  first, and the system's own message after it.

## [1.2.5] - 2026-09-08

### Fixed

- Saving to a card or drive formatted for cameras is now a single step on most
  of them, rather than making the name and then filling it. There is no longer
  a moment in which your document's name exists with nothing in it, and a run
  that is interrupted cannot leave an empty PDF behind. FAT-formatted cards
  take this path; the older way remains only for exFAT, which cannot do it.
- On the drives that still need the older way, a file that appears at the name
  at the wrong moment is no longer deleted during cleanup: only the file this
  action itself created is removed.

## [1.2.4] - 2026-09-08

### Fixed

- Nothing that was already in your output folder is mistaken for this
  action's own working file. It makes a folder of its own to work in, which
  either gets made or does not — before, it took a name by opening it, and
  some things answer to that without being created: a shortcut pointing
  somewhere else was adopted that way and then deleted during cleanup.
- The action can no longer be left waiting forever by something occupying the
  name it wanted. Opening certain kinds of file waits for another program to
  read from it; making a folder never waits.
- Saving to a card or a drive formatted for cameras leaves the finished name
  unfinished for a much shorter moment: taking the name and putting the PDF
  into it are now one step rather than two, and if the second half fails the
  name is given back immediately.

## [1.2.3] - 2026-09-08

### Fixed

- A file another program puts where this action was about to write is never
  written over or deleted. The name is taken first, in one step that either
  gets it or does not, and only names it got are ever cleaned up. Before, a
  copy that failed because someone else had taken the name in the meantime was
  treated as this action's own work — and their file was removed.
- Saving to a card or a drive formatted for cameras no longer risks replacing
  a file that is already there. Those cannot hold the kind of link this uses,
  so the name is claimed as an empty file and the PDF is moved onto it in one
  step; what was there before is left alone, and the PDF is given a numbered
  name instead.
- A document inside a folder that appears where the PDF was going to be saved
  is left alone. Cleanup used to remove anything in there whose name matched
  the one it was expecting, whether this action had put it there or not.

## [1.2.2] - 2026-09-07

### Fixed

- A saved PDF is checked for being the one that was made. On a drive that
  cannot make the kind of link this uses, a file that appeared at the chosen
  name at the wrong moment could be reported as your finished document — and
  both copies of the real one were deleted, because a file of the right shape
  at the right name was taken as proof. The output is now identified as the
  file this run put there, and nothing else counts.
- A file selected by hand is always answered, even when another name for the
  same file was refused. Two names for one photograph — which a Mac gives out
  freely — meant the first one seen decided the fate of the other: a name this
  action cannot convert could make a convertible one disappear from the run
  without being converted or reported.
- A link is refused rather than followed. Selecting both a link and the
  photograph it points to put that photograph in the PDF twice, because the
  images found inside a folder skip links while a link selected by hand was
  followed to its target.
- A copy that fails part way no longer leaves a hidden file behind in your
  folder. Copying can fail after writing some or all of a file, and the copy
  was only cleaned up when it had reported success.

## [1.2.1] - 2026-09-07

### Fixed

- A finished PDF that could not be saved is never deleted. If the check that
  looks for a file could not be carried out — a folder the action is not
  allowed to look in, a system under strain — it answered "there is nothing
  there", and the recovery that was meant to rescue the PDF removed it and
  then reported it missing. Nothing is removed now that this run did not put
  there, and the PDF stays where it was built until it has been confirmed
  saved somewhere else.
- Saving to a folder that already holds a file of the same name never replaces
  it, whatever the reason the name could not be taken. It did in one case: a
  drive that cannot make the kind of link this uses fell back to an operation
  that quietly replaces what it finds. A file that appeared at the moment of
  saving, and a link left pointing at something that has been deleted, are now
  both recognised as the name being taken.
- On a drive that cannot make that kind of link, the PDF is no longer saved
  alongside its own name — the folder is left as it was and the PDF is kept
  for you instead.
- A saved PDF always contains your document. There was one way for it not to:
  the temporary copy the PDF is made through is named for the run that makes
  it, and if a file of exactly the same size already had that name, it was
  used instead of the PDF and the PDF was deleted. That name is now checked
  before anything is written to it.
- The same photograph selected twice is converted once, however it is spelled.
  A Mac does not distinguish upper from lower case in filenames as it comes,
  so selecting a folder together with a file inside it whose name you typed
  differently put that photograph in the PDF twice.
- A second PDF is numbered correctly inside a folder whose name contains a
  line break. Converting two images of the same name — photo.jpg and photo.png
  — inside such a folder failed instead of producing photo_2.pdf.

## [1.2.0] - 2026-09-07

### Added

- Selecting a folder converts the images inside it, through every subfolder,
  and writes the PDF to the folder you selected. Hidden items, application
  packages, links and files that are not images are passed over without
  comment — a folder of documents does not produce a complaint for every
  document — while anything that could not be read is reported by name, so
  nothing is left out of the PDF without your knowing. A folder holding no
  images says so rather than looking like an empty selection; selecting a
  folder and a file inside it does not convert that file twice; and a package,
  such as an application or a photo library, is refused rather than opened.
- The settings window says how many images were found before it asks anything
  else, so choosing Cancel is a decision rather than a guess. Selecting a
  folder can mean a great many images, and this is the last point before the
  work starts.
- The action reports what it is doing as it goes: which image it is preparing,
  and then creating, validating and saving the PDF. Whether that is displayed
  is up to the Shortcut the action runs in.

### Changed

- Images are ordered by their whole path rather than by name first, so a
  folder's images stay together and in order instead of interleaving with
  another folder's whenever the names happened to. Within a single folder the
  order is unchanged.

### Fixed

- A combined PDF of more than about ten thousand images no longer fails with
  "An error occurred." Every page had to be named on one command line, and
  there is a limit to how long one of those can be.
- A PDF that could not be saved no longer leaves something that looks like it
  in the output folder. Nothing is written to the name of your document any
  more: the finished PDF is put into the folder under a hidden name, checked
  there, and only then given the name you will see, in a single step that
  either creates that name or leaves it alone. Saving to a folder on another
  drive used to write your document's name a piece at a time, so an
  interruption left part of a PDF wearing it. An existing file is never
  replaced.
- A PDF is no longer reported as saved when it went somewhere else. A folder
  sitting where the PDF was to be written was not treated as an obstacle: the
  PDF was moved inside it and the run reported success. When a finished PDF
  cannot be published, the message now names where it actually is — it used to
  name the temporary folder it had been built in, which by then was empty.
- A file whose name is very long is converted instead of failing. The output
  name is longer than the name it came from, because it carries the date and
  time, and a long enough source name pushed it past what the filesystem
  accepts. It is shortened to fit, with room kept for the numbering that
  avoids overwriting an earlier PDF.
- Files whose names are long numbers sort in order. Beyond about sixteen
  digits two different numbers were read as the same value, so those pages
  came out in whatever order the files arrived in.

## [1.1.1] - 2026-09-07

### Fixed

- A photograph taken in portrait is placed at its proper size. A phone stores
  such a photograph sideways with a note to turn it, and the note was read
  when the image was converted but not when its place on the page was worked
  out — so it arrived at a quarter of the area of the same photograph whose
  pixels were already upright. Measured: 101 × 200 points where 201 × 400 was
  intended.
- A finished PDF that cannot be saved is no longer deleted along with the
  temporary folder it was built in. It was moved somewhere safe and the
  message said where, but the folder was then removed regardless — and if the
  move had also failed, the message pointed at a file that had just been
  deleted. The folder now outlives a run that is still holding one.
- An image whose name happens to contain the words "user cancelled" no longer
  silences its own failure. Cancelling was recognised by reading the words out
  of the message, and every failure carries the name of the image it happened
  to, so such a file ending in an error looked exactly like somebody pressing
  Cancel: the run ended quietly with nothing said.
- A vips that prints nothing at all is reported as unusable rather than
  assumed to be working. The check asked whether a particular complaint was
  absent, and a program that crashed before printing anything is silent.
- The settings window no longer closes itself after two minutes. It was
  guarded by a timer meant for a window that never opened, and the guard could
  not tell that from someone taking their time — the form vanished mid-answer
  and the questions started again one at a time.
- A file that was asked for and could not be resolved is reported. It used to
  disappear between being read and being accepted, so a selection could
  quietly become a smaller job than the one requested, with nothing said about
  the difference.

## [1.1.0] - 2026-09-06

### Added

- Files that will not be converted are now listed by name, each with its
  reason: an unsupported format, or a file that cannot be read. Selecting two
  photos and an animated GIF used to produce a PDF of the photos and a report
  that nothing had failed, and selecting only unsupported files used to say
  "No images selected" to someone who had selected several.
- A finished PDF that cannot be saved into the output folder is now kept in a
  recovery folder, and the message says exactly where it is. It used to be
  deleted, so a naming clash at the last step destroyed the converted pages.
- Headless runs write a receipt to standard output saying what was produced,
  what failed, and what was not converted.

### Changed

- The completion message names every folder that received a PDF. With separate
  output each PDF is written beside its own image, so a selection spanning two
  folders produced PDFs in two folders while the message named only one.
- The failure count in the completion message now includes files that were
  refused before conversion, not only files that failed during it.
- A headless run that did not convert everything asked for now exits with a
  failure, with the receipt still on standard output. Any run that produced at
  least one PDF used to exit successfully, however much had been dropped.
- Failure messages in headless output now include the command that failed,
  which previously went missing as the error was passed outward.

### Fixed

- An image now covers the same area of the page at every resolution. The same
  photograph filled about 102 mm across at 300 DPI and about 51 mm at 600,
  because the page was measured in pixels rather than on paper; picking a
  higher resolution for quality quietly shrank the picture.
- A file whose page count cannot be established is now refused rather than
  treated as a single page. The check that refuses multi-page TIFF, HEIC and
  AVIF files could be walked straight past by any file the reader could not
  open, and only the first page would have reached the PDF.
- The settings form's timeout is cancelled when the form is answered. It stayed
  armed for two minutes and then dismissed whichever form happened to be open —
  the form redisplayed after correcting a value, or the next run's.

## [1.0.0] - 2026-09-06

- First release.
