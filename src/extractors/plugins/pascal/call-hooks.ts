import type { Node, Tree } from "web-tree-sitter";
import type { CallExtractionHooks } from "../../../types/language-plugin.js";
import { genericResolveCallName } from "../../shared/call-graph.js";
import { codeText } from "../../shared/node-helpers.js";
import { callArgs, fieldChildren, pascalReceiverTypeOf } from "./di.js";
import { isCompilerDirective } from "./directives.js";

/** Control-transfer std procedures — statement-position identifiers that are
 *  never interesting call edges. */
const PASCAL_STATEMENT_NOISE = new Set(["exit", "break", "continue", "halt", "abort"]);

/**
 * An argument that names a dataset: `X.DataSet`, or a component named the way
 * Delphi names them (`qryPupils`, `dsAddress`, `srcPlayers`, `IBDataset`,
 * `cdsSquad`, `PlayerQuery`). Only calls passing one keep their arguments — a
 * routine called hundreds of times with constants (`LlDefineVariableExt('X', v,
 * LL_TEXT)`) must stay one call.
 */
const DATASET_ARG = /^[A-Za-z_]\w*\.DataSet$|^(?:qry|query|ds|dts|src|cds|mem|tbl|table|sp|ib|fib|fd|ado|rx|zq|uni|sql)[A-Z_0-9]\w*$|^\w*(?:Query|Qry|DataSet|Dataset|Table|Tbl)$/;

/** The header of the routine whose implementation holds `node`. */
function enclosingRoutineHeader(node: Node): Node | null {
  let p: Node | null = node.parent;
  while (p && p.type !== "defProc") p = p.parent;
  return p?.childForFieldName("header") ?? null;
}

/**
 * `inherited;` / `inherited Rest` / `inherited Rest(1)`: the base class's method — the
 * enclosing one's own name when none is written (or the same one is), spelled `super`
 * as the linker re-dispatches it, else `super.Rest`.
 */
function inheritedCallName(node: Node): string {
  const named = node.namedChildren.find((c) => c.type === "identifier")?.text;
  if (!named) return "super";
  const nameNode = enclosingRoutineHeader(node)?.childForFieldName("name");
  const own = nameNode?.type === "genericDot" ? nameNode.childForFieldName("rhs")?.text : nameNode?.text;
  return own && own.toLowerCase() === named.toLowerCase() ? "super" : `super.${named}`;
}

/** Per parsed file, `class.method` (lower case) → how many parameters the class declares it with; null where its overloads differ. */
const declaredCountsByTree = new WeakMap<Tree, Map<string, number | null>>();

function declaredCounts(tree: Tree): Map<string, number | null> {
  let counts = declaredCountsByTree.get(tree);
  if (!counts) {
    counts = new Map();
    for (const cls of tree.rootNode.descendantsOfType("declType")) {
      const body = cls?.childForFieldName("type");
      if (!cls || !body) continue;
      const owner = cls.childForFieldName("name")?.text.replace(/<.*$/s, "");
      for (const section of [body, ...body.children.filter((c) => c.type === "declSection")]) {
        for (const method of section.children) {
          if (method.type !== "declProc") continue;
          const key = `${owner}.${method.childForFieldName("name")?.text}`.toLowerCase();
          const count = parameterCount(method);
          counts.set(key, counts.has(key) && counts.get(key) !== count ? null : count);
        }
      }
    }
    declaredCountsByTree.set(tree, counts);
  }
  return counts;
}

/** How many parameters a routine header writes; null where a compiler directive decides or the header is not read whole. */
function parameterCount(header: Node): number | null {
  const args = header.childForFieldName("args")?.namedChildren ?? [];
  if (header.hasError || args.some(isCompilerDirective)) return null;
  return args.reduce((n, a) => n + (a.type === "declArg" ? fieldChildren(a, "name").length : 0), 0);
}

/**
 * How many arguments `inherited;` hands on: all the parameters of the method it is written in. An implementation may leave out
 * the parameters its declaration writes, so for a header without any the class says how many there are.
 */
function inheritedArgCount(node: Node): number | null {
  const header = enclosingRoutineHeader(node);
  const written = header ? parameterCount(header) : null;
  if (!header || written !== 0) return written;
  const name = header.childForFieldName("name");
  if (name?.type !== "genericDot") return null;
  const owner = name.childForFieldName("lhs")?.text.replace(/<[^.]*>/g, "").split(".").pop();
  return declaredCounts(header.tree).get(`${owner}.${name.childForFieldName("rhs")?.text}`.toLowerCase()) ?? null;
}

