"""Verify interrupted staging recovery across real macOS volume changes."""
import json
import os
from pathlib import Path
import plistlib
import signal
import subprocess
import tempfile
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[2]
CLI = Path(os.environ.get("IFTP_TEST_CLI", ROOT / "dist/Image-Files-to-PDF.cjs")).resolve()
NODE = subprocess.check_output(["node", "-p", "process.execPath"], text=True, timeout=15).strip()
FAULT = ROOT / "tests/native/faults/preload.cjs"
SOURCE = ROOT / "tests/integration/fixtures/source-structure/baseline.jpg"
NOTICE = "Staging entries from an interrupted run could not be safely removed."


def hdi(*args):
    subprocess.run(["hdiutil", *args], check=True, timeout=100)


@contextmanager
def mounted(image, target):
    hdi("attach", "-quiet", "-nobrowse", "-mountpoint", target, image)
    try:
        yield
    finally:
        hdi("detach", "-quiet", target)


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
        hdi("create", "-quiet", "-size", "64m", "-fs", filesystem, "-volname", "IFTPCARD", disk)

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


for filesystem in ("HFS+", "MS-DOS FAT32", "ExFAT"):
    with tempfile.TemporaryDirectory(prefix="iftp-staging-recovery-") as work:
        run(Path(work).resolve(), filesystem)
