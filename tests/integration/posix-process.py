#!/usr/bin/env python3
"""Native process, capture and restart checks against the distributed CJS."""
import json
import os
from pathlib import Path
import pty
import shlex
import shutil
import signal
import subprocess
import tempfile
import time
import sys

REPO = Path(__file__).resolve().parents[2]
ARTIFACT = Path(os.environ.get("IFTP_TEST_CLI", REPO / "dist/Image-Files-to-PDF.cjs")).resolve()
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], cwd=REPO, text=True).strip())


def wait_for(predicate, description):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(0.02)
    raise AssertionError(description)


def helper_pid(engine):
    if sys.platform != "darwin":
        return None
    for line in subprocess.check_output(["/bin/ps", "-axo", "pid=,ppid=,comm="], text=True).splitlines():
        pid, parent, command = line.strip().split(None, 2)
        if int(parent) == engine and Path(command).name == "osascript":
            return int(pid)
    return None


def wait_for_helper(engine):
    return wait_for(lambda: helper_pid(engine), "the macOS engine helper did not start") if sys.platform == "darwin" else None


def wait_for_helper_exit(helper):
    if helper is None:
        return

    def exited():
        status = subprocess.run(["/bin/ps", "-p", str(helper), "-o", "stat="], capture_output=True, text=True)
        return status.returncode == 1 and not status.stdout.strip()

    wait_for(exited, "the macOS helper survived the engine")


def args(settings, source):
    request = settings.with_suffix(".request.json")
    request.write_text(json.dumps(dict(schemaVersion=2, inputs=[str(source)],
                                       destination={"kind": "beside-sources"}, settings=json.loads(settings.read_text()),
                                       recursive=True, allowPartial=True)), encoding="utf-8")
    return [str(NODE), str(ARTIFACT), "machine", "convert", "--request", str(request)]


def cli(settings, source, env, status=0, timeout=30):
    run = subprocess.run(args(settings, source), env=env, capture_output=True, text=True, timeout=timeout)
    assert run.returncode == status, run.stderr
    return json.loads(run.stdout)


def wrapper(directory, tool, operation):
    executable = directory / (tool + "-probe")
    executable.write_text(
        '#!/bin/sh\n'
        f'case "$*" in {operation})\n'
        '    if [ -n "${IFTP_TEST_AFTER_SAVE:-}" ] && [ ! -f "$IFTP_TEST_AFTER_SAVE" ]; then\n'
        '        exec "$IFTP_TEST_TOOL" "$@"\n'
        '    fi\n'
        '    printf "%s\n" "$$" > "$IFTP_TEST_STARTED"\n'
        '    remaining=1500\n'
        '    while [ ! -f "$IFTP_TEST_RELEASE" ] && [ "$remaining" -gt 0 ]; do\n'
        '        sleep 0.04; remaining=$((remaining - 1))\n'
        '    done\n'
        '    [ -f "$IFTP_TEST_RELEASE" ] || exit 124\n'
        '    "$IFTP_TEST_TOOL" "$@"\n'
        '    status=$?\n'
        '    printf "settled\n" > "$IFTP_TEST_FINISHED"\n'
        '    exit "$status"\n'
        ';; esac\n'
        'exec "$IFTP_TEST_TOOL" "$@"\n',
        encoding="utf-8",
    )
    executable.chmod(0o700)
    return executable


def probe_env(folder, env, tool, executable):
    return {
        **env,
        f"IMAGE_FILES_TO_PDF_{tool.upper()}": str(executable),
        "IFTP_TEST_TOOL": shutil.which(tool),
        **{f"IFTP_TEST_{key.upper()}": str(folder / key) for key in ("started", "release", "finished")},
    }