/** Where a comma parts something else than the arguments of the call around it. */
const OWN_COMMAS = new Set(["exprArgs", "exprParens", "exprBrackets", "lambda"]);

/**
 * How many arguments of a call `arg` hides besides itself. The grammar reads a comparison followed by a comma as a generic
 * name (`Report(Goals < Limit, 3)` as `Goals<Limit, 3>` without its `>`): each comma up to the missing `>` parts two
 * arguments. Null where nothing tells: a parse error, a directive, or a name closed and called
 * (`Report(A < B, C > (D))`, which is `Pair<A, B>(D)` too).
 */
function hiddenArguments(arg: Node): number | null {
  if (arg.isError || isCompilerDirective(arg)) return null;
  if (OWN_COMMAS.has(arg.type)) return 0;
  let hidden = 0;
  if (arg.type === "exprTpl") {
    const commas = arg.children.filter((c) => c.type === ",").length;
    if (arg.children.some((c) => c.isMissing)) hidden = commas;
    else if (commas === 0 || (arg.parent?.type !== "exprCall" && arg.parent?.type !== "exprSubscript")) return 0;
    else return null;
  }
  for (const child of arg.children) {
    const inner = hiddenArguments(child);
    if (inner === null) return null;
    hidden += inner;
  }
  return hidden;
}

/**
 * How many arguments a call passes (`CallInfo.argCount`): none without a list (`Sheet.Save;`), an open array as one
 * (`[1, 2]`), a format width (`Mark:5:2`) with the argument it formats. Null where the list is not read whole: a parse error
 * (`Open(Name := 'x')`), an argument left out (`Open(A, , B)`) or one a compiler directive stands beside.
 */
function pascalArgCount(node: Node): number | null {
  if (node.type === "statement") {
    const callee = node.children.find((c) => c.type !== "comment");
    return callee?.type === "inherited" && callee.namedChildren.every((c) => c.type !== "identifier") ? inheritedArgCount(node) : 0;
  }
  const unread = (n: Node): boolean => n.isError || n.isMissing || isCompilerDirective(n);
  if (node.children.some(unread)) return null;
  const args = node.childForFieldName("args");
  if (!args) return 0;
  if (args.children.some(unread)) return null;
  const written = args.namedChildren.filter((n) => n.type !== "comment" && n.type !== "legacyFormat");
  if (!args.text.includes("<")) return written.length;
  let count = 0;
  for (const arg of written) {
    const hidden = hiddenArguments(arg);
    if (hidden === null) return null;
    count += 1 + hidden;
  }
  return count;
}

/** Declarations whose `name` is a value, never a routine: a read of one runs no code. */
const VALUE_DECLS = ["declVar", "declField", "declConst", "declArg", "declEnumValue", "declType"];

/** Per parsed file, the lower-cased names it declares as values (variables, fields, constants, parameters, enum members, types). */
const valueNamesByTree = new WeakMap<Tree, Set<string>>();

function valueNames(tree: Tree): Set<string> {
  let names = valueNamesByTree.get(tree);
  if (!names) {
    names = new Set();
    for (const decl of tree.rootNode.descendantsOfType(VALUE_DECLS)) {
      if (!decl) continue;
      for (const n of fieldChildren(decl, "name")) if (n.type === "identifier") names.add(n.text.toLowerCase());
    }
    valueNamesByTree.set(tree, names);
  }
  return names;
}

/** Bare names that are never a routine of the project: the result, the instance, literals. */
const BARE_VALUES = new Set(["result", "self", "true", "false", "nil"]);

/**
 * A bare name that can only be a value by how it is written: a type (`TCar`), a
 * constant in capitals (`MB_OK`) or a prefixed enum member (`mrOk`, `clRed`).
 */
const VALUE_SHAPED = /^T[A-Z]|^[A-Z][A-Z0-9_]+$|^[a-z]{1,3}[A-Z]/;

/** The same for the last name of a chain, where a lower-case prefix is a method's own spelling. */
const MEMBER_VALUE_SHAPED = /^T[A-Z]|^[A-Z][A-Z0-9_]+$/;

/** `ACar.Shine`, `dmLeague.Clubs.Count`: a chain of names only, no call, index or cast inside. */
function nameChain(node: Node): boolean {
  let n: Node | null = node;
  while (n?.type === "exprDot") {
    if (n.childForFieldName("rhs")?.type !== "identifier") return false;
    n = n.childForFieldName("lhs");
  }
  return n?.type === "identifier";
}

