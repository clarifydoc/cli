import type { ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import type { ValueFlowFact } from "../../../types/analysis.js";
import type { TSNode } from "../../../parsers/parser-manager.js";
import { recordPatternCalls, type PatternCallName } from "../shared/antlr-calls.js";
import { callStep, nameCall, patternNamedCall, type CalleeStep } from "../shared/callee-names.js";
import { countSyntaxErrors, treeSitterReader } from "../shared/tree-sitter-front-end.js";
import { dartDiCallPatterns } from "./di.js";
import { CLASS_LIKE, fieldInitFacts, fileScopeOf, nameNodeOf, functionFacts, moduleFacts, type CallRefs, type ClassScope, type FileScope } from "./value-flow.js";
// Every child read here is code: a comment is no step of a chain and no argument.
import { codeChildren as namedChildren } from "../shared/ts-nodes.js";
import { idStep } from "../shared/callee-names.js";
import { codeOfSpan } from "../../shared/node-helpers.js";

/** How many calls deep a chain is named (the linker types each step through declared return types). */
const CHAIN_DEPTH = 8;

/** Declarations whose bodies are no function's outside a member (field initializers). */
const TYPES: ReadonlySet<string> = new Set(["class_definition", "mixin_declaration", "extension_declaration", "extension_type_declaration", "enum_declaration"]);

/** A signature node that names a function; operators name none. */
const SIGNATURES: ReadonlySet<string> = new Set([
  "function_signature", "constructor_signature", "factory_constructor_signature", "redirecting_factory_constructor_signature",
  "constant_constructor_signature", "getter_signature", "setter_signature", "operator_signature",
]);

/** The Dart front end of the `tree-sitter:dart` feature, loaded on first use. */
export function loadDartReader(): Promise<(source: string) => ParsedStructure> {
  return treeSitterReader("dart", readDartTree);
}

interface Walk {
  text: string;
  topLevel: PatternCallName[];
  functions: Array<{
    span: Omit<ParsedFunctionSpan, "calls">;
    calls: PatternCallName[];
    /** What the value-flow reader needs: the signature, its declaration, the body and the class around. */
    shape: { sig: TSNode; decl: TSNode; body: TSNode | null; cls: ClassScope | null; isConstructor: boolean };
  }>;
  /** Each call by its argument list's node id, as named in the call list (the value-flow facts name calls so). */
  callRefs: CallRefs;
  file: FileScope;
  root: TSNode;
  /** The prefixes the file's imports give their libraries (`import '…' as away`). */
  prefixes: ReadonlySet<string>;
  /** The names a getter of the file is declared under: a bare read of one is a call of it. */
  getters: ReadonlySet<string>;
  /** Each function's local names (parameters, variables, loop and catch variables, its enclosing functions' too), which hide a getter. */
  locals: Map<PatternCallName[], ReadonlySet<string>>;
  /** The file imports a test package: its `test(…)`, `group(…)` and `setUp(…)` calls are registrations (`readRegistration`). */
  tests: boolean;
  /** The titles of the `group`s around the registration being read. */
  testPath: string[];
  /** The function names a registration took, to tell a repeated title apart. */
  testNames: Set<string>;
  /** The functions the file declares that register a test under a title they are handed (`void garageTest(String title, …) { testWidgets(title, …); }`). */
  wrappers: ReadonlySet<string>;
}

/** Registrations that hand their closures as named arguments (`blocTest(…, build: () => …, act: …, expect: …)`): the whole argument list is the case's body. */
const NAMED_CLOSURES: ReadonlySet<string> = new Set(["blocTest"]);

/** A file whose imports name a Dart test package registers tests with closures. */
const TEST_IMPORT = /\bimport\s+['"]package:(?:flutter_test|test|test_api|integration_test|flutter_driver|patrol|bloc_test)\//;
/** What each registration call is: a case, a group around cases, a hook that runs around them. */
const TEST_CALLS: ReadonlyMap<string, "case" | "suite" | "hook"> = new Map([
  ["test", "case"], ["testWidgets", "case"], ["testGoldens", "case"], ["patrolTest", "case"], ["blocTest", "case"], ["group", "suite"],
  ["setUp", "hook"], ["tearDown", "hook"], ["setUpAll", "hook"], ["tearDownAll", "hook"],
]);

/**
 * Dart's functions and calls from a tree-sitter-dart tree. A function is a top-level, member or local function, a
 * constructor (named by its class, a named or factory one by its own name, as the spec's patterns name them) or an
 * abstract signature, spanning its name's line to its body's end, and owns the calls in its body and initializer
 * list except those of a function declared inside it; a closure's calls are its owner's. A getter is a
 * function named as it, a setter as `name=`; operators are none. A call is named by the Dart spec's call patterns where one
 * reads its callee's text (a field path `this.squad.coach.brief(`, a container lookup `getIt<Repo>().find(`, a
 * generic call `context.read<Repo>(`), else as the patterns name a path (`repo.find(`, a cascade's bare `..add(`),
 * and one through a type's static member by every name (`PlayerService.instance.addPlayer(`), not its last two;
 * where they name nothing the parser still can: a method on a call's result is the chain from its first call, one
 * on a construction the type's (`Club(id: 1).save(` is `Club.save` on `Club`).
 */
export function readDartTree(root: TSNode, text: string): ParsedStructure {
  const topLevel: PatternCallName[] = [];
  const tests = TEST_IMPORT.test(text);
  const walk: Walk = { text, topLevel, functions: [], callRefs: new Map(), file: fileScopeOf(root, text), root, prefixes: importPrefixes(text), getters: /\bget\s/.test(text) ? getterNames(root) : new Set(), locals: new Map(), tests, testPath: [], testNames: new Set(), wrappers: tests ? registrationWrappers(root) : new Set() };
  visit(root, topLevel, walk, null);
  walk.functions.sort((a, b) => a.span.line - b.span.line);
  const classNodes = new Map<string, TSNode>();
  for (const c of namedChildren(root)) if (CLASS_LIKE.has(c.type)) classNodes.set(nameNodeOf(c)?.text ?? "", c);
  // A field's initializer (`late final cb = () => save();`) belongs to no function: its facts go on the class's
  // constructor, else its first member (the solver reads facts regardless of order).
  const initOwner = new Map<ClassScope, Walk["functions"][number]>();
  for (const f of walk.functions) {
    const cls = f.shape.cls;
    if (!cls) continue;
    const held = initOwner.get(cls);
    if (!held || (f.shape.isConstructor && !held.shape.isConstructor)) initOwner.set(cls, f);
  }
  const moduleFlow = moduleFacts(root, walk.file, walk.callRefs);
  return {
    functions: walk.functions.map((f) => {
      const { span, calls, shape } = f;
      let initFacts: ValueFlowFact[] | undefined;
      if (shape.cls && initOwner.get(shape.cls) === f) {
        const node = classNodes.get(shape.cls.name);
        initFacts = node ? fieldInitFacts(shape.cls, node, walk.file, walk.callRefs) : undefined;
      }
      const flow = functionFacts({ ...shape, ...(initFacts?.length ? { initFacts } : {}) }, walk.file, walk.callRefs);
      return {
        ...span,
        calls: recordPatternCalls(calls, undefined, true, true),
        ...(flow ? { valueFlow: flow.facts } : {}),
      };
    }),
    topLevelCalls: recordPatternCalls(topLevel, undefined, true, true),
    ...(moduleFlow.length ? { moduleValueFlow: moduleFlow } : {}),
    ...(walk.file.functionTypedefs.length ? { functionTypeAliases: walk.file.functionTypedefs } : {}),
    syntaxErrors: countSyntaxErrors(root),
  };
}

/** The signature a declaration carries: itself, or the one a `method_signature` / `declaration` wraps. */
function signatureOf(node: TSNode): TSNode | null {
  if (SIGNATURES.has(node.type)) return node;
  if (node.type !== "method_signature" && node.type !== "declaration") return null;
  for (const child of namedChildren(node)) if (SIGNATURES.has(child.type)) return child;
  return null;
}

/**
 * The name the spec's patterns give a function, and the node naming it; null for an operator. A getter is a
 * function named as it (a setter `best=`, its own symbol beside the getter `best`), top-level or a member of a class, mixin or extension
 * (`FlagService get flags { _flags ??= FlagService(dio); … }`, `Club get club => Club(id)`): its body's calls and
 * constructions are its own.
 */
function functionName(sig: TSNode): TSNode | null {
  if (sig.type === "function_signature") return sig.childForFieldName("name");
  if (sig.type === "getter_signature") return sig.childForFieldName("name") ?? namedChildren(sig).filter((c) => c.type === "identifier").pop() ?? null;
  if (sig.type === "operator_signature") return null;
  // A setter is named as Dart spells it, `best=`, so it never meets a getter `best` of the class.
  if (sig.type === "setter_signature") return sig.childForFieldName("name") ?? namedChildren(sig).filter((c) => c.type === "identifier").pop() ?? null;
  // `A(…)` is named `A`; `A.named(…)` and `factory A.make(…)` by their own names.
  const names = namedChildren(sig).filter((c) => c.type === "identifier");
  return names.length >= 2 ? names[1]! : names[0] ?? null;
}

function visit(node: TSNode, owner: PatternCallName[] | null, walk: Walk, cls: ClassScope | null): void {
  const children = namedChildren(node);
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    const sig = signatureOf(child);
    if (sig) {
      const body = children[i + 1]?.type === "function_body" ? children[i + 1]! : null;
      const name = functionName(sig);
      let calls = owner;
      if (name) {
        calls = [];
        if (walk.getters.size > 0) walk.locals.set(calls, new Set([...(owner ? walk.locals.get(owner) ?? [] : []), ...localNames(child, body)]));
        const end = (body ?? child).endPosition.row + 1;
        const isConstructor = sig.type !== "function_signature" && sig.type !== "getter_signature" && sig.type !== "setter_signature";
        walk.functions.push({
          span: { name: sig.type === "setter_signature" ? `${name.text}=` : name.text, line: name.startPosition.row + 1, endLine: end, ...(isConstructor ? { isConstructor: true as const } : {}) },
          calls,
          shape: { sig, decl: child, body, cls, isConstructor },
        });
      }
      // An initializer list (`: _repo = Repo()`) is the constructor's. Every part is visited, the signature too: a
      // default value (`{this.wait = const Duration(seconds: 1)}`) runs with the function, and a plain function's
      // signature is read the same way, so its `const Duration(…)` is a construction row of the function either way.
      // No node is compared by identity and `children` is read once.
      for (const part of namedChildren(child)) visit(part, calls, walk, cls);
      if (body) {
        visit(body, calls, walk, cls);
        i++;
      }
      continue;
    }
    if (TYPES.has(child.type)) {
      const name = nameNodeOf(child);
      visit(child, owner === walk.topLevel ? null : owner, walk, (name && CLASS_LIKE.has(child.type) ? walk.file.classes.get(name.text) : null) ?? null);
      continue;
    }
    if (walk.tests && child.type === "identifier" && (TEST_CALLS.has(child.text) || walk.wrappers.has(child.text)) && children[i + 1]?.type === "selector" && readRegistration(child, children[i + 1]!, owner, walk, cls)) {
      i++;
      continue;
    }
    if (!isSelector(child) && children[i + 1] && isSelector(children[i + 1]!)) {
      i = readRun(children, i, owner, walk, cls);
      continue;
    }
    // `: super(key: key)` / `: this(0)`: the constructor it calls, as the patterns read `super(`.
    if (owner && (child.type === "super" || child.type === "this") && children[i + 1]?.type === "arguments") {
      owner.push({ name: child.type, leafName: child.type, line: child.startPosition.row + 1, column: child.startPosition.column });
    }
    if (owner && child.type === "cascade_section") cascadeCall(child, owner);
    if (child.type === "identifier" && isReadPosition(node, child)) getterRead(child, owner, walk, cls);
    if (owner && (child.type === "const_object_expression" || child.type === "new_expression")) {
      const named = constructionName(child, walk.prefixes)?.call;
      if (named) owner.push(named);
      const args = namedChildren(child).find((c) => c.type === "arguments");
      if (named && args) registerCall(walk, owner, args, named);
    }
    visit(child, owner, walk, cls);
  }
}

/**
 * `test('parks a car', () {…})`, `testWidgets(…, (tester) async {…})`, `group('Garage', () {…})`, `setUp(() {…})`: the closure is a
 * function of its own, named by the titles of the groups around it (`Garage › parks a car`) and marked as a case, a suite or a hook
 * (`testCase`), owning the calls in its body; a registration without a closure (`test('x', runLap)`) is a plain call, and the
 * owner keeps no call of the registration itself. A hook outside every group runs before each case of its file.
 */
function readRegistration(id: TSNode, selector: TSNode, owner: PatternCallName[] | null, walk: Walk, cls: ClassScope | null): boolean {
  const part = selector.namedChild(0);
  const args = part?.type === "argument_part" ? namedChildren(part).find((c) => c.type === "arguments") : null;
  if (!args) return false;
  const given = namedChildren(args).filter((a) => a.type === "argument");
  const closureArg = given.find((a) => a.namedChild(0)?.type === "function_expression");
  const closure = closureArg?.namedChild(0);
  const wrapper = !TEST_CALLS.has(id.text);
  const kind = TEST_CALLS.get(id.text) ?? "case";
  const titleNode = given[0] === closureArg ? null : given[0]?.namedChild(0);
  // A wrapper's own registration (`testWidgets(title, …)` with the title it is handed) is no case: its call sites are.
  const holder = owner ? walk.functions.find((f) => f.calls === owner) : undefined;
  if (!wrapper && kind !== "hook" && titleNode?.type === "identifier" && owner && walk.wrappers.has(holder?.span.name ?? "")) return false;
  const named = !closure && NAMED_CLOSURES.has(id.text);
  if ((!closure && !named) || (kind !== "hook" && !titleNode)) return false;
  const title = kind === "hook" ? id.text : titleOf(given[0]!);
  const path = [...walk.testPath];
  let name = [...path, title].join(" › ").replace(/::/g, ":");
  // A title that spells a name (`group('parseUrl', …)`, `group('Url.parse', …)`, `test('parse', …)`) would meet the call `parseUrl(…)`: it is named by its kind.
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name)) name = `${kind} ${name}`;
  if (walk.testNames.has(name)) {
    const at = `${name} at line ${id.startPosition.row + 1}`;
    name = at;
    for (let n = 2; walk.testNames.has(name); n++) name = `${at} (${n})`;
  }
  walk.testNames.add(name);
  // The function that holds this registration runs the statements around it before any case does: a hook of its file's cases.
  if (holder && !holder.span.testCase && !walk.wrappers.has(holder.span.name)) holder.span.testCase = { title: holder.span.name, path: [], kind: "hook", scope: "file" };
  const scope = closure ?? args;
  const body = closure ? namedChildren(closure).find((c) => c.type === "function_expression_body") ?? null : null;
  // The wrapper's call is the case's own: what it builds around the closure is reached through it.
  const calls: PatternCallName[] = wrapper ? [{ name: id.text, leafName: id.text, line: id.startPosition.row + 1, column: id.startPosition.column }] : [];
  if (walk.getters.size > 0) walk.locals.set(calls, new Set([...(owner ? walk.locals.get(owner) ?? [] : []), ...localNames(scope, body)]));
  const span: Omit<ParsedFunctionSpan, "calls"> = {
    name, line: id.startPosition.row + 1, endLine: selector.endPosition.row + 1,
    testCase: { title, path, kind, ...(kind === "hook" && path.length === 0 ? { scope: "file" as const } : {}) },
  };
  walk.functions.push({ span, calls, shape: { sig: scope, decl: scope, body, cls, isConstructor: false } });
  // The title and the other arguments (`skip: …`) run where the registration stands; only the closure is the function.
  if (named) {
    // The title is the case's own, and so is every closure handed by name.
    visit(args, calls, walk, cls);
    return true;
  }
  for (const a of given) if (a !== closureArg) visit(a, owner, walk, cls);
  for (const a of namedChildren(args)) if (a.type !== "argument") visit(a, owner, walk, cls);
  if (kind === "suite") walk.testPath.push(title);
  visit(closure!, calls, walk, cls);
  if (kind === "suite") {
    walk.testPath.pop();
    // A group's own statements (`const stack = Stack(…)`, a wrapper `slideshowTest('x', () {…})`) run before each of its cases: a hook of the group.
    if (calls.length) span.testCase = { title, path: [...path, title], kind: "hook" };
  }
  return true;
}

