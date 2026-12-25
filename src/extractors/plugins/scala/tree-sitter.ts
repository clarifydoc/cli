import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import type { CallInfo } from "../../../types/analysis.js";
import type { TSNode } from "../../../parsers/parser-manager.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";
import { callStep, nameCall, patternNamedCall, type CalleeStep } from "../shared/callee-names.js";
import { countSyntaxErrors, treeSitterReader } from "../shared/tree-sitter-front-end.js";
import { scalaDiCallPatterns } from "./di.js";
import { idStep } from "../shared/callee-names.js";
import { extendsScalaTestStyle, scalaTestSpans } from "./scalatest.js";
import { scalaCallArguments } from "./arg-kinds.js";
import { handedMember } from "./getter-reads.js";
import { scalaNearerReceiver } from "./nearer-binding.js";

/** How many calls deep a chain is named (the linker types each step through declared return types). */
const CHAIN_DEPTH = 8;

/** A `def` as the Scala spec's pattern reads it: with a body, or abstract in a trait. */
const FUNCTIONS: ReadonlySet<string> = new Set(["function_definition", "function_declaration"]);

/** Type definitions: what their bodies call outside a `def` is no function's. */
const TYPES: ReadonlySet<string> = new Set(["class_definition", "object_definition", "trait_definition", "enum_definition"]);

/** The Scala front end of the `tree-sitter:scala` feature, loaded on first use. */
export function loadScalaReader(): Promise<(source: string) => ParsedStructure> {
  return treeSitterReader("scala", readScalaTree);
}

/** What a function of the file runs: the calls in its own body, and what the members of the anonymous instances it builds give it (`visit`). */
export interface FunctionCalls {
  /** The function's name; a member of the same name cannot be told from it by its line. */
  name?: string;
  calls: PatternCallName[];
  /** The members handed on with their instance, each a row of its own (`CallInfo.passed`). */
  members: CallInfo[];
  /** The calls of members that are no row (`visit`): written on a line another `def` starts on, or named as the builder is. */
  lent: PatternCallName[];
}

const noCalls = (name?: string): FunctionCalls => ({ name, calls: [], members: [], lent: [] });

interface Walk {
  text: string;
  topLevel: FunctionCalls;
  functions: Array<{ span: Omit<ParsedFunctionSpan, "calls"> } & FunctionCalls>;
  /** The rows a `def` starts on, as the walk met them. */
  defRows: Set<number>;
  /** A subtree the walk leaves out (a registration of a spec read as a function of its own). */
  skip?: (node: TSNode) => boolean;
  /** Whether the file imports ScalaTest: a class extending a style is a spec only then. */
  scalaTest: boolean;
  /** The class whose body the walk is in (no object, trait or enum: only a class has constructors). */
  className?: Constructors | null;
  /** The class whose secondary constructor (`def this(…)`) the walk is in, outside any nested `def`, with the constructors before it. */
  constructorOf?: Constructors | null;
}

/** How many arguments a parameter list takes: `max` is Infinity past a repeated parameter (`tags: String*`). */
interface Arity {
  min: number;
  max: number;
}

/** A class's name and the arities of the constructors a secondary one may delegate to: its primary one and every `def this` above. */
interface Constructors {
  name: string;
  primary: Arity;
  secondaries: Arity[];
}

/**
 * Scala's functions and calls from a tree-sitter-scala tree. A function is a `def` — a member, a local one, an
 * extension method or a trait's abstract one — spanning its name's line to its body's end, and owns the calls in its
 * body except those of a `def` inside it; a lambda's calls are its owner's; an anonymous instance's method
 * (`new Handler { def run() = … }`) owns its calls and is handed on by the function building the instance; a type's own body is no function's. A call has
 * an argument list in parentheses or a block (`Action.async { implicit request => … }`); a parameterless
 * member (`.toList`) and an infix call (`list map f`) are none, as the patterns read them; a constructor pattern
 * (`case Goal(minute) =>`) calls its extractor, and is named by its type. A call is named by the
 * Scala spec's call patterns where one reads its callee's text (`injector.instanceOf[Repo].save(`), else by every
 * name back to its head (`this.repo.cache.size()`, `PlayerService.instance.add(`), so the linker types the receiver
 * from the head where the patterns name the last two; a package before a type is kept when it is two or more
 * lowercase names (`com.example.league.Fixtures.open(`), else left off (`ui.Color.x(` is `Color.x`). Where the
 * patterns name nothing the parser still can: a method on a call's result is the chain from its first call
 * (`repo.find(id).map`), one on a construction the type's (`Club(1).save()` is `Club.save` on `Club`), and calls
 * written over several lines are read whole.
 */