/** Inside a `with` statement's body, where a bare or leading name may be the subject's member. */
function insideWith(node: Node): boolean {
  for (let p: Node | null = node.parent; p && p.type !== "defProc"; p = p.parent) {
    if (p.type === "with") return true;
  }
  return false;
}

/**
 * The subjects of the `with` statements `node` is in the body of, innermost first (a later subject of one `with`
 * before an earlier one: `with A, B do` looks in B first), for a call of a bare or dotted name. Only a subject that is a plain
 * name chain is kept: another says nothing the linker could type.
 */
function withSubjects(node: Node): string[] | null {
  const callee = node.type === "statement" ? node.children.find((c) => c.type !== "comment") : node.type === "exprCall" ? node.namedChildren[0] : null;
  // A bare name, or a dotted one whose head the subject may own (`with Dm do Clubs.Open` is `Dm.Clubs.Open`).
  if (!callee || (callee.type !== "identifier" && !(callee.type === "exprDot" && nameChain(callee) && !/^(?:self|inherited)\b/i.test(callee.text)))) return null;
  const out: string[] = [];
  for (let p: Node | null = node.parent, child: Node = node; p && p.type !== "defProc"; child = p, p = p.parent) {
    if (p.type !== "with") continue;
    const kDo = p.children.find((c) => c.type === "kDo");
    // The subjects themselves (`with Club.Next do`) are read outside the with.
    if (!kDo || child.startIndex < kDo.endIndex) continue;
    const subjects = p.namedChildren.filter((c) => c.startIndex < kDo.startIndex && c.type !== "comment");
    for (const subject of subjects.reverse()) if (nameChain(subject)) out.push(subject.text.replace(/\s+/g, ""));
  }
  return out.length > 0 ? out : null;
}

/** What one expression operand reads, when that may run a routine. */
function readOf(operand: Node | null | undefined): { name: string; node: Node } | null {
  if (!operand) return null;
  if (operand.type === "inherited") return { name: inheritedCallName(operand), node: operand };
  if (operand.type === "exprDot") {
    if (!nameChain(operand) || insideWith(operand)) return null;
    const name = operand.text.replace(/\s+/g, "");
    // `ApiController.TPlayerController`, `Consts.MAX_SQUAD`: a type or a constant named through its unit.
    return MEMBER_VALUE_SHAPED.test(name.slice(name.lastIndexOf(".") + 1)) ? null : { name, node: operand };
  }
  if (operand.type !== "identifier") return null;
  const name = operand.text;
  if (BARE_VALUES.has(name.toLowerCase()) || VALUE_SHAPED.test(name) || PASCAL_STATEMENT_NOISE.has(name.toLowerCase())) return null;
  if (valueNames(operand.tree).has(name.toLowerCase()) || insideWith(operand)) return null;
  return { name, node: operand };
}

/**
 * The operands of an expression position that read a value: an assignment's right side, a
 * condition, an operator's operands, an argument, an index, a set element. A function is
 * called there without parentheses; the linker decides from what the name resolves to.
 */
function readOperands(node: Node): Array<Node | null> {
  switch (node.type) {
    case "assignment":
    case "exprBinary": {
      const rhs = node.childForFieldName("rhs");
      if (node.type === "assignment") return [rhs];
      // `X is TCar` / `X as TCar`: the right side is a type.
      const op = node.childForFieldName("operator")?.type;
      return op === "kIs" || op === "kAs" ? [node.childForFieldName("lhs")] : [node.childForFieldName("lhs"), rhs];
    }
    case "exprUnary":
      // `@CompareClubs` takes an address: see `readNames`.
      return node.childForFieldName("operator")?.type === "kAt" ? [] : [node.childForFieldName("operand")];
    case "if":
    case "ifElse":
    case "while":
    case "repeat":
      return [node.childForFieldName("condition")];
    case "for":
      return [node.childForFieldName("end")];
    case "case":
      return [node.namedChildren.find((c) => c.type !== "comment" && !c.type.startsWith("k") && !c.type.startsWith("case")) ?? null];
    case "exprArgs":
    case "exprParens":
    case "exprBrackets":
      return node.namedChildren;
    default:
      return [];
  }
}

/**
 * Reading a name without parentheses inside an expression (`CallInfo.read`: `N := ACar.Shine`,
 * `if qry.IsEmpty then`, `N + Points`) is linked by `resolveReadName` only when it resolves without guessing to a
 * function or method — `calls` when that returns a value, `passes` when it is a procedure
 * (`OnClick := btnSaveClick`) — or to a construction; a field, variable or class read draws no edge, and
 * `classifyCalls` never makes one a database or API call. A property whose getter is a method
 * (`PropertyInfo.readAccessor`) answers in the symbol index with that method, so `ACar.Points` lands on
 * `TCar.GetPoints`. `calls.withSubjectsOf` names the implicit receivers a bare call may run on (Delphi `with`).
 *
 * Control-transfer standard procedures (statement-position identifiers) are never call edges.
 */
