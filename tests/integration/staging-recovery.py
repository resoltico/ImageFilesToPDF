"""Verify interrupted staging recovery across real macOS volume changes."""
import json
import os
from pathlib import Path
import plistlib
import shutil
import signal
import subprocess
import tempfile
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[2]
CLI = Path(os.environ.get("IFTP_TEST_CLI", ROOT / "dist/Image-Files-to-PDF.cjs")).resolve()
NODE = subprocess.check_output(["node", "-p", "process.execPath"], text=True, timeout=15).strip()
FAULT = ROOT / "tests/native/faults/preload.cjs"
SOURCE = ROOT / "tests/integration/fixtures/source-structure/baseline.jpg"
NOTICE = "Files from an interrupted run remain at "


def hdi(*args, stdout=None):
    subprocess.run(["hdiutil", *args], check=True, timeout=100, stdout=stdout)


def create_image(disk, *, size, filesystem, label):
    try:
        # Preserve hdiutil's error output without printing the created path on success.
        hdi("create", "-size", size, "-fs", filesystem, "-volname", label, disk, stdout=subprocess.DEVNULL)
    except (subprocess.SubprocessError, OSError) as failure:
        context = f"Creating the {filesystem} test image {disk.name} ({size}) failed."
        try:
            usage = shutil.disk_usage(disk.parent)
        except OSError:
            failure.add_note(f"{context} Space on the test image's destination filesystem could not be measured.")
        else:
            failure.add_note(f"{context} Space on the test image's destination filesystem: "
                             f"{usage.free} bytes free of {usage.total} bytes.")
        raise


@contextmanager
def mounted(image, target):
    hdi("attach", "-quiet", "-nobrowse", "-mountpoint", target, image)
    try:
        yield
    finally:
        subprocess.run(["bash", "-c",
                        'ROOT=$1; source "$ROOT/tests/integration/lib/volume.sh"; detach_test_volume "$2" "$3"',
                        "detach-test-volume", ROOT, target, image], check=True, timeout=100)


def volume_uuid(target):
    result = subprocess.run(["diskutil", "info", "-plist", target], check=True, timeout=15, capture_output=True)
    return plistlib.loads(result.stdout)["VolumeUUID"]


def valid_pdf(file):
    subprocess.run(["qpdf", "--check", file], check=True, timeout=15, stdout=subprocess.DEVNULL)


