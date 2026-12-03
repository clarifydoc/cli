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
export const PEST_GATE = /\b(?:it|test|describe|beforeEach|afterEach|beforeAll|afterAll|uses|pest|dataset)\s*\(/;

interface Registration {
  node: Node; closure: Node | null; kind: "case" | "suite" | "hook"; title: string;
  /** What `->with(…)` hands the case: the nodes whose calls build its arguments, and the datasets it names. */
  datasetArgs: Node[]; datasetNames: Array<{ name: string; node: Node }>;
  /** A `dataset('x', …)` declaration: a hook that owes no `file` scope. */
  dataset: boolean;
}

/** The text of a string argument, unquoted, or the class a `Club::class` names; null for anything else (a variable, a concatenation). */
function stringOf(arg: Node | undefined): string | null {
  const value = arg?.type === "argument" ? arg.namedChildren[0] : arg;
  if (value?.type === "class_constant_access_expression" && /::\s*class$/.test(value.text)) return value.text.replace(/\s*::\s*class$/, "").replace(/^\\/, "");
  if (!value || (value.type !== "string" && value.type !== "encapsed_string")) return null;
  return value.text.slice(1, -1).replace(/\s+/g, " ").trim() || null;
}

/** The statement's call chain from the innermost call outward: `it('x', fn)->with([…])->skip()` is `it` then `with`, `skip`. */
function chainOf(statement: Node): { head: Node; links: Array<{ name: string; args: Node[] }> } | null {
  if (statement.type !== "expression_statement") return null;
  let call: Node | null | undefined = statement.namedChildren[0];
  const links: Array<{ name: string; args: Node[] }> = [];
  while (call?.type === "member_call_expression") {
    links.unshift({ name: call.childForFieldName("name")?.text ?? "", args: argsOf(call) });
    call = call.childForFieldName("object");
  }
  return call?.type === "function_call_expression" ? { head: call, links } : null;
}

/** A call's arguments, unwrapped from their `argument` nodes. */
function argsOf(call: Node): Node[] {
  return (call.childForFieldName("arguments")?.namedChildren ?? []).map((a) => (a.type === "argument" ? a.namedChildren[0]! : a)).filter(Boolean);
}

const closureOf = (v: Node | undefined): Node | null => (v && (v.type === "anonymous_function" || v.type === "arrow_function") ? v : null);

/** `it('x', fn)`, `describe('x', function () {…})`, `beforeEach(…)`, `dataset('x', …)`, with any `->with(…)->group(…)` chain around it; null for another statement. */
function registrationOf(statement: Node): Registration | null {
  const chain = chainOf(statement);
  if (!chain) return null;
  const name = chain.head.childForFieldName("function")?.text;
  const args = argsOf(chain.head);
  if (!name) return null;
  const datasetArgs: Node[] = [];
  const datasetNames: Array<{ name: string; node: Node }> = [];
  for (const link of chain.links) {
    if (link.name !== "with") continue;
    for (const a of link.args) {
      const named = stringOf(a);
      if (named !== null && a.type !== "class_constant_access_expression") datasetNames.push({ name: named, node: a });
      else datasetArgs.push(a);
    }
  }
  const made = (kind: Registration["kind"], title: string, closure: Node | null, dataset = false): Registration => ({ node: statement, closure, kind, title, datasetArgs, datasetNames, dataset });
  if (HOOKS.has(name)) {
    const closure = closureOf(args[0]);
    return closure ? made("hook", name, closure) : null;
  }
  const title = stringOf(args[0]);
  if (!title) return null;
  if (name === "dataset") {
    // `dataset('clubs', fn () => […])` or an array: setup the cases naming it through `->with('clubs')` run, a hook of no suite (it names
    // no case itself; the case that names it is what reaches what it calls).
    const reg = made("hook", `dataset ${title}`, closureOf(args[1]), true);
    if (!reg.closure && args[1]) reg.datasetArgs = [args[1]];
    return reg;
  }
  if (SUITES.has(name)) {
    const closure = closureOf(args[1]);
    return closure ? made("suite", title, closure) : null;
  }
  if (CASES.has(name)) return made("case", name === "it" ? `it ${title}` : title, closureOf(args[1]));
  return null;
}

/** A `Club::class` argument as the class name written (without a leading backslash), else null. */
function classNameOf(arg: Node): string | null {
  return arg.type === "class_constant_access_expression" && /::\s*class$/.test(arg.text) ? arg.text.replace(/\s*::\s*class$/, "").replace(/^\\/, "") : null;
}

/** The lifecycle methods a binding's base class runs around each case. */
const BASE_LIFECYCLE = ["setUp", "tearDown"];

/** A folder an `->in(…)` argument names: a string, `__DIR__`, or `__DIR__ . '/Unit'`; null for anything else. */
function folderOf(arg: Node): string | null {
  if (arg.text === "__DIR__") return ".";
  if (arg.type === "binary_expression" && /^__DIR__\s*\./.test(arg.text)) {
    const right = stringOf(arg.childForFieldName("right") ?? undefined);
    return right === null ? null : right.replace(/^\/+/, "") || ".";
  }
  return stringOf(arg);
}

interface Binding { node: Node; bases: Array<{ name: string; node: Node }>; closures: Node[]; under: string[] | null; }

/**
 * `uses(LeagueCase::class)->in('Feature')`, `pest()->extend(LeagueCase::class)->beforeEach(fn)->in('Feature', 'Unit')`: the base
 * classes, the hook closures and the folders (as written, relative to this file's folder) a statement binds; `under` is null when it
 * names none (it binds its own file). Null for any statement that is no binding.
 */
function bindingOf(statement: Node): Binding | null {
  const chain = chainOf(statement);
  if (!chain) return null;
  const head = chain.head.childForFieldName("function")?.text;
  if (head !== "uses" && head !== "pest") return null;
  const bases: Binding["bases"] = [];
  const closures: Node[] = [];
  let under: string[] | null = null;
  const take = (args: Node[]): void => {
    for (const a of args) {
      const cls = classNameOf(a);
      if (cls) bases.push({ name: cls, node: a });
    }
  };
  if (head === "uses") take(argsOf(chain.head));
  for (const link of chain.links) {
    if (link.name === "extend") take(link.args);
    else if (HOOKS.has(link.name)) { const c = closureOf(link.args[0]); if (c) closures.push(c); }
    else if (link.name === "in") {
      const folders = link.args.map(folderOf);
      // A folder this reader cannot state would widen the hook to the whole tree: no binding rather than a wrong one.
      if (!folders.length || folders.some((f) => f === null)) return null;
      under = [...(under ?? []), ...(folders as string[])];
    }
  }
  return bases.length || closures.length ? { node: statement, bases, closures, under } : null;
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
 * A case's `->with(…)` datasets are calls it makes (an inline closure or array, and `dataset('x', …)` by name, itself a hook function of no suite);
 * `uses(Base::class)->in('Feature')` and `pest()->extend(…)->beforeEach(fn)->in(…)` are hook functions bound to folders.
 * Core drops these functions from a production file — an `it()` helper a script defines is no Pest.
 */
export function pestFunctions(root: Node, localTypesOf: (body: Node) => FunctionInfo["localTypes"]): FunctionInfo[] {
  const out: FunctionInfo[] = [];
  const used = new Set<string>();
  const unique = (name: string, statement: Node): string => {
    const taken = used.has(name) ? `${name} at line ${statement.startPosition.row + 1}` : name;
    used.add(taken);
    return taken;
  };
  const callsIn = (nodes: Array<Node | null>): CallInfo[] => nodes.flatMap((n) => (n ? extractCalls(n, "php") : []));
  const visit = (parent: Node, path: string[]): void => {
    for (const statement of statementsOf(parent)) {
      const reg = registrationOf(statement);
      if (!reg) {
        const binding = bindingOf(statement);
        if (binding && path.length === 0) out.push(bindingFunction(binding, unique));
        continue;
      }
      const nested = (n: Node): boolean => n !== reg.closure && n.type === "expression_statement" && reg.kind === "suite" && registrationOf(n) !== null;
      let calls: CallInfo[] = [];
      if (reg.closure) {
        const body = reg.closure.childForFieldName("body");
        calls = reg.kind === "suite" ? extractCalls(body, "php", nested) : extractCalls(body, "php");
      }
      // A case runs the code that builds its dataset: `->with(fn () => [Club::make('a')])` and a dataset the case names.
      // (The array `extractCalls` returned is extended at its end, in place: held calls keep their positions and later passes find the extra calls through it.)
      if (reg.kind === "case") calls.push(...callsIn(reg.datasetArgs), ...datasetCalls(reg));
      else if (reg.dataset) calls.push(...callsIn(reg.datasetArgs));
      const name = unique([...path, reg.title].join(" › ").replace(/::/g, ":"), statement);
      const body = reg.closure?.childForFieldName("body") ?? null;
      const localTypes = body ? localTypesOf(body) : undefined;
      const fn: FunctionInfo = {
        name,
        params: [], returnType: null, isAsync: false, isExported: false, decorators: [],
        calls,
        line: statement.startPosition.row + 1,
        endLine: statement.endPosition.row + 1,
        ...(localTypes?.length ? { localTypes } : {}),
        // A hook outside any `describe` runs before every case of its file.
        testCase: { title: reg.title, path, kind: reg.kind, ...(reg.kind === "hook" && path.length === 0 && !reg.dataset ? { scope: "file" as const } : {}) },
      };
      pestCreated.add(fn);
      out.push(fn);
      if (reg.kind === "suite" && reg.closure) visit(reg.closure, [...path, reg.title]);
    }
  };
  visit(root, []);
  return out;
}

/** The call a case makes to each dataset it names: `->with('clubs')` runs the function `dataset('clubs', …)` declared for it. */
function datasetCalls(reg: Registration): CallInfo[] {
  return reg.datasetNames.map(({ name, node }) => ({
    name: `dataset ${name}`, kind: "internal", target: null, line: node.startPosition.row + 1, column: node.startPosition.column, argCount: 0,
  }));
}

/**
 * A binding statement as a hook function: the setup its base classes run (their `setUp`/`tearDown`, called by name) and its own hook
 * closures. `->in('Feature')` makes it a hook of every case below that folder; with no folder it is a hook of its own file's cases.
 */
function bindingFunction(binding: Binding, unique: (name: string, statement: Node) => string): FunctionInfo {
  const baseCalls: CallInfo[] = binding.bases.flatMap(({ name, node }) =>
    BASE_LIFECYCLE.map((method): CallInfo => ({
      name: `${name.slice(name.lastIndexOf("\\") + 1)}.${method}`, kind: "internal", target: null, line: node.startPosition.row + 1, column: node.startPosition.column, argCount: 0,
    })));
  // One closure keeps the array `extractCalls` returned (later passes find held calls through it); the base's calls go after.
  const own = binding.closures.map((c) => extractCalls(c.childForFieldName("body"), "php"));
  const calls = own.length === 1 ? own[0]! : own.flat();
  calls.push(...baseCalls);
  const title = binding.bases.length ? `uses ${binding.bases.map((b) => b.name.slice(b.name.lastIndexOf("\\") + 1)).join(", ")}` : "uses hooks";
  const under = binding.under;
  const fn: FunctionInfo = {
    name: unique(under ? `${title} in ${under.join(", ")}` : title, binding.node),
    params: [], returnType: null, isAsync: false, isExported: false, decorators: [],
    calls,
    line: binding.node.startPosition.row + 1,
    endLine: binding.node.endPosition.row + 1,
    testCase: { title, path: [], kind: "hook", scope: under ? "folder" : "file", ...(under ? { under } : {}) },
  };
  pestCreated.add(fn);
  return fn;
}