def stop_from_terminal(folder, settings, source, env, saved=None):
    stdout = folder / "receipt"
    stderr = folder / "stderr"
    command = args(settings, source)
    pid, terminal = pty.fork()
    if pid == 0:
        with stdout.open("wb") as output, stderr.open("wb") as errors:
            os.dup2(output.fileno(), 1)
            os.dup2(errors.fileno(), 2)
            os.execve(NODE, command, env)
    reaped = False
    try:
        wait_for((folder / "started").exists, "the decoder did not start")
        helper = wait_for_helper(pid)
        before = saved.read_bytes() if saved else None
        os.write(terminal, b"\x03")
        time.sleep(0.2)
        assert os.waitpid(pid, os.WNOHANG)[0] == 0, "Stop must leave the in-flight command running"
        (folder / "release").touch()
        _, status = wait_for(lambda: (item := os.waitpid(pid, os.WNOHANG))[0] and item,
                             "the conversion did not stop after the decoder settled")
        reaped = True
        assert os.waitstatus_to_exitcode(status) == 1, stderr.read_text()
        assert (folder / "finished").exists()
        receipt = json.loads(stdout.read_text())
        assert receipt["state"] == "canceled"
        if saved:
            document = receipt["documents"][0]
            assert document["state"] == "saved" and Path(document["output"]) == saved
            assert saved.read_bytes() == before
            assert not (source / "second.pdf").exists()
            subprocess.run(["pdfcpu", "validate", "--conf", "disable", "--mode=strict", saved],
                           check=True, capture_output=True)
        else:
            assert not source.with_suffix(".pdf").exists()
        wait_for_helper_exit(helper)
    except AssertionError as error:
        raise AssertionError(f"{error}: {stderr.read_text() if stderr.exists() else 'no stderr'}") from error
    finally:
        (folder / "release").touch()
        os.close(terminal)
        if not reaped:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
            except ProcessLookupError:
                pass
        if (folder / "started").exists():
            wait_for((folder / "finished").exists, "the instrumented decoder did not settle")


def stop_after_publication(folder, settings, original, env):
    folder.mkdir()
    inputs = folder / "album"
    inputs.mkdir()
    for name in ("first.png", "second.png"):
        (inputs / name).write_bytes(original)
    separate = folder / "separate.json"
    separate.write_text(settings.read_text().replace('"combined"', '"separate"'), encoding="utf-8")
    saved = inputs / "first.pdf"
    tool = wrapper(folder, "vips", "thumbnail*input-0*")
    delayed = {**probe_env(folder, env, "vips", tool), "IFTP_TEST_AFTER_SAVE": str(saved)}
    stop_from_terminal(folder, separate, inputs, delayed, saved)
    assert sorted(file.name for file in inputs.iterdir()) == ["first.pdf", "first.png", "second.png"]
    assert all(file.read_bytes() == original for file in inputs.glob("*.png"))