export function readScalaTree(root: TSNode, text: string): ParsedStructure {
  const topLevel = noCalls();
  const walk: Walk = { text, topLevel, functions: [], defRows: new Set(), scalaTest: text.includes("org.scalatest") };
  visit(root, topLevel, walk);
  walk.functions.sort((a, b) => a.span.line - b.span.line);
  return {
    functions: walk.functions.map((fn) => ({ ...fn.span, calls: recordFunction(fn) })),
    topLevelCalls: recordFunction(topLevel),
    syntaxErrors: countSyntaxErrors(root),
  };
}

/**
 * A function's call rows: its own calls first, so a name it calls itself keeps its own place, then the lent ones it does
 * not call, then the members handed on. The rows stay the recorder's own array, which holds the noise calls back.
 */
function recordFunction({ calls, members, lent }: FunctionCalls): CallInfo[] {
  const own = new Set(calls.map((c) => c.name));
  const rows = recordPatternCalls([...calls, ...lent.filter((c) => !own.has(c.name))], undefined, true, true);
  rows.push(...members);
  return rows;
}

/**
 * `lends`: `owner` is the function that builds an anonymous instance (`new ToHandler[…] { def toHandler(…) = … }`), for
 * that instance's methods. They run later, on whoever holds the instance, and nothing calls them by name there, so the builder
 * hands each one on (`passed`): what a method calls is the method's alone, and the builder reaches it one hop further. A
 * method written on a line another `def` starts on (`def gate = new Gate { def close() = lock() }`) cannot be told apart
 * by its line, nor can one named as the builder is, so it lends its calls to the builder instead. A local `def` is called by name and gives neither.
 */
function visit(node: TSNode, owner: FunctionCalls | null, walk: Walk, lends = false): void {
  for (let i = 0; i < node.namedChildCount; i++) visitNode(node.namedChild(i)!, owner, walk, lends);
}

function visitNode(node: TSNode, owner: FunctionCalls | null, walk: Walk, lends = false): void {
  if (walk.skip?.(node)) return;
  if (FUNCTIONS.has(node.type)) {
    const name = node.childForFieldName("name");
    const own = noCalls(name?.text);
    const at = (name ?? node).startPosition;
    const alone = !walk.defRows.has(at.row);
    walk.defRows.add(at.row);
    const listed = name !== null && /^[A-Za-z_]\w*$/.test(name.text);
    if (listed) walk.functions.push({ span: { name: name.text, line: at.row + 1, endLine: codeEndRow(node) + 1 }, ...own });
    const body = node.childForFieldName("body");
    const enclosing = walk.constructorOf;
    const cls = name?.text === "this" ? walk.className : null;
    walk.constructorOf = cls ? { ...cls, secondaries: [...cls.secondaries] } : null;
    if (body) visitNode(body, own, walk);
    walk.constructorOf = enclosing;
    if (cls) cls.secondaries.push(arityOf(node.childForFieldName("parameters")));
    if (!lends || !owner) return;
    if (listed && alone && name.text !== owner.name) owner.members.push(handedMember(name.text, at.row + 1, at.column));
    else {
      owner.lent.push(...own.calls, ...own.lent);
      owner.members.push(...own.members);
    }
    return;
  }
  if (TYPES.has(node.type)) {
    if (walk.scalaTest && node.type === "class_definition" && extendsScalaTestStyle(node)) readSpec(node, walk);
    const [cls, ctor] = [walk.className, walk.constructorOf];
    const named = node.type === "class_definition" ? node.childForFieldName("name")?.text : undefined;
    walk.className = named ? { name: named, primary: arityOf(node.childForFieldName("class_parameters")), secondaries: [] } : null;
    walk.constructorOf = null;
    visit(node, owner === walk.topLevel ? null : owner, walk);
    [walk.className, walk.constructorOf] = [cls, ctor];
    return;
  }
  if (owner && node.type === "call_expression") {
    const named = walk.constructorOf ? delegationName(node, walk.constructorOf) ?? callName(node, walk.text) : callName(node, walk.text);
    if (named) {
      const nearer = scalaNearerReceiver(node, named);
      if (nearer) named.nearer = nearer;
      owner.calls.push(named);
    }
  } else if (owner && node.type === "case_class_pattern") {
    // `case Goal(minute) =>` calls the extractor `Goal.unapply`: a use of the case class, as the patterns read `Goal(`.
    const type = node.childForFieldName("type");
    if (type) {
      const names = type.text.split(".");
      const leaf = names.at(-1)!;
      owner.calls.push({ name: names.length >= 2 ? `${names.at(-2)}.${leaf}` : leaf, leafName: leaf, line: type.startPosition.row + 1, column: type.startPosition.column });
    }
  } else if (owner && node.type === "instance_expression") {
    const built = constructionName(node);
    if (built) owner.calls.push(built.call);
    visit(node, owner, walk, owner !== walk.topLevel);
    return;
  }
  visit(node, owner, walk, lends && node.type === "template_body");
}

