import { fileURLToPath } from "node:url";
import { assertNamedRunners } from "./runner-policy.mjs";

const LINUX = [
    { name: "linux", runner: "ubuntu-24.04-arm", arch: "arm64" },
    { name: "linux-x64", runner: "ubuntu-24.04", arch: "x64" }
];

const WINDOWS_ARM = "windows-11-arm";
const WINDOWS = ["artifact", "console", "arguments", "cards", "npm"];
const MACOS = [
    { name: "macos-integration", coverage: false },
    { name: "macos-coverage", coverage: true }
];

export function nativeMatrices(coverage) {
    const matrices = {
        linux: { include: LINUX },
        windows: { check: coverage ? WINDOWS.filter((check) => check !== "npm") : WINDOWS, runner: [WINDOWS_ARM] },
        macos: { include: MACOS }
    };
    for (const [platform, { runner = [], include = [] }] of Object.entries(matrices)) {
        assertNamedRunners(`${platform} native matrix`, [...runner, ...include.map((row) => row.runner)]);
    }
    return matrices;
}

export function coverageProducers() {
    const { linux, windows, macos } = nativeMatrices(true);
    return new Map([
        ...linux.include.map(({ name, arch }) => [name, { platform: "linux", arch, suite: "linux" }]),
        ...windows.check.map((check) => [`windows-${check}`, { platform: "win32", arch: "arm64", suite: check }]),
        ...macos.include.filter(({ coverage }) => coverage).map(({ name }) => [name, { platform: "darwin", arch: "arm64", suite: "macos" }])
    ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const [, , mode] = process.argv;
    if (!["coverage", "artifact"].includes(mode)) { throw new Error("Specify coverage or artifact for the native matrix."); }
    for (const [platform, matrix] of Object.entries(nativeMatrices(mode === "coverage"))) {
        process.stdout.write(`${platform}=${JSON.stringify(matrix)}\n`);
    }
}