def crash_and_restart(folder, work, settings, source, env, delayed):
    child = subprocess.Popen(args(settings, source), env=delayed, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wait_for((folder / "started").exists, "the writer did not register")
        helper = wait_for_helper(child.pid)
        owner = next(file for file in work.glob("run-*/owner.json")
                     if json.loads(file.read_text())["pid"] == child.pid)
        guard = owner.parent / "command-in-flight"
        assert guard.exists()
        writer = int((folder / "started").read_text())
        child.kill()
        assert child.wait(10) == -signal.SIGKILL
        wait_for_helper_exit(helper)
        os.kill(writer, 0)
        again = cli(settings, source, env)
        assert guard.exists(), "startup removed a workspace with a live writer"
        assert any(item["code"] == "workspace-retained" and Path(item["diagnostic"]["path"]).samefile(owner.parent)
                   for item in again["diagnostics"])
        assert not (folder / "finished").exists()
    finally:
        (folder / "release").touch()
        if (folder / "started").exists():
            wait_for((folder / "finished").exists, "the detached writer did not settle")
        if child.poll() is None:
            child.kill()
            child.wait(10)


def stale_owner(work, settings, source, env):
    program = """
const { workspaceStore } = require('./src/engine/workspaces.js');
const { localFilesystem } = require('./src/engine/filesystem.js');
const { spawnSync } = require('node:child_process');
(async () => {
  const store = await workspaceStore(localFilesystem(null, null), {
    request([exe,...argv]) { return spawnSync(exe,argv,{encoding:'utf8',env:{...process.env,LC_ALL:'C',TZ:'UTC'}}); }
  }, null);
  process.stdout.write(await store.create());
})().catch((error) => { process.stderr.write(String(error)); process.exitCode = 1; });
"""
    directory = Path(subprocess.check_output([NODE, "-e", program], cwd=REPO, env=env, text=True))
    foreign = Path(tempfile.mkdtemp(dir=directory.parent, prefix="other-"))
    subprocess.run([NODE, ARTIFACT, "--help"], env=env, capture_output=True, check=True)
    invalid = subprocess.run([NODE, ARTIFACT, "machine", "convert"], env=env, capture_output=True)
    assert invalid.returncode == 2 and directory.is_dir()
    result = cli(settings, source, env)
    assert foreign.is_dir() and not directory.exists()
    assert any(item["code"] == "workspace-reclaimed" and item["diagnostic"]["path"] == str(directory)
               for item in result["diagnostics"])
    assert next(work.glob("run-*/command-in-flight")).exists(), "an unknown writer marker was removed"


def changed_source(folder, settings, source, original, env):
    source.write_bytes(original)
    program = wrapper(folder, "vipsheader", "*changed.png*")
    delayed = probe_env(folder, env, "vipsheader", program)
    child = subprocess.Popen(args(settings, source), env=delayed, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        wait_for((folder / "started").exists, "the admission inspection did not start")
        successor = folder / "successor.png"
        subprocess.run(["vips", "black", successor, "32", "32"], check=True, capture_output=True)
        successor.replace(source)
        changed = source.read_bytes()
        (folder / "release").touch()
        stdout, stderr = child.communicate(timeout=30)
        assert child.returncode == 1, stderr
        receipt = json.loads(stdout)
        assert receipt["documents"][0]["state"] == "failed", stdout
        assert "source changed" in str(receipt["documents"][0]["issues"]).lower(), stdout
        assert source.read_bytes() == changed and changed != original
        assert not source.with_suffix(".pdf").exists()
    finally:
        if child.poll() is None:
            (folder / "release").touch()
            child.kill()
            child.wait(10)
        if (folder / "started").exists():
            wait_for((folder / "finished").exists, "the instrumented header tool did not settle")


def trace_tool(folder, tool, hook):
    executable = folder / f"trace-{tool}"
    actual = shutil.which(tool)
    assert actual, f"{tool} must be on PATH"
    executable.write_text(f'#!/bin/sh\n{hook}\nexec {shlex.quote(actual)} "$@"\n', encoding="utf-8")
    executable.chmod(0o700)
    return executable


def long_arguments(folder, settings, original, env):
    depth = folder
    for index in range(5):
        depth = depth / (str(index) + ("d" * 100))
    depth.mkdir(parents=True)
    images = 40  # Exceed one full 32-page queue.
    sources = [depth / (f"{index:03d}" + ("n" * 165) + ".png") for index in range(205)]
    assert sum(len(os.fsencode(file)) + 1 for file in sources) > 131072
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"/>'
    for index, file in enumerate(sources):
        file.write_bytes(original if index < images else svg)
    header = trace_tool(folder, "vipsheader", r'''if [ "$1" = -a ]; then
    printf '%s\n' "$@" >> "$IFTP_HEADER_TRACE"
fi''')
    pdf = trace_tool(folder, "pdfcpu", r'''if [ "$1" = import ]; then
    ( output=$6; shift 6; imported=$#; set -- "${output%/*}"/*-page.*; printf '%s %s\n' "$imported" "$#" ) >> "$IFTP_PDF_TRACE"
fi''')
    header_log = folder / "header-trace"
    pdf_log = folder / "pdf-trace"
    recorded = {**env, "IMAGE_FILES_TO_PDF_VIPSHEADER": str(header), "IFTP_HEADER_TRACE": str(header_log),
                "IMAGE_FILES_TO_PDF_PDFCPU": str(pdf), "IFTP_PDF_TRACE": str(pdf_log)}
    started = time.monotonic()
    result = cli(settings, folder, recorded, status=1, timeout=180)
    assert result["state"] == "incomplete"
    document, = result["documents"]
    included = [str(file) for file in sources[:images]]
    assert document["state"] == "saved" and document["sources"] == included
    assert [entry["path"] for entry in result["rejected"]] == [str(file) for file in sources[images:]]
    assert all(entry["code"] == "unsupported-content" for entry in result["rejected"])
    batches = [batch.splitlines() for batch in header_log.read_text().split("-a\n")[1:]]
    observed = [batch for batch in batches if Path(batch[0]).is_relative_to(depth)]
    captured = batches[len(observed):]
    assert len(observed) > 1 and batches[:len(observed)] == observed
    assert [file for batch in observed for file in batch] == list(map(str, sources))
    assert [Path(file).name for batch in captured for file in batch] == [f"input-{index}" for index in range(images)]
    assert all(1 <= len(batch) <= 4 for batch in captured)
    assert all(len(os.fsencode(header)) + sum(len(os.fsencode(file)) + 1 for file in batch) + 4 <= 122880
               for batch in batches)
    imports = [tuple(map(int, entry.split())) for entry in pdf_log.read_text().splitlines()]
    assert len(imports) > 1 and sum(imported for imported, _ in imports) == images
    assert all(0 < imported <= 32 and imported <= on_disk <= 33 for imported, on_disk in imports)
    assert int(subprocess.check_output(["qpdf", "--show-npages", document["output"]], text=True)) == images
    assert all(file.read_bytes() == (original if index < images else svg) for index, file in enumerate(sources))
    print(f"Native argv budget: {len(observed)} source and {len(captured)} capture header batches; "
          f"page imports {imports}; {time.monotonic() - started:.1f}s.")


def main():
    with tempfile.TemporaryDirectory(prefix="iftp-posix-") as directory:
        folder = Path(directory).resolve()
        work = folder / "temp"
        work.mkdir()
        home = folder / "home"
        home.mkdir()
        state = folder / "state"
        workspace = (home / "Library/Application Support/Image Files to PDF/Workspaces"
                     if sys.platform == "darwin" else state / "image-files-to-pdf/workspaces")
        env = {**os.environ, "TMPDIR": str(work), "HOME": str(home), "XDG_STATE_HOME": str(state), "XDG_CONFIG_HOME": str(folder / "config")}
        settings = folder / "settings.json"
        settings.write_text('{"mode":"combined","paperSize":"A4","orientation":"Portrait","resolutionLimit":300,"quality":82,"background":"#FFFFFF"}')
        source = folder / "input.png"
        subprocess.run(["vips", "black", source, "64", "48"], check=True, capture_output=True)
        original = source.read_bytes()
        for check in ("terminal", "crash", "change"):
            (folder / check).mkdir()
        terminal = folder / "terminal"
        delayed = wrapper(terminal, "vips", "thumbnail*input-0*")
        stop_from_terminal(terminal, settings, source, probe_env(terminal, env, "vips", delayed))
        stop_after_publication(folder / "after-save", settings, original, env)
        crash = folder / "crash"
        delayed = wrapper(crash, "vips", "thumbnail*input-0*")
        crash_and_restart(crash, workspace, settings, source, env, probe_env(crash, env, "vips", delayed))
        stale_owner(workspace, settings, source, env)
        changed_source(folder / "change", settings, folder / "change" / "changed.png", original, env)
        long_arguments(folder / "long-argv", settings, original, env)
        assert source.read_bytes() == original
        print("Native POSIX terminal Ctrl+C before and after a save, detached writer at SIGKILL, dead-idle reclamation, helper exit, changed source and split native argv passed.")


if __name__ == "__main__":
    main()
