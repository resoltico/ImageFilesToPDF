/** Child test discovery and raw output belong to the invoked QA gate. */
export function qaEnvironment() {
    const env = Object.fromEntries(Object.entries(process.env)
        .filter(([name]) => !/^(?:NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|NODE_(?:DISABLE_)?COMPILE_CACHE$|NODE_TEST_|IFTP_FC_FUZZ$|STRYKER_|TAP_)/iu.test(name)));
    // Modules restored from Node's compile cache can have less precise V8 coverage.
    // Node's spawn propagates NODE_V8_COVERAGE even when a supplied env omits
    // it. An explicit undefined binding prevents propagation without exporting it.
    return { ...env, NODE_V8_COVERAGE: undefined, NODE_DISABLE_COMPILE_CACHE: "1" };
}
