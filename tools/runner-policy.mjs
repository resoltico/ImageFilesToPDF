// Literal hosted runner labels must name an image. The -latest labels float.
export function assertNamedRunners(subject, labels) {
    const floating = labels.filter((label) => typeof label === "string" && /-latest$/iu.test(label.trim()));
    if (floating.length > 0) {
        throw new Error(`${subject}: runner images must be named, not floating: ${floating.join(", ")}`);
    }
}
