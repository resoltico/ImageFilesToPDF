"""Verify interrupted staging recovery across real macOS volume changes."""
import json
import os
from pathlib import Path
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


def valid_pdf(file):
    subprocess.run(["qpdf", "--check", file], check=True, timeout=15, stdout=subprocess.DEVNULL)


def run(root):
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
        hdi("create", "-quiet", "-size", "32m", "-fs", "HFS+", "-volname", "IFTP Recovery", disk)

    def convert(output, interrupt=False):
        fault = ["--require", FAULT] if interrupt else []
        config = dict(env, IFTP_TEST_FAULT="crash-after-destination-staging",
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
        observed = ready.parent.stat()
        assert journal["staging"][0]["directory"] == str(ready.parent)
        assert journal["staging"][0]["owned"] == f"{observed.st_dev}:{observed.st_ino}"
        assert not (mount / name).exists()
        assert ready.is_file() and ready.stat().st_size == 0
        valid_pdf(record.parent / journal["file"])
        return ready

    recovered = downloads / "abandoned.pdf"
    with mounted(original, mount):
        ready = interrupt(recovered.name)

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
        assert list(downloads.glob("*.pdf")) == [recovered]
    print("A different HFS+ image at the same path retained its unrelated file.", flush=True)

    with mounted(original, mount):
        assert ready.is_file() and ready.stat().st_size == 0
        online = convert(root / "online.pdf")
        assert NOTICE not in online and not ready.parent.exists() and not journals(), online
        assert list(downloads.glob("*.pdf")) == [recovered]
        missing = interrupt("already-absent.pdf")
        missing.unlink()
        missing.parent.rmdir()
        absent = convert(root / "absent.pdf")
        assert NOTICE not in absent and not journals(), absent
        assert sorted(file.name for file in downloads.glob("*.pdf")) == ["abandoned.pdf", "already-absent.pdf"]
        valid_pdf(downloads / "already-absent.pdf")
    print("Reattachment cleaned owned staging without duplicate recovery. True absence retired the journal.", flush=True)


with tempfile.TemporaryDirectory(prefix="iftp-staging-recovery-") as work:
    run(Path(work).resolve())
