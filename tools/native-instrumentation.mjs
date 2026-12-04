import { nativeInventory } from "./native-inventory.mjs";

const TAKEN = "iftpNativeDecisionTaken";
const SKIPPED = "iftpNativeDecisionSkipped";
const COMPLETED = "iftpNativeDecisionCompleted";
const WITNESS = `(function ${COMPLETED}() {})()`;

function wrap({ start, end }, opening, closing, probes = []) {
    return [
        { at: start, order: -end, content: opening, probes },
        { at: end, order: -start, closing: true, content: closing, probes: [] }
    ];
}

function initializer(expression, name, index) {
    const key = JSON.stringify(name);
    const opening = name === null ? "" : `({[${key}]: (`;
    const closing = name === null ? "" : `)})[${key}]`;
    return wrap(expression, `((function ${TAKEN}() {})(), (${opening}`, `${closing}))`, [[TAKEN, index, "taken"]]);
}

function witnessEdits({ kind, node }, index) {
    const probes = [[COMPLETED, index, "completed"]];
    if (kind === "statement") {
        return [{ at: node.end, order: -Infinity, content: `;${WITNESS};`, probes }];
    }
    if (node.type === "BlockStatement") {
        const directive = node.body.findLast((statement) => typeof statement.directive === "string");
        return [{ at: directive?.end ?? node.start + 1, order: -Infinity, content: `;${WITNESS};`, probes }];
    }
    return wrap(node, `(${WITNESS}, (`, "))", probes);
}

function iterationEdits({ labelStart, end, body }, index, flag) {
    const taken = `${flag} = true; (function ${TAKEN}() {})();`;
    const skipped = { at: end, order: -labelStart, closing: true,
        content: `; const ${flag}Empty = ${flag} || (function ${SKIPPED}() {})(); }`, probes: [[SKIPPED, index, "skipped"]] };
    const entry = body.type === "BlockStatement"
        ? [{ at: body.start + 1, order: -Infinity, content: taken, probes: [[TAKEN, index, "taken"]] }]
        : wrap(body, `{ ${taken} `, " }", [[TAKEN, index, "taken"]]);
    return [{ at: labelStart, order: -end, content: `{ let ${flag} = false; `, probes: [] }, ...entry, skipped];
}

function dispatchEdits({ labelStart, end, node }, index, state) {
    const fallback = node.cases.findIndex(({ test }) => test === null);
    const at = fallback === -1 ? end - 1 : node.cases[fallback].consequent[0]?.start ?? node.cases[fallback + 1]?.start ?? end - 1;
    const prefix = fallback === -1 ? `${node.cases.length === 0 ? "\n" : "\n; "}default: ` : "";
    return [
        ...wrap({ start: labelStart, end }, `{ let ${state}Value, ${state}Matched = false; `, " }"),
        ...wrap(node.discriminant, `(${state}Value = (`, "))"),
        { at, order: -Infinity, content: `${prefix}const ${state}Default = ${state}Matched || (function ${TAKEN}() {})(); `,
            probes: [[TAKEN, index, "taken"]] }
    ];
}

function caseEdits(decision, index, state) {
    const compared = `((value) => { if (${state}Value === value) { ${state}Matched = true; (function ${TAKEN}() {})(); } return value; })((`;
    return wrap(decision, compared, "))", [[TAKEN, index, "taken"]]);
}

function decisionEdits(decision, index, binding) {
    const { kind } = decision;
    if (kind === "iteration") { return iterationEdits(decision, index, binding(decision.start)); }
    if (kind === "dispatch") { return dispatchEdits(decision, index, binding(decision.start)); }
    if (kind === "case") { return caseEdits(decision, index, binding(decision.dispatch)); }
    if (kind === "default") {
        return [...initializer(decision, decision.name, index), ...witnessEdits(decision.witness, index)];
    }
    if (kind === "assignment") {
        const observed = wrap(decision, `((value) => (function ${COMPLETED}() { return value; })())((`,
            "))", [[COMPLETED, index, "completed"]]);
        return [...observed, ...initializer(decision.right, decision.name, index)];
    }
    const condition = kind === "truth" ? "value" : "value === null || value === void 0";
    return wrap(decision, `((value) => (${condition} ? (function ${TAKEN}() { return value; })() : (function ${SKIPPED}() { return value; })()))((`,
        "))", [[TAKEN, index, "taken"], [SKIPPED, index, "skipped"]]);
}

/**
 * Wrappers evaluate each expression once and preserve its result. For
 * initializers the count of completed evaluations in excess of RHS entries
 * proves a skipped RHS, even when some evaluations threw before completing.
 */
export function instrumentNative(source) {
    const { decisions, identifiers } = nativeInventory(source);
    let prefix = "iftpNativeSite";
    for (const name of identifiers) { if (name.startsWith(prefix)) { prefix = `${name}_`; } }
    const binding = (offset) => `${prefix}${offset}`;
    const edits = decisions.flatMap((decision, index) => decisionEdits(decision, index, binding)).sort((left, right) =>
        left.at - right.at || Number(Boolean(right.closing)) - Number(Boolean(left.closing)) || left.order - right.order);
    const originalOffsets = new Map();
    const probes = new Map();
    const segments = [];
    let generated = 0, original = 0;
    for (const { at, content, probes: witnesses } of edits) {
        segments.push(source.slice(original, at), content);
        for (; original < at; original += 1, generated += 1) { originalOffsets.set(generated, original); }
        for (const [name, index, outcome] of witnesses) {
            probes.set(generated + content.indexOf(`function ${name}`), [index, outcome]);
        }
        generated += content.length;
    }
    segments.push(source.slice(original));
    for (; original < source.length; original += 1, generated += 1) { originalOffsets.set(generated, original); }
    return { text: segments.join(""), originalOffsets, probes };
}
