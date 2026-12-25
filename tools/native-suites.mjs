import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import process, { stdout } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { COMPLETION_PREFIX, nativeCliCases } from "../tests/integration/lib/native-cli-cases.cjs";

const adapters = ["--test", "--test-concurrency=2", "--test-reporter=spec", "tests/native/**/*.test.cjs"];
const foundations = ["--test", "--test-reporter=spec", "tests/integration/foundations.cjs"];
const nativeCli = ["tests/integration/native-cli.cjs"];
const step = (name, command, args, options = {}) => ({ name, command, args, reports: 0, cli: [], ...options });
const node = (name, args, options) => step(name, process.execPath, args, options);
const integration = (name, command, args = [], options = {}) =>
    step(name, command, [`tests/integration/${name}`, ...args], options);
const powershell = (name, script, ...args) =>
    step(name, "pwsh", ["-NoProfile", "-File", `tests/integration/${script}.ps1`, ...args]);
const cli = (caseSet, options = {}) => [{ caseSet, cases: nativeCliCases({ caseSet, ...options }) }];
const volume = (name, fileSystem) => ({ ...powershell(name, "windows-volume", "-FileSystem", fileSystem),
    cli: cli("cross-volume", { cardVolume: fileSystem === "NTFS" ? undefined : fileSystem }) });

const STOP_GRACE_MS = 12000;
const STOP_POLL_MS = 50;

const suites = {
    macos: [integration("macos-suite.sh", "bash", ["--source-coverage"], { reports: 2, cli: cli("full") })],
    linux: [
        node("native-cli", [...nativeCli, "--case-set", "full", "--second-volume", "/dev/shm"],
            { cli: cli("full", { secondVolume: "/dev/shm" }) }),
        node("redesign", ["tests/integration/redesign.cjs"]),
        integration("posix-process.py", "python3"),
        node("native-adapters", adapters, { reports: 1 }),
        integration("linux-recovery.py", "python3", [], { unprivileged: true }),
        node("foundations", foundations, { reports: 1, unprivileged: true })
    ],
    artifact: [
        node("native-cli", [...nativeCli, "--case-set", "full", "--hevc-unavailable"], { cli: cli("full", { hevcUnavailable: true }) }),
        node("native-adapters", adapters, { reports: 1 }),
        powershell("cloud-files", "windows-cloud-files"),
        powershell("engine", "windows-engine"),
        powershell("recovery", "windows-recovery"),
        volume("ntfs", "NTFS")
    ],
    console: [
        powershell("console-stop", "windows-console"),
        powershell("console-crash", "windows-console", "-Scenario", "Crash"),
        powershell("console-change", "windows-console", "-Scenario", "Change")
    ],
    arguments: [node("windows-arguments", [...nativeCli, "--case-set", "windows-arguments"], { cli: cli("windows-arguments") })],
    cards: [volume("fat32", "FAT32"), volume("exfat", "exFAT")]
};

function schedule(suite) {
    const steps = suites[suite];
    if (!Array.isArray(steps)) { throw new Error(`Unknown native suite: ${suite}.`); }
    return ["macos", "linux"].includes(suite) ? steps : [powershell("powershell", "powershell"), ...steps];
}

function identity(flag) { return Number(execFileSync("id", [flag, "node"], { encoding: "utf8" }).trim()); }

function privileges(unprivileged) {
    if (!unprivileged) { return {}; }
    if (process.getuid() !== 0) { throw new Error("Linux qualification needs the repository's root and unprivileged test accounts."); }
    return { uid: identity("-u"), gid: identity("-g") };
}

function collectEvidence(stream, reports, completedCli) {
    const lines = createInterface({ input: stream });
    lines.on("line", (line) => {
        if (line.startsWith(COMPLETION_PREFIX)) {
            try { completedCli.push(JSON.parse(line.slice(COMPLETION_PREFIX.length))); }
            catch { completedCli.push(null); }
            return;
        }
        const match = /^ℹ (?<field>tests|pass|fail|cancelled|skipped|todo) (?<count>\d+)$/u.exec(line);
        if (!match) { return; }
        const { field, count } = match.groups;
        if (field === "tests") { reports.push({}); }
        const current = reports.at(-1);
        if (current) { current[field] = Number(count); }
    });
}

