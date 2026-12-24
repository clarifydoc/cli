import { Token, TerminalNode, type ParserRuleContext, type ParseTree } from "antlr4ng";
import type { ValueBinding } from "../../../types/analysis.js";
import type { BuildMacros, NearerReceiver, ParsedClassHead, ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { CPP14Lexer } from "../../../parsers/antlr/cpp/CPP14Lexer.js";
import {
  AliasDeclarationContext,
  BinaryExpressionContext,
  ClassSpecifierContext,
  CompoundStatementContext,
  ConditionContext,
  CPP14Parser,
  DeclarationContext,
  DeclaratorContext,
  DeclSpecifierContext,
  DeclSpecifierSeqContext,
  ExceptionDeclarationContext,
  ForRangeDeclarationContext,
  FunctionDefinitionContext,
  HandlerContext,
  IdExpressionContext,
  InitCaptureContext,
  InitDeclaratorContext,
  MemberDeclarationContext,
  InitializerClauseContext,
  IterationStatementContext,
  LambdaExpressionContext,
  MacroArgumentsContext,
  MacroBlockStatementContext,
  MacroFunctionDefinitionContext,
  MacroStatementContext,
  MemInitializerContext,
  NewExpression_Context,
  NoPointerDeclaratorContext,
  ParameterDeclarationContext,
  PostfixExpressionContext,
  PrimaryExpressionContext,
  SelectionStatementContext,
  SimpleDeclarationContext,
  StructuredBindingContext,
  TemplateArgumentContext,
  TemplateDeclarationContext,
  TryBlockContext,
  UnqualifiedIdContext,
} from "../../../parsers/antlr/cpp/CPP14Parser.js";
import { SPECIFIER_KEYWORDS, TYPE_KEYWORDS } from "../../../parsers/antlr/cpp/CppTypes.js";
import { normalizeSource, parseWithAntlr } from "../../../parsers/antlr/run.js";
import { markLocalCalls, recordPatternCalls, type LocalBinding, type PatternCallName } from "../shared/antlr-calls.js";
import type { CallArguments } from "../shared/regex-base.js";
import { callStep, nameCall, patternNamedCall, type CalleeStep } from "../shared/callee-names.js";
import { readWithBranches } from "../shared/preprocessor-branches.js";
import { blankAsm } from "../c/rewrites.js";
import { defineCalls, leftOutCalls, tokenCalls, type CallOwner, type TokenKinds } from "../shared/token-calls.js";
import { readC } from "../c/antlr.js";
import { cppSpec, PARSED_CALL_PATTERNS } from "./index.js";
import { namesTemplateParameter } from "./classes.js";
import { runsInFixture } from "./test-macros.js";
import { cppAliasedValue, cppOverloadTypeKey, floatingLiteralKind, integerLiteralKind, owningPointerReadonly, referenceBinding } from "./arg-kinds.js";
import { ITERATOR_INIT, initializerStated } from "../shared/c-family-locals.js";
import { cppCollectionElement, cppCollectionElementOf, cppMapTypes } from "./collection-element.js";
import { escapeRegex, inStandardNamespace, isNamespacePath, stripTypeArguments } from "../shared/path-utils.js";

/** How many calls deep a chain is named. */
const CHAIN_DEPTH = 8;

/** C++'s tokens, for the calls read off them. */
const CPP_TOKENS: TokenKinds = {
  identifier: CPP14Lexer.Identifier,
  dot: CPP14Lexer.Dot,
  arrow: CPP14Lexer.Arrow,
  leftParen: CPP14Lexer.LeftParen,
  rightParen: CPP14Lexer.RightParen,
  leftBrace: CPP14Lexer.LeftBrace,
  star: CPP14Lexer.Star,
  scope: CPP14Lexer.Doublecolon,
  memberArrow: true,
  namespaceQualified: true,
  counting: {
    comma: CPP14Lexer.Comma,
    opens: new Set([CPP14Lexer.LeftBracket, CPP14Lexer.LeftBrace]),
    closes: new Set([CPP14Lexer.RightBracket, CPP14Lexer.RightBrace]),
    unsure: new Set([CPP14Lexer.Ellipsis, CPP14Lexer.Less, CPP14Lexer.TemplateLess]),
  },
  directives: new Set([CPP14Lexer.Directive, CPP14Lexer.MultiLineMacro]),
  declares: new Set([...TYPE_KEYWORDS, ...SPECIFIER_KEYWORDS, CPP14Lexer.TemplateGreater, CPP14Lexer.Star, CPP14Lexer.And]),
  lexer: (input) => new CPP14Lexer(input),
};

/**
 * Feature-test and project macros that turn C++26 reflection on. The reader has no `^^` / `std::meta` / `[[=]]`
 * grammar: when a refused file mentions them, it is read again with these left undefined or 0, as a build that
 * did not enable reflection would. A build that states one of them keeps that value.
 */
const REFLECTION_OFF: BuildMacros = [
  { name: "__cpp_impl_reflection", undefined: true },
  { name: "__cpp_lib_reflection", undefined: true },
  { name: "__cpp_lib_define_static", undefined: true },
  { name: "GLZ_REFLECTION26", value: "0" },
  { name: "FMT_USE_REFLECTION", value: "0" },
];

const REFLECTION_MARK = new RegExp(
  String.raw`\^\^|\[\[\s*=|\bstd::meta\b|\b(?:${REFLECTION_OFF.map((m) => escapeRegex(m.name)).join("|")})\b`,
);

/**
 * C++'s functions and calls as the grammars-v4 C++14 grammar reads them, in two passes (`parsers/antlr/cpp/CppTypes.ts`):
 * what each token is to the file first — the brackets, the template arguments, the names used as types — then the
 * parse, whose predicates read it to tell a declaration from an expression and `a < b` from `vector<Club>`, as a
 * compiler would with the headers. Conditionals are read as for C (`plugins/shared/preprocessor-branches.ts`).
 *
 * A function is a definition, named as the patterns name it: its declarator's last name (`Club::size` is `size`, the
 * class pass puts it on `Club`), `~Club`, `operator==`; a test macro (`TEST(Cache, Hit) { … }`) by the macro's name. It
 * owns the calls in its body, lambdas' included. A call is named as the C++ patterns name it: `Club::create(` on its
 * class, `std::sort(` and `ns::f(` on their namespace (`std.sort`, the namespace as its receiver type, so no project
 * member of the same name takes it), `a.b(` and `a->b(` alike (`this->b(` is `this.b`), a member after `->` on what
 * no name spells alone,
 * `new Club(` as `Club`, a method on a call's result as the chain from its first call; a statement macro by its name,
 * its arguments read off the tokens, as are a `#define` inside a function's.
 */
export function readCpp(source: string, macros?: BuildMacros, variant?: string, absolutePath?: string, includeDirs?: readonly string[]): ParsedStructure {
  // A header of a project with C sources and no C++ ones (`cppReadingVariant`): C's grammar first, which is also
  // the quicker one, and C++'s when C refuses it, so nothing that parsed as C++ stops parsing. C refusing it is
  // final: the default's second try as C would only repeat that reading.
  if (variant === "c-first") {
    const asC = readC(source, macros, undefined, absolutePath, includeDirs);
    return asC.syntaxErrors === 0 ? asC : withReads(readWithBranches(unwrapMinMaxNames(blankRawStrings(normalizeSource(source))), true, read, macros), asC);
  }
  const text = unwrapMinMaxNames(blankRawStrings(normalizeSource(source)));
  const parsed = readWithBranches(text, true, read, macros);
  if (parsed.syntaxErrors === 0) return parsed;
  if (REFLECTION_MARK.test(text)) {
    const stated = new Set((macros ?? []).map((m) => m.name));
    const add = REFLECTION_OFF.filter((m) => !stated.has(m.name));
    if (add.length > 0) {
      const attempt = readWithBranches(text, true, read, [...(macros ?? []), ...add]);
      if (attempt.syntaxErrors === 0) return attempt;
    }
  }
  if (CPP_ONLY.test(withoutCppGuards(codeOnly(blankAsm(source))).replace(/^[ \t]*#.*$/gm, ""))) return parsed;
  // A header is this plugin's whatever language includes it: one of a C project may be C that no C++ compiler takes
  // (`char *restrict p`, `tre_ctype_t class;`, `typedef void *(fn)(void *)`), and C's grammar reads it.
  const asC = readC(source, macros, undefined, absolutePath, includeDirs);
  return asC.syntaxErrors === 0 ? asC : withReads(parsed, asC);
}

/** `parsed`, carrying the headers C's refused reading opened: a change to one of them can make C read the file. */
function withReads(parsed: ParsedStructure, asC: ParsedStructure): ParsedStructure {
  return asC.reads ? { ...parsed, reads: asC.reads } : parsed;
}

/** The text without comments and string literals, where `::` may stand in prose. */
function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, " ");
}

/**
 * The text with what a `__cplusplus` conditional guards left out: a C header opens `extern "C" {` and may declare a
 * namespace or a class there for C++ includers, which no C reader sees and which says nothing of the header itself.
 * The guarded branch ends at its own `#else`, `#elif` or `#endif`.
 */
export function withoutCppGuards(text: string): string {
  if (!text.includes("__cplusplus")) return text;
  const out: string[] = [];
  let depth = 0;
  let guardDepth = 0; // depth of the open `__cplusplus` branch; 0 when none
  for (const line of text.split("\n")) {
    const d = /^[ \t]*#[ \t]*(\w+)(.*)$/.exec(line);
    if (d) {
      const kind = d[1];
      if (kind === "if" || kind === "ifdef" || kind === "ifndef") {
        depth++;
        const positive = kind === "ifdef" || (kind === "if" && !/^\s*!/.test(d[2]));
        if (!guardDepth && positive && /\b__cplusplus\b/.test(d[2])) guardDepth = depth;
      } else if (kind === "else" || kind === "elif") {
        if (guardDepth === depth) guardDepth = 0;
      } else if (kind === "endif") {
        if (guardDepth === depth) guardDepth = 0;
        depth--;
      }
      out.push("");
      continue;
    }
    out.push(guardDepth ? "" : line);
  }
  return out.join("\n");
}

/** What only C++ writes: a scope, a template, a namespace or a class with a base or body. */
export const CPP_ONLY = /::|\btemplate\s*<|\bnamespace\s+\w*\s*\{|\bclass\s+\w+\s*[:{]/;

/** A raw string's start: an optional encoding prefix, `R"`, a delimiter of up to 16 characters, `(`. */
const RAW_STRING = /(?<![\w\\"'])(?:u8|u|U|L)?R"([^ ()\\\t\v\f\n"]{0,16})\(/g;

/**
 * Raw strings as `""` and spaces, newlines kept so lines and columns stay the file's: their text holds anything,
 * `)"`, `#if` lines and all, which only its closing delimiter ends — what the lexer cannot match without a predicate.
 */
export function blankRawStrings(text: string): string {
  if (!text.includes('R"')) return text;
  let out = "";
  let at = 0;
  for (const m of text.matchAll(RAW_STRING)) {
    if (m.index < at) continue;
    const close = text.indexOf(`)${m[1]}"`, m.index + m[0].length);
    if (close < 0) continue;
    const end = close + m[1]!.length + 2;
    out += text.slice(at, m.index) + '""' + text.slice(m.index + 2, end).replace(/[^\n]/g, " ");
    at = end;
  }
  return out + text.slice(at);
}

/** `(min)` or `(max)` right after a name or a template's `>` and before an argument list. */
const PARENTHESIZED_MIN_MAX = /([\w>])\((min|max)\)(?=[ \t]*\()/g;

/**
 * `static constexpr Gearbox (max)() {`: a declarator name parenthesized so a `max` macro cannot expand there, which the
 * grammar reads as a construction of `Gearbox` and refuses, leaving the whole file to the patterns. The parentheses
 * become spaces (lines and columns stay the file's). Only `min` and `max` are unwrapped, the names the idiom guards:
 * a call handing the one argument `max` whose result is called (`pick(max)(x)`) would read as `pick max (x)`.
 */
export function unwrapMinMaxNames(text: string): string {
  if (!text.includes("(min)") && !text.includes("(max)")) return text;
  return text.replace(PARENTHESIZED_MIN_MAX, (_m, before: string, name: string) => `${before} ${name} `);
}

/** An operator expression read as a call on its left operand, whose class may have no such member. */
interface OperatorSite { calls: PatternCallName[]; /** The call of the class's own member of the name. */ member: PatternCallName; type: string; name: string; line: number; column: number; rightKey: string }

/** A declared parameter, local or field: the class it is a value of (false for a pointer, a primitive, `auto`), its overload key, its type as written. */
interface Declared { cls: string | false; key: string; text: string; pointer: boolean; /** Declared by reference (`Club& c`). */ ref?: true; iterOf?: string; /** `for (auto& p : clubs)`: the container name `p` is an element of. */ rangeOf?: string; /** What an `auto` is initialized from, spelled out once. */ init?: () => string }

/** What a function sees by name: its parameters and locals, then the fields of the class it belongs to. */
interface Scope {
  locals: Map<string, Declared>;
  owner: string | null;
  fields: () => Map<string, Map<string, Declared>>;
  templates?: string[];
  /** Per name, how many times the function declares it, whether one is a parameter, and what the first is (null where nobody states it): only a name declared once is typed at its call (`builtinKind`, `pointeeKind`). */
  declared?: Map<string, { count: number; param: boolean; as: Declared | null }>;
  /** The function declares a parameter or local of the standard view (`std::string_view v`), in any block (`otherViewIn`). */
  stdView?: true;
  /** Whether the parse knows a name as a type (a class, an alias). */
  isType?: (name: string) => boolean;
  /** What `*this` is as a value in a member (`CallInfo.objectValue`): `c` in a `const` one, else `m`. */
  object?: "c" | "m";
  /** The class whose member the test a macro makes is (`TEST_F(ClubTest, Signs) { … }`), which `owner` does not name. */
  fixture?: string;
  /** What each name the function binds so far is as a value, with the tokens each declaration is seen in. */
  values?: Map<string, BoundName[]>;
  /** The calls on a plain name, with the name's token. */
  receivers?: Array<{ call: PatternCallName; head: string; at: number }>;
  /** The type names the function declares that stand for more than a value it may change (`using Locked = const Club&;`). */
  aliases?: Set<string>;
  /** The type each type name the function declares stands for. */
  aliasedTypes?: Map<string, string>;
}

/** What a name is as a value (`CallInfo.argValues`): itself, and what it reaches through `->` or `*`; null where that says nothing. */
interface NamedValue { itself: string | null; reached: string | null }

/** One declaration of a name: its value, seen from token `from` to token `to`. */
interface BoundName { value: NamedValue; /** What it states, where it states a type. */ as: Declared | null; from: number; to: number; /** An init capture's copy in a lambda that is not `mutable`: only read. */ kept?: true; /** A lambda's parameter or init capture. */ ofLambda?: true; /** An init capture of the name's own value (`[club = std::move(club)]`). */ same?: true; /** The container a range-for walks, for its `auto` element. */ over?: string; /** Bound by a range-for: `as.init` is what it walks. */ walks?: true }

const NAMED_ONLY: NamedValue = { itself: "l", reached: "l" };

/** A free `operator==(const Club&, int)` definition: the class of its first parameter and the overload key of its second. */
interface FreeOperator { left: string; right: string | null }

/** A function the walk found: its span and, as a call owner, the calls it makes and the lines it covers. */
interface Found extends CallOwner {
  span: Omit<ParsedFunctionSpan, "calls">;
}

function read(text: string, also?: string): ParsedStructure {
  let stream: Token[] = [];
  let isType: (name: string) => boolean = () => false;
  const { tree, errors } = parseWithAntlr(
    text,
    (input) => new CPP14Lexer(input),
    (tokens) => {
      const parser = new CPP14Parser(tokens);
      parser.prepare(tokens);
      stream = tokens.getTokens();
      isType = (name) => parser.isTypeName(name);
      return parser;
    },
    (parser) => parser.translationUnit(),
    // A file with an error is not read at all: core keeps the patterns' reading of it.
    { firstError: true },
  );
  if (!tree) return { functions: [], topLevelCalls: [], syntaxErrors: errors };
  const bindings = new Map<PatternCallName[], LocalBinding[]>();
  const classHeads: ParsedClassHead[] = [];
  const found = walk(tree, stream, text, isType, bindings, classHeads);
  defineCalls(stream, CPP_TOKENS, found);
  if (also) leftOutCalls(also, CPP_TOKENS, found);
  for (const f of found) markLocalCalls(f.calls, bindings.get(f.calls) ?? []);
  const functions = found.map(({ span, calls }) => ({ ...span, calls: recordPatternCalls(calls, (c) => c.receiverType !== undefined) }));
  functions.sort((a, b) => a.line - b.line);
  return { functions, topLevelCalls: [], ...(classHeads.length > 0 ? { classHeads } : {}), syntaxErrors: errors };
}

function walk(root: ParseTree, stream: readonly Token[], text: string, isType: (name: string) => boolean, bindings: Map<PatternCallName[], LocalBinding[]>, classHeads: ParsedClassHead[]): Found[] {
  const headOf = new Map<ClassSpecifierContext, ParsedClassHead>();
  const hasSlot = text.includes("SLOT");
  // Per function: the parameters and locals declared as a class-typed value (not a pointer, an array or a primitive).
  const objects = new Map<PatternCallName[], Map<string, string>>();
  const scopes = new Map<PatternCallName[], Scope>();
  let fieldMap: Map<string, Map<string, Declared>> | null = null;
  const fields = (): Map<string, Map<string, Declared>> => (fieldMap ??= collectFields(root));
  const scopeOf = (calls: PatternCallName[]): Scope => scopes.get(calls) ?? scopes.set(calls, { locals: new Map(), owner: null, fields, isType }).get(calls)!;
  const operatorSites: OperatorSite[] = [];
  const freeOperators = new Map<string, FreeOperator[]>();
  const freeOperatorCount = new Map<string, number>();
  const stack: Array<{ node: ParseTree; owner: PatternCallName[] | null }> = [{ node: root, owner: null }];
  const found: Found[] = [];
  const own = (name: DeclaredName, ctx: ParserRuleContext, from: number): PatternCallName[] => {
    const calls: PatternCallName[] = [];
    const endLine = ctx.stop?.line ?? name.line;
    found.push({ span: { name: name.text, line: name.line, endLine, ...(name.specializedOn ? { specializedOn: name.specializedOn } : {}), ...(name.specializedIn ? { specializedIn: name.specializedIn } : {}) }, calls, from, to: endLine });
    return calls;
  };
  while (stack.length > 0) {
    const { node, owner: calls } = stack.pop()!;
    if (node instanceof TerminalNode) continue;
    const ctx = node as ParserRuleContext;
    let into = calls;
    if (ctx instanceof ClassSpecifierContext) {
      const head = classHeadOf(ctx);
      headOf.set(ctx, head);
      classHeads.push(head);
    }
    if (ctx instanceof FunctionDefinitionContext) {
      // `Club() = default;` defines nothing the file states.
      if (ctx.functionBody().Assign()) continue;
      const name = declaredName(ctx.declarator(), text);
      // The definition starts at its specifiers, which the declaration around it holds.
      into = name ? own(name, ctx, ctx.parent?.start?.line ?? ctx.start!.line) : [];
      if (name) {
        const owner = enclosingClass(ctx);
        scopeOf(into).owner = owner;
        if (owner) found[found.length - 1]!.span.owner = owner;
        const binding = objectBindingOf(ctx, !!owner);
        if (binding) found[found.length - 1]!.span.objectBinding = binding;
        classHeadAround(ctx, headOf)?.members.push({ name: name.text, line: name.line });
        if (opensOwner(ctx, name.text, owner)) found[found.length - 1]!.span.openOwner = true;
        if (!name.text.startsWith("operator") && writesExplicit(ctx, stream)) found[found.length - 1]!.span.noConversion = true;
        if (owner) scopeOf(into).object = binding?.endsWith("readonly") ? "c" : "m";
        const bound = templateTypes(ctx);
        if (bound) scopeOf(into).templates = bound;
      }
      if (name?.text.startsWith("operator")) {
        const free = freeOperatorOf(ctx);
        if (free) (freeOperators.get(name.text) ?? freeOperators.set(name.text, []).get(name.text)!).push(free);
        // Every free definition of the operator, whatever its parameters: an overload set the left operand alone cannot choose from.
        if (isFreeDefinition(ctx)) freeOperatorCount.set(name.text, (freeOperatorCount.get(name.text) ?? 0) + 1);
      }
    } else if (ctx instanceof MacroFunctionDefinitionContext) {
      const head = (ctx.children[0] as TerminalNode).symbol;
      into = own({ text: head.text ?? "", line: head.line }, ctx, head.line);
      found[found.length - 1]!.span.openOwner = true;
      if (runsInFixture(head.text ?? "")) Object.assign(scopeOf(into), { fixture: /^\((\w+),/.exec(ctx.macroArguments().getText())?.[1], object: "m" });
      // The macro's arguments name the test, they call nothing: only its body is read.
      stack.push({ node: ctx.compoundStatement(), owner: into });
      continue;
    } else if (calls && ctx instanceof PostfixExpressionContext) {
      // A chain is one nested context per step: read it once, from its outermost.
      if (!(ctx.parent instanceof PostfixExpressionContext && ctx.parent.children[0] === ctx)) {
        // `SLOT(saveClub())`: the signature names the slot, it calls nothing (`connectReferences` hands it on).
        if (!(hasSlot && inSlotMacro(ctx))) postfixCalls(ctx, calls, text, stream, objects.get(calls), scopeOf(calls));
        connectReferences(ctx, calls);
      }
    } else if (calls && ctx instanceof BinaryExpressionContext) {
      operatorCall(ctx, calls, scopeOf(calls), stream, operatorSites);
    } else if (calls && ctx instanceof PrimaryExpressionContext && ctx.MacroName()) {
      // `SIGNAL(moved(Club *))`: the macro is called, its arguments read off the tokens.
      const head = ctx.MacroName()!.symbol;
      calls.push({ name: head.text ?? "", leafName: head.text ?? "", line: head.line, column: head.column });
      const args = ctx.macroArguments();
      // `SLOT(saveClub(int))`: a signature naming the slot the connection hands on, as `&Window::saveClub` does.
      const slot = head.text === "SLOT" && args ? slotNamed(args, stream) : null;
      if (slot) calls.push({ name: slot.text ?? "", leafName: slot.text ?? "", line: slot.line, column: slot.column, passed: "argument" });
      else if (args) macroArgumentCalls(args, stream, calls, scopeOf(calls));
      continue;
    } else if (calls && ctx instanceof TemplateArgumentContext && ctx.theTypeId()) {
      // `make_seq<laps()>`: without the headers a call reads as a function type; a name the file never uses as a type
      // is called, as the patterns read it.
      const first = ctx.start;
      const next = first && stream[first.tokenIndex + 1];
      if (first?.type === CPP14Lexer.Identifier && next?.type === CPP14Lexer.LeftParen && !isType(first.text ?? "") && ctx.stop) {
        tokenCalls(stream.slice(first.tokenIndex, ctx.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL), CPP_TOKENS, calls);
        continue;
      }
    } else if (calls && ctx instanceof AliasDeclarationContext) {
      // A type name the block declares (`using set = …;`): `set(1, 2)` constructs it, never calls a function `set`.
      const bound = localBinding(ctx);
      if (bound) (bindings.get(calls) ?? bindings.set(calls, []).get(calls)!).push(bound);
      bindAlias(scopeOf(calls), ctx.Identifier().getText(), spacedText(ctx.theTypeId()));
    } else if (calls && (ctx instanceof DeclaratorContext || ctx instanceof ParameterDeclarationContext || ctx instanceof SimpleDeclarationContext)) {
      // A parameter or a local the body may call (`auto kick = [](int x) { … };`, `std::function<int(int)> kick`), or a type name
      // the block declares (`typedef … set;`): `set(1, 2)` constructs that type, never calls a function `set`.
      const bound = localBinding(ctx);
      if (bound) (bindings.get(calls) ?? bindings.set(calls, []).get(calls)!).push(bound);
      if (ctx instanceof SimpleDeclarationContext && typedefs(ctx)) {
        for (const init of ctx.declarationTail().initDeclaratorList()?.initDeclarator() ?? []) {
          const id = declaredIdentifier(init.declarator());
          if (id) bindAlias(scopeOf(calls), id.text ?? "", `${specifierText(ctx.declSpecifierSeq()!)} ${init.declarator().getText().replace(id.text ?? "", "")}`);
        }
      }
      const templates = scopeOf(calls).templates;
      for (const [name, stated] of declaredValues(ctx)) {
        const declared = templates ? withoutTemplateTypes(stated, templates) : stated;
        const map = objects.get(calls) ?? objects.set(calls, new Map()).get(calls)!;
        scopeOf(calls).locals.set(name, declared);
        bindValue(scopeOf(calls), name, namesAny(scopeOf(calls).aliases, declared.text) ? NAMED_ONLY : valueOf(declared), declared, ctx);
        if (STD_VIEW.test(declared.text)) scopeOf(calls).stdView = true;
        if (declared.cls) map.set(name, declared.cls);
        else map.delete(name);
      }
    } else if (calls && (ctx instanceof ExceptionDeclarationContext || ctx instanceof ConditionContext)) {
      const decl = ctx.declarator();
      const id = decl && declaredIdentifier(decl);
      const type = ctx instanceof ConditionContext ? ctx.declSpecifierSeq() : ctx.typeSpecifierSeq();
      if (decl && id && type) {
        const written = describe(type instanceof DeclSpecifierSeqContext ? specifierText(type) : type.typeSpecifier().map((t) => t.getText()).join(" "), decl);
        const caught = withInitializer(written, ctx instanceof ConditionContext ? ctx.initializerClause() : null);
        bindValue(scopeOf(calls), id.text ?? "", valueOf(caught), caught, ctx);
      }
    } else if (calls && ctx instanceof StructuredBindingContext) {
      for (const id of ctx.Identifier()) bindValue(scopeOf(calls), id.getText(), NAMED_ONLY, null, ctx);
    } else if (calls && ctx instanceof InitCaptureContext) {
      bindValue(scopeOf(calls), ctx.Identifier().getText(), NAMED_ONLY, null, ctx, !ctx.And() && keepsCopies(ctx));
    } else if (calls && ctx instanceof ForRangeDeclarationContext) {
      const over = /\bauto\b/.test(specifierText(ctx.declSpecifierSeq())) ? rangeContainer(ctx) : null;
      const walked = ctx.declarator() ? declaredIdentifier(ctx.declarator()!) : specifierName(ctx.declSpecifierSeq());
      if (walked) {
        const element = withInitializer(describe(specifierText(ctx.declSpecifierSeq(), ctx.declarator() ? 0 : 1), ctx.declarator()), (ctx.parent as IterationStatementContext | null)?.forRangeInitializer?.() ?? null);
        bindValue(scopeOf(calls), walked.text ?? "", valueOf(element), element, ctx, false, over);
      }
      // `for (auto& p : clubs)`: `p` is an element of `clubs`, which `p.second.m()` reads through a map's key and value.
      const id = over && ctx.declarator() ? declaredIdentifier(ctx.declarator()!) : null;
      if (id) scopeOf(calls).locals.set(id.text ?? "", { cls: false, key: "?", text: "auto", pointer: false, rangeOf: over! });
    } else if (calls && ctx instanceof NewExpression_Context) {
      newCall(ctx, calls, text, stream, scopeOf(calls));
    } else if (calls && ctx instanceof MemInitializerContext) {
      // `: Player(id), name_(n)`: a base's constructor called, a member initialized — the patterns read both as calls.
      const id = ctx.memInitializerId();
      const name = id.stop?.type === CPP14Lexer.Identifier ? id.stop : null;
      if (name && id.start && ctx.LeftParen()) {
        const source = `${text.slice(id.start.start, name.stop + 1)}(`;
        const byPattern = patternNamedCall(source, PARSED_CALL_PATTERNS, id.start.line, id.start.column);
        const named = byPattern === undefined ? nameCall([idStep(name)], CHAIN_DEPTH) : byPattern;
        // Its arguments are a call's (`: Base()` passes none), so the constructor they fit is chosen like any call's.
        const scope = scopeOf(calls);
        // `: Club(id, "")` in a constructor of `Club` hands the construction to another one of the class.
        const delegates = !!named && !!scope.owner && named.name === stripTypeArguments(scope.owner).split("::").at(-1);
        if (named) calls.push(withArguments(delegates ? { ...named, delegates: true } : named, argumentsOf(ctx.expressionList(), stream, scope)));
      }
    } else if (calls && ctx instanceof SelectionStatementContext && ctx.If() && ctx.If()!.symbol.text !== "if") {
      // `IF_CONSTEXPR(c) { … } else { … }`: a macro standing for `if`, called by its name, its arguments an `if`'s.
      const head = ctx.If()!.symbol;
      calls.push({ name: head.text ?? "", leafName: head.text ?? "", line: head.line, column: head.column });
    } else if (calls && (ctx instanceof TryBlockContext || ctx instanceof HandlerContext) && macroHead(ctx)) {
      // `CLUB_TRY { … } CLUB_CATCH_ALL { … }`: macros standing for `try` and `catch (…)` are called by their names.
      const head = macroHead(ctx)!;
      calls.push({ name: head.text ?? "", leafName: head.text ?? "", line: head.line, column: head.column });
      const args = ctx.children.find((c) => c instanceof MacroArgumentsContext);
      if (args) macroArgumentCalls(args as MacroArgumentsContext, stream, calls, scopeOf(calls));
    } else if (calls && (ctx instanceof MacroStatementContext || ctx instanceof MacroBlockStatementContext)) {
      // `SECTION("x") { … }`, `QFETCH(bool, ok);`: the macro is called by its name, its arguments read off the tokens.
      const head = (ctx.children[0] as TerminalNode).symbol;
      calls.push({ name: head.text ?? "", leafName: head.text ?? "", line: head.line, column: head.column });
      const args = ctx.children[1];
      if (args instanceof MacroArgumentsContext) macroArgumentCalls(args, stream, calls, scopeOf(calls));
      if (ctx instanceof MacroBlockStatementContext) stack.push({ node: ctx.statement(), owner: into });
      continue;
    }
    for (let i = ctx.children.length - 1; i >= 0; i--) stack.push({ node: ctx.children[i]!, owner: into });
  }
  for (const scope of scopes.values()) {
    for (const { call, head, at } of scope.receivers ?? []) {
      const nearer = nearerReceiverAt(scope, head, at);
      if (nearer) call.nearer = nearer;
    }
  }
  // A free `operator+(const Club&, …)` the file defines is what `a + b` calls on a `Club a` that declares none.
  // An overload set is chosen by both operands: the one definition whose first parameter is the left class and whose
  // second is exactly the right operand's type, no other of that class leaving its second parameter unread.
  for (const site of operatorSites) {
    const own = (freeOperators.get(site.name) ?? []).filter((d) => d.left === site.type);
    if (own.length === 0) continue;
    // The free definitions are overloads too, which the linker does not see beside the class's own: nothing chooses among those alone.
    delete site.member.args;
    const at = { name: site.name, leafName: site.name, line: site.line, column: site.column };
    if (freeOperatorCount.get(site.name) === 1) site.calls.push(at);
    else if (site.rightKey !== "?" && own.every((d) => d.right !== null && d.right !== "?") && own.filter((d) => d.right === site.rightKey).length === 1) {
      site.calls.push({ ...at, args: { argCount: 2, argKinds: [site.type, site.rightKey] } });
    }
  }
  return found;
}

/** The operators a class declares that a call reads: `a + b` calls `a`'s `operator+`. Never `=`, `&&`, `||`, `&`, `|`. */
const OPERATOR_SPELLING = new Map<number, string>([
  [CPP14Lexer.Plus, "+"], [CPP14Lexer.Minus, "-"], [CPP14Lexer.Star, "*"], [CPP14Lexer.Div, "/"],
  [CPP14Lexer.Equal, "=="], [CPP14Lexer.Less, "<"],
]);

/** One operand of an operator expression: the class it is a value of, its overload key, and how a call names it. */
interface Operand {
  cls: string | false;
  key: string;
  /** The receiver as written, for a local; absent when only its class is known (a field, a dereference). */
  receiver?: string;
  /** A member of the function's own class that this file does not declare (`kit`, `this->kit`): the class is in a header, the linker types the field. */
  member?: string;
}

const UNKNOWN: Operand = { cls: false, key: "?" };

/**
 * The type an operand states: a parameter or local (`kit`), a field of the function's own class (`kit`, `this->kit`),
 * what a pointer, smart pointer or container iterator points at (`*p`, `*it`, `*this`), or a literal. Anything else is unknown.
 */
function operandOf(ctx: ParserRuleContext, scope: Scope, stream: readonly Token[]): Operand {
  const t = ctx.getText();
  let m = /^(this->)?([A-Za-z_]\w*)$/.exec(t);
  if (m) {
    const viaThis = m[1] !== undefined;
    const local = viaThis ? undefined : scope.locals.get(m[2]!);
    const d = local ?? (scope.owner ? scope.fields().get(scope.owner)?.get(m[2]!) : undefined);
    // An out-of-line `Club::play` whose class a header declares: the name is a member the linker types from the class's fields.
    if (!d) return scope.owner && !local ? { ...UNKNOWN, member: `${viaThis ? "this." : ""}${m[2]!}` } : UNKNOWN;
    return { cls: d.cls, key: d.key, ...(local && d.cls ? { receiver: m[2]! } : {}) };
  }
  m = /^\*([A-Za-z_]\w*)$/.exec(t);
  if (m) {
    const pointee = m[1] === "this" ? scope.owner : pointeeOf(lookupIn(scope, m[1]!), scope);
    return pointee ? { cls: pointee, key: pointee } : UNKNOWN;
  }
  if (!ctx.start || !ctx.stop) return UNKNOWN;
  const kind = tokenKind(stream.slice(ctx.start.tokenIndex, ctx.stop.tokenIndex + 1).filter((tk) => tk.channel === Token.DEFAULT_CHANNEL));
  return { cls: false, key: kind.startsWith("@") ? "?" : kind };
}

/**
 * `a + b` where `a` is a class-typed value: a parameter or local (`Club a`, `const Club& a`), a field of the function's
 * own class (`kit + other`, `this->kit + other`; an out-of-line `Club::f` reads `Club`'s members), or the pointee of a
 * smart pointer or iterator (`*it + other`) — never a pointer, an array, a primitive or `auto`: a call of its class's
 * `operator+`, which the linker types through the declaration like any receiver. Only the first operator of a flat
 * chain, whose left operand is the chain's first one whatever the precedence; `a << b` is two `<` tokens. The right
 * operand's type is read the same way, to choose among free overloads.
 *
 * A method defined in a `.cpp` whose class a header declares names `kit + other` / `this->kit + other` as
 * `kit.operator+` / `this.kit.operator+`, which the linker types from the class's fields (a primitive field links
 * nothing). A free `operator+(const Club&, …)` in the same file also gets a bare `operator+` call when its first
 * parameter's type is the operand's: the file's only free definition links on the left type alone; an overload set
 * only when the right operand's type (typed local, parameter, field, pointee or literal kind) equals the second
 * parameter of exactly one overload, the call then carrying both kinds as `argKinds`.
 */
function operatorCall(ctx: BinaryExpressionContext, calls: PatternCallName[], scope: Scope, stream: readonly Token[], sites?: OperatorSite[]): void {
  const operands = ctx.pointerMemberExpression();
  const ops = ctx.binaryOperator();
  const op = ops[0];
  if (!op || operands.length < 2 || !op.start) return;
  const left = operandOf(operands[0]!, scope, stream);
  if (!left.cls && !left.member) return;
  const first = op.start;
  let spelling = OPERATOR_SPELLING.get(first.type);
  // `a << b` is `Less Less`; `a < b` a single `Less` followed by something other than a second `<`.
  if (first.type === CPP14Lexer.Less && op.getChildCount() === 2) spelling = "<<";
  if (!spelling) return;
  const leaf = `operator${spelling}`;
  const at = { line: first.line, column: first.column };
  // A chain's second operand is the first's right side only when it is a single operator.
  const right = ops.length === 1 ? operandOf(operands[1]!, scope, stream) : UNKNOWN;
  // The member is called with the right operand alone; one defined as a friend takes the left one first (`ParamInfo.isOperand`).
  // A plain name is `@name`, as any argument is: the linker follows its type's alias (`using Day = Date<1>; day - other`).
  const written = ops.length === 1 ? argumentKind(operands[1]!, stream) : "?";
  const kind = written === "?" || written.startsWith("@*") ? right.key : written;
  const args = { argCount: 1, ...(kind !== "?" ? { argKinds: [kind] } : {}) };
  // A member a header's class declares: named as the member is (`kit.operator+`), so the linker takes the field's own class; no free overload is chosen for it.
  if (!left.cls) {
    calls.push({ name: `${left.member}.${leaf}`, leafName: leaf, ...at, args });
    return;
  }
  const object = left.receiver ? namedValueAt(scope, left.receiver, ctx)?.itself : null;
  const member: PatternCallName = left.receiver ? { name: `${left.receiver}.${leaf}`, leafName: leaf, ...at, args, ...(object ? { objectValue: object } : {}) } : { name: `${left.cls}.${leaf}`, leafName: leaf, receiverType: left.cls, ...at, args };
  calls.push(member);
  sites?.push({ calls, member, type: left.cls, name: leaf, ...at, rightKey: right.key });
}

// A `_t` name is a C typedef of a number (`uint16_t`, `size_t`, `int64_t`, `time_t`): `n * 10` on one is arithmetic.
const NOT_A_CLASS = /^(?:void|char|char8_t|char16_t|char32_t|wchar_t|bool|short|int|long|float|double|signed|unsigned|auto|decltype|iterator|const_iterator|reverse_iterator|vector|list|deque|array|map|set|multimap|multiset|unordered_map|unordered_set|string|wstring|string_view|pair|tuple|optional|variant|function|[A-Za-z_]\w*_t)$/;
/** The overload keys of the arithmetic types, as `cppOverloadTypeKey` spells them. */
const ARITHMETIC_KEY = String.raw`u?(?:int|long|short|char)|float|l?double|boolean`;
const IS_ARITHMETIC_KEY = new RegExp(`^(?:${ARITHMETIC_KEY})$`);
/** A pointer to an arithmetic type (`int*`), or a C string `string`. */
const BUILTIN_POINTER_KEY = new RegExp(String.raw`^(?:${ARITHMETIC_KEY})\*+$|^string$`);
/** An arithmetic key, a pointer to one up to `**`, or a C string `string`. */
const BUILTIN_KEY = new RegExp(String.raw`^(?:${ARITHMETIC_KEY})\*{0,2}$|^string$`);

/**
 * The names a parameter or local declaration declares, each as a `Declared`: whether it is a class-typed value (a type
 * spelled by a name — qualified, with template arguments, `const`, a reference — that is no primitive and no `auto`,
 * declared without `*` or `[]`) and the key the overload chooser compares it by. `Player a;` may read as two
 * specifiers and no declarator.
 */
function declaredValues(ctx: DeclaratorContext | ParameterDeclarationContext | SimpleDeclarationContext): Array<[string, Declared]> {
  const out: Array<[string, Declared]> = [];
  if (ctx instanceof ParameterDeclarationContext) {
    const decl = ctx.declarator();
    const id = decl && declaredIdentifier(decl);
    if (id) out.push([id.text ?? "", describe(ctx.declSpecifierSeq() ? specifierText(ctx.declSpecifierSeq()!) : "", decl)]);
    else {
      const name = specifierName(ctx.declSpecifierSeq());
      if (name && ctx.declSpecifierSeq()) out.push([name.text ?? "", describe(specifierText(ctx.declSpecifierSeq()!, 1), null)]);
    }
  } else if (ctx instanceof SimpleDeclarationContext) {
    const seq = ctx.declSpecifierSeq();
    const list = ctx.declarationTail().initDeclaratorList();
    if (list && seq && !typedefs(ctx)) {
      for (const init of list.initDeclarator()) {
        const decl = init.declarator();
        const id = decl && declaredIdentifier(decl);
        if (id) out.push([id.text ?? "", withInitializer(describe(specifierText(seq), decl, init.initializer()?.getText()), init.initializer())]);
      }
    } else if (!list && seq && !typedefs(ctx)) {
      const name = specifierName(seq);
      if (name) out.push([name.text ?? "", describe(specifierText(seq, 1), null)]);
    }
  }
  return out;
}

/** `declared`, with its initializer where an `auto` leaves the type to that. */
function withInitializer(declared: Declared, init: ParseTree | null): Declared {
  if (!init || !/\bauto\b/.test(declared.text)) return declared;
  let text: string | undefined;
  return { ...declared, init: () => (text ??= spacedText(init).replace(/^=\s*/, "").replaceAll("->", ".")) };
}

/** A declaration's type: `seq` its specifiers, `decl` the declarator (null when the name was read as a specifier), `init` its initializer's text. */
function describe(seq: string, decl: DeclaratorContext | null, init?: string): Declared {
  const raw = decl?.getText() ?? "";
  const array = raw.includes("[");
  const pointer = raw.includes("*") && !array;
  const fn = !!decl && declaresFunction(decl);
  const words = valueTypeName(seq);
  const cls = !pointer && !array && !fn && words && !NOT_A_CLASS.test(words) ? words : false;
  const base = /\b(?:auto|decltype)\b/.test(seq) || array || fn ? "?" : cppOverloadTypeKey(pointer ? `${seq} *` : seq);
  // A pointer to a built-in type states its key (`int*`, a C string `string`): it is never the value it points to. Any other pointer states nothing here.
  const key = pointer && !BUILTIN_POINTER_KEY.test(base) ? "?" : base;
  // `auto it = squad.begin();`: an iterator over what `squad` holds.
  const iterOf = /\bauto\b/.test(seq) && init?.startsWith("=") ? ITERATOR_INIT.exec(init.slice(1))?.[1] : undefined;
  return { cls, key, text: seq, pointer, ...(/^\**&/.test(raw) ? { ref: true as const } : {}), ...(iterOf ? { iterOf } : {}) };
}

/**
 * What a function takes as its object, by what follows its parameters: `const` and `const &` any object, only to read it, `&` a
 * named one, `&&` a temporary (`FunctionInfo.objectBinding`). A member with nothing there takes one it may change, or none
 * (`static`, `friend`), which a definition after its class does not repeat; undefined for a function of no class.
 */
function objectBindingOf(def: FunctionDefinitionContext, member: boolean): ValueBinding | undefined {
  const declarator = def.declarator();
  const top = declarator.pointerDeclarator()?.noPointerDeclarator() ?? declarator.noPointerDeclarator();
  const after = declarator.parametersAndQualifiers() ?? top?.parametersAndQualifiers();
  const readonly = /\bconst\b/.test(after?.cvQualifierSeq()?.cvQualifier().map((q) => q.getText()).join(" ") ?? "");
  const binding = referenceBinding(readonly, after?.refQualifier()?.getText());
  if (binding || !member) return binding;
  const around = def.parent;
  if (!(around instanceof MemberDeclarationContext || around instanceof DeclarationContext) || !insideClassBeforeBlock(def)) return "unqualified";
  return around.declSpecifierSeq()?.declSpecifier().some((s) => /^(?:static|friend)$/.test(s.getText())) ? "any" : "changeable";
}

/**
 * Whether the specifiers of a member's definition hold `explicit` (`FunctionInfo.noConversion`); the declaration around it
 * holds them. One a directive parts from the definition (`#if` … `explicit` … `#endif`) says nothing.
 */
function writesExplicit({ parent, start }: FunctionDefinitionContext, stream: readonly Token[]): boolean {
  if (!(parent instanceof MemberDeclarationContext || parent instanceof DeclarationContext)) return false;
  const at = parent.declSpecifierSeq()?.declSpecifier().find((s) => s.getText() === "explicit")?.start?.tokenIndex;
  return at !== undefined && !stream.slice(at, start?.tokenIndex).some((t) => t.type === CPP14Lexer.Directive || t.type === CPP14Lexer.MultiLineMacro);
}

/**
 * What a declared name is as a value: a `const` one is only read (`c`), any other type spelled out may be changed (`m`), a
 * type the declaration leaves open (`auto&`, a template parameter, a `const_reference`) is known to be named only (`l`).
 * Through `->` a raw pointer and an owning one say it by their pointee; an iterator, or a class's own `->`, is `l`.
 */
function valueOf(d: Declared): NamedValue {
  if (!d.text) return NAMED_ONLY;
  const open = /\b(?:auto|decltype)\b/.test(d.text);
  const outer = stripTypeArguments(d.text);
  const readonly = /\b(?:const|constexpr)\b/.test(outer);
  if (d.pointer) return { itself: null, reached: readonly ? "c" : open ? "l" : "m" };
  const held = owningPointerReadonly(d.text);
  return {
    itself: readonly ? "c" : (open && d.ref) || /\bdecltype\b|\bconst_/.test(outer) ? "l" : "m",
    reached: held === null ? "l" : held ? "c" : "m",
  };
}

/**
 * Records what a name the function declares at `ctx` is as a value, for the tokens that see it: to the end of its block, or of
 * the function or lambda it is a parameter of. A loop's element is seen in its body, an init capture after its initializer.
 * Counts one more declaration of the name in the function (`Scope.declared`), `as` what it states where it states a type.
 */
function bindValue(scope: Scope, name: string, value: NamedValue, as: Declared | null, ctx: ParserRuleContext, kept = false, over?: string | null): void {
  const param = ctx instanceof ParameterDeclarationContext;
  const seen = (scope.declared ??= new Map()).get(name);
  if (seen) seen.count++;
  else scope.declared.set(name, { count: 1, param, as });
  const last = param ? parameterScope(ctx) : blockScope(ctx);
  if (!last?.stop) return;
  const from = ctx instanceof ForRangeDeclarationContext && last instanceof IterationStatementContext ? last.statement().start!.tokenIndex
    : ctx instanceof InitCaptureContext ? ctx.stop!.tokenIndex + 1 : ctx.start!.tokenIndex;
  const values = (scope.values ??= new Map<string, BoundName[]>());
  (values.get(name) ?? values.set(name, []).get(name)!).push({ value, as, from, to: last.stop.tokenIndex, ...(kept ? { kept: true as const } : {}), ...(last instanceof LambdaExpressionContext ? { ofLambda: true as const } : {}), ...(ctx instanceof InitCaptureContext && ownValue(ctx, name) ? { same: true as const } : {}), ...(over ? { over } : {}), ...(ctx instanceof ForRangeDeclarationContext ? { walks: true as const } : {}) });
}

/** Whether an init capture hands on the value of its own name: `[club = club]`, `[club = std::move(club)]`, `[club = &club]`. */
const ownValue = (ctx: InitCaptureContext, name: string): boolean =>
  /^(?:=|\(|\{)?(?:std::(?:move|ref|cref|forward<[^()]*>)\()?[&*]?([A-Za-z_]\w*)(?:(?:\.get|->shared_from_this)\(\))?[)}]*$/.exec(ctx.initializer().getText())?.[1] === name;

/** Records a type name the function declares where it stands for a read-only value, a reference, a pointer or a type nobody states. */
function bindAlias(scope: Scope, name: string, type: string): void {
  (scope.aliasedTypes ??= new Map()).set(name, type);
  const held = cppAliasedValue(type.replace(/\btypedef\s+/, ""));
  if (held?.held !== "value" || held.readonly || namesAny(scope.aliases, type)) (scope.aliases ??= new Set()).add(name);
}

/** Whether one of `names` is the type itself or what an owning pointer of it reaches: a template argument (`Bench<Locked>`) says nothing of the value. */
const namesAny = (names: ReadonlySet<string> | undefined, type: string): boolean =>
  !!names && (owningPointerReadonly(type) === null ? stripTypeArguments(type) : type).split(/\W+/).some((w) => names.has(w));

/** The innermost declaration of `name` the token `at` sees; where a block declares it twice (an `#if` and its `#else`) and the two differ, it is only known to be named. */
function boundAt(scope: Scope, name: string, at: number): BoundName | null {
  const seen = (scope.values?.get(name) ?? []).filter((b) => b.from <= at && at <= b.to);
  if (seen.length === 0) return null;
  const to = Math.min(...seen.map((b) => b.to));
  const both = (a: string | null, b: string | null): string | null => (a === b ? a : a === null || b === null ? null : "l");
  return seen.filter((b) => b.to === to).reduce((a, b) => ({ ...a, value: { itself: both(a.value.itself, b.value.itself), reached: both(a.value.reached, b.value.reached) } }));
}

/** A member reached through plain names: `league.clubs`. */
const MEMBER_PATH = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/;

/**
 * What the declaration nearest to token `at` states of the receiver `name`, where the function declares the name more than once
 * or a lambda's own name hides a field of its class: the class it spells, the container it is an element of, `{}` for one nobody
 * states (`[](auto& club) { … }`). Null where no other declaration could be taken for it.
 */
function nearerReceiverAt(scope: Scope, name: string, at: number): NearerReceiver | null {
  const all = scope.values?.get(name) ?? [];
  // `[club = std::move(club)]` holds the outer value: the declaration around the lambda states it.
  const seen = all.filter((b) => b.from <= at && at <= b.to && !b.same);
  if (seen.length === 0) return null;
  const to = Math.min(...seen.map((b) => b.to));
  const [nearest, ...twins] = seen.filter((b) => b.to === to);
  const hidesField = nearest!.ofLambda && !!scope.owner && scope.fields().get(scope.owner)?.has(name);
  if (!hidesField && (nearest!.ofLambda ? all.length === 1 : seen.length === 1 + twins.length)) return null;
  // Two declarations of one block (an `#if` and its `#else`) state a type only where they agree.
  if (twins.some((b) => b.as?.text !== nearest!.as?.text || b.as?.init)) return {};
  if (nearest!.over) return nearerReceiverAt(scope, nearest!.over, at) ? {} : { from: nearest!.over, element: true };
  const text = nearest!.as?.text.trim() ?? "";
  const spelled = SMART_POINTER.exec(text)?.[1] ?? text;
  const type = classPath(scope.aliasedTypes?.get(typePath(spelled) ?? "") ?? spelled);
  if (type || !nearest!.as?.init) return type ? { type } : {};
  // `auto club = league.top();`, `auto* club = new Club();`: what the initializer states, unless a nearer binding holds its first name.
  const written = nearest!.as.init();
  const stated = nearest!.walks && MEMBER_PATH.test(written) ? { from: written } : initializerStated(written);
  if (!stated || "type" in stated) return stated && !nearest!.walks ? stated : {};
  const first = /^\w+/.exec(stated.from)?.[0];
  if (first && first !== "this" && nearerReceiverAt(scope, first, nearest!.from)) return {};
  return { from: stated.from, ...(nearest!.walks ? { element: true as const } : {}) };
}

/** Notes a call on a plain name (`club.sign(`), whose first token is `at`, for `nearerReceiverAt` once every declaration of the function is read. */
function noteReceiver(scope: Scope, call: PatternCallName, head: string, at: number): void {
  if (!call.receiverType && !call.receiverCut && call.name.startsWith(`${head}.`)) (scope.receivers ??= []).push({ call, head, at });
}

/**
 * What the name `name` is as a value where `at` uses it: a parameter or local of the function, else a field of its class,
 * which a `const` member only reads unless it is a reference, a pointer's target or `mutable`. A field the file does not
 * declare is `M` or `C` (the linker reads its declaration). A name a lambda around `at` holds a copy of is only known to be
 * named: the copy is read-only.
 */
function namedValueAt(scope: Scope, name: string, at: ParserRuleContext): NamedValue | null {
  const bound = boundAt(scope, name, at.start!.tokenIndex);
  if (bound) return bound.value.itself === "m" && copiedByLambda(at, name, bound.from) ? { ...bound.value, itself: "l" } : bound.value;
  return fieldValue(scope, name);
}

/** Whether `std::move(name)` at `at` gives nothing away, the name being only read: `const`, or the copy a lambda holds. */
function movesReadOnly(scope: Scope, name: string, at: ParserRuleContext): boolean {
  if (/^c$/i.test(namedValueAt(scope, name, at)?.itself ?? "")) return true;
  const bound = boundAt(scope, name, at.start!.tokenIndex);
  return !!bound && (!!bound.kept || copiedByLambda(at, name, bound.from));
}

/** `namedValueAt` for a field of the function's class (`kit`, `this->kit`). */
function fieldValue(scope: Scope, name: string): NamedValue | null {
  const owner = scope.owner ?? scope.fixture;
  if (!owner || !scope.object) return null;
  const field = scope.fields().get(owner)?.get(name);
  if (!field) return { itself: scope.object.toUpperCase(), reached: scope.object.toUpperCase() };
  const value = valueOf(field);
  return scope.object === "c" && value.itself === "m" && !field.ref && !/\b(?:mutable|static)\b/.test(field.text) ? { ...value, itself: "c" } : value;
}

/** Whether a lambda is `mutable`: it may change the copies it holds. */
const changesCopies = (lambda: LambdaExpressionContext): boolean =>
  (lambda.lambdaDeclarator()?.Mutable().length ?? 0) > 0 || (lambda.lambdaSpecifiers()?.Mutable().length ?? 0) > 0;

/** Whether the lambda around a capture only reads the copies it holds. */
function keepsCopies(capture: ParserRuleContext): boolean {
  let up = capture.parent;
  while (up && !(up instanceof LambdaExpressionContext)) up = up.parent;
  return !!up && !changesCopies(up);
}

/** Whether a lambda between `at` and the declaration of `name` at token `from` captures it by copy, which it then only reads (no `mutable`). */
function copiedByLambda(at: ParserRuleContext, name: string, from: number): boolean {
  for (let up: ParserRuleContext | null = at.parent; up && up.start!.tokenIndex > from; up = up.parent) {
    if (!(up instanceof LambdaExpressionContext)) continue;
    const capture = up.lambdaIntroducer().lambdaCapture();
    if (!capture || changesCopies(up)) continue;
    const own = capture.captureList()?.capture().map((c) => c.simpleCapture()).find((c) => c?.Identifier()?.getText() === name);
    if (own ? !own.And() : !!capture.captureDefault()?.Assign()) return true;
  }
  return false;
}

/** Whether `scope` declares a name, as `argumentsOf` asks (no scope, no answer). */
const declaredIn = (scope: Scope | undefined): ((name: string) => boolean) | undefined =>
  scope ? (name) => lookupIn(scope, name) !== undefined : undefined;
/**
 * Whether `qualifier::string_view(…)` builds something other than the standard view, as `argumentsOf` asks (no scope, no
 * answer): a member of a class the parse knows (`Codec::string_view(3)`, a static function of the name), or any view built
 * in a function declaring a `std::string_view` (`Scope.stdView`), which building `league::string_view(v.data(), v.size())`
 * converts between two view classes: the namespace's view is a class of its own there.
 */
const otherViewIn = (scope: Scope | undefined): ((qualifier: string) => boolean) | undefined =>
  scope ? (qualifier) => !!scope.stdView || !!scope.isType?.(qualifier) : undefined;
const STD_VIEW = /\bstd\s*::\s*string_view\b/;
const lookupIn = (scope: Scope, name: string): Declared | undefined =>
  scope.locals.get(name) ?? (scope.owner ? scope.fields().get(scope.owner)?.get(name) : undefined);

/** The project class a type names, never a primitive or a library type. */
function classNamed(raw: string): string | null {
  const name = valueTypeName(raw);
  return name && !NOT_A_CLASS.test(name) ? name : null;
}

/** The element class of a container type written whole (`std::vector<Club>`), never a pointer or smart-pointer element. */
function elementClass(container: string): string | null {
  if (/[*]|_ptr/.test(/<([\s\S]*)>/.exec(container)?.[1] ?? "")) return null;
  const element = cppCollectionElement(container);
  return element ? classNamed(element) : null;
}

/**
 * The class an iterator over a typed container reaches: `std::vector<Club>::iterator it`, `auto it = squad.begin()`.
 *
 * Also `*it` / `*owner` as an argument (`record(*it)`), `(*it).m()`, `std::next(it)->m()` and a chain from `it->`
 * (`Boot.club().sign`); never a container of pointers. An iterator over a field only the header declares (`auto it =
 * boots.begin()`, `cbegin`, `find`, `lower_bound`) is a `localTypes` entry `element: true` from the field name (never
 * when the body declares a local of that name), so `it->m()` is named `it.m` and the linker types the element;
 * `(*it)->m()` reads through a pointer or smart-pointer element (`vector<Boot*>`, `vector<unique_ptr<Boot>>`,
 * `cppCollectionElementOf`): a value element never takes `->`, a pointer element never `.`.
 */
function iteratorElement(d: Declared | undefined, scope: Scope): string | null {
  const kind = iteratorKind(d, scope);
  return kind?.text ? elementClass(kind.text) : null;
}

/**
 * The container an iterator local walks: its type as written (`std::map<int, Club>::iterator`, or the declared type of
 * the name `auto it = squad.begin()` was taken from), and whether that name is one this file does not declare — a
 * field of the class a header declares, which the linker types.
 */
function iteratorKind(d: Declared | undefined, scope: Scope): { text: string | null; unresolved: boolean } | null {
  if (!d || d.pointer) return null;
  if (d.iterOf) {
    const container = lookupIn(scope, d.iterOf);
    if (!container) return scope.owner ? { text: null, unresolved: true } : null;
    return { text: container.pointer ? null : container.text, unresolved: false };
  }
  const m = /^(?:(?:const|typename)\s+)*(?:std::)?([a-z_]+<[\s\S]*>)::(?:const_|reverse_|const_reverse_)?iterator$/.exec(d.text.trim());
  return m ? { text: m[1]!, unresolved: false } : null;
}

/** The name a range-for walks when it is a plain one (`clubs`, `this->clubs`). */
function rangeContainer(ctx: ForRangeDeclarationContext): string | null {
  const initializer = (ctx.parent as IterationStatementContext | null)?.forRangeInitializer?.()?.getText() ?? "";
  return /^(?:this->)?([A-Za-z_]\w*)$/.exec(initializer)?.[1] ?? null;
}

/** The container a range-for local is an element of, as `iteratorKind` reads an iterator's: its declared type, or a name no function of the file declares. */
function rangeKind(d: Declared, scope: Scope): { text: string | null; unresolved: boolean } | null {
  const container = lookupIn(scope, d.rangeOf!);
  // A name no function declares, in a free function, is a global the linker cannot type: the plain name stays.
  if (!container) return scope.owner ? { text: null, unresolved: true } : null;
  return { text: container.pointer ? null : container.text, unresolved: false };
}

/**
 * `it->second.sign()` over an iterator of a map: the call on the value (or key) class the map's type states; over a header's field, on a name the linker types.
 *
 * `it->first` / `it->second` are named `it$first.m` / `it$second.m` (key or value class of `cppMapTypes`) with
 * synthetic `localTypes` at `fromIndex` 0/1 read through `tupleElementsOf`, only when the body uses them. A range-for
 * over a map (`for (auto& p : clubs) p.second.m()`, `for (auto& [id, club] : clubs) club.m()`) reads the same way: a
 * local `p` over a name the function does not declare (a field a header declares) names `p.second.m` / `p$second.m`
 * with `localTypes` `p$second` at `fromIndex` 1; a structured binding is typed at its position from the field's (or a
 * local map's) key and value. A range over `pair`/`tuple` elements takes the pair's members (`cppRangeBindings`; the
 * `pairOf` hook of `extractCFamilyLocalTypes` returns one entry per position; a pointer or non-class member stays
 * null). `auto [a, b] = f()` (`auto [a, b] = pairOf()`) is `fromIndex` entries typed by the manifest's
 * `tupleElementsOf` (a struct return stays untyped); over a project struct (manifest `bindsStructFields`) each name
 * takes the struct's data member at its position, the linker reading `ClassInfo.properties` in declaration order
 * (nothing for a class with a base).
 */
function pairMemberCall(named: PatternCallName, scope: Scope): PatternCallName | null {
  const m = /^([A-Za-z_]\w*)\.(first|second)\.([A-Za-z_]\w*)$/.exec(named.name);
  if (!m) return null;
  const local = scope.locals.get(m[1]!);
  const kind = local?.rangeOf ? rangeKind(local, scope) : iteratorKind(local, scope);
  if (!kind) return null;
  if (kind.unresolved) return { ...named, name: `${m[1]}$${m[2]}.${m[3]}` };
  const pair = cppMapTypes(kind.text);
  const cls = pair && (m[2] === "first" ? pair.key : pair.value);
  const classed = cls ? classNamed(cls) : null;
  return classed ? { ...named, name: `${classed}.${m[3]}`, receiverType: classed } : null;
}

const SMART_POINTER = /^(?:const\s+)?(?:std::)?(?:unique_ptr|shared_ptr)\s*<\s*(?:const\s+)?([A-Za-z_][\w:]*)\s*>$/;

/** The class an iterator or a standard smart pointer reaches by `*` and `->`. */
function wrappedPointee(d: Declared | undefined, scope: Scope): string | null {
  if (!d || d.pointer) return null;
  const smart = SMART_POINTER.exec(d.text.trim())?.[1];
  return (smart ? classNamed(smart) : null) ?? iteratorElement(d, scope);
}

/** What `*name` is: a smart pointer's or iterator's pointee, or the class a raw pointer points at. */
function pointeeOf(d: Declared | undefined, scope: Scope): string | null {
  return wrappedPointee(d, scope) ?? (d?.pointer ? classNamed(d.text) : null);
}

/** The class a function belongs to: the one whose body defines it, else the one its qualified name spells (`Club::sign`). */
function enclosingClass(def: FunctionDefinitionContext): string | null {
  for (let up: ParserRuleContext | null = def.parent; up; up = up.parent) {
    if (up instanceof ClassSpecifierContext) return up.classHead().classHeadName()?.className().getText() ?? null;
  }
  let direct: NoPointerDeclaratorContext | null = def.declarator().pointerDeclarator()?.noPointerDeclarator() ?? def.declarator().noPointerDeclarator() ?? null;
  while (direct) {
    const id = direct.declaratorId()?.idExpression();
    if (id) {
      const scope = id.qualifiedId()?.nestedNameSpecifier();
      return scope ? previousName(scope)?.text ?? null : null;
    }
    direct = direct.noPointerDeclarator() ?? direct.pointerDeclarator()?.noPointerDeclarator() ?? null;
  }
  return null;
}

/** A class's head as the parse reads it (`ParsedClassHead`): its name without template arguments, its named bases by their last name. */
function classHeadOf(ctx: ClassSpecifierContext): ParsedClassHead {
  const head = ctx.classHead();
  const name = head.classHeadName()?.className().getText().split("<", 1)[0];
  const bases = (head.baseClause()?.baseSpecifierList().baseSpecifier() ?? []).flatMap((b) => {
    const base = b.baseTypeSpecifier()?.classOrDeclType().className()?.getText().split("<", 1)[0];
    return base ? [base] : [];
  });
  return { ...(name ? { name } : {}), line: ctx.start!.line, bodyLine: ctx.LeftBrace().symbol.line, bases, members: [] };
}

/** The head of the innermost class whose braces hold a definition, among those the walk has passed. */
function classHeadAround(def: ParserRuleContext, heads: ReadonlyMap<ClassSpecifierContext, ParsedClassHead>): ParsedClassHead | undefined {
  for (let up = def.parent; up; up = up.parent) if (up instanceof ClassSpecifierContext) return heads.get(up);
  return undefined;
}

/**
 * Every class's data members, by class name then field name: a member declaration with a declarator that is no function.
 *
 * Besides the fields, a struct holding a function pointer is a class whose properties are its fields in declaration
 * order (`ClassInfo.fieldOrder`; only for a struct with a field that is or reads as a function pointer and that the
 * plugin can count — nested braces, bit-fields, `a, b;` declarators, `#if`, methods and unions are refused). A
 * tagless `typedef struct { … } name_t` is the class of its typedef name, a tagless typedef with several names the
 * class of the first. A positional initializer (`static struct club_ops ops = { "club", 0, club_scout, club_release
 * };`) seeds the fields it fills (`ValueCell.positional`, see c-family-value-flow.ts). Function-typed fields
 * (`std::function<…> f;`, `R (*f)(…);`) are `PropertyInfo.callable`; a call through one is derived by core
 * (`fieldInvokes`).
 */
function collectFields(root: ParseTree): Map<string, Map<string, Declared>> {
  const out = new Map<string, Map<string, Declared>>();
  const stack: ParseTree[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node instanceof TerminalNode) continue;
    const ctx = node as ParserRuleContext;
    if (ctx instanceof MemberDeclarationContext) {
      const seq = ctx.declSpecifierSeq();
      let owner: string | null = null;
      for (let up: ParserRuleContext | null = ctx.parent; up && !owner; up = up.parent) {
        if (up instanceof ClassSpecifierContext) owner = up.classHead().classHeadName()?.className().getText() ?? "";
      }
      if (seq && owner && !ctx.functionDefinition() && !seq.declSpecifier().some((d) => d.Typedef() !== null)) {
        const map = out.get(owner) ?? out.set(owner, new Map()).get(owner)!;
        const list = ctx.memberDeclaratorList();
        if (list) {
          for (const md of list.memberDeclarator()) {
            const decl = md.declarator();
            const id = decl && declaredIdentifier(decl);
            if (decl && id && !declaresFunction(decl)) map.set(id.text ?? "", withoutTemplateTypes(describe(specifierText(seq), decl), templateTypes(ctx)));
          }
        } else {
          const name = specifierName(seq);
          if (name) map.set(name.text ?? "", withoutTemplateTypes(describe(specifierText(seq, 1), null), templateTypes(ctx)));
        }
      }
    }
    for (const child of ctx.children) stack.push(child);
  }
  return out;
}

/** The type parameters of the templates a declaration sits in: `template<class T> struct Box { T value; }`. */
function templateTypes(ctx: ParserRuleContext): string[] | undefined {
  const names: string[] = [];
  for (let up = ctx.parent; up; up = up.parent) {
    if (!(up instanceof TemplateDeclarationContext)) continue;
    for (const p of up.templateParameterList().templateParameter()) {
      const id = p.typeParameter()?.Identifier();
      if (id) names.push(id.getText());
    }
  }
  return names.length > 0 ? names : undefined;
}

/**
 * A template's type parameter is no class: a value whose type IS one (`T a`, `T&`, `unique_ptr<T>`, `vector<T>`) is of
 * no class the project declares, whatever the project's own `T` is. `Fixture<T>` is a `Fixture`.
 */
function withoutTemplateTypes(d: Declared, templates: string[] | undefined): Declared {
  return templates && namesTemplateParameter(d.text, templates) ? { cls: false, key: "?", text: "", pointer: false } : d;
}

/** The class a type spelled by a name stands for, its last name (`const league::Club&` → `Club`); null when it is no plain name. */
const valueTypeName = (seq: string): string | null => typePath(seq)?.split("::").at(-1)!.trim() ?? null;

/** The class a receiver's type names, with the namespaces it is written through (`league::Club`); null for a primitive or a type of the standard library. */
function classPath(type: string): string | null {
  const path = typePath(type, /^std\s*::/)?.replace(/\s+/g, "");
  return path && !NOT_A_CLASS.test(path.split("::").at(-1)!) ? path : null;
}

/** A type spelled by a name, without its qualifiers and template arguments; null when it is no plain name, or one of `library`. */
function typePath(seq: string, library = /^(?:std|boost|absl)\s*::/): string | null {
  const words = stripTypeArguments(seq.replace(/\b(?:const|volatile|static|register|mutable|constexpr)\b/g, " ").replace(/&/g, " ")).trim();
  // A library's container or string is no project class, whatever a project class of the same last name declares.
  if (!/^[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*$/.test(words) || library.test(words)) return null;
  return words;
}

/** The specifiers' text, the last `drop` of them left off, words kept apart (`unique_ptr<const Club>`). */
function specifierText(seq: DeclSpecifierSeqContext, drop = 0): string {
  const all = seq.declSpecifier();
  return all.slice(0, all.length - drop).map(spacedText).join(" ");
}

/** The text of `node` with a blank between two words, which `getText` runs together. */
function spacedText(node: ParseTree): string {
  if (node.getChildCount() === 0) return node.getText();
  let out = "";
  for (let i = 0; i < node.getChildCount(); i++) {
    const next = spacedText(node.getChild(i)!);
    out += /\w$/.test(out) && /^\w/.test(next) ? ` ${next}` : next;
  }
  return out;
}

/** A parameter's type words: the grammar reads the name of one passed by value (`Club a`) as the last of them. */
function parameterSpecifiers(param: ParameterDeclarationContext): string {
  const seq = param.declSpecifierSeq()!;
  return specifierText(seq, !param.declarator() && specifierName(seq) ? 1 : 0);
}

/**
 * `Club operator+(const Club& a, const Club& b) {…}` outside any class and with no `Class::` in front: the key
 * `Club|operator+` of its first parameter's type, the left operand it is called on. Null for a member, a friend defined in
 * its class, or a first parameter no plain name types.
 */
/** A definition outside any class with no `Class::` in front of its name. */
function isFreeDefinition(def: FunctionDefinitionContext): boolean {
  for (let up: ParserRuleContext | null = def.parent; up; up = up.parent) if (up instanceof ClassSpecifierContext) return false;
  return !/::/.test(def.declarator().getText());
}

function freeOperatorOf(def: FunctionDefinitionContext): FreeOperator | null {
  for (let up: ParserRuleContext | null = def.parent; up; up = up.parent) if (up instanceof ClassSpecifierContext) return null;
  const top = def.declarator().pointerDeclarator()?.noPointerDeclarator() ?? def.declarator().noPointerDeclarator();
  const id = top?.noPointerDeclarator()?.declaratorId()?.idExpression();
  if (!top || !id || id.qualifiedId()) return null;
  const params = top.parametersAndQualifiers()?.parameterDeclarationClause()?.parameterDeclarationList()?.parameterDeclaration() ?? [];
  const first = params[0];
  // A unary one is no overload of an expression of two operands.
  if (!first || params.length !== 2 || !first.declSpecifierSeq()) return null;
  const decl = first.declarator();
  if (decl && /[*\[]/.test(decl.getText())) return null;
  const type = valueTypeName(parameterSpecifiers(first));
  if (!type || NOT_A_CLASS.test(type) || templateTypes(def)?.includes(type)) return null;
  const second = params[1]!.declSpecifierSeq() ? describe(parameterSpecifiers(params[1]!), params[1]!.declarator()) : null;
  return { left: type, right: second ? second.key : null };
}

/** The macro standing for `try` or `catch (…)` that opens a try block or a handler: a first token the keyword's own text is not. */
function macroHead(ctx: TryBlockContext | HandlerContext): Token | null {
  const first = ctx.children[0];
  return first instanceof TerminalNode && (first.symbol.type === CPP14Lexer.CatchMacro || (first.symbol.type === CPP14Lexer.Try && first.symbol.text !== "try")) ? first.symbol : null;
}

/** The slot a `SLOT(name(Type, …))` signature names: its first token when that is a plain identifier followed by `(`. */
function slotNamed(args: MacroArgumentsContext, stream: readonly Token[]): Token | null {
  if (!args.start || !args.stop) return null;
  const tokens = stream.slice(args.start.tokenIndex, args.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL);
  const at = tokens.findIndex((t) => t.type === CPP14Lexer.Identifier);
  return at >= 0 && tokens[at + 1]?.type === CPP14Lexer.LeftParen && tokens.slice(0, at).every((t) => t.type === CPP14Lexer.LeftParen) ? tokens[at]! : null;
}

const MEMBER_ACCESS: ReadonlySet<number> = new Set([CPP14Lexer.Dot, CPP14Lexer.Arrow, CPP14Lexer.Doublecolon]);
/** The calls in a macro's arguments, read off their tokens. */
function macroArgumentCalls(args: MacroArgumentsContext, stream: readonly Token[], calls: PatternCallName[], scope: Scope): void {
  if (!args.start || !args.stop) return;
  const tokens = stream.slice(args.start.tokenIndex, args.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL);
  const before = calls.length;
  tokenCalls(tokens, CPP_TOKENS, calls);
  for (const call of calls.slice(before)) {
    const at = tokens.findIndex((t) => t.line === call.line && t.column === call.column);
    // `kit.club.sign(` is named `club.sign`, a member's own call.
    if (at > 0 && !MEMBER_ACCESS.has(tokens[at - 1]!.type)) noteReceiver(scope, call, tokens[at]!.text ?? "", tokens[at]!.tokenIndex);
  }
}

/**
 * What a declaration in a body binds, and where: a local (a block's, a `for`'s, a condition's, a `catch`'s) to the end
 * of the scope declaring it, a parameter of the function or lambda being defined to the end of its body. Null for a
 * function it declares (`int kick(int);` is the file's `kick`), a typedef, a parameter of a declared function type,
 * and a qualified name. Without the headers `Engine kick` may read as two specifiers and no declarator: the name is
 * then the last specifier, after a type.
 */
function localBinding(ctx: DeclaratorContext | ParameterDeclarationContext | SimpleDeclarationContext | AliasDeclarationContext): LocalBinding | null {
  let name: Token | null = null;
  let scope: ParserRuleContext | null = null;
  if (ctx instanceof AliasDeclarationContext) {
    name = ctx.Identifier().symbol;
    // A member alias of a class a function declares (`struct L { using play = int; };`) binds nothing in the function.
    scope = insideClassBeforeBlock(ctx) ? null : blockScope(ctx);
  } else if (ctx instanceof ParameterDeclarationContext) {
    if (ctx.declarator() || ctx.abstractDeclarator()) return null;
    name = specifierName(ctx.declSpecifierSeq());
    scope = name && parameterScope(ctx);
  } else if (ctx instanceof SimpleDeclarationContext) {
    const tail = ctx.declarationTail();
    if (tail.initDeclaratorList() || tail.structuredBinding() || typedefs(ctx)) return null;
    name = specifierName(ctx.declSpecifierSeq());
    scope = name && blockScope(ctx);
  } else {
    const parent = ctx.parent;
    if (parent instanceof InitDeclaratorContext || parent instanceof ConditionContext || parent instanceof ForRangeDeclarationContext || parent instanceof ExceptionDeclarationContext) {
      if (declaresFunction(ctx)) return null;
      scope = blockScope(parent);
    } else if (parent instanceof ParameterDeclarationContext) {
      scope = parameterScope(parent);
    }
    name = scope && declaredIdentifier(ctx);
  }
  if (!name || !scope?.stop) return null;
  return { name: name.text ?? "", line: name.line, column: name.column, endLine: scope.stop.line, endColumn: scope.stop.column };
}

/** The function or lambda being defined a parameter is seen in; null for one of a declared function type. */
function parameterScope(decl: ParameterDeclarationContext): ParserRuleContext | null {
  for (let up = decl.parent; up; up = up.parent) {
    if (up instanceof FunctionDefinitionContext || up instanceof LambdaExpressionContext) return up;
    if (up instanceof ParameterDeclarationContext || up instanceof SimpleDeclarationContext) return null;
  }
  return null;
}

/** Whether a class body comes between a declaration and the first block holding it. */
function insideClassBeforeBlock(from: ParserRuleContext): boolean {
  for (let up = from.parent; up; up = up.parent) {
    if (up instanceof ClassSpecifierContext) return true;
    if (up instanceof CompoundStatementContext) return false;
  }
  return false;
}

/** The block, statement, lambda or function a local declaration's name lasts to the end of. */
function blockScope(from: ParserRuleContext): ParserRuleContext | null {
  for (let up = from.parent; up; up = up.parent) {
    if (up instanceof CompoundStatementContext || up instanceof IterationStatementContext || up instanceof SelectionStatementContext
      || up instanceof HandlerContext || up instanceof LambdaExpressionContext || up instanceof FunctionDefinitionContext) return up;
  }
  return null;
}

/** Whether a declaration is a `typedef`: it names a type, never a value to call. */
function typedefs(decl: SimpleDeclarationContext): boolean {
  return decl.declSpecifierSeq()?.declSpecifier().some((d) => d.Typedef() !== null) === true;
}

/** `Engine kick` read as specifiers only: the last one when it is a plain name after a type, else null. */
function specifierName(seq: DeclSpecifierSeqContext | null): Token | null {
  const specifiers = seq?.declSpecifier() ?? [];
  if (specifiers.length < 2) return null;
  const typeOf = (d: DeclSpecifierContext) => d.typeSpecifier()?.trailingTypeSpecifier()?.simpleTypeSpecifier() ?? null;
  const last = typeOf(specifiers.at(-1)!);
  if (!last?.theTypeName() || last.nestedNameSpecifier() || !/^[A-Za-z_]\w*$/.test(last.getText())) return null;
  if (!specifiers.slice(0, -1).some((d) => typeOf(d) !== null)) return null;
  return last.start;
}

/** Whether a declarator declares a function (`kick(int)`, `auto kick() -> int`), not a value — a function pointer is a value. */
function declaresFunction(declarator: DeclaratorContext): boolean {
  if (declarator.trailingReturnType()) return true;
  const top = declarator.pointerDeclarator()?.noPointerDeclarator();
  return !!top?.parametersAndQualifiers() && !!top.noPointerDeclarator()?.declaratorId();
}

/** The unqualified name a declarator declares, through parentheses (`(*kick)(int)`); null for a qualified one. */
function declaredIdentifier(declarator: DeclaratorContext): Token | null {
  let direct: NoPointerDeclaratorContext | null = declarator.pointerDeclarator()?.noPointerDeclarator() ?? declarator.noPointerDeclarator() ?? null;
  while (direct) {
    const id = direct.declaratorId()?.idExpression();
    if (id) return id.qualifiedId() ? null : id.unqualifiedId()?.Identifier()?.symbol ?? null;
    direct = direct.noPointerDeclarator() ?? direct.pointerDeclarator()?.noPointerDeclarator() ?? null;
  }
  return null;
}

/**
 * Whether a definition leaves open what it is a member of (`FunctionInfo.openOwner`): its name is written through a path
 * (`void Garage::park() {`, which the class pass gives its class), or no type stands before a name that is no
 * constructor's, destructor's or operator's, so a macro call heads it (`KICKOFF(first) { … }`).
 */
function opensOwner(ctx: FunctionDefinitionContext, name: string, owner: string | null | undefined): boolean {
  if (/::[~\w]+(?:<[^()]*>)?$|::operator\b/.test(ctx.declarator().getText().split("(", 1)[0]!)) return true;
  return ctx.parent?.start?.tokenIndex === ctx.start?.tokenIndex && !/^(?:~|operator\b)/.test(name) && owner?.split(/::|\./).pop() !== name;
}

/** What a declarator declares: its name and, for an explicit specialization, its template arguments and the path its name is written through. */
interface DeclaredName {
  text: string;
  line: number;
  specializedOn?: string[];
  specializedIn?: string;
}

/** The name a declarator declares, as the patterns name a definition: its last name, `~Club`, `operator==`. */
function declaredName(declarator: DeclaratorContext | null, text: string): DeclaredName | null {
  // `auto kick() -> bool` declares through the trailing-return form, with no pointer declarator.
  let direct: NoPointerDeclaratorContext | null = declarator?.pointerDeclarator()?.noPointerDeclarator() ?? declarator?.noPointerDeclarator() ?? null;
  while (direct) {
    const id = direct.declaratorId()?.idExpression();
    if (id) {
      const unqualified = id.unqualifiedId() ?? id.qualifiedId()?.unqualifiedId();
      const specializedOn = unqualified ? templateArgsOf(unqualified, text) : undefined;
      const scope = specializedOn ? id.qualifiedId()?.nestedNameSpecifier() : undefined;
      const specializedIn = scope ? scopeNames(scope).map((t) => t.text).join("::") : "";
      return unqualified ? { text: unqualifiedName(unqualified, text), line: unqualified.start!.line, ...(specializedOn ? { specializedOn } : {}), ...(specializedIn ? { specializedIn } : {}) } : null;
    }
    direct = direct.noPointerDeclarator() ?? direct.pointerDeclarator()?.noPointerDeclarator() ?? null;
  }
  return null;
}

/** The template arguments written on a name (`convert<std::string>` → `["std::string"]`), as the source spells them. */
function templateArgsOf(id: UnqualifiedIdContext, text: string): string[] | undefined {
  const template = id.templateId();
  const list = template?.simpleTemplateId()?.templateArgumentList() ?? template?.templateArgumentList();
  const args = list?.templateArgument().filter((a) => a.start && a.stop).map((a) => text.slice(a.start!.start, a.stop!.stop + 1).trim());
  return args && args.length > 0 ? args : undefined;
}

/** An unqualified name as written, template arguments left off: `size`, `~Club`, `operator==`, `operator Score`, `get` of `get<T>`. */
function unqualifiedName(id: UnqualifiedIdContext, text: string): string {
  // `operator std::string`: a conversion operator is named by its form, the target type after a space as written.
  const conversion = id.conversionFunctionId()?.conversionTypeId();
  if (conversion?.start && conversion.stop) return `operator ${text.slice(conversion.start.start, conversion.stop.stop + 1).replace(/\s+/g, " ").trim()}`;
  const template = id.templateId();
  if (template) return template.simpleTemplateId()?.templateName().getText() ?? template.getText();
  // `operator new`, `operator delete[]`, `operator co_await`: a word after `operator` is spelled apart from it.
  return id.getText().replace(/^operator(?=[A-Za-z_])/, "operator ");
}

const idStep = (token: Token): CalleeStep => ({ kind: "id", name: token.text ?? "", line: token.line, column: token.column });

/** The steps an id-expression names: `kick`, `get` of `get<T>`, `Club::create` keeping its class, `ns::f` as `f`. */
function idSteps(id: IdExpressionContext): CalleeStep[] {
  const qualified = id.qualifiedId();
  const unqualified = id.unqualifiedId() ?? qualified?.unqualifiedId();
  const name = unqualified?.Identifier()?.symbol ?? unqualified?.templateId()?.simpleTemplateId()?.templateName().Identifier().symbol;
  if (!name) return [{ kind: "other", bare: false }];
  const scope = qualified?.nestedNameSpecifier();
  const owner = scope?.stop && scope.stop.type === CPP14Lexer.Doublecolon ? previousName(scope) : null;
  if (owner && /^[A-Z]/.test(owner.text ?? "")) return [idStep(owner), idStep(name)];
  // `ns::f`, `Box<T>::f`: the qualifier is dropped from the name; the step says it was written.
  const step = idStep(name);
  return [qualified && step.kind === "id" ? { ...step, scoped: true } : step];
}

/** The names of a nested-name-specifier, in order: `league` and `Club` of `league::Club<int>::`. */
function scopeNames(scope: ParserRuleContext): Token[] {
  const names: Token[] = [];
  const visit = (node: ParseTree): void => {
    if (node instanceof TerminalNode) {
      if (node.symbol.type === CPP14Lexer.Identifier) names.push(node.symbol);
      return;
    }
    // A template's arguments are not its name: `Box<Club>::` is `Box`.
    if ((node as ParserRuleContext).ruleIndex === CPP14Parser.RULE_templateArgumentList) return;
    for (const child of (node as ParserRuleContext).children) visit(child);
  };
  visit(scope);
  return names;
}

/** The last name before a nested-name-specifier's closing `::`: `Club` of `league::Club::`. */
const previousName = (scope: ParserRuleContext): Token | null => scopeNames(scope).at(-1) ?? null;

/** The calls a postfix chain makes: each `(…)` calls what comes before it, named by the patterns first. */
function postfixCalls(outer: PostfixExpressionContext, calls: PatternCallName[], text: string, stream: readonly Token[], objects?: ReadonlyMap<string, string>, scope?: Scope): void {
  const chain: PostfixExpressionContext[] = [];
  for (let link: PostfixExpressionContext | null = outer; link; ) {
    chain.push(link);
    const first: ParseTree | undefined = link.children[0];
    link = first instanceof PostfixExpressionContext ? first : null;
  }
  chain.reverse();
  const steps: CalleeStep[] = [];
  const start = chain[0]!.start!;
  // `*u` over a smart pointer or an iterator is what it points at, which the overloads compare.
  const deref = scope ? (name: string): string | null => wrappedPointee(lookupIn(scope, name), scope) : undefined;
  const builtin = scope ? (name: string): string | null => builtinKind(scope, name) : undefined;
  const pointee = scope ? (name: string): string | null => pointeeKind(scope, name) : undefined;
  // The class the head of the chain is known to be (`it->`, `(*it).`, `std::next(it)->`): the head step then reads as that class.
  let typed: { cls: string; deref: boolean; pointer?: boolean; orig?: CalleeStep } | null = null;
  // The element class of `std::next(it)`'s iterator, until the arrow that takes it.
  let advanced: string | null = null;
  // `(*it)` over an iterator of a field a header declares: `(*it).m()` is `it.m`, `(*it)->m()` is the pointee's, named `it$deref`.
  let aliased = false;
  // How many members the chain has gone through (`a.b->c` two), and whether the last was written after `->`.
  let accesses = 0;
  let arrow = false;
  // The variable `std::move(club)` gives away, as the chain's head.
  let moved: string | null = null;
  /** What the object of the call `steps` names is as a value (`CallInfo.objectValue`). */
  const objectValue = (): string | null => {
    if (!scope) return null;
    // `wash(…)`, `Base::wash(…)`: a member called on the function's own object, or no member.
    if (accesses === 0) return scope.object ?? null;
    if (typed) return "l";
    const head = steps[0]!;
    if (accesses === 1 && moved !== null) return movesReadOnly(scope, moved, outer) ? null : "r";
    if (steps.some((s) => s.kind !== "id") || head.kind !== "id" || steps.length !== accesses + 1) return null;
    const own = head.name === "this";
    if (own && accesses === 1) return scope.object ?? null;
    const at = accesses === (own ? 2 : 1) ? steps[own ? 1 : 0] as typeof head : null;
    // A longer path (`club.kit.wash(`) ends on a member of a named value.
    if (!at) return "l";
    const value = own ? fieldValue(scope, at.name) : namedValueAt(scope, at.name, outer);
    return value && (arrow ? value.reached : value.itself);
  };
  for (const link of chain) {
    const kids = link.children;
    const first = kids[0];
    if (!(first instanceof PostfixExpressionContext)) {
      // `(*it).kick(`: the element an iterator or smart pointer reaches is the receiver's type, as `it->kick(` states it.
      const pointee = scope && derefHead(link, scope);
      if (pointee && "alias" in pointee) {
        steps.push({ kind: "id", name: pointee.alias, line: start.line, column: start.column });
        aliased = true;
        continue;
      }
      if (pointee) {
        typed = { cls: pointee.cls, deref: true, pointer: pointee.pointer };
        steps.push({ kind: "id", name: pointee.cls, line: start.line, column: start.column });
        continue;
      }
      steps.push(...headSteps(link));
      continue;
    }
    const op = kids[1];
    if (!(op instanceof TerminalNode)) continue;
    const type = op.symbol.type;
    if (type === CPP14Lexer.LeftParen) {
      const source = `${text.slice(start.start, op.symbol.start)}(`;
      const byPattern = patternNamedCall(source, PARSED_CALL_PATTERNS, start.line, start.column);
      let named = byPattern === undefined ? memberPathCall(steps) ?? nameCall(steps, CHAIN_DEPTH) : byPattern;
      // `it->sign(` over a container's iterator: the member of the element the container holds (a smart pointer, a pointer is typed by the linker).
      // A chain (`it->club().sign()`) goes on from the typed head, named as the class's own.
      if (named && typed && steps.length === 2 && steps[0]!.kind === "id" && steps[1]!.kind === "id") {
        named = { ...named, name: `${typed.cls}.${steps[1]!.name}`, receiverType: typed.cls };
      } else if (typed && byPattern === undefined && steps.length > 2 && steps.every((s) => s.kind === "id")) {
        // A path through the element's fields (`it->first.lace(`) is not the class's own: named as before, from the head as written.
        const path = typed.orig ? [typed.orig, ...steps.slice(1)] : null;
        named = path ? memberPathCall(path) ?? nameCall(path, CHAIN_DEPTH) : null;
      }
      // `cast<Pick>(&e)->type.opt_kind(`, `rows[0].league.relegate(`: named by its last two names, whose first is a member of
      // what no name spells, never the caller's local or parameter of that name (`CallInfo.receiverCut`).
      // `rows[0]->relegate(`, `(*it)->relegate(`, `pick(row)->relegate(`: the member's name alone, its object unnamed.
      if (named && byPattern === undefined && !typed && (cutPathName(named.name, steps) || (accesses > 0 && !named.receiverType && !named.name.includes(".")))) named = { ...named, receiverCut: true };
      // `std::next(it)` / `std::prev(it)`: the iterator the standard function steps (a project function of that name is not it).
      const advance = scope && /^(?:::)?std::(?:next|prev)$/.test(first.getText())
        ? /^[A-Za-z_]\w*$/.exec(link.expressionList()?.initializerList().initializerClause()[0]?.getText() ?? "")?.[0] : undefined;
      if (advance) advanced = iteratorElement(lookupIn(scope!, advance), scope!);
      // `it->second.sign(` over a map's iterator: the value class's own call.
      if (named && scope && !typed) named = pairMemberCall(named, scope) ?? named;
      // `::bind(…)`, `::bind<Club>(…)`: the global namespace's function.
      if (named && /^::\s*([A-Za-z_]\w*)\s*(?:<[^]*>\s*)?\($/.exec(source)?.[1] === named.name) named = { ...named, globalScope: true };
      // `Row<T>::rank(x)`, `decltype(row)::rank(x)`: named without the scope it is written through, which no name spells.
      else if (named?.qualified && !named.receiverType && !named.name.includes(".")) named = { ...named, receiverCut: true };
      const object = named && objectValue();
      if (named) calls.push(withArguments(object ? { ...named, objectValue: object } : named, argumentsOf(link.expressionList(), stream, scope, calleeTemplateArgs(first, text), deref, builtin, pointee)));
      if (named && scope && steps.length === 2 && steps[0]!.kind === "id" && !typed) noteReceiver(scope, calls.at(-1)!, steps[0]!.name, start.tokenIndex);
      if (accesses === 0) moved = first.getText() === "std::move" ? /^std::move\(([A-Za-z_]\w*)\)$/.exec(link.getText())?.[1] ?? null : null;
      steps.push(callStep(steps));
    } else if (type === CPP14Lexer.Dot || type === CPP14Lexer.Arrow) {
      accesses++;
      arrow = type === CPP14Lexer.Arrow;
      if (type === CPP14Lexer.Arrow && scope && !typed) {
        // `it->` over an iterator, `std::next(it)->`: the head reads as the element class.
        const head = steps.length === 1 && steps[0]!.kind === "id" ? iteratorElement(lookupIn(scope, steps[0]!.name), scope) : advanced;
        if (head) {
          typed = { cls: head, deref: false, ...(steps[0]!.kind === "id" && steps.length === 1 ? { orig: steps[0] } : {}) };
          steps.length = 0;
          steps.push({ kind: "id", name: head, line: start.line, column: start.column });
        }
      } else if (typed?.deref && steps.length === 1 && (type === CPP14Lexer.Arrow) !== !!typed.pointer) {
        // `(*it)->kick(` over values, `(*it).kick(` over pointers: the element is itself a pointer, which no name spells.
        // (A pointer element reached by `(*it)->` is the class it points at: the head stays typed.)
        typed = null;
        steps[0] = { kind: "other", bare: false };
      }
      advanced = null;
      if (aliased && type === CPP14Lexer.Arrow && steps.length === 1 && steps[0]!.kind === "id") steps[0] = { ...steps[0]!, name: `${steps[0]!.name}$deref` };
      aliased = false;
      // `p->kick(` is `p.kick`, as `p.kick(` is: the linker types `p` through its declaration, a field's or a local's.
      // A member after `->` on what no name spells (`(*it)->kick(`, `this->kick(`) is named alone, as the patterns read it.
      if (type === CPP14Lexer.Arrow && steps.at(-1)?.kind === "other") steps.push({ kind: "other", bare: true });
      const member = kids.find((k) => k instanceof IdExpressionContext);
      // `p->final()`: a contextual keyword names a member too.
      const keyword = kids.find((k) => k instanceof TerminalNode && (k.symbol.type === CPP14Lexer.Final || k.symbol.type === CPP14Lexer.Override));
      if (member) steps.push(...idSteps(member as IdExpressionContext).slice(-1));
      else if (keyword) steps.push(idStep((keyword as TerminalNode).symbol));
      else steps.push({ kind: "other", bare: false });
    } else if (type === CPP14Lexer.LeftBracket && steps.length === 1 && steps[0]!.kind === "id" && objects?.has(steps[0]!.name)) {
      // `squad[i]` on a typed receiver calls its `operator[]`; the chain goes on as an unnamed step, so `squad[i].sign()` reads on.
      const object = scope && namedValueAt(scope, steps[0]!.name, outer)?.itself;
      calls.push({ name: `${steps[0]!.name}.operator[]`, leafName: "operator[]", line: op.symbol.line, column: op.symbol.column, ...(object ? { objectValue: object } : {}) });
      steps.push({ kind: "other", bare: false });
    } else {
      steps.push({ kind: "other", bare: false });
    }
  }
}

/** The class `(*it)` is over an iterator, a smart pointer or a pointer, when the link is exactly that parenthesized dereference. */
function derefHead(link: PostfixExpressionContext, scope: Scope): { cls: string; pointer: boolean } | { alias: string } | null {
  const primary = link.children[0];
  if (!(primary instanceof PrimaryExpressionContext) || primary.idExpression()) return null;
  const m = /^\(\*([A-Za-z_]\w*)\)$/.exec(primary.getText());
  if (!m) return null;
  if (m[1] === "this") return scope.owner ? { cls: scope.owner, pointer: false } : null;
  const d = lookupIn(scope, m[1]!);
  const pointee = pointeeOf(d, scope);
  if (pointee) return { cls: pointee, pointer: false };
  const kind = iteratorKind(d, scope);
  // `auto it = boots.begin()` over a field a header declares: `(*it)` is read as `it`, whose element the linker types.
  if (kind?.unresolved) return { alias: m[1]! };
  // An iterator over pointers (`vector<Boot*>`, `vector<unique_ptr<Boot>>`): only `(*it)->` reaches the pointee.
  const element = kind?.text ? cppCollectionElementOf(kind.text) : null;
  const cls = element?.pointer ? classNamed(element.name) : null;
  return cls ? { cls, pointer: true } : null;
}

/**
 * Whether a postfix chain is the argument of Qt's `SLOT(…)` macro: a signature, not a call.
 *
 * `connect(a, SIGNAL(x()), this, SLOT(saveClub(int)))` hands the slot on as `passed: "argument"`, never a call: the
 * macro-call form comes from the `MacroName` branch and the `SLOT(saveClub())` postfix form is kept out of the call
 * list here.
 */
function inSlotMacro(ctx: PostfixExpressionContext): boolean {
  for (let up: ParserRuleContext | null = ctx.parent, depth = 0; up && depth < 40; up = up.parent, depth++) {
    if (up instanceof PostfixExpressionContext && up.LeftParen()) return up.children[0]?.getText() === "SLOT";
    if (up instanceof CompoundStatementContext) return false;
  }
  return false;
}

/**
 * Qt's pointer-to-member `connect(button, &QPushButton::clicked, this, &ClubWindow::saveClub)`: the slot (any argument
 * after the signal) is handed on, so the connecting function references it — named as a static call of it would be
 * (`ClubWindow.saveClub`, on the class `ClubWindow`). A bare `&saveClub` names a function; whether it is one is the
 * linker's to say.
 */
function connectReferences(ctx: PostfixExpressionContext, calls: PatternCallName[]): void {
  if (!ctx.LeftParen()) return;
  const callee = ctx.children[0]?.getText() ?? "";
  // Qt's string form `connect(a, SIGNAL(x()), this, SLOT(saveClub(int)))`: the slot's name, handed on like `&Window::saveClub`.
  if (callee === "SLOT") {
    const slot = /^([A-Za-z_]\w*)\s*\(/.exec(ctx.expressionList()?.getText() ?? "")?.[1];
    const at = ctx.expressionList()?.start ?? ctx.start;
    if (slot && at) calls.push({ name: slot, leafName: slot, line: at.line, column: at.column, passed: "argument" });
    return;
  }
  if (callee !== "connect" && !callee.endsWith("::connect")) return;
  const args = ctx.expressionList()?.initializerList().initializerClause() ?? [];
  for (const arg of args.slice(2)) {
    const m = /^&((?:[A-Za-z_]\w*::)*)([A-Za-z_]\w*)$/.exec(arg.getText());
    if (!m || !arg.start) continue;
    const owner = m[1] ? m[1].split("::").filter(Boolean).at(-1)! : undefined;
    const named = owner && /^[A-Z]/.test(owner)
      ? { name: `${owner}.${m[2]}`, leafName: m[2]!, receiverType: owner }
      : owner ? null : { name: m[2]!, leafName: m[2]! };
    if (named) calls.push({ ...named, line: arg.start.line, column: arg.start.column, passed: "argument" });
  }
}

/** Longest member path named whole (`c->home_season_->Ref(` is `c.home_season_.Ref`): what the linker follows. */
const MEMBER_PATH_DEPTH = 5;

/**
 * A call through a path of members — `c->home_season_->Ref(`, `this->crew_->pit_lane.OpenGate(` — named by the
 * whole path, so the linker types each member through the declaring class's fields, as it does `this.a.b.m()`
 * elsewhere; the shared naming keeps only the last two names, which no declaration types. Null when a step is not a
 * name or the path is two names or fewer.
 */
function memberPathCall(steps: readonly CalleeStep[]): PatternCallName | null {
  if (steps.length < 3 || steps.length > MEMBER_PATH_DEPTH || steps.some((s) => s.kind !== "id")) return null;
  const ids = steps as ReadonlyArray<Extract<CalleeStep, { kind: "id" }>>;
  const head = ids[0]!;
  const leaf = ids.at(-1)!.name;
  return { name: ids.map((s) => s.name).join("."), leafName: leaf, line: head.line, column: head.column };
}

/**
 * Whether a call's name keeps only the last two names of a longer path (`type.opt_kind` for `cast<Pick>(&e)->type.opt_kind(`):
 * a step before them that no name spells (a call's result, an element, a parenthesized value), or a path past the depth
 * `memberPathCall` names whole.
 */
function cutPathName(name: string, steps: readonly CalleeStep[]): boolean {
  const owner = steps.at(-2);
  const leaf = steps.at(-1);
  return steps.length > 2 && owner?.kind === "id" && leaf?.kind === "id" && name === `${owner.name}.${leaf.name}`;
}

/**
 * The first step of a chain: a name, `this` (`this->train(` is `this.train`, the enclosing class's own member, as the
 * call scan reads it), or what no name spells.
 */
function headSteps(link: PostfixExpressionContext): CalleeStep[] {
  const primary = link.children[0];
  if (!(primary instanceof PrimaryExpressionContext)) return [{ kind: "other", bare: false }];
  const id = primary.idExpression();
  if (id) {
    // `~High(v)` with no object and no `Club::` is the complement of the call `High(v)`: the grammar reads `~High` as a
    // destructor's name, which only `obj.~Club()`, `p->~Club()` or `Club::~Club()` call.
    const unqualified = id.qualifiedId() ? null : id.unqualifiedId();
    const complemented = unqualified?.Tilde() ? unqualified.className()?.Identifier()?.symbol : undefined;
    return complemented ? [idStep(complemented)] : idSteps(id);
  }
  const head = primary.children[0];
  if (head instanceof TerminalNode && head.symbol.type === CPP14Lexer.This) return [idStep(head.symbol)];
  return [{ kind: "other", bare: false }];
}

/** `new Club(…)`: the type is called, named as the patterns read `Club(`. */
function newCall(ctx: NewExpression_Context, calls: PatternCallName[], text: string, stream: readonly Token[], scope?: Scope): void {
  const init = ctx.newInitializer_();
  const type = ctx.newTypeId();
  if (!init || !type || init.start?.type !== CPP14Lexer.LeftParen || !type.start || !type.stop || type.stop.type !== CPP14Lexer.Identifier) return;
  const name = type.stop;
  const source = `new ${text.slice(type.start.start, init.start.start)}(`;
  const byPattern = patternNamedCall(source, PARSED_CALL_PATTERNS, type.start.line, type.start.column);
  const named = byPattern === undefined ? nameCall([idStep(name)], CHAIN_DEPTH) : byPattern;
  if (!named) return;
  // `new league::Player(…)`: the namespace it is written through goes with the call, so a namesake of another namespace is no answer.
  const written = text.slice(type.start.start, name.stop + 1).replace(/\s+/g, "").replace(/^::/, "");
  const qualified = isNamespacePath(written) && !inStandardNamespace(written) && named.name === name.text && named.receiverType === undefined;
  calls.push(withArguments(qualified ? { ...named, receiverType: written } : named, argumentsOf(init.expressionList(), stream, scope)));
}

/** The call with the arguments it passes, when they are all told. */
function withArguments(named: PatternCallName, args: CallArguments | undefined): PatternCallName {
  return args ? { ...named, args } : named;
}

/** The template arguments a call writes on its callee: `convert<int>(x)`, `Util::convert<int>(x)`, `p->convert<int>(x)`. */
function calleeTemplateArgs(callee: ParseTree | undefined, text: string): string[] | undefined {
  if (!(callee instanceof PostfixExpressionContext)) return undefined;
  const head = callee.children[0];
  const id = head instanceof PrimaryExpressionContext ? head.idExpression() : callee.children.find((k) => k instanceof IdExpressionContext) as IdExpressionContext | undefined;
  const unqualified = id?.unqualifiedId() ?? id?.qualifiedId()?.unqualifiedId();
  return unqualified ? templateArgsOf(unqualified, text) : undefined;
}

/**
 * How many arguments a call passes and what each is as its own expression says (`CallInfo.argKinds`: a literal's
 * type, `@name` for a variable the linker types from the function's parameters and fields, also written `std::move(name)`, `?` otherwise). Undefined
 * where a pack expansion hides the count.
 */
function argumentsOf(list: { initializerList(): { initializerClause(): InitializerClauseContext[]; Ellipsis(): TerminalNode[] } } | null, stream: readonly Token[], scope?: Scope, templateArgs?: string[], deref?: (name: string) => string | null, builtin?: (name: string) => string | null, pointee?: (name: string) => string | null): CallArguments | undefined {
  const clauses = list?.initializerList().initializerClause() ?? [];
  if (list && list.initializerList().Ellipsis().length > 0) return undefined;
  const [declared, otherView] = [declaredIn(scope), otherViewIn(scope)];
  const kinds = clauses.map((c) => {
    const kind = argumentKind(c, stream, deref, builtin, declared, otherView);
    return scope && kind.startsWith("@*") && derefsByOperator(scope, kind.slice(2)) ? "?" : kind;
  });
  const values = scope ? clauses.map((c) => argumentValue(c, stream, scope)).join("") : "";
  const constness = pointee ? kinds.map((k) => (k.startsWith("@") && !k.startsWith("@*") ? pointee(k.slice(1)) ?? "-" : "-")).join("") : "";
  return {
    argCount: clauses.length,
    ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}),
    ...(templateArgs ? { templateArgs } : {}),
    ...(/[cmp]/.test(constness) ? { pointee: constness } : {}),
    ...(/[^-]/.test(values) ? { values } : {}),
  };
}

/** Whether `*name` runs the `operator*` of the class `name` is a value of: what it gives is that operator's result. */
function derefsByOperator(scope: Scope, name: string): boolean {
  const d = lookupIn(scope, name);
  return !!d && !!d.cls && !d.pointer && !d.iterOf && owningPointerReadonly(d.text) === null;
}

/**
 * What one argument is as a value (`CallInfo.argValues`): a name's own (`kit`, `this->kit`), what a pointer reaches (`*kit`,
 * `*this`), a temporary for a literal, a string class built in place or `std::move(kit)` of a value that may be changed; `-`
 * for anything else (a call's result, an expression, a string literal, which is an array).
 */
function argumentValue(clause: ParserRuleContext, stream: readonly Token[], scope: Scope): string {
  if (!clause.start || !clause.stop || clause.stop.tokenIndex - clause.start.tokenIndex > 40) return "-";
  const body = stream.slice(clause.start.tokenIndex, clause.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL);
  const types = body.map((t) => t.type);
  const name = body.at(-1)?.text ?? "";
  if (body.length === 1 && types[0] === CPP14Lexer.Identifier) return namedValueAt(scope, name, clause)?.itself ?? "-";
  if (body.length === 2 && types[0] === CPP14Lexer.Star) return (types[1] === CPP14Lexer.This ? scope.object : types[1] === CPP14Lexer.Identifier ? namedValueAt(scope, name, clause)?.reached : null) ?? "-";
  if (body.length === 3 && types[0] === CPP14Lexer.This && types[1] === CPP14Lexer.Arrow && types[2] === CPP14Lexer.Identifier) return fieldValue(scope, name)?.itself ?? "-";
  const moved = /^std::move\(([A-Za-z_]\w*)\)$/.exec(body.map((t) => t.text).join(""))?.[1];
  if (moved) return movesReadOnly(scope, moved, clause) ? "-" : "r";
  const kind = tokenKind(body);
  return /^(?:string|\?|\{\})$|^[@~]/.test(kind) ? "-" : "r";
}

/** The libc globals that are a `FILE*`: the overload key of a parameter written `FILE*` or `std::FILE*` is `FILE*`. */
const LIBC_STREAMS: ReadonlySet<string> = new Set(["stdin", "stdout", "stderr"]);

/** One argument's kind: a literal's canonical type, `@name` for a plain name, `?` for any other expression. */
function argumentKind(clause: ParserRuleContext, stream: readonly Token[], deref?: (name: string) => string | null, builtin?: (name: string) => string | null, declared?: (name: string) => boolean, otherView?: (qualifier: string) => boolean): string {
  if (!clause.start || !clause.stop) return "?";
  const tokens = stream.slice(clause.start.tokenIndex, clause.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL);
  const kind = tokenKind(tokens, deref);
  // `league::string_view(v.data(), v.size())` in a function holding a `std::string_view` (the namespace's own view class), or
  // `Codec::string_view(3)` (a class's member of the name): no view the call states.
  if (kind === "string_view" && tokens[0]!.text !== "std" && tokens[1]?.text === "::") {
    const at = tokens.findIndex((t) => t.text === "string_view");
    if (at >= 2 && otherView?.(tokens[at - 2]!.text ?? "")) return "?";
  }
  // `stdout`, `stderr` and `stdin` are libc's `FILE*` where the function declares no name of the kind (a parameter or local
  // of the name states its own type, which the linker reads).
  if (kind.startsWith("@std") && LIBC_STREAMS.has(kind.slice(1)) && !declared?.(kind.slice(1))) return "FILE*";
  return builtin && kind.startsWith("@") && !kind.startsWith("@*") ? builtin(kind.slice(1)) ?? kind : kind;
}

/** Whether a variable argument is a pointer to const (`c`) or to a mutable value (`m`) of a project class, or one of a deduced type (`auto*`: `p`), a name the function declares once (`CallInfo.argPointee`). */
function pointeeKind(scope: Scope, name: string): string | null {
  const seen = scope.declared?.get(name);
  if (!seen || seen.count !== 1 || !seen.as?.pointer) return null;
  const text = stripTypeArguments(seen.as.text);
  const deduced = /\bauto\b/.test(text);
  if (!deduced && !classNamed(text)) return null;
  return /\bconst\b/.test(text) ? "c" : deduced ? "p" : "m";
}

/**
 * The overload key of a local declared once in the function with a built-in type (`int shirt`, `double pace`, `const char* tag`,
 * `bool ok`): what the argument `shirt` is, which `localTypes` never states (a primitive has no members to call). A class
 * type, a smart pointer, a pointer to a non-character, an array, `auto` and a name declared again (another block's
 * namesake) or as a parameter stay `@name`, which the linker types from the parameters, the locals and the fields.
 */
function builtinKind(scope: Scope, name: string): string | null {
  const seen = scope.declared?.get(name);
  const d = scope.locals.get(name);
  if (!seen || seen.count !== 1 || seen.param || !d || d.cls || d.key === "?" || d.key === "basic_string") return null;
  return BUILTIN_KEY.test(d.key) ? d.key : null;
}

/** The kind the tokens of one expression state; `deref` types `*name` for a smart pointer or an iterator. */
function tokenKind(tokens: readonly Token[], deref?: (name: string) => string | null): string {
  // `-5` is an int too.
  const body = tokens.length === 2 && (tokens[0]!.type === CPP14Lexer.Minus || tokens[0]!.type === CPP14Lexer.Plus) ? tokens.slice(1) : tokens;
  if (body.length === 0) return "?";
  if (body.every((t) => t.type === CPP14Lexer.StringLiteral)) return /^"/.test(body[0]!.text ?? "") ? "string" : "?";
  // `*club` is `@*club` (a dereferenced variable: the linker takes it only when the variable's type is a class of the project, never an iterator or smart pointer) and `this->club` is the variable `club`.
  if (body.length === 2 && body[0]!.type === CPP14Lexer.Star && body[1]!.type === CPP14Lexer.Identifier) return deref?.(body[1]!.text ?? "") ?? `@*${body[1]!.text}`;
  if (body.length === 3 && body[0]!.type === CPP14Lexer.This && body[1]!.type === CPP14Lexer.Arrow && body[2]!.type === CPP14Lexer.Identifier) return `@${body[2]!.text}`;
  if (body.length !== 1) return bracedListOrConverted(body);
  const token = body[0]!;
  const t = (token.text ?? "").toLowerCase();
  switch (token.type) {
    case CPP14Lexer.IntegerLiteral: return integerLiteralKind(t);
    case CPP14Lexer.FloatingLiteral: return floatingLiteralKind(t);
    case CPP14Lexer.CharacterLiteral: return t.startsWith("'") ? "char" : "?";
    case CPP14Lexer.BooleanLiteral: return "boolean";
    case CPP14Lexer.PointerLiteral: return "null";
    case CPP14Lexer.Identifier: return tokens.length === 1 ? `@${token.text}` : "?";
    default: return "?";
  }
}

/**
 * `{"a", b, "c"}` is a braced list (`{}`: its type is what the parameter it initializes says, so no template parameter deduces from
 * it) when its first brace closes at the last token; `a >= b` is `~boolean`, which the parameter `bool` alone takes exactly
 * (`~key`, `convertedKind`): an operator of a class may return another type; any other expression is `convertedKind`'s.
 */
function bracedListOrConverted(body: readonly Token[]): string {
  if (body[0]!.type !== CPP14Lexer.LeftBrace || body[body.length - 1]!.type !== CPP14Lexer.RightBrace) return isCondition(body) ? "~boolean" : convertedKind(body);
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i]!.type === CPP14Lexer.LeftBrace) depth++;
    else if (body[i]!.type === CPP14Lexer.RightBrace && --depth === 0) return i === body.length - 1 ? "{}" : "?";
  }
  return "?";
}

/** The operators whose result is a `bool`; the ones beside which a comparison is only an operand; and the ones beside which either is. */
const LOGICAL: ReadonlySet<number> = new Set([CPP14Lexer.AndAnd, CPP14Lexer.OrOr]);
const COMPARING: ReadonlySet<number> = new Set([CPP14Lexer.Equal, CPP14Lexer.NotEqual, CPP14Lexer.LessEqual, CPP14Lexer.GreaterEqual]);
const BITWISE: ReadonlySet<number> = new Set([CPP14Lexer.And, CPP14Lexer.Or, CPP14Lexer.Caret]);
const LOOSEST: ReadonlySet<number> = new Set([
  CPP14Lexer.Question, CPP14Lexer.Assign, CPP14Lexer.PlusAssign, CPP14Lexer.MinusAssign, CPP14Lexer.StarAssign, CPP14Lexer.DivAssign, CPP14Lexer.ModAssign,
  CPP14Lexer.XorAssign, CPP14Lexer.AndAssign, CPP14Lexer.OrAssign, CPP14Lexer.LeftShiftAssign, CPP14Lexer.RightShiftAssign,
]);

/** Whether an expression is a comparison or a logical one, by its operators outside every bracket: `a >= b`, `a && b`; not `<` and `>`, which may hold template arguments, nor `a == b ? c : d` or `a & b == c`. */
function isCondition(body: readonly Token[]): boolean {
  let depth = 0;
  let logical = false;
  let comparing = false;
  let bitwise = false;
  for (const { type } of body) {
    if (type === CPP14Lexer.LeftParen || type === CPP14Lexer.LeftBracket || type === CPP14Lexer.LeftBrace) depth++;
    else if (type === CPP14Lexer.RightParen || type === CPP14Lexer.RightBracket || type === CPP14Lexer.RightBrace) depth--;
    else if (depth > 0) continue;
    else if (LOOSEST.has(type)) return false;
    else if (LOGICAL.has(type)) logical = true;
    else if (COMPARING.has(type)) comparing = true;
    else if (BITWISE.has(type)) bitwise = true;
  }
  return logical || (comparing && !bitwise);
}

/**
 * What an expression that names its own type states: `static_cast<const char*>(x)` (and the other three casts) is the string
 * type between the angle brackets (an integer cast and a class name state nothing: the name may be a template parameter and the overload it would pick may be only declared), `std::string(x)` / `std::string_view(x)` the string class — a construction of a standard class the call
 * cannot mean a function of the project's, unlike a bare `Club(x)`, which may be one — and `league::string_view(p, n)` the view. `?` for anything else.
 */
function convertedKind(body: readonly Token[]): string {
  const last = body[body.length - 1]!;
  if (last.type !== CPP14Lexer.RightParen) return "?";
  const text = body.map((t) => t.text ?? "");
  // The `(` after the head must close at the last token: `f(a)(b)` and `std::string(a) + b` are not one conversion.
  const closes = (open: number): boolean => {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) return i === text.length - 1;
    }
    return false;
  };
  if (/^(?:static|reinterpret|const|dynamic)_cast$/.test(text[0]!) && text[1] === "<") {
    let depth = 0;
    for (let i = 1; i < text.length; i++) {
      if (text[i] === "<") depth++;
      else if (text[i] === ">" && --depth === 0) {
        if (text[i + 1] !== "(" || !closes(i + 1)) return "?";
        // A string type is that type. An integer or floating `static_cast` is `~key`, known by its spelling: the parameter of
        // that key takes it exactly, any other stays unknown, since the overload it names may be only declared (a prototype
        // is no candidate): `static_cast<uint64_t>(v)` in a wrapper of `int64_t` and `uint64_t` overloads picks the `uint64_t`
        // one where it has a body and settles on no other. Any other name may be a template parameter
        // (`static_cast<Buffer&&>(b)`), which stands for anything.
        const key = cppOverloadTypeKey(text.slice(2, i).join(" "));
        if (/^(?:string|basic_string|string_view)$/.test(key)) return key;
        return text[0] === "static_cast" && IS_ARITHMETIC_KEY.test(key) ? `~${key}` : "?";
      }
    }
    return "?";
  }
  const head = text[0] === "std" && text[1] === "::" ? text.slice(2, 3).join("") : "";
  // `std::make_tuple(a, b)` is a `tuple` (any of its element types): the parameter `const std::tuple<T...>&` takes it exactly.
  if (head === "make_tuple" && text[3] === "(" && closes(3)) return "tuple";
  // `std::move(name)` has the type of the variable it moves.
  if (head === "move" && text.length === 6 && text[3] === "(" && text[5] === ")" && /^[A-Za-z_]\w*$/.test(text[4]!)) return `@${text[4]}`;
  if (/^(?:string|string_view|wstring|u8string)$/.test(head) && text[3] === "(" && closes(3)) return cppOverloadTypeKey(head);
  // A library's own namespace re-exporting the view (`namespace league { using std::string_view; }`): `league::string_view(p, n)`
  // constructs it too. Only the view: a namespace's `string(x)` may well be a function of the project's.
  let open = 0;
  while (open + 2 < text.length && /^[A-Za-z_]\w*$/.test(text[open]!) && text[open + 1] === "::") open += 2;
  return open > 0 && text[open] === "string_view" && text[open + 1] === "(" && closes(open + 1) ? "string_view" : "?";
}