/**
 * The row of a `def`'s last token. An indentation body (`def f =⏎    g(x)`) and a body-less `def` end where the next
 * token starts as the grammar sees it, so a sibling's line (past blank lines and its doc comment) would be inside
 * the previous def, and ids and enclosing callables would nest the sibling in it. The walk takes the last child
 * that is neither a comment nor empty, down to a leaf.
 */
export function codeEndRow(node: TSNode): number {
  let at = node;
  for (;;) {
    let last: TSNode | null = null;
    for (let i = at.childCount - 1; i >= 0 && !last; i--) {
      const child = at.child(i)!;
      if (child.endIndex > child.startIndex && !/comment$/.test(child.type)) last = child;
    }
    if (!last) break;
    at = last;
  }
  return Math.max(at.endPosition.row, node.startPosition.row);
}

/** A callee as steps: names and members, a call's result as a call, a string's methods read bare. */
function stepsOf(node: TSNode): CalleeStep[] {
  switch (node.type) {
    case "identifier":
      return [idStep(node.text, node)];
    // A placeholder lambda's receiver (`filter(_.byRepository(owner))`), spelled as the patterns spell it.
    case "wildcard":
      return [idStep("_", node)];
    // `new MergeCacheInfo(…).squash(…)`: a method on a construction is the type's.
    case "instance_expression": {
      const built = constructionName(node);
      if (!built) return [{ kind: "other", bare: false }];
      // `new HomeTable.Entry(…).show()`: the object the class is written through tells it from a namesake nested in another.
      const { name, leafName, line, column } = built.call;
      const through = /^[A-Z]\w*\.[A-Z]\w*$/.test(name) ? { through: built.written } : {};
      return [{ kind: "id", name: leafName, line, column }, { kind: "call", constructs: leafName, ...through }];
    }
    case "field_expression": {
      const value = node.childForFieldName("value");
      const field = node.childForFieldName("field");
      if (!value || field?.type !== "identifier") return [{ kind: "other", bare: false }];
      // `body.validate[CreateCar].fold(`: only a method takes type arguments, so the receiver is its result.
      if (value.type === "generic_function") return [...stepsOf(value), { kind: "call" }, idStep(field.text, field)];
      return [...stepsOf(value), idStep(field.text, field)];
    }
    case "generic_function": {
      const fn = node.childForFieldName("function");
      return fn ? stepsOf(fn) : [{ kind: "other", bare: false }];
    }
    case "call_expression": {
      const fn = node.childForFieldName("function");
      if (!fn) return [{ kind: "other", bare: false }];
      const inner = stepsOf(fn);
      return [...inner, callStep(inner)];
    }
    default:
      return [{ kind: "other", bare: /string|literal/.test(node.type) }];
  }
}

