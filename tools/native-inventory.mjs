import { parse } from "acorn";

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function branchEntries(node) {
    switch (node.type) {
    case "IfStatement":
    case "ConditionalExpression": return [node.consequent, node.alternate];
    case "LogicalExpression": return [node.right];
    case "SwitchCase": return node.consequent.slice(0, 1);
    case "CatchClause": return [node.body];
    default: return [];
    }
}

function optionalReceiver(node) {
    let member = null;
    let current = node.expression;
    while (["MemberExpression", "CallExpression"].includes(current.type)) {
        if (current.optional) {
            if (member || current.type !== "MemberExpression") {
                throw new Error("Native coverage needs a reference-preserving probe for this optional chain.");
            }
            member = current.object;
        }
        current = current.type === "MemberExpression" ? current.object : current.callee;
    }
    return member;
}

function inferredName(left, right) {
    if (left.type !== "Identifier") { return null; }
    const anonymous = ["ArrowFunctionExpression", "FunctionExpression", "ClassExpression"].includes(right.type) && !right.id;
    return anonymous ? left.name : null;
}

function defaultSite(node, owner) {
    if (!owner) { throw new Error("Native coverage needs a completion witness for this destructuring default."); }
    const { left, right } = node;
    return { kind: "default", start: right.start, end: right.end, witness: owner, name: inferredName(left, right) };
}

function testSite(expression, kind) {
    return expression && { start: expression.start, end: expression.end, kind };
}

function decisionOf(node, owner, parent, labelStart) {
    switch (node.type) {
    case "IfStatement":
    case "ConditionalExpression":
    case "WhileStatement":
    case "DoWhileStatement":
    case "ForStatement": return testSite(node.test, "truth");
    case "ForInStatement":
    case "ForOfStatement": return { kind: "iteration", start: node.start, end: node.end, labelStart, body: node.body };
    case "SwitchStatement": return { kind: "dispatch", start: node.start, end: node.end, labelStart, node };
    case "SwitchCase": return node.test && { kind: "case", start: node.test.start, end: node.test.end, dispatch: parent.start };
    case "LogicalExpression": return testSite(node.left, node.operator === "??" ? "nullish" : "truth");
    case "ChainExpression": return testSite(optionalReceiver(node), "optional");
    case "AssignmentPattern": return defaultSite(node, owner);
    case "AssignmentExpression":
        if (["&&=", "||=", "??="].includes(node.operator)) {
            return { kind: "assignment", start: node.start, end: node.end, right: node.right,
                name: inferredName(node.left, node.right) };
        }
        return null;
    default: return null;
    }
}

function childOwner(node, parent, key, owner) {
    if (FUNCTIONS.has(node.type)) { return key === "params" ? { kind: "body", node: node.body } : null; }
    if (node.type === "VariableDeclaration") {
        return ["Program", "BlockStatement", "SwitchCase"].includes(parent.type)
            ? { kind: "statement", node } : null;
    }
    if (node.type === "AssignmentPattern" && key === "right") { return null; }
    return owner;
}

/** Source inventory independent of which branches V8 chooses to enumerate. */
export function nativeInventory(source) {
    const identifiers = new Set();
    const ast = parse(source, { ecmaVersion: "latest", sourceType: "script", allowHashBang: true,
        onToken(token) { if (token.type.label === "name") { identifiers.add(token.value); } } });
    const functions = [];
    const branches = new Set();
    const decisions = [];
    function visit(node, parent, owner, labelStart) {
        const decision = decisionOf(node, owner, parent, labelStart ?? node.start);
        if (decision) { decisions.push(decision); }
        if (FUNCTIONS.has(node.type)) {
            const method = parent.type === "MethodDefinition" || (parent.type === "Property" && (parent.method || parent.kind !== "init"));
            functions.push({ start: method ? parent.start : node.start, end: node.body.start, name: node.id?.name ?? "(anonymous)" });
        }
        for (const branch of branchEntries(node).filter(Boolean)) {
            const entry = branch.type === "BlockStatement" ? branch.body[0] : branch;
            if (entry) { branches.add(entry.start); }
        }
        const childLabel = node.type === "LabeledStatement" ? labelStart ?? node.start : undefined;
        for (const [key, field] of Object.entries(node)) {
            const currentOwner = childOwner(node, parent, key, owner);
            for (const child of Array.isArray(field) ? field : [field]) {
                if (child?.type) { visit(child, node, currentOwner, childLabel); }
            }
        }
    }
    visit(ast, null, null);
    return { functions, branches, decisions, identifiers };
}
