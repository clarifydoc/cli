import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import type { TSNode } from "../../../parsers/parser-manager.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";
import { callStep, nameCall, type CalleeStep } from "../shared/callee-names.js";
import { countSyntaxErrors, treeSitterReader } from "../shared/tree-sitter-front-end.js";
import { namedChildren } from "../shared/ts-nodes.js";
import { idStep } from "../shared/callee-names.js";

/** How many calls deep a chain is named. */
const CHAIN_DEPTH = 8;

/** The definitions the Elixir spec's function pattern reads. */
const DEFINITIONS: ReadonlySet<string> = new Set(["def", "defp", "defmacro", "defmacrop"]);

/** Module definitions: what their own bodies call outside a function is no function's. */
const MODULES: ReadonlySet<string> = new Set(["defmodule", "defprotocol", "defimpl"]);

/** A line opening an ExUnit block (`describe`, `test`, `setup` …): without one no module body is read for a test. */
const BLOCK_HEAD = /^[ \t]*(?:describe|test|property|setup|setup_all)\b/m;

/** Template sigils: HEEx `~H`, the older `~L`, EEx `~E` and Surface `~F`, whose markup holds Elixir expressions. */
const TEMPLATE_SIGILS: ReadonlySet<string> = new Set(["H", "L", "E", "F"]);