function callName(node: TSNode, text: string): PatternCallName | null {
  const fn = node.childForFieldName("function");
  const args = node.childForFieldName("arguments");
  if (!fn || !args) return null;
  const at = fn.startPosition;
  const byPattern = patternNamedCall(`${text.slice(fn.startIndex, args.startIndex)}(`, scalaDiCallPatterns, at.row + 1, at.column);
  if (byPattern !== undefined) return byPattern;
  const named = nameCall(stepsOf(fn), CHAIN_DEPTH, { paths: true, packagePaths: true });
  const passed = named ? scalaCallArguments(node) : undefined;
  return named && passed ? { ...named, args: passed } : named;
}

/**
 * A secondary constructor's `this(…)` runs a constructor of its own class: the primary one or a `def this` written
 * above it. Named as the construction `Club(…)` is, by the class (a capitalised callee states no arguments), so it links
 * that class, never the `def this` holding it or a namesake's constructor; null where the count fits no primary
 * constructor but a `def this` above, so the call keeps `this` and its arguments and the overload chooser picks that one.
 */
function delegationName(node: TSNode, ctors: Constructors): PatternCallName | null {
  const fn = node.childForFieldName("function");
  if (!fn || fn.text !== "this" || (fn.type !== "this" && fn.type !== "identifier")) return null;
  const count = scalaCallArguments(node)?.argCount;
  const fits = (a: Arity): boolean => count !== undefined && a.min <= count && count <= a.max;
  if (!fits(ctors.primary) && ctors.secondaries.some(fits)) return null;
  return { name: ctors.name, leafName: ctors.name, line: fn.startPosition.row + 1, column: fn.startPosition.column };
}

/** The arity of a constructor's first parameter list (`class_parameters` / `parameters`); a class without one takes none. */
function arityOf(list: TSNode | null): Arity {
  const arity = { min: 0, max: 0 };
  for (let i = 0; list && i < list.namedChildCount; i++) {
    const param = list.namedChild(i)!;
    if (param.type !== "class_parameter" && param.type !== "parameter") continue;
    if (param.childForFieldName("type")?.type === "repeated_parameter_type") arity.max = Infinity;
    else arity.max++;
    if (!param.childForFieldName("default_value") && param.childForFieldName("type")?.type !== "repeated_parameter_type") arity.min++;
  }
  return arity;
}

/**
 * `new PgRepo(db)`: the type built, by its last two names, as the patterns read `PgRepo(`; a type written through a
 * package of two or more lowercase names keeps the whole path (`new com.example.league.Kickoff(1)`), so the linker
 * binds the written package's class. `written`: the type in full.
 */
function constructionName(node: TSNode): { call: PatternCallName; written: string } | null {
  let type: TSNode | null = null;
  for (let i = 0; i < node.namedChildCount && !type; i++) {
    const part = node.namedChild(i)!;
    if (part.type === "type_identifier" || part.type === "stable_type_identifier") type = part;
    else if (part.type === "generic_type") type = part.childForFieldName("type");
  }
  let hasArgs = false;
  for (let i = 0; i < node.namedChildCount; i++) if (node.namedChild(i)!.type === "arguments") hasArgs = true;
  if (!type || !hasArgs) return null;
  const names = type.text.split(".");
  const leaf = names.at(-1)!;
  const packagePath = names.length >= 3 && names.slice(0, -1).every((n) => /^[a-z][a-z0-9_]*$/.test(n));
  const name = packagePath ? names.join(".") : names.length >= 2 ? `${names.at(-2)}.${leaf}` : leaf;
  return { call: { name, leafName: leaf, line: type.startPosition.row + 1, column: type.startPosition.column }, written: names.join(".") };
}

/** A ScalaTest spec's registrations as functions of the file (`scalatest.ts`): each reads its own block's calls into a scratch walk, so a `def` written inside is read once, by the main walk. */
function readSpec(cls: TSNode, walk: Walk): void {
  const name = cls.childForFieldName("name")?.text;
  if (!name) return;
  walk.functions.push(...scalaTestSpans(cls, name, (block, skip) => {
    const calls = noCalls();
    visitNode(block, calls, { text: walk.text, topLevel: noCalls(), functions: [], defRows: new Set(), scalaTest: false, skip });
    return calls;
  }));
}
