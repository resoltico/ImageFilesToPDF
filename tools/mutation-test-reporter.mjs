import { tap } from "node:test/reporters";

async function* baseline(events) {
    let complete = false;
    for await (const event of events) {
        if (event.type === "test:summary" && event.data.entryFile === undefined) {
            const { success, counts } = event.data;
            complete = success && counts.passed > 0 && counts.tests === counts.passed &&
                !counts.skipped && !counts.todo && !counts.cancelled && !counts.failed;
        }
        yield event;
    }
    if (!complete) { throw new Error(`The mutation baseline did not execute every test in ${process.argv[1]}.`); }
}

// TAP still carries test failures to Stryker. Its parser treats empty and skipped
// plans as successful, so only a complete Node test summary qualifies the baseline.
export default async function* mutationTestReporter(events) {
    yield* tap(process.env.STRYKER_DRY_RUN === "true" ? baseline(events) : events);
}