/**
 * The functions of the file that register a test under a title they are handed: a function whose body calls `test`,
 * `testWidgets`… with a bare name as the title (`testWidgets(title, …)`). A call of one with a literal title is a case.
 */
function registrationWrappers(root: TSNode): Set<string> {
  const out = new Set<string>();
  const stack: TSNode[] = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    const kids = namedChildren(node);
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]!;
      const sig = signatureOf(k);
      const body = sig && kids[i + 1]?.type === "function_body" ? kids[i + 1]! : null;
      const name = sig ? functionName(sig) : null;
      if (name && body && holdsBareTitleRegistration(body)) out.add(name.text);
      stack.push(k);
    }
  }
  return out;
}

/** Whether `body` calls a case registration whose title is a bare name. */
function holdsBareTitleRegistration(body: TSNode): boolean {
  const stack: TSNode[] = [body];
  for (let node = stack.pop(); node; node = stack.pop()) {
    const kids = namedChildren(node);
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]!;
      if (k.type === "identifier" && TEST_CALLS.get(k.text) === "case" && kids[i + 1]?.type === "selector") {
        const args = namedChildren(kids[i + 1]!.namedChild(0) ?? kids[i + 1]!).find((c) => c.type === "arguments");
        if (args && namedChildren(args).find((a) => a.type === "argument")?.namedChild(0)?.type === "identifier") return true;
      }
      // A function declared inside is judged on its own.
      if (signatureOf(k) && kids[i + 1]?.type === "function_body") i++;
      else stack.push(k);
    }
  }
  return false;
}

