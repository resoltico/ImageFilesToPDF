#!/usr/bin/env python3
"""Own one test command and any children it leaves behind on Linux."""

import ctypes
import json
import os
import select
import signal
import subprocess
import sys
import time


def report(**record):
    try:
        os.write(3, (json.dumps(record) + "\n").encode())
    except (BrokenPipeError, ConnectionResetError):
        pass


def send(pid, sig):
    """A child is ours until this single-threaded supervisor reaps it."""
    try:
        handle = os.pidfd_open(pid)
        try:
            if os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
                signal.pidfd_send_signal(handle, sig)
                return True
        finally:
            os.close(handle)
    except (ChildProcessError, ProcessLookupError):
        pass
    return False


def reap():
    deadline = time.monotonic() + 5
    terminated = 0
    killed = set()
    while True:
        try:
            while (settled := os.waitpid(-1, os.WNOHANG)[0]):
                killed.discard(settled)
        except ChildProcessError:
            return terminated
        if time.monotonic() >= deadline:
            raise RuntimeError("Owned descendants did not settle within the cleanup bound.")
        with open("/proc/thread-self/children", encoding="ascii") as listing:
            children = {int(pid) for pid in listing.read().split()}
        killed.intersection_update(children)
        for pid in children - killed:
            if send(pid, signal.SIGKILL):
                killed.add(pid)
                terminated += 1
        time.sleep(0.01)


def relay(child, stopping):
    messages = b""
    while child.poll() is None and not stopping():
        readable, _, _ = select.select([3], [], [], 0.02)
        if not readable:
            continue
        data = os.read(3, 32)
        if not data:
            return
        messages += data
        while b"\n" in messages:
            command, messages = messages.split(b"\n", 1)
            sig = signal.SIGTERM if command == b"term" else signal.SIGKILL
            send(child.pid, sig)


def main(argv):
    if not hasattr(os, "pidfd_open") or not hasattr(signal, "pidfd_send_signal"):
        raise RuntimeError("Linux containment requires Python with pidfd support.")
    handle = os.pidfd_open(os.getpid())
    try:
        signal.pidfd_send_signal(handle, 0)
    finally:
        os.close(handle)
    set_child_subreaper = 36
    if ctypes.CDLL(None, use_errno=True).prctl(set_child_subreaper, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Could not become a child subreaper.")
    with open("/proc/thread-self/children", encoding="ascii"):
        pass

    requested = False

    def interrupt(_signal, _frame):
        nonlocal requested
        requested = True

    # A terminating suite signals the whole process group. Stay alive long
    # enough to reap the separately detached tools this supervisor owns.
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    child = subprocess.Popen(argv)
    try:
        report(pid=child.pid)
        relay(child, lambda: requested)
    finally:
        if child.poll() is None:
            send(child.pid, signal.SIGKILL)
        status = child.wait(timeout=5)
        terminated = reap()
    report(status=status, terminated=terminated)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        report(error=str(error))
        sys.exit(1)