function validSummary(report) {
    const { tests, pass, skipped, fail, cancelled, todo } = report ?? {};
    return [tests, pass, skipped].every(Number.isSafeInteger) && pass > 0 && skipped >= 0 &&
        tests === pass + skipped && fail === 0 && cancelled === 0 && todo === 0;
}

export function nativeSuiteRequirements(suite) {
    return schedule(suite).map(({ name, reports, cli: expectedCli }) => ({ name, reports, cli: expectedCli }));
}

export function assertNativeSuites(suite, results) {
    const steps = nativeSuiteRequirements(suite);
    if (!Array.isArray(results) || results.length !== steps.length || steps.some(({ name, reports, cli: expectedCli }, index) => {
        const result = results[index];
        return result?.name !== name || result.status !== 0 || !Array.isArray(result.tests) ||
            result.tests.length !== reports || !result.tests.every(validSummary) || !isDeepStrictEqual(result.cli, expectedCli);
    })) { throw new Error(`Missing or invalid native suite completion: ${suite}.`); }
}

function signalStage(child, signal, grouped) {
    if (child.pid === undefined) { return false; }
    if (!grouped) { return child.kill(signal); }
    try { return process.kill(-child.pid, signal); }
    catch (error) {
        if (error.code !== "ESRCH") { throw error; }
        return false;
    }
}

async function stopStage(child, grouped) {
    signalStage(child, "SIGTERM", grouped);
    if (!grouped) { return; }
    const deadline = Date.now() + STOP_GRACE_MS;
    // The stage can close before the rest of its group. Check the group even
    // when the original child has already been reaped.
    while (signalStage(child, 0, grouped)) {
        if (Date.now() >= deadline) { signalStage(child, "SIGKILL", grouped); return; }
        await delay(STOP_POLL_MS);
    }
}

async function waitForStage(child, signal, grouped) {
    const closed = once(child, "close");
    const interrupted = Promise.withResolvers();
    const interrupt = () => interrupted.resolve(signal.reason);
    signal.addEventListener("abort", interrupt, { once: true });
    if (signal.aborted) { interrupt(); }
    try {
        const result = await Promise.race([closed, interrupted.promise]);
        if (Array.isArray(result)) { return result; }
        await stopStage(child, grouped);
        // A separately detached process can still hold a pipe open. Bound the
        // wait on interruption and release this collector's handles.
        const drain = new AbortController();
        try { await Promise.race([closed, delay(STOP_GRACE_MS, null, { signal: drain.signal })]); }
        finally {
            drain.abort();
            child.stdout.destroy();
            child.unref();
        }
        throw result;
    } finally { signal.removeEventListener("abort", interrupt); }
}

async function runSteps(suite, cwd, environment, { signal, afterStep }) {
    const results = [];
    // macOS can block reads from inherited PTY input in a detached session.
    // Give interactive calls their original stdin behavior.
    const grouped = process.platform !== "win32" && !process.stdin.isTTY;
    for (const { name, command, args, reports, cli: expectedCli, unprivileged } of schedule(suite)) {
        signal.throwIfAborted();
        stdout.write(`Native suite: ${name}\n`);
        const child = spawn(command, args, { cwd, env: { ...environment, ...(unprivileged ? { HOME: "/home/node" } : {}) },
            stdio: ["inherit", "pipe", "inherit"], detached: grouped, ...privileges(unprivileged) });
        const tests = [];
        const completedCli = [];
        collectEvidence(child.stdout, tests, completedCli);
        child.stdout.pipe(stdout, { end: false });
        const [status, childSignal] = await waitForStage(child, signal, grouped);
        signal.throwIfAborted();
        if (status !== 0) { throw new Error(`Native suite ${name} failed: ${childSignal ?? status}.`); }
        if (tests.length !== reports || !tests.every(validSummary)) { throw new Error(`Native suite ${name} did not report complete tests.`); }
        if (!isDeepStrictEqual(completedCli, expectedCli)) { throw new Error(`Native suite ${name} did not complete its native CLI cases.`); }
        results.push({ name, status, tests, cli: completedCli });
        afterStep?.();
    }
    return results;
}

export async function runNativeSuites(suite, cwd, environment, afterStep) {
    const interruption = new AbortController();
    const interrupt = (signal) => interruption.abort(new Error(`Native qualification interrupted by ${signal}.`));
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    try { return await runSteps(suite, cwd, environment, { signal: interruption.signal, afterStep }); }
    finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", interrupt);
    }
}
