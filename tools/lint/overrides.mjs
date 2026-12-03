import { readFromDisk } from "./consistency.mjs";

/*
 * Stable exact, caret and tilde ranges are the dependency forms in this lock.
 * Other npm forms fail visibly so a dependency update cannot be guessed at.
 */
const VERSION = /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)$/u;
const RANGE = /^(?<operator>[~^]?)(?<version>\d+\.\d+\.\d+)$/u;

// Published, inclusive-start and exclusive-end affected intervals.
const ADVISORIES = {
    // https://github.com/advisories/GHSA-3g3m-2fjr-6pw4
    glob: [["9.0.0", "13.0.7"], ["14.0.0", "14.0.2"]],
    // https://github.com/advisories/GHSA-g3hv-75wg-m249
    minimatch: [["7.0.0", "11.0.1"]],
    // https://github.com/advisories/GHSA-6pq8-jhm2-2vcw
    qs: [["6.7.0", "6.16.1"]]
};

function parts(version, where) {
    const match = VERSION.exec(version);
    if (!match) { throw new Error(`${where}: unsupported version ${version}`); }
    const numbers = ["major", "minor", "patch"].map((name) => Number(match.groups[name]));
    if (!numbers.every(Number.isSafeInteger)) { throw new Error(`${where}: unsupported version ${version}`); }
    return numbers;
}

function compare(left, right) {
    return left.map((value, index) => value - right[index]).find((difference) => difference !== 0) ?? 0;
}

function parseRange(range, where) {
    const match = RANGE.exec(range);
    if (!match) { throw new Error(`${where}: unsupported range form ${range}`); }
    return { floor: parts(match.groups.version, where), operator: match.groups.operator };
}

function within(actual, { floor, operator }) {
    if (operator === "") { return compare(actual, floor) === 0; }
    const [major, minor, patch] = floor;
    const tilde = operator === "~";
    if (actual[0] !== major || ((tilde || major === 0) && actual[1] !== minor)) { return false; }
    if (!tilde && major === 0 && minor === 0) { return actual[2] === patch; }
    return compare(actual, floor) >= 0;
}

export function satisfies(version, range, where = "package-lock.json") {
    return within(parts(version, where), parseRange(range, where));
}

export function declaredRanges(lock, name) {
    return Object.entries(lock.packages).flatMap(([owner, entry]) =>
        ["dependencies", "optionalDependencies", "peerDependencies"]
            .map((kind) => entry[kind]?.[name])
            .filter(Boolean)
            .map((range) => ({ owner: owner || "(root)", range })));
}

function allowsAffected({ range, owner }, affected) {
    const declared = parseRange(range, owner);
    return affected.some(([lower, upper]) => {
        const firstShared = compare(declared.floor, lower) >= 0 ? declared.floor : lower;
        return compare(firstShared, upper) < 0 && within(firstShared, declared);
    });
}

function installedVersions(lock, name) {
    const suffix = `node_modules/${name}`;
    return Object.entries(lock.packages).filter(([owner]) => owner === suffix || owner.endsWith(`/${suffix}`))
        .map(([, entry]) => entry.version);
}

export function overrideProblems(manifest, lock, contributing, advisories = ADVISORIES) {
    return Object.entries(manifest.overrides ?? {}).flatMap(([name, version]) => {
        const ranges = declaredRanges(lock, name);
        const installed = installedVersions(lock, name);
        const pin = parts(version, "package.json");
        const problems = [];
        const affected = advisories[name]?.map((interval) => interval.map((value) => parts(value, name)));
        if (!affected) { problems.push(`override ${name} has no tracked affected versions`); }
        else if (affected.some(([start, end]) => compare(pin, start) >= 0 && compare(pin, end) < 0)) {
            problems.push(`override ${name}@${version} falls in a tracked affected range`);
        }
        if (ranges.length === 0) { problems.push(`override ${name} has no dependent`); }
        else if (affected && !ranges.map((range) => allowsAffected(range, affected)).includes(true)) {
            problems.push(`no dependent of ${name} permits a tracked affected version; remove the override`);
        }
        if (installed.length === 0 || !installed.every((actual) => actual === version)) {
            problems.push(`the lockfile does not resolve every ${name} to the override ${version}`);
        }
        if (!contributing.includes(`\`${name}\``)) { problems.push(`override ${name} is not documented in CONTRIBUTING.md`); }
        return problems;
    });
}

export async function checkOverrides(read = readFromDisk) {
    const manifest = JSON.parse(await read("package.json"));
    const problems = overrideProblems(manifest, JSON.parse(await read("package-lock.json")), await read("CONTRIBUTING.md"));
    if (problems.length > 0) { throw new Error(problems.join("\n")); }
    return Object.keys(manifest.overrides ?? {}).length;
}
