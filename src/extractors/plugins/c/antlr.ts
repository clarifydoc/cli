import { Token, TerminalNode, type ParserRuleContext, type ParseTree } from "antlr4ng";
import type { BuildMacros, ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { CLexer } from "../../../parsers/antlr/c/CLexer.js";
import {
  CompoundStatementContext,
  CParser,
  DeclarationContext,
  DeclaratorContext,
  DirectDeclaratorContext,
  FunctionDefinitionContext,
  InitDeclaratorContext,
  InitializerContext,
  IterationStatementContext,
  ParameterDeclarationContext,
  SelectionStatementContext,
  MacroAttributeContext,
  MacroBlockStatementContext,
  MacroStatementContext,
  MacroFunctionDefinitionContext,
  StringMacroContext,
  PostfixExpressionContext,
  PrimaryExpressionContext,
} from "../../../parsers/antlr/c/CParser.js";
import { normalizeSource, parseWithAntlr } from "../../../parsers/antlr/run.js";
import type { CallInfo } from "../../../types/analysis.js";
import { markLocalCalls, recordPatternCalls, type LocalBinding, type PatternCallName } from "../shared/antlr-calls.js";
import { SPECIFIER_KEYWORDS } from "../../../parsers/antlr/c/CKeywords.js";
import { callStep, nameCall, type CalleeStep } from "../shared/callee-names.js";
import { blankAsm, blankMemoryModel, keywordMacros, plainEscapes } from "./rewrites.js";
import { defineFacts, exclusiveFormats, includeFacts, includesIn, mergeFacts, pastedFunctionName, rewriteDefineShapes, withUnstated, type DefineFacts } from "./define-shapes.js";
import { readWithBranches } from "../shared/preprocessor-branches.js";
import { defineCalls, leftOutCalls, tokenCalls, type TokenKinds } from "../shared/token-calls.js";

/** How many calls deep a chain is named. */
const CHAIN_DEPTH = 8;

/** C's tokens, for the calls read off them. */
const C_TOKENS: TokenKinds = {
  identifier: CLexer.Identifier,
  dot: CLexer.Dot,
  arrow: CLexer.Arrow,
  leftParen: CLexer.LeftParen,
  rightParen: CLexer.RightParen,
  leftBrace: CLexer.LeftBrace,
  star: CLexer.Star,
  directives: new Set([CLexer.Directive, CLexer.MultiLineMacro]),
  declares: SPECIFIER_KEYWORDS,
  lexer: (input) => new CLexer(input),
};

/**
 * C's functions and calls as the grammars-v4 C grammar reads them, in two passes (`parsers/antlr/c/CTypes.ts`): the
 * names the file uses as types first, then the parse, whose predicates read them as typedef names — what `gcc -E`
 * and the headers would have told a compiler. Code no C compiler sees (`#if 0`, `#ifdef __cplusplus`) is left out;
 * when the file as written does not parse, it is read again with only the first branch of every `#if`/`#else`, as a
 * function whose header differs per platform is written twice before one body. The calls of the branches that reading
 * leaves out still count, as the patterns count them, read off their tokens; the functions they define (another
 * platform's `#else`) come from a reading of every conditional's second branch, when that one parses too.
 *
 * A function is a definition, named by its declarator (through `(*name(…))`) on that name's line, as the patterns
 * place it, and owns the calls in its body. A call is named as the C patterns name it: `f(` is `f`, `a.b(` is `a.b`,
 * a member after `->` as after `.` (`p->read(` is `p.read`; after what no name spells, `list[i]->read(`, alone), a statement macro by its name (`foreach(list, i) {`); a
 * method on a call's result is the chain from its first call. What the grammar reads as no expression is read off
 * its tokens the same way (`tokenCalls`): a macro's arguments (`expect_cond("x", cmp(a, b) > 0)`) and a `#define`
 * inside a function, whose calls the function makes where it uses the macro.
 */
export function readC(source: string, macros?: BuildMacros, _variant?: string, absolutePath?: string, includeDirs?: readonly string[]): ParsedStructure {
  const headers: Headers = { absolutePath, includeDirs, reads: new Set(), byIncludes: new Map() };
  const parsed = readCWith(source, macros, headers);
  return headers.reads.size > 0 ? { ...parsed, reads: [...headers.reads].sort() } : parsed;
}

function readCWith(source: string, macros: BuildMacros | undefined, headers: Headers): ParsedStructure {
  const text = normalizeSource(source);
  const readHere = (body: string, also?: string) => read(body, also, headers);
  const parsed = readWithBranches(text, false, readHere, macros);
  if (parsed.syntaxErrors === 0) return parsed;
  // A file the grammar refuses is read again without what no grammar of C reads and the analysis does not need.
  const rewritten = keywordMacros(blankMemoryModel(blankAsm(plainEscapes(text))));
  const asmParsed = rewritten === text ? parsed : readWithBranches(rewritten, false, readHere, macros);
  if (asmParsed.syntaxErrors === 0) return asmParsed;
  // Then with the file's own `#define`s standing in for the brace, cast or body the grammar cannot see.
  const facts = factsFor(rewritten, headers);
  const shaped = rewriteDefineShapes(rewritten, facts);
  if (shaped !== rewritten) {
    const shapedParsed = readWithBranches(shaped, false, readHere, macros);
    if (shapedParsed.syntaxErrors === 0) return shapedParsed;
  }
  // A file that says exactly one format must be defined. The build's choice is kept; otherwise each is tried in
  // order. Other condition names are read as undefined, so a `#define` behind `#ifndef` of one of them is certain.
  const defined = new Set((macros ?? []).filter((m) => !m.undefined).map((m) => m.name));
  const formats = exclusiveFormats(rewritten);
  if (formats) {
    const chosen = formats.find((name) => defined.has(name));
    for (const name of chosen ? [chosen] : formats) {
      const attempt = readWithBranches(shaped, false, readHere, withUnstated(rewritten, macros, name));
      if (attempt.syntaxErrors === 0) return attempt;
    }
  }
  return asmParsed;
}

/**
 * Where one `readC` call finds headers: the file's path and its build's include directories, every header it opened
 * (`ParsedStructure.reads`), and the header facts per include list, so the attempts of one reading read each once.
 */
interface Headers {
  absolutePath: string | undefined;
  includeDirs: readonly string[] | undefined;
  reads: Set<string>;
  byIncludes: Map<string, DefineFacts>;
}

/** The file's shapes, plus headers beside it or in `includeDirs` when a path was given. */
function factsFor(text: string, headers: Headers): DefineFacts {
  const own = defineFacts(text);
  if (!headers.absolutePath || !text.includes("#include")) return own;
  const key = JSON.stringify(includesIn(text));
  let found = headers.byIncludes.get(key);
  if (!found) {
    found = includeFacts(text, headers.absolutePath, headers.includeDirs, headers.reads);
    headers.byIncludes.set(key, found);
  }
  return mergeFacts(own, found);
}

/** A function the walk found: its span, the calls it makes so far, and the lines its definition covers. */
interface Found {
  span: Omit<ParsedFunctionSpan, "calls">;
  calls: PatternCallName[];
  from: number;
  to: number;
}

/** Reads `text`; `also` is code the reading leaves out, lines in place, whose calls go to the function around them. */
function read(text: string, also?: string, headers?: Headers): ParsedStructure {
  let stream: Token[] = [];
  let reader: CParser | undefined;
  const { tree, errors } = parseWithAntlr(
    text,
    (input) => new CLexer(input),
    (tokens) => {
      const parser = new CParser(tokens);
      parser.prepare(tokens);
      stream = tokens.getTokens();
      reader = parser;
      return parser;
    },
    (parser) => parser.compilationUnit(),
    // A file with an error is not read at all: core keeps the patterns' reading of it.
    { firstError: true },
  );
  // The token the parser stopped at: the line `readWithBranches` looks for a conditional around.
  if (!tree) return { functions: [], topLevelCalls: [], syntaxErrors: errors, errorLine: reader?.getCurrentToken()?.line };
  const bindings = new Map<PatternCallName[], LocalBinding[]>();
  const tables: CallInfo[] = [];
  const found = walk(tree, stream, bindings, tables);
  defineCalls(stream, C_TOKENS, found);
  if (also) leftOutCalls(also, C_TOKENS, found);
  for (const f of found) markLocalCalls(f.calls, bindings.get(f.calls) ?? []);
  const functions = found.map(({ span, calls }) => ({ ...span, calls: recordPatternCalls(calls) }));
  functions.sort((a, b) => a.line - b.line);
  if (errors === 0 && headers) renamePasted(functions, text, headers);
  return { functions, topLevelCalls: tables, syntaxErrors: errors };
}

/** A function a paste macro names (`CLUB_JOIN(club_, kick)`) takes the name the macro builds. */
function renamePasted(functions: ParsedFunctionSpan[], text: string, headers: Headers): void {
  if (!functions.some((f) => /[A-Z][A-Z0-9_]*[A-Z]/.test(f.name))) return;
  const facts = factsFor(text, headers);
  if (facts.shapes.size === 0) return;
  for (const fn of functions) {
    const built = pastedFunctionName(text, fn.line, fn.name, facts);
    if (built) fn.name = built;
  }
}

/**
 * The names a file-scope initializer list hands on: `{ "kickoff", on_kickoff }` rows of a handler table and
 * `.on_goal = handle_goal` designated members, nested braces included — each a `passed: "argument"` name. Only a bare
 * identifier (or `&name`) counts; whether it names a function is the linker's to say, a variable or enum constant
 * resolves to none.
 */
function tableReferences(init: InitializerContext, out: CallInfo[]): void {
  const stack: InitializerContext[] = [init];
  while (stack.length > 0) {
    const ctx = stack.pop()!;
    const list = ctx.initializerList();
    if (list) {
      for (const inner of [...list.initializer()].reverse()) stack.push(inner);
      continue;
    }
    const value = ctx.assignmentExpression();
    if (!value?.start) continue;
    const text = value.getText();
    const m = /^&?([A-Za-z_]\w*)$/.exec(text);
    if (!m) continue;
    const token = value.stop && value.stop !== value.start ? value.stop : value.start;
    out.push({ name: m[1]!, kind: "internal", target: null, line: token.line, column: token.column, passed: "argument" });
  }
}

function walk(root: ParseTree, stream: readonly Token[], bindings: Map<PatternCallName[], LocalBinding[]>, tables: CallInfo[]): Found[] {
  const stack: Array<{ node: ParseTree; owner: PatternCallName[] | null }> = [{ node: root, owner: null }];
  const pending: Found[] = [];
  while (stack.length > 0) {
    const { node, owner: calls } = stack.pop()!;
    if (node instanceof TerminalNode) continue;
    const ctx = node as ParserRuleContext;
    let into = calls;
    if (!calls && ctx instanceof InitializerContext && ctx.LeftBrace()) {
      // A table at file scope: `static const struct handler handlers[] = { { "kickoff", on_kickoff } };`.
      tableReferences(ctx, tables);
      continue;
    }
    if (ctx instanceof FunctionDefinitionContext) {
      const name = declaredName(ctx.declarator());
      into = [];
      const endLine = ctx.stop?.line ?? name?.line ?? ctx.start!.line;
      if (name) pending.push({ span: { name: name.text, line: name.line, endLine }, calls: into, from: ctx.start!.line, to: endLine });
    } else if (ctx instanceof MacroFunctionDefinitionContext) {
      // `MATCH_TEST(kickoff) { … }`: a function named by the macro; its arguments name it, they call nothing.
      const head = (ctx.children[0] as TerminalNode).symbol;
      const endLine = ctx.stop?.line ?? head.line;
      into = [];
      pending.push({ span: { name: head.text ?? "", line: head.line, endLine }, calls: into, from: head.line, to: endLine });
      stack.push({ node: ctx.compoundStatement(), owner: into });
      continue;
    } else if (calls && ctx instanceof StringMacroContext && ctx.gnuAttributeList()) {
      // `"x" QUOTE(n) "y"`: a macro called among strings.
      const head = (ctx.children[0] as TerminalNode).symbol;
      calls.push({ name: head.text ?? "", leafName: head.text ?? "", line: head.line, column: head.column });
    } else if (calls && ctx instanceof PostfixExpressionContext) {
      postfixCalls(ctx, calls);
    } else if (calls && ctx instanceof DeclaratorContext) {
      // A parameter or a local the body may call (`int (*kick)(int) = pick;`).
      const bound = localBinding(ctx);
      if (bound) (bindings.get(calls) ?? bindings.set(calls, []).get(calls)!).push(bound);
    } else if (calls && (ctx instanceof MacroBlockStatementContext || ctx instanceof MacroStatementContext || ctx instanceof MacroAttributeContext)) {
      // `foreach(list, i) { … }`, `VERBOSE(char buf[N]);`, `IGNORE_DEPRECATION(…) x = f();` in a body: the macro is
      // called by its name.
      const head = ctx.children[0];
      if (head instanceof TerminalNode && head.symbol.type === CLexer.Identifier) {
        calls.push({ name: head.symbol.text ?? "", leafName: head.symbol.text ?? "", line: head.symbol.line, column: head.symbol.column });
        // Its arguments are tokens to the grammar: `expect_cond("x", cmp(a, b) > 0)`.
        const args = (ctx as MacroBlockStatementContext | MacroStatementContext | MacroAttributeContext).gnuAttributeList();
        if (args?.start && args.stop) tokenCalls(stream.slice(args.start.tokenIndex, args.stop.tokenIndex + 1).filter((t) => t.channel === Token.DEFAULT_CHANNEL), C_TOKENS, calls);
      }
    }
    for (let i = ctx.children.length - 1; i >= 0; i--) stack.push({ node: ctx.children[i]!, owner: into });
  }
  return pending;
}

/**
 * What a declarator in a body binds, and where: a local to the end of the block or `for` declaring it, a parameter of
 * the function being defined to the end of its body. Null for a function it declares (`int kick(int);` is the file's
 * `kick`), a typedef and a parameter of a declared function type.
 */
function localBinding(declarator: DeclaratorContext): LocalBinding | null {
  const parent = declarator.parent;
  let scope: ParserRuleContext | null = null;
  if (parent instanceof InitDeclaratorContext) {
    const direct = declarator.directDeclarator();
    if (direct?.Identifier() && direct.LeftParen().length > 0) return null;
    for (let up = parent.parent; up && !scope; up = up.parent) {
      if (up instanceof DeclarationContext && up.declarationSpecifiers()?.declarationSpecifier().some((d) => d.storageClassSpecifier()?.Typedef())) return null;
      if (up instanceof CompoundStatementContext || up instanceof IterationStatementContext || up instanceof SelectionStatementContext || up instanceof FunctionDefinitionContext) scope = up;
    }
  } else if (parent instanceof ParameterDeclarationContext) {
    for (let up = parent.parent; up && !scope; up = up.parent) {
      if (up instanceof FunctionDefinitionContext) scope = up;
      else if (up instanceof ParameterDeclarationContext || up instanceof DeclarationContext) return null;
    }
  }
  const name = scope?.stop ? declaredToken(declarator) : null;
  if (!name || !scope?.stop) return null;
  return { name: name.text ?? "", line: name.line, column: name.column, endLine: scope.stop.line, endColumn: scope.stop.column };
}

/** The identifier a declarator declares, through parentheses (`(*kick)(int)`). */
function declaredToken(declarator: DeclaratorContext): Token | null {
  let direct: DirectDeclaratorContext | null = declarator.directDeclarator();
  while (direct) {
    const id = direct.Identifier();
    if (id) return id.symbol;
    direct = direct.declarator()?.directDeclarator() ?? null;
  }
  return null;
}

/** The name a declarator declares: its direct declarator's identifier, through parentheses (`(*signal(int))(int)`). */
function declaredName(declarator: DeclaratorContext | null): { text: string; line: number } | null {
  let direct: DirectDeclaratorContext | null = declarator?.directDeclarator() ?? null;
  while (direct) {
    const id = direct.Identifier();
    if (id) return { text: id.symbol.text ?? "", line: id.symbol.line };
    direct = direct.declarator()?.directDeclarator() ?? null;
  }
  return null;
}

const idStep = (token: { text?: string | undefined; line: number; column: number }): CalleeStep => ({
  kind: "id",
  name: token.text ?? "",
  line: token.line,
  column: token.column,
});

/** The calls a postfix expression makes: each `(…)` calls what comes before it. */
function postfixCalls(ctx: PostfixExpressionContext, calls: PatternCallName[]): void {
  const steps: CalleeStep[] = [];
  const children = ctx.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child instanceof PrimaryExpressionContext) {
      const head = child.children[0];
      steps.push(child.children.length === 1 && head instanceof TerminalNode && head.symbol.type === CLexer.Identifier ? idStep(head.symbol) : { kind: "other", bare: false });
      continue;
    }
    if (!(child instanceof TerminalNode)) continue;
    const type = child.symbol.type;
    if (type === CLexer.LeftParen && steps.length > 0) {
      const named = nameCall(steps, CHAIN_DEPTH);
      if (named) calls.push(named);
      steps.push(callStep(steps));
      while (i < children.length && !(children[i] instanceof TerminalNode && (children[i] as TerminalNode).symbol.type === CLexer.RightParen)) i++;
    } else if (type === CLexer.Dot || type === CLexer.Arrow) {
      const member = children[i + 1];
      // `p->fn(` is `p.fn`, as `p.fn(` is; a member after `->` on what no name spells (`list[i]->fn(`) is named alone, as the patterns read it.
      if (type === CLexer.Arrow && steps.at(-1)?.kind === "other") steps.push({ kind: "other", bare: true });
      if (member instanceof TerminalNode) steps.push(idStep(member.symbol));
      i++;
    } else if (type === CLexer.LeftBracket) {
      steps.push({ kind: "other", bare: false });
      while (i < children.length && !(children[i] instanceof TerminalNode && (children[i] as TerminalNode).symbol.type === CLexer.RightBracket)) i++;
    } else if (steps.length === 0) {
      steps.push({ kind: "other", bare: false });
    }
  }
}