def run(root, filesystem):
    home = root / "home"
    downloads = home / "Downloads"
    downloads.mkdir(parents=True)
    workspace = home / "Library/Application Support/Image Files to PDF/Workspaces"
    mount = root / "mount"
    mount.mkdir()
    witness = root / "witness"
    env = dict(os.environ, HOME=str(home), TMPDIR=str(root), TMP=str(root), TEMP=str(root))
    original, different = (root / f"{name}.dmg" for name in ("original", "different"))
    for disk in (original, different):
        create_image(disk, size="64m", filesystem=filesystem, label="IFTPCARD")

    def convert(output, interrupt=False):
        fault = ["--require", FAULT] if interrupt else []
        config = dict(env, IFTP_TEST_FAULT="crash-before-staged-link",
                      IFTP_TEST_FINAL=str(output), IFTP_TEST_WITNESS=str(witness)) if interrupt else env
        receipt = subprocess.run([NODE, *fault, CLI, "convert", "--output", output, SOURCE],
                                 env=config, text=True, capture_output=True, timeout=45)
        if interrupt:
            assert receipt.returncode == -signal.SIGKILL, receipt
        else:
            assert receipt.returncode == 0, receipt
            valid_pdf(output)
        return receipt.stdout

    def journals():
        return list(workspace.glob("*/retain"))

    def interrupt(name):
        witness.unlink(missing_ok=True)
        convert(mount / name, interrupt=True)
        ready = Path(witness.read_text())
        record, = journals()
        journal = json.loads(record.read_text())
        area, = journal["staging"]
        assert area["directory"] == str(ready.parent)
        assert area["volume"] == {"uuid": volume_uuid(mount), "root": True}
        for field, location in (("parentIdentity", mount), ("owned", ready.parent), ("fileIdentity", ready)):
            observed = location.stat()
            device, inode, birth = map(int, area[field].split(":"))
            assert (device, inode) == (observed.st_dev, observed.st_ino), area
            assert birth != 0 or field == "parentIdentity", area
        assert not (mount / name).exists()
        valid_pdf(ready)
        valid_pdf(record.parent / journal["file"])
        return ready

    recovered = downloads / "abandoned.pdf"
    same_mount = downloads / "same-mount.pdf"
    with mounted(original, mount):
        local = interrupt(same_mount.name)
        parent_birth = mount.stat().st_birthtime
        retry = convert(root / "same-mount-retry.pdf")
        assert NOTICE not in retry and not local.parent.exists() and not journals(), retry
        assert list(downloads.glob("*.pdf")) == [same_mount]
        valid_pdf(same_mount)
        print(f"{filesystem} same-mount root cleanup passed (observed root birth time {parent_birth}).", flush=True)
        ready = interrupt(recovered.name)
        uuid = volume_uuid(mount)
        before = [entry.stat() for entry in (mount, ready.parent, ready)]

    assert not ready.exists()
    offline = convert(root / "offline.pdf")
    valid_pdf(recovered)
    assert NOTICE in offline and len(journals()) == 1, offline
    assert "Recovered from an interrupted earlier run" in offline
    print("Detached destination retained staging evidence and recovered an independent valid PDF.", flush=True)

    with mounted(different, mount):
        ready.parent.mkdir()
        ready.write_bytes(b"Unrelated replacement file.")
        substituted = convert(root / "substituted.pdf")
        assert NOTICE in substituted and len(journals()) == 1, substituted
        assert ready.read_bytes() == b"Unrelated replacement file."
        assert set(downloads.glob("*.pdf")) == {same_mount, recovered}
    print(f"A different {filesystem} image at the same path retained its unrelated file.", flush=True)

    slot = root / "occupied-device-slot"
    slot.mkdir()
    with mounted(different, slot), mounted(original, mount):
        after = [entry.stat() for entry in (mount, ready.parent, ready)]
        assert volume_uuid(mount) == uuid
        for first, last in zip(before, after, strict=True):
            assert first.st_dev != last.st_dev and first.st_ino == last.st_ino, (first, last)
        for first, last in zip(before[1:], after[1:], strict=True):
            assert first.st_birthtime == last.st_birthtime, (first, last)
        print(f"{filesystem}: observed device change {before[0].st_dev} -> {after[0].st_dev} with stable volume and staging identities.", flush=True)
        valid_pdf(ready)
        online = convert(root / "online.pdf")
        assert NOTICE not in online and not ready.parent.exists() and not journals(), online
        assert set(downloads.glob("*.pdf")) == {same_mount, recovered}
        missing = interrupt("already-absent.pdf")
        missing.unlink()
        missing.parent.rmdir()
        absent = convert(root / "absent.pdf")
        assert NOTICE not in absent and not journals(), absent
        assert sorted(file.name for file in downloads.glob("*.pdf")) == ["abandoned.pdf", "already-absent.pdf", "same-mount.pdf"]
        valid_pdf(downloads / "already-absent.pdf")
    print("Reattachment cleaned owned staging without duplicate recovery. True absence retired the journal.", flush=True)