export const pascalCallHooks: CallExtractionHooks = {
  // Pascal calls procedures WITHOUT parentheses (`LoadTotals;`,
  // `qrySales.Open;`) — those parse as a bare identifier/exprDot directly
  // under `statement`, so statements are call nodes too.
  callNodeTypes: new Set(["exprCall", "statement"]),

  // Every routine body (`defProc`) is a scope of its own: its calls belong to
  // the routine, not ALSO to the unit-level `<setup>` pseudo-function, which
  // keeps only what runs at unit level (a program's main block,
  // `initialization`). An RTTI attribute's arguments (`[Inject('email')]`,
  // `[ResourceSuffix('/{id}')]`) are compile-time metadata, never a call.
  nestedScopeTypes: ["defProc", "rttiAttributes"],

  // exprCall with exprDot, identifier, inherited or a generic instantiation
  // (`X.Resolve<IRepo>('name')`) as callee
  resolveCallName: (node) => {
    if (node.type === "statement") {
      // Only a statement that IS a bare identifier/dotted expression is a
      // paren-less call — a generic one too (`X.RegisterType<IFoo, TFoo>;`).
      // Anything else (exprCall, assignment, if/while…) either resolves via
      // its own node or is not a call.
      const first = node.children.find((c) => c.type !== "comment");
      if (!first) return null;
      if (first.type === "inherited") return inheritedCallName(first);
      if (first.type !== "identifier" && first.type !== "exprDot" && first.type !== "exprTpl") return null;
      const name = codeText(first);
      const leaf = name.split(".").pop()!.toLowerCase();
      if (PASCAL_STATEMENT_NOISE.has(leaf)) return null;
      return name;
    }
    return genericResolveCallName(node, {
      extraCallee(callee, n) {
        if (n.type === "exprCall") {
          if (callee.type === "exprDot") return codeText(callee);
          if (callee.type === "identifier") return callee.text;
          if (callee.type === "inherited") return inheritedCallName(callee);
          if (callee.type === "exprTpl") return callee.text;
        }
        return null;
      },
    });
  },

  // A call passing a component by name (`Fill(qryPupils)`, `Print(srcPupils.DataSet)`)
  // keeps its arguments, so the project pass can follow the dataset into the
  // routine's parameter (dfm-entities.ts). Other calls keep none.
  argsOf(node) {
    if (node.type !== "exprCall") return null;
    const args = callArgs(node);
    if (args.length === 0 || args.length > 8) return null;
    // Only an identifier or a dotted name can be a dataset: read no other argument's text.
    if (!args.some((a) => (a.type === "identifier" || a.type === "exprDot") && DATASET_ARG.test(a.text))) return null;
    return args.map((a) => a.text.replace(/\s+/g, ""));
  },

  argCountOf: pascalArgCount,

  // Defaults are read from the declaration, so a call no definition of the name takes is another routine's (the library's, a variable's).
  strictArity: true,

  // Paren-less reads in expressions (`N := ACar.Shine`, `if qry.IsEmpty then`, `N + Points`):
  // recorded as reads, which the linker keeps only where they name a routine.
  readNames(node) {
    if (node.type === "exprUnary" && node.childForFieldName("operator")?.type === "kAt") {
      // `@CompareClubs`, `@TCar.Wash`: the routine is handed on, not run.
      const r = readOf(node.childForFieldName("operand"));
      return r && !r.name.startsWith("super") ? [{ ...r, passed: true as const }] : [];
    }
    const ops = readOperands(node);
    if (ops.length === 0) return [];
    const out: Array<{ name: string; node: Node }> = [];
    for (const op of ops) {
      const r = readOf(op);
      if (r) out.push(r);
    }
    return out;
  },

  // A bare call inside `with Club do Save;` may be the subject's own member (`Club.Save`).
  withSubjectsOf: withSubjects,

  // A container lookup chained into a call names its receiver's type:
  // `GlobalContainer.Resolve<INotifier>('sms').Send(…)`.
  receiverTypeOf: pascalReceiverTypeOf,

  // Delphi fields prefixed with F: FUserService.Save → UserService
  qualifiedRootCandidates(root) {
    if (root.startsWith("F") && root.length > 1) return [root.slice(1)];
    return [];
  },
};
