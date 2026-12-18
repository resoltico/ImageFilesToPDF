import { parseScript, syntaxNodes } from "./javascript.mjs";

export const FINDER_UI_FIELD = "finderUI";

export function embeddedFinderUIIn(text, ecmaVersion) {
    let ui = null;
    for (const node of syntaxNodes(parseScript(text, ecmaVersion))) {
        if (node.type === "Property" && (node.key.name ?? node.key.value) === FINDER_UI_FIELD &&
            node.value.type === "Literal" && typeof node.value.value === "string") {
            if (ui !== null) { throw new Error("The Finder artifact has more than one embedded UI."); }
            const { value: source, start, end } = node.value;
            ui = { source, start, end };
        }
    }
    return ui;
}

export function embeddedEngineIn(text, ecmaVersion) {
    const ui = embeddedFinderUIIn(text, ecmaVersion);
    if (ui === null) { return null; }
    const tree = parseScript(ui.source, ecmaVersion);
    for (const node of syntaxNodes(tree)) {
        if (node.type === "ObjectExpression") {
            const properties = new Map(node.properties.filter((property) => property.value?.type === "Literal")
                .map((property) => [property.key.name ?? property.key.value, property.value]));
            const filename = properties.get("filename");
            const source = properties.get("source");
            const identity = properties.get("identity");
            if (/^engine-.+\.cjs$/u.test(filename?.value ?? "") && typeof source?.value === "string") {
                return { filename: filename.value, source: source.value, identity: identity?.value };
            }
        }
    }
    return null;
}