def run_public_remount(root):
    original, different = (root / f"{name}.dmg" for name in ("public", "different"))
    for disk in (original, different):
        create_image(disk, size="40m", filesystem="HFS+", label="IFTPrestore")
    mount, slot = root / "mount", root / "occupied-device-slot"
    mount.mkdir()
    slot.mkdir()
    notice = "An interrupted PDF remains at "

    for name in ("same-mount", "changed-device", "crash-after-confirmation"):
        crash = name == "crash-after-confirmation"
        base = root / name
        home, temp = base / "home", base / "temp"
        downloads = home / "Downloads"
        downloads.mkdir(parents=True)
        temp.mkdir()
        workspace = home / "Library/Application Support/Image Files to PDF/Workspaces"
        public = mount / f"{base.name}.pdf"
        witness = base / "witness"
        env = dict(os.environ, HOME=str(home), TMPDIR=str(temp), TMP=str(temp), TEMP=str(temp))

        def convert(name, initial=False):
            output = public if initial else base / f"{name}.pdf"
            flags = ["--require", FAULT] if initial else []
            fault = "crash-after-publication-record" if crash else "refuse-live-private-removal"
            settings = dict(env, IFTP_TEST_FAULT=fault, IFTP_TEST_FINAL=str(public),
                            IFTP_TEST_WITNESS=str(witness)) if initial else env
            result = subprocess.run([NODE, *flags, CLI, "convert", "--output", output, SOURCE],
                                    env=settings, capture_output=True, text=True, timeout=45)
            if initial:
                assert witness.is_file(), result
                if crash:
                    assert result.returncode == -signal.SIGKILL, result
            else:
                assert result.returncode == 0, result
                assert "Recovered from an interrupted earlier run" not in result.stdout
            valid_pdf(output)
            return result.stdout

        def pending():
            record, = workspace.glob("*/retain")
            journal = json.loads(record.read_text())
            assert journal["published"]["path"] == str(public)
            private = record.parent / journal["file"]
            valid_pdf(private)
            return private, journal["published"]

        with mounted(original, mount):
            convert("initial", initial=True)
            private, published = pending()
            assert not private.samefile(public)
            expected = private.read_bytes()
            assert public.read_bytes() == expected
            before, previous_uuid = public.stat(), volume_uuid(mount)
            assert published["volumeUUID"] == previous_uuid
            marker, = workspace.glob("*/retain")
            stage_records = json.loads(marker.read_text())["staging"]
            assert bool(stage_records) == crash
            if crash:
                assert Path(witness.read_text()) == marker
                stage, = stage_records
                assert stage["volume"]["uuid"] == previous_uuid
            if name == "same-mount":
                # macOS can assign a different device number even if no other
                # image is deliberately attached between mounts.
                assert notice not in convert("same-device")
                assert public.stat().st_dev == before.st_dev
                assert volume_uuid(mount) == previous_uuid
                assert public.read_bytes() == expected
                assert not list(workspace.iterdir()) and not list(downloads.iterdir())
                print("Published PDF cleanup: same mount retired its journal without another publication.", flush=True)
                continue

        assert notice in convert("offline")
        assert pending()[0].read_bytes() == expected

        with mounted(different, mount):
            assert volume_uuid(mount) != previous_uuid
            public.write_bytes(expected)
            assert notice in convert("wrong-volume")
            assert pending()[0].read_bytes() == expected
            assert public.read_bytes() == expected

        with mounted(different, slot), mounted(original, mount):
            after = public.stat()
            assert after.st_dev != before.st_dev
            assert volume_uuid(mount) == previous_uuid
            assert (after.st_ino, after.st_birthtime) == (before.st_ino, before.st_birthtime)
            assert public.read_bytes() == expected
            public.write_bytes(bytes(len(expected)))
            assert notice in convert("damaged-return")
            assert pending()[0].read_bytes() == expected
            assert public.read_bytes() == bytes(len(expected))
            public.write_bytes(expected)
            assert notice not in convert("repaired")
            assert public.read_bytes() == expected

        assert not list(workspace.iterdir()) and not list(downloads.iterdir())
        print(f"Published PDF cleanup: {base.name}, device {before.st_dev} -> {after.st_dev}. "
              "Deferred offline and on the wrong volume, then retired its journal without another publication.",
              flush=True)


for filesystem in ("HFS+", "MS-DOS FAT32", "ExFAT"):
    with tempfile.TemporaryDirectory(prefix="iftp-staging-recovery-") as work:
        run(Path(work).resolve(), filesystem)


with tempfile.TemporaryDirectory(prefix="iftp-public-remount-") as work:
    run_public_remount(Path(work).resolve())