/** A call in template markup as the patterns read a line: a name or `Module.name`, then `(`. */
const TEMPLATE_CALL = /\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?[?!]?)\s*\(/g;

/** The Elixir front end of the `tree-sitter:elixir` feature, loaded on first use. */
export function loadElixirReader(): Promise<(source: string) => ParsedStructure> {
  return treeSitterReader("elixir", readElixirTree);
}

interface Walk {
  /** The definition just read in the current module: its next clause, same name, macro and arity, is one function. */
  last: { key: string; fn: { span: Omit<ParsedFunctionSpan, "calls">; calls: PatternCallName[] } } | null;
  topLevel: PatternCallName[];
  /** The calls a module's own body makes outside every function: what a `test "x" do … end` block holds. */
  body: PatternCallName[];
  functions: Array<{ span: Omit<ParsedFunctionSpan, "calls">; calls: PatternCallName[] }>;
  /** The source holds a `|>`: only then is a binary operator read. */
  pipes: boolean;
  /** The source has a line opening an ExUnit block, the one reader of `body` (`attachExUnitTests`): otherwise nothing is collected there. */
  collectBody: boolean;
}

/**
 * Elixir's functions and calls from a tree-sitter-elixir tree. A function is a `def`/`defp`/`defmacro`/`defmacrop`
 * (its consecutive clauses of one name and arity are ONE function — `def score(%Match{} = m)` then `def score(nil)` —
 * spanning the first clause's line to the last one's end) spanning its line to its `end` (or its `do:` body), and
 * owns the calls in its body, guard and default arguments; an anonymous function's calls are its owner's, a
 * module's own body (`plug`, `schema`, `field`) is no function's. A call is one with arguments: `socket.assigns` is a
 * field read. A remote call is named by its last two names, as the patterns name it (`MyApp.Accounts.get_user!(id)`
 * is `Accounts.get_user!`), with or without parentheses (`Repo.insert! changeset`); a local one only with them, since
 * a paren-less local call is a macro of a DSL (`get "/", PageController, :index`, `field :name`). Unlike the patterns,
 * a name ending in `!` or `?` is read (`Repo.get!(Player, id)`), and calls written over several lines are. The
 * grammar reads a template sigil (`~H"""…"""`) as text: its expressions (`phx-click={show_modal("x")}`,
 * `<%= render_slot(@inner_block) %>`) are read line by line as the patterns read them.
 */
export function readElixirTree(root: TSNode, text?: string): ParsedStructure {
  const topLevel: PatternCallName[] = [];
  // Without the text (a caller that has none) everything is read.
  const walk: Walk = { last: null, topLevel, body: [], functions: [], pipes: text === undefined || text.includes("|>"), collectBody: text === undefined || BLOCK_HEAD.test(text) };
  visit(root, topLevel, walk);
  walk.functions.sort((a, b) => a.span.line - b.span.line);
  return {
    functions: walk.functions.map(({ span, calls }) => ({ ...span, calls: recordPatternCalls(calls) })),
    topLevelCalls: recordPatternCalls(topLevel),
    // One record per occurrence: a name is kept once per block by the reader of this list, not once per module.
    moduleBodyCalls: walk.body.flatMap((c) => recordPatternCalls([c])),
    syntaxErrors: countSyntaxErrors(root),
  };
}

/** `def`, `defmodule`, `alias`: the macro a call with a bare target invokes. */
function macroOf(call: TSNode): string | null {
  const target = call.childForFieldName("target");
  return target?.type === "identifier" ? target.text : null;
}

/** How many arguments a definition's head takes: `score(m, bonus) when …` is 2, `kick_off do` is 0. */
function arityOf(head: TSNode | undefined): number {
  if (!head) return 0;
  if (head.type === "binary_operator") return arityOf(head.childForFieldName("left") ?? undefined);
  if (head.type !== "call") return 0;
  const args = namedChildren(head).find((c) => c.type === "arguments");
  return args ? namedChildren(args).length : 0;
}

/** A definition's name: `get!(id)`, `index conn, _`, `build(attrs) when is_map(attrs)`; null for `unquote(name)`. */
function definitionName(head: TSNode | undefined): TSNode | null {
  if (!head) return null;
  if (head.type === "binary_operator") return definitionName(head.childForFieldName("left") ?? undefined);
  if (head.type === "identifier") return head;
  if (head.type === "call") {
    const target = head.childForFieldName("target");
    return target?.type === "identifier" && target.text !== "unquote" ? target : null;
  }
  return null;
}

function visit(node: TSNode, owner: PatternCallName[] | null, walk: Walk): void {
  for (const child of namedChildren(node)) visitNode(child, owner, walk);
}

function visitNode(node: TSNode, owner: PatternCallName[] | null, walk: Walk): void {
  if (node.type === "sigil" && owner && TEMPLATE_SIGILS.has(namedChildren(node).find((c) => c.type === "sigil_name")?.text ?? "")) {
    for (const content of namedChildren(node)) if (content.type === "quoted_content") templateCalls(content, owner);
    return;
  }
  const into = owner ?? (walk.collectBody ? walk.body : null);
  if (walk.pipes && into && node.type === "binary_operator" && node.childForFieldName("operator")?.text === "|>") {
    // `club |> Clubs.park`: the right side is a call with its piped argument, written with no arguments of its own.
    const right = node.childForFieldName("right");
    const piped = right?.type === "call" ? pipedCallName(right) : null;
    if (piped) into.push(piped);
  }
  if (node.type !== "call") {
    visit(node, owner, walk);
    return;
  }
  const macro = macroOf(node);
  if (macro && DEFINITIONS.has(macro)) {
    definition(node, owner, walk);
    return;
  }
  if (macro === "defdelegate" && delegation(node, walk)) return;
  if (macro && MODULES.has(macro)) {
    walk.last = null;
    visit(node, owner === walk.topLevel ? null : owner, walk);
    return;
  }
  const named = into ? callName(node) : null;
  if (named) into!.push(named);
  visit(node, owner, walk);
}

/**
 * A head's calls, all but its name: a default argument (`status \\ Status.in_progress()`) and a guard
 * (`when length(steps) in Funnel.min_steps()..Funnel.max_steps()`) run when the function is called.
 */
function headCalls(head: TSNode | undefined, calls: PatternCallName[] | null, walk: Walk): void {
  if (!head) return;
  if (head.type === "binary_operator") {
    headCalls(head.childForFieldName("left") ?? undefined, calls, walk);
    const guard = head.childForFieldName("right");
    if (guard) visitNode(guard, calls, walk);
  } else if (head.type === "call") {
    for (const part of namedChildren(head)) if (part.type === "arguments") visit(part, calls, walk);
  }
}

/** The value a keyword list gives `key` (`to: League.Club`, `as: :relegate`), as its node. */
function keywordValue(keywords: TSNode | undefined, key: string): TSNode | null {
  if (keywords?.type !== "keywords") return null;
  for (const pair of namedChildren(keywords)) {
    if (pair.type !== "pair") continue;
    if (pair.childForFieldName("key")?.text.replace(/:\s*$/, "") === key) return pair.childForFieldName("value");
  }
  return null;
}

/**
 * `defdelegate drop(c), to: League.Club, as: :relegate`: a function of its own whose one call is the function
 * it delegates to (`Club.relegate`, as a remote call is named — its module's last name and the function, the
 * `as:` name when one is given). A delegate to something no module names (`to: @store`) is no function this reads;
 * a list of `name: arity` pairs is one function per name.
 */
function delegation(call: TSNode, walk: Walk): boolean {
  const args = namedChildren(call).find((c) => c.type === "arguments");
  const parts = args ? namedChildren(args) : [];
  const to = keywordValue(parts[1], "to");
  if (!to || (to.type !== "alias" && to.type !== "atom")) return false;
  const module0 = to.text.replace(/^:/, "").split(".").pop()!;
  // `defdelegate [promote: 1, drop: 1], to: League.Club` — one function per listed name, each calling its namesake.
  if (parts[0]?.type === "list") {
    const keywords = namedChildren(parts[0]).find((c) => c.type === "keywords");
    const pairs = keywords ? namedChildren(keywords).filter((p) => p.type === "pair") : [];
    walk.last = null;
    for (const pair of pairs) {
      const key = pair.childForFieldName("key");
      const fname = key?.text.replace(/:\s*$/, "");
      if (!key || !fname || !/^[a-z_]\w*[?!]?$/.test(fname)) continue;
      const calls: PatternCallName[] = [{ name: `${module0}.${fname}`, leafName: fname, line: key.startPosition.row + 1, column: key.startPosition.column }];
      walk.functions.push({ span: { name: fname, line: key.startPosition.row + 1, endLine: key.endPosition.row + 1 }, calls });
    }
    return pairs.length > 0;
  }
  const name = definitionName(parts[0]);
  if (!name) return false;
  const as = keywordValue(parts[1], "as");
  const target = as?.type === "atom" ? as.text.replace(/^:/, "") : name.text;
  const module = to.text.replace(/^:/, "").split(".").pop()!;
  walk.last = null;
  const calls: PatternCallName[] = [{ name: `${module}.${target}`, leafName: target, line: name.startPosition.row + 1, column: name.startPosition.column }];
  walk.functions.push({ span: { name: name.text, line: call.startPosition.row + 1, endLine: call.endPosition.row + 1 }, calls });
  return true;
}

/** A `def` clause: a function of its own when it has a name, its body walked either way. */
function definition(call: TSNode, owner: PatternCallName[] | null, walk: Walk): void {
  const args = namedChildren(call).find((c) => c.type === "arguments");
  const parts = args ? namedChildren(args) : [];
  const name = definitionName(parts[0]);
  let calls = owner;
  if (name) {
    const key = `${macroOf(call)}/${name.text}/${arityOf(parts[0])}`;
    const endLine = call.endPosition.row + 1;
    if (walk.last?.key === key) {
      // A further clause of the function just read: one function, its calls the union.
      walk.last.fn.span.endLine = Math.max(walk.last.fn.span.endLine, endLine);
      calls = walk.last.fn.calls;
    } else {
      calls = [];
      const fn = { span: { name: name.text, line: call.startPosition.row + 1, endLine }, calls };
      walk.functions.push(fn);
      walk.last = { key, fn };
    }
  }
  headCalls(parts[0], calls, walk);
  // `do … end`, and the one-line `, do: expr` among the arguments.
  for (const part of namedChildren(call)) if (part.type === "do_block") visit(part, calls, walk);
  for (const part of parts.slice(1)) if (part.type === "keywords") visit(part, calls, walk);
}

/**
 * A template line with its string literals (attribute values) blanked, but not the `#{…}` interpolations in them:
 * `title={"Added at #{format_added_at(rule.inserted_at)}"}` calls `format_added_at`.
 */
function blankStrings(line: string): string {
  let out = "";
  let inString = false;
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (depth > 0) {
      if (c === "{") depth++;
      else if (c === "}") depth--;
      out += depth === 0 ? " " : c;
    } else if (inString && c === "#" && line[i + 1] === "{") {
      depth = 1;
      out += "  ";
      i++;
    } else if (c === "\\" && inString) {
      out += "  ";
      i++;
    } else if (c === '"') {
      inString = !inString;
      out += " ";
    } else {
      out += inString ? " " : c;
    }
  }
  return out;
}

