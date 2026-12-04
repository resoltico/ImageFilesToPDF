/** File summaries distinguish an executed test from Node's empty-file pass. */
export default async function* unitTestReceipts(events) {
    for await (const { type, data } of events) {
        if (type === "test:summary") {
            yield `${JSON.stringify({ file: data.entryFile, success: data.success, counts: data.counts })}\n`;
        }
    }
}
