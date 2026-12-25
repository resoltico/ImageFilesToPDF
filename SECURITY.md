# Security

## Reporting

Use the repository's
[private vulnerability reporting](https://github.com/resoltico/ImageFilesToPDF/security/advisories/new)
for suspected vulnerabilities. This is a personal project without a support
commitment.

## File-safety boundary

Originals are read and copied without modification. The tree excludes links,
junctions and symbolic links, packages where applicable, and hidden entries from
folder walks. The CLI treats Windows hidden attributes as hidden and requires
local drive paths. It refuses POSIX special files and source path components it
cannot verify. Explicitly selected hidden images are assessed individually.

The Quick Action inspects the selection before showing settings. The CLI
validates its request and settings before tool setup, reclamation or conversion.
Invalid Finder client messages close the session with a protocol issue and
preserve any results already confirmed. Native errors and tool output are
recorded in diagnostics. Both interfaces re-inspect and render private
captured bytes. Finder shows the capture count during this second check.
The Node adapter opens a
regular source by handle, checks its identity, size and version against the
named path before and after the copy, and writes an exclusively created private
file. POSIX opens use no-follow and nonblocking flags where available. On Windows the engine uses `lstat` along the path and compares the open handle
with the named path.

The capture checks detect ordinary replacement and concurrent edits. They do not
lock other applications out of a source or provide an atomic snapshot. Writers
able to race ancestor replacement, same-account attackers, and filesystems
without trustworthy identities and version facts are outside the trust boundary.
Use stable sources and trusted directories for the inputs, outputs and workspace.

Keep the native image decoders patched, including those bundled with libvips.
See [codec requirements](HEADLESS.md#codec-requirements) for HEIF and AVIF
decoder security updates.

The engine resolves ancestor links once at admission, then verifies directory
identities along the resolved path. The source leaf remains no-follow. A
selected destination folder is an ancestor of the output. Advisory plans
use a private test PNG in the system temporary directory to qualify
`vipsheader`. They inspect the selection and destination without creating a
conversion workspace or reserving output names. A private staging directory
can remain after abrupt termination during conversion.

The engine first claims a validated PDF at its final path using an exclusive
hard link. It stages a complete owned copy beside the destination when needed.
macOS and Windows provide an exclusive rename route from the owned staging copy.
If an atomic claim is unavailable, including when staging creation or writing is refused,
the engine exclusively creates the final name, copies and flushes the validated PDF through that handle, and checks
its identity, size and stored basename. A newly claimed file can be visible while
this copy runs. Before opening the final name, the engine records the path,
strategy and parent identity. Stop, failed saves and adoption share the same
settlement rule. In the recorded parent, a shorter byte prefix of the verified
private PDF, including an empty regular file, is removed. An equal file is a
confirmed save. Other entries are left in place and reported. The comparison
uses bounded reads through verified handles without following leaf links.
After a crash, another writer could put an empty file or matching prefix at
the recorded name before adoption, and settlement could remove that file.
Generated names retry only an observed existing entry. An occupied explicit
filename reports `output-exists` and keeps the existing entry. A collision
after preflight sends the validated PDF through Downloads recovery. The requested
destination folder is checked for read, search and write access without writing a
probe. The exclusive claim determines whether the save can proceed. The engine
confirms the stored basename, size and identity in the claimed parent directory.
Saved and recovered POSIX PDFs use `0666 & ~umask`. Ordinary saves and
Downloads recovery use the same confirmation, and a native claim handle stays
open through verification. A stored name observed exactly can still be
confirmed when a sibling is undecodable. When confirmation would require a
Unicode-equivalent lookup, an undecodable sibling makes the observation
inconclusive. Cleanup issues are reported with confirmed paths. A possibly
successful but unconfirmed claim leaves the public entry and private original in
place. If even the original cannot be verified, the result reports uncertainty
without supplying a recovery path. When an ordinary save fails, verified
recovery tries Downloads under the intended name regardless of destination kind.
If that name is occupied, the engine fits a numbered name within the filename
limit and confirms it through the same exclusive claim.
Stop discards unsaved PDFs and keeps confirmed saves. An unverifiable publication
can retain the private copy and its recovery record. The engine closes executable
work before sending its receipt and reports confirmed paths through reporting faults.

Workspace metadata records process identity and retention before use. The
engine requires a user-owned durable workspace root. On POSIX it verifies that
the root grants no group or other permissions. On Windows it requires a local,
non-reparse directory with a protected ACL granting inheritable full control
only to the current user. The engine refuses an existing root that fails these
checks. A workspace's owner record binds the directory's identity to a
process ID and start discriminator.
The engine creates a guard before starting a workspace-writing command and
removes it after the writer and its streams close with known settlement.
A deadline or damaged writer transport can leave settlement uncertain and
the guard in place. Startup checks the workspace identity and recorded owner
before reclaiming it. Recognized workspaces whose recorded owner is no longer
active can be adopted exclusively. Workspaces of uncertain ownership remain
in place. Recovery of confirmed interrupted work follows the rules below.

## Embedded image metadata

Finder and the CLI default to `strip`, which re-encodes eligible JPEGs at the
selected quality without copying source EXIF, GPS, XMP, IPTC or comments.
`preserve` can embed an upright standard-range, three-channel JPEG with
PDF-compatible YCbCr coding, an sRGB decoder interpretation, no embedded
profile or gain map, and no crop or downsampling. It embeds the primary JPEG
stream byte for byte through its end-of-image marker, including metadata within
that stream. No trailing data is embedded, including auxiliary images in a
verified MPF index.
The engine checks container structure and decoder metadata on the captured
bytes to establish that the input has one primary image. Images requiring
normalization are re-encoded without source metadata; Ultra HDR JPEGs use
their SDR base image without its gain map.

Page evidence in the machine receipt reports comparisons of recognized EXIF,
XMP and comment markers in the primary JPEG streams. It treats individual GPS
and IPTC contents as unknown and includes no metadata values.

Finder preferences under `com.resoltico.ImageFilesToPDF` hold page settings and
the executable locations chosen by the user. Explicit destinations stay in the current run. Invalid or unreadable settings
require an explicit choice to use defaults. Cancel leaves the record in place.

## Commands and trust

The engine matches a supported raster signature before a native tool reads a
source. Structural inspection detects unsupported JPEG coding and sequences
where the bytes establish them before a header-tool result is used. It refuses
HEIF files with a mini box, including those without ordinary image metadata.
Source-reading libvips commands block untrusted loaders and leave the libvips
decoder limits enabled, regardless of an inherited `VIPS_UNLIMITED` setting. The engine
allows its own private libvips intermediates to be read by the native loader.
Decoder warnings that libvips reports count as damage. A damaged JPEG can
still pass when libvips does not report its decoder warning.

The Node engine passes native arguments directly to the installed executable.
It builds separate environments for the internal command host, platform helpers
and image tools. Image tools receive the configured temporary directories and
the engine's libvips settings. On Windows they also receive the caller's `PATH`
for DLL resolution. The engine does not pass its Node options to these commands.
Native image commands run under POSIX process-group supervision or in Windows
Job Objects. Stop and command deadlines end the group or job. On POSIX, Stop
gives the command host time to reap its writer and acknowledge drained pipes
before the engine releases the group. After an abrupt engine exit, a guarded
writer can still be running. A lost acknowledgement keeps the writer guard.
On Windows, job registration has a separate helper deadline. The tool's
execution deadline starts when the protected launcher receives its arguments.
The engine retains private files when it cannot confirm that a writer settled.
A request stopped before dispatch has no writer.

Finder checks the chosen executable locations and uses the
[macOS directory search](README.md#how-finder-finds-tools) for automatic discovery. It reads
the system path files as data. The CLI searches `PATH` and accepts
`IMAGE_FILES_TO_PDF_VIPS` and `IMAGE_FILES_TO_PDF_VIPSHEADER` for explicit
executable paths. Both entry points
trust the installed or chosen tools. Plans check the version and sample
read for `vipsheader`. Conversion checks sample reads in `vipsheader` and
thumbnail creation with ICC color management in `vips`. The engine reads
back the closed, owned staging file and verifies its PDF structure and page
evidence before publication. The read-back supports the engine's own PDF
profile; it does not accept arbitrary PDFs for conversion or recovery.

The action runs with your user permissions. PDF read-back needs no external
validator. The conversion engine makes no network requests. Windows can ask a selected
placeholder's registered Cloud Files provider to supply its bytes before
admission. Installing tools and verifying attestations need network access.
Diagnostics can contain source and output paths and the underlying commands.
Review them before sharing.

## Interrupted work and recovery

A later conversion can
exclusively adopt a dead workspace, validate the PDF again, and recover it to
Downloads. The recovery record holds the intended public name and records the
identity of staging directories and completed staging files. If Downloads is
unavailable, recovery keeps the verified PDF, reports its
location, and retries when a later conversion runs after Downloads returns.
Recovery journal version 9 records `validationPending` before the staged PDF
writer opens its file. The engine clears that flag only after it has confirmed
fresh read-back. If the flag is still set when a later run finds the staged
PDF, it keeps the PDF private for manual review. Earlier and unknown journal
versions stay intact in their original directories. An unrecognized PDF
profile or a conflict with the recorded page count also leaves the candidate
private.
Recovery removes an occupied staging-file entry only when its recorded identity matches. It
preserves the occupant and reports pending cleanup when ownership is unverified.
Recovery can proceed when staging ownership or removal cannot be confirmed.
It removes each settled staging entry from the journal and keeps the journal
while cleanup is pending, including for stages created to recover to Downloads. The engine
preserves those entries and records confirmed recovery with the identities of
the private and public copies. It verifies and removes that copy before retiring the candidate's
record, even when other candidates in the workspace still need recovery. After
an edit through a confirmed hard link, the engine unlinks the private name only
when both names still identify the recorded file generation. Independently
copied publications also require the recorded public copy at its confirmed
path and unchanged bytes in the private copy. On macOS, the recorded publication
volume UUID lets cleanup verify the public inode and birth time after a remount
changes the device number. The first publication record includes volume
evidence bound to the claim when available. It can come from the verified
staging entry or the destination observed before exclusive creation. Before removing the private copy,
the engine compares both files byte for byte through verified read-only handles.
If the public name is missing, unrelated, or its contents differ, recovery keeps
the private copy and reports pending cleanup without publishing another PDF. The journal records conclusive invalidity before the private file
is discarded, so a later run can retry cleanup without revalidating it. A
lookup or validation failure leaves the private file eligible for retry while
new conversions continue. Confirmed absence retires the record once its staging
entries are clear. A missing staging entry counts as cleared only under the
recorded destination directory identity. On macOS, interrupted cleanup verifies
the volume UUID and each recorded inode and birth time. FAT32 and exFAT can
omit the root directory's birth time or change it when an entry is created.
The engine uses the root inode without a birth-time check only when macOS
identifies the recorded and current destination as the root of the same
verified volume. It checks the current device on every path before removing
anything, including after a remount changes the device number. Recovery can
continue independently when identity cannot be verified. After exclusively
adopting a dead workspace, the engine creates a fresh current-format record
for an unreadable recovery marker before validating each staged PDF. It
recovers structurally valid current-profile PDFs to Downloads under `Recovered
PDF.pdf` with numbering, discards conclusively invalid ones and preserves
unverified candidates. If a public copy
can be identified only from the unreadable record, recovery preserves any
possible public copy and can produce a duplicate.

## Distribution integrity

The release workflow requires the generated artifacts to reproduce the committed
bytes, verifies checksums and build attestations before publication, and checks
that the tag still names the commit being released. Attestations cover both bundles,
the npm tarball, the checksum manifest, installation instructions, and license.

The Shortcuts launcher verifies the interface and its serialized selection
through a private file descriptor. It unlinks the staged file and its directory
before handing the descriptor to the system `/usr/bin/osascript` as stdin.
Selected paths are serialized as data and do not enter a shell or the process
arguments. Shortcuts waits for a bounded startup acknowledgment.

The Finder interface verifies the discovered or chosen Node runtime and the embedded engine's
bytes and file identity in an invocation-owned temporary directory. The client
requires the build's private pairing identity and rechecks file identity before
sending the selection. It releases its owned file after confirmed child shutdown.
Other invocations and interrupted files remain outside that cleanup.

[README.md](README.md#verify-a-download) describes download verification.
Verify the JXA file before pasting its complete contents into Shortcuts.
