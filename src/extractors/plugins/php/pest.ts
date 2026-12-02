import type { Node } from "web-tree-sitter";
import type { CallInfo, FunctionInfo } from "../../../types/analysis.js";
import { extractCalls } from "../../shared/call-graph.js";

/** Pest's registrations: a case, a group around cases, a hook. */
const CASES = new Set(["it", "test", "todo"]);
const SUITES = new Set(["describe"]);
const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"]);

/** The functions this reader created: core's production-file gate removes exactly these, never another function with a `testCase`. */
export const pestCreated = new WeakSet<FunctionInfo>();

/** Cheap gate: the source calls one of the registrations at all. */
export const PEST_GATE = /\b(?:it|test|describe|beforeEach|afterEach|beforeAll|afterAll)\s*\(/;

interface Registration { node: Node; closure: Node | null; kind: "case" | "suite" | "hook"; title: string; }

/** The text of a string argument, unquoted, or the class a `Club::class` names; null for anything else (a variable, a concatenation). */
function stringOf(arg: Node | undefined): string | null {
  const value = arg?.type === "argument" ? arg.namedChildren[0] : arg;
  if (value?.type === "class_constant_access_expression" && /::\s*class$/.test(value.text)) return value.text.replace(/\s*::\s*class$/, "").replace(/^\\/, "");
  if (!value || (value.type !== "string" && value.type !== "encapsed_string")) return null;
  return value.text.slice(1, -1).replace(/\s+/g, " ").trim() || null;
}

/** `it('x', fn)`, `describe('x', function () {…})`, `beforeEach(…)`, with any `->with(…)->group(…)` chain around it; null for another statement. */
function registrationOf(statement: Node): Registration | null {
  if (statement.type !== "expression_statement") return null;
  let call: Node | null | undefined = statement.namedChildren[0];
  // `it('x', …)->with([…])->skip()`: the chain's innermost object is the registration.
  while (call?.type === "member_call_expression") call = call.childForFieldName("object");
  if (call?.type !== "function_call_expression") return null;
  const name = call.childForFieldName("function")?.text;
  const args = call.childForFieldName("arguments")?.namedChildren ?? [];
  if (!name) return null;
  const closureOf = (arg: Node | undefined): Node | null => {
    const v = arg?.type === "argument" ? arg.namedChildren[0] : arg;
    return v && (v.type === "anonymous_function" || v.type === "arrow_function") ? v : null;
  };
  if (HOOKS.has(name)) {
    const closure = closureOf(args[0]);
    return closure ? { node: statement, closure, kind: "hook", title: name } : null;
  }
  const title = stringOf(args[0]);
  if (!title) return null;
  if (SUITES.has(name)) {
    const closure = closureOf(args[1]);
    return closure ? { node: statement, closure, kind: "suite", title } : null;
  }
  if (CASES.has(name)) return { node: statement, closure: closureOf(args[1]), kind: "case", title: name === "it" ? `it ${title}` : title };
  return null;
}

/** The statements a closure (or the program) runs directly: a block's, or an arrow function's one expression. */
function statementsOf(root: Node): Node[] {
  const body = root.type === "program" ? root : root.childForFieldName("body");
  return body ? body.namedChildren : [];
}

/**
 * Pest's registrations as functions: each `it('…', fn)`, `test('…', fn)`, `describe('…', fn)` and `beforeEach(fn)` statement of
 * a file's top level (or of a `describe` closure) is a function named by its title path, with the calls its own closure makes
 * (a registration nested in a `describe` is a function of its own). A case with no closure (`it('x')->todo()`) has no calls.
 * Core drops these functions from a production file — an `it()` helper a script defines is no Pest.
 */
export function pestFunctions(root: Node, localTypesOf: (body: Node) => FunctionInfo["localTypes"]): FunctionInfo[] {
  const out: FunctionInfo[] = [];
  const used = new Set<string>();
  const visit = (parent: Node, path: string[]): void => {
    for (const statement of statementsOf(parent)) {
      const reg = registrationOf(statement);
      if (!reg) continue;
      const nested = (n: Node): boolean => n !== reg.closure && n.type === "expression_statement" && reg.kind === "suite" && registrationOf(n) !== null;
      let calls: CallInfo[] = [];
      if (reg.closure) {
        const body = reg.closure.childForFieldName("body");
        calls = reg.kind === "suite" ? extractCalls(body, "php", nested) : extractCalls(body, "php");
      }
      let name = [...path, reg.title].join(" › ").replace(/::/g, ":");
      if (used.has(name)) name = `${name} at line ${statement.startPosition.row + 1}`;
      used.add(name);
      const body = reg.closure?.childForFieldName("body") ?? null;
      const localTypes = body ? localTypesOf(body) : undefined;
      const fn: FunctionInfo = {
        name,
        params: [], returnType: null, isAsync: false, isExported: false, decorators: [],
        calls,
        line: statement.startPosition.row + 1,
        endLine: statement.endPosition.row + 1,
        ...(localTypes?.length ? { localTypes } : {}),
        testCase: { title: reg.title, path, kind: reg.kind },
      };
      pestCreated.add(fn);
      out.push(fn);
      if (reg.kind === "suite" && reg.closure) visit(reg.closure, [...path, reg.title]);
    }
  };
  visit(root, []);
  return out;
}