/** A title as written: a lone string literal unquoted (one line), any other argument (`'a' + b`, two adjacent literals) as its text. */
function titleOf(arg: TSNode): string {
  const lone = arg.namedChildCount === 1 && arg.namedChild(0)?.type === "string_literal" ? arg.namedChild(0)!.text : null;
  const quote = lone ? /^[rR]?('{3}|"{3}|'|")/.exec(lone)?.[1] : undefined;
  // Two adjacent literals (`'parks ' 'a car'`) are one literal node: the quote closing the first is inside the body.
  const body = lone && quote && lone.endsWith(quote) ? lone.replace(/^[rR]?(?:'{3}|"{3}|'|")/, "").slice(0, -quote.length) : null;
  const text = body !== null && !(quote!.length === 1 && body.replace(/\\./g, "").includes(quote!)) ? body : arg.text;
  return text.replace(/\s+/g, " ").trim();
}

/** A step after a primary; after `super` the grammar leaves the member unwrapped (`super.initState()`). */
const isSelector = (node: TSNode): boolean =>
  node.type === "selector" || node.type === "unconditional_assignable_selector" || node.type === "conditional_assignable_selector";

/** The first steps of a run: a name, `this`/`super`, or a receiver no name spells (a string's methods read bare). */
function primarySteps(node: TSNode): CalleeStep[] {
  if (node.type === "identifier") return [idStep(node.text, node)];
  if (node.type === "this") return [idStep("this", node)];
  if (node.type === "super") return [idStep("super", node)];
  // A dot shorthand `.delayed(…)` names the member alone (also how the grammar ends `Future<void>.delayed(…)`).
  const member = node.type === "dot_shorthand" ? node.namedChild(0) : null;
  if (member?.type === "identifier") return [{ kind: "other", bare: true }, idStep(member.text, member)];
  return [{ kind: "other", bare: node.type === "string_literal" }];
}

/**
 * A primary and the selectors after it (`repo`, `.find`, `(id)`, `.first`, `()`): each argument list is a call of
 * what comes before it. Returns the index of the run's last selector.
 */
function readRun(children: TSNode[], start: number, owner: PatternCallName[] | null, walk: Walk, cls: ClassScope | null): number {
  const primary = children[start]!;
  let steps: CalleeStep[] = primarySteps(primary);
  if (primary.type === "const_object_expression" || primary.type === "new_expression") {
    // `const Pipeline().addMiddleware(…)`: a method on the construction is the type's.
    const built = constructionName(primary, walk.prefixes);
    const named = built?.call;
    if (named && owner) owner.push(named);
    const ctorArgs = namedChildren(primary).find((c) => c.type === "arguments");
    if (named && ctorArgs) registerCall(walk, owner, ctorArgs, named);
    if (built) steps = [idStep(built.bare, primary), { kind: "call", constructs: built.bare, through: built.type }];
  }
  if (steps[0]!.kind === "other" || steps.length > 1) visit(primary, owner, walk, cls);
  // `squadSize.toString()`: the name is read before the member, as a bare `squadSize` is.
  else if (primary.type === "identifier" && children[start + 1]!.namedChild(0)?.type !== "argument_part") getterRead(primary, owner, walk, cls);
  let i = start + 1;
  for (; i < children.length && isSelector(children[i]!); i++) {
    const selector = children[i]!;
    const part = selector.type === "selector" ? selector.namedChild(0) : selector;
    if (!part) continue; // `!`: a null assertion calls through.
    if (part.type === "argument_part") {
      const args = namedChildren(part).find((c) => c.type === "arguments");
      if (owner) {
        const source = `${codeOfSpan(primary, walk.text.slice(primary.startIndex, args?.startIndex ?? part.startIndex), primary.startIndex)}(`;
        const at = primary.startPosition;
        const byPattern = patternNamedCall(source, dartDiCallPatterns, at.row + 1, at.column);
        let named = byPattern === undefined ? withPrefix(nameCall(steps, CHAIN_DEPTH, { paths: true }), steps, walk.prefixes) : byPattern;
        // `handlers['save']!(…)`, `hs[0](…)`: a call of a collection's element, named for the collection.
        if (!named && steps.length === 2 && steps[0]!.kind === "id" && steps[1]!.kind === "other" && !steps[1]!.bare && primary.type === "identifier" && indexRun(children, start + 1, i)) {
          named = { name: `${primary.text}[]`, leafName: `${primary.text}[]`, line: primary.startPosition.row + 1, column: primary.startPosition.column };
        }
        if (named) {
          owner.push(named);
          if (args) registerCall(walk, owner, args, named);
        }
      }
      steps.push(callStep(steps));
      visit(part, owner, walk, cls);
      continue;
    }
    const member = part.namedChild(0);
    if ((part.type === "unconditional_assignable_selector" || part.type === "conditional_assignable_selector") && member?.type === "identifier") {
      steps.push(idStep(member.text, member));
    } else {
      steps.push({ kind: "other", bare: false });
      visit(selector, owner, walk, cls);
    }
  }
  return i - 1;
}

/** `..add(x)`: the cascade's method, read bare as the patterns read it. */
function cascadeCall(section: TSNode, owner: PatternCallName[]): void {
  const parts = namedChildren(section);
  const name = parts.find((p) => p.type === "cascade_selector")?.namedChild(0);
  if (name?.type !== "identifier" || !parts.some((p) => p.type === "argument_part")) return;
  owner.push({ name: name.text, leafName: name.text, line: name.startPosition.row + 1, column: name.startPosition.column });
}

/**
 * A call through a class an import prefix names. A call on the class itself (`away.Club.open(`, `away.Club().train(`) leaves the
 * prefix off its name and keeps it in its receiver's type; a longer path (`away.Club.open().train(`) is named from the prefix on.
 */
function withPrefix(named: PatternCallName | null, steps: readonly CalleeStep[], prefixes: ReadonlySet<string>): PatternCallName | null {
  const [head, type] = steps;
  if (!named || named.receiverType || head?.kind !== "id" || !prefixes.has(head.name) || type?.kind !== "id" || !/^_?[A-Z]/.test(type.name)) return named;
  if (!named.name.startsWith(type.name)) return named;
  const rest = named.name.slice(type.name.length);
  if (/^(?:\(\))?\.\w+$/.test(rest)) return { ...named, receiverType: `${head.name}.${type.name}` };
  return /^(?:\(\))?\./.test(rest) ? { ...named, name: `${head.name}.${named.name}` } : named;
}

/** `const Club(…)`, `new Club.named(…)`, `new away.Club(…)`: the class with its import prefix and without, and the call. */
function constructionName(node: TSNode, prefixes: ReadonlySet<string>): { call: PatternCallName; type: string; bare: string } | null {
  // The grammar reads the first of the names as a type, and the last one after it as the constructor's.
  const parts = namedChildren(node).filter((p) => p.type === "type_identifier" || p.type === "identifier");
  const first = parts[0];
  if (first?.type !== "type_identifier") return null;
  const names = parts.map((p) => p.text);
  const length = names.length > 1 && prefixes.has(first.text) ? 2 : 1;
  const type = names.slice(0, length).join(".");
  // A construction is named as written, a named constructor as any other call through the class.
  const at = parts[names.length > length ? length - 1 : 0]!.startPosition;
  const call = { name: names.length > length ? names.slice(length - 1).join(".") : type, leafName: names.at(-1)!, line: at.row + 1, column: at.column, ...(length === 2 && names.length > 2 ? { receiverType: type } : {}) };
  return { call, type, bare: names[length - 1]! };
}

/** Whether the selectors from `from` up to the call at `at` are one index (and null assertions): `[key]!`. */
function indexRun(children: TSNode[], from: number, at: number): boolean {
  let indexes = 0;
  for (let k = from; k < at; k++) {
    const sel = children[k]!;
    if (sel.type === "selector" && sel.namedChildCount === 0) continue;
    const part = sel.type === "selector" ? sel.namedChild(0) : sel;
    if (part?.namedChild(0)?.type === "index_selector") indexes++;
    else return false;
  }
  return indexes === 1;
}

/**
 * Remember which call an argument list is. The call list keeps one call per name per function, at the first
 * occurrence's line, so a later call of the same name states its facts there.
 */
function registerCall(walk: Walk, owner: PatternCallName[] | null, args: TSNode, named: PatternCallName): void {
  const first = owner?.find((c) => c.name === named.name);
  walk.callRefs.set(args.id, { name: named.name, line: first?.line ?? named.line });
}

/** The names `import '…' as name` binds, over the lines of a directive. */
function importPrefixes(text: string): ReadonlySet<string> {
  return new Set([...text.matchAll(/^import\b[^;]*?\bas\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]!));
}

/** The names the file's getters (top-level, class, mixin and extension ones) are declared under. */
function getterNames(root: TSNode): Set<string> {
  const out = new Set<string>();
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.type === "getter_signature") {
      const name = functionName(node);
      if (name) out.add(name.text);
      continue;
    }
    for (const c of namedChildren(node)) if (c.type !== "function_body" && c.type !== "block") stack.push(c);
  }
  return out;
}

/** The names one function declares in its own parameters and body, wherever they are scoped (a read of one is not the getter's). */
function localNames(decl: TSNode, body: TSNode | null): Set<string> {
  const out = new Set<string>();
  const stack = [decl, ...(body ? [body] : [])];
  for (let node = stack.pop(); node; node = stack.pop()) {
    const kids = namedChildren(node);
    const idents = kids.filter((c) => c.type === "identifier");
    if (node.type === "formal_parameter" || node.type === "catch_parameters") for (const id of idents) out.add(id.text);
    else if ((node.type === "initialized_variable_definition" || node.type === "initialized_identifier") && idents[0]) out.add(idents[0].text);
    else if (node.type === "for_loop_parts" && !kids.some((c) => c.type === "local_variable_declaration") && idents[0]) out.add(idents[0].text);
    stack.push(...kids);
  }
  return out;
}

/** Parents under which an identifier is a name being declared, a label, a member or an assignment target, never a read. */
const NOT_READ_PARENTS: ReadonlySet<string> = new Set([
  "label", "formal_parameter", "catch_parameters", "assignable_expression", "function_signature", "getter_signature", "setter_signature",
  "constructor_signature", "factory_constructor_signature", "type_identifier", "scoped_identifier", "annotation", "import_specification",
  "initialized_identifier", "unconditional_assignable_selector", "conditional_assignable_selector", "cascade_selector", "dot_shorthand",
  "constructor_param", "configurable_uri", "uri", "library_name", "part_directive",
]);

/** Whether an `identifier` child of `parent` reads a value, not a declaration's name. */
function isReadPosition(parent: TSNode, id: TSNode): boolean {
  if (NOT_READ_PARENTS.has(parent.type)) return false;
  if (parent.type === "initialized_variable_definition" || parent.type === "for_loop_parts") {
    // The first identifier names the variable (a `for (final x in xs)` loop's, when no declaration is its init).
    const kids = namedChildren(parent);
    const first = kids.find((c) => c.type === "identifier");
    if (first && first.id === id.id && !kids.some((c) => c.type === "local_variable_declaration")) return false;
  }
  return true;
}

/**
 * A bare read of a getter the file declares (`squadSize`, `final n = endpoint`) inside a function is a call of it: the
 * linker binds it to the getter of the reading class or its bases, so the getter's own calls join the reader's chain.
 * Never a name the function declares itself (parameter, variable), nor a field of the class.
 */
function getterRead(id: TSNode, owner: PatternCallName[] | null, walk: Walk, cls: ClassScope | null): void {
  if (walk.getters.size === 0 || !owner || owner === walk.topLevel || !walk.getters.has(id.text)) return;
  if (walk.locals.get(owner)?.has(id.text) || cls?.fields.has(id.text)) return;
  owner.push({ name: id.text, leafName: id.text, line: id.startPosition.row + 1, column: id.startPosition.column });
}