/** The calls in a template's markup, read off its lines with string literals blanked. */
function templateCalls(content: TSNode, owner: PatternCallName[]): void {
  content.text.split("\n").forEach((raw, i) => {
    const line = blankStrings(raw);
    for (const m of line.matchAll(TEMPLATE_CALL)) {
      const name = m[1]!;
      const column = (i === 0 ? content.startPosition.column : 0) + m.index!;
      owner.push({ name, leafName: name.split(".").pop()!, line: content.startPosition.row + i + 1, column });
    }
  });
}

/** A callee as steps: `Repo` and `MyApp.Repo` by their last name, `:crypto` by its atom, a call's result as a call. */
function stepsOf(node: TSNode): CalleeStep[] {
  switch (node.type) {
    case "identifier":
      return [idStep(node.text, node)];
    case "alias": {
      const last = node.text.split(".").pop()!;
      return [idStep(last, node)];
    }
    case "atom":
      return [idStep(node.text.replace(/^:/, ""), node)];
    case "call": {
      const target = node.childForFieldName("target");
      if (!target || !namedChildren(node).some((c) => c.type === "arguments")) return target ? stepsOf(target) : [{ kind: "other", bare: false }];
      const inner = stepsOf(target);
      return [...inner, callStep(inner)];
    }
    case "dot": {
      const left = node.childForFieldName("left");
      const right = node.childForFieldName("right");
      if (!left || right?.type !== "identifier") return [{ kind: "other", bare: false }];
      return [...stepsOf(left), idStep(right.text, right)];
    }
    default:
      return [{ kind: "other", bare: false }];
  }
}

function callName(call: TSNode): PatternCallName | null {
  const args = namedChildren(call).find((c) => c.type === "arguments");
  const target = call.childForFieldName("target");
  if (!args || !target) return null;
  const parenthesized = args.child(0)?.type === "(";
  // A paren-less local call is a DSL macro (`get "/", …`, `field :name`); a remote one is a call.
  if (!parenthesized && target.type !== "dot") return null;
  return nameCall(stepsOf(target), CHAIN_DEPTH);
}

/**
 * `Clubs.park` as the right side of a pipe: a remote call whose module is written (`Alias.fun`, never `variable.field`)
 * and that takes no arguments of its own; the piped value is its first.
 */
function pipedCallName(call: TSNode): PatternCallName | null {
  const target = call.childForFieldName("target");
  if (target?.type !== "dot" || namedChildren(call).some((c) => c.type === "arguments")) return null;
  const left = target.childForFieldName("left");
  if (left?.type !== "alias" && left?.type !== "atom" && left?.type !== "dot") return null;
  if (left.type === "dot" && !/^[A-Z]/.test(left.text)) return null;
  return nameCall(stepsOf(target), CHAIN_DEPTH);
}
