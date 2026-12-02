"use strict";

/*
 * A filesystem tree the walk can be driven against.
 *
 * Shaped like the real tree: an opened listing provides names and inspection
 * of those names. Direct inspection resolves a separately selected path.
 *
 * Identity defaults to the path, which is what a filesystem where every name
 * is its own file would say. A test that wants two names to be one file --
 * which is what a Mac says by default, being case-insensitive -- passes them
 * the same identity.
 */
function treeOf(shape, kinds = {}, identities = {}) {
    return {
        entries(folder) {
            const names = shape[folder];
            return names ? { names, validate: () => null, inspect: (name) => this.inspect(this.standardize(`${folder}/${name}`)) } : { kind: "unreadable" };
        },

        inspect(path) {
            const kind = kinds[path] ?? (shape[path] ? "directory" : "file");

            return {
                kind,
                // Nothing to read means nothing to identify.
                identity: kind === "missing" ? "" : identities[path] ?? path
            };
        },

        standardize: (path) => path.replace(/\/+$/u, "")
    };
}

module.exports = { treeOf };
