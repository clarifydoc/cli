import { markGoSuiteTests, markGoTests } from "./test-cases.js";
import { withStructLiteralCalls } from "../shared/struct-literals.js";
import { extractGoPathArgCalls } from "./path-arg-calls.js";
import { goFuncVars, goInlineBodyColumn } from "./func-vars.js";
import { extractGoModuleValues } from "./module-values.js";
import { goPackageVars } from "./locals.js";
import { extractGoScheduledJobs } from "./scheduled-jobs.js";
import { withCompositeArgs, withCompositeArgsInClasses } from "./call-args.js";
import { addGoWhereFields, withGoArgOrigins, withGoArgOriginsInClasses } from "./arg-origins.js";
import type { FunctionInfo, RouteInfo } from "../../../types/analysis.js";
import { extractCallsFromBody, type RegexLangSpec } from "../shared/regex-base.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { addRegexMethodValues } from "./method-values-regex.js";
import { extractGoRoutes, goFunctionValueNames, FUNC_REF, type ClosureCalls } from "./routes.js";
import { extractHumaRoutes } from "./huma.js";
import { withReturnedStrings } from "./returned-strings.js";
import { extractGoDataSources } from "./data-sources.js";
import { extractGoHttpClientRegistrations } from "./http-clients.js";
import { extractGoRequestAccess } from "./request-access.js";
import { goPackageClause, goPackageVariableNames } from "./member-effects.js";
import { extractGoClasses, hideShadowedTypes } from "./classes.js";
import { goAddressedTypes } from "./addressed-types.js";
import { goTestSuites } from "./test-suites.js";
import { extractGoDiBindings } from "./di-bindings.js";
import { extractGoCollectionTypes } from "./collection-types.js";
import { extractGoTypeAliases } from "./type-aliases.js";
import { thriftHandlerFacts } from "../shared/thrift-handlers.js";
import { grpcRegisterFacts } from "../shared/grpc-register.js";
import { goDeclaredReturn } from "./generic-signature.js";
import { blankCodeInStrings, statementEnd } from "./syntax.js";
import { goSignature, goSignatureNamedAt, goStatedResult, groupedParams, parseGoParam } from "./signature.js";
import { extractGoImports } from "./imports.js";
import { extractGoResponses } from "./responses.js";
import { spawnImports } from "../shared/process-spawns.js";
import { braceCodeHooks, type BraceLexicon } from "../shared/brace-code.js";
import { memberChainPatterns } from "../shared/call-chains.js";

/** Go's literal forms: interpreted strings, runes, and backtick raw strings that may span lines. */
const GO_LEXICON: BraceLexicon = {
  lineComments: ["//"],
  blockComment: { open: "/*", close: "*/" },
  strings: [
    { open: '"', close: '"', escapes: true, multiline: false },
    { open: "`", close: "`", escapes: false, multiline: true },
  ],
  charLiterals: true,
};

/**
 * Block ends counted over code only, and the call scan's lines with raw strings
 * and block comments blanked — and the `func` of a function literal or type, which
 * `func(t *testing.T) {` would otherwise record as a call (signs that are no name stand for it, so the name before it calls
 * nothing: `var pass func(int)`, `go func() {`), the type of a list or a map that a value is turned into (`[]byte(text)`), the methods of an interface on one line (`x.(interface{ Rest(int) })`), and
 * the keyword of a grouped declaration (`import (`, `var (`, `const (`, `type (`).
 */
const GO_CODE = braceCodeHooks(GO_LEXICON, (line) => {
  let code = line.includes("func") ? line.replace(/\bfunc\b/g, ";;;;") : line;
  if (code.includes("interface")) code = code.replace(/\binterface\s*\{[^{}]*\}/g, (type) => " ".repeat(type.length));
  if (code.includes("]")) code = code.replace(/(?<=\])[A-Za-z_][\w.]*(?=\s*\()/g, (type) => ";".repeat(type.length));
  return code.replace(/^(\s*)(import|var|const|type)(?=\s*\()/, (_m, indent: string, keyword: string) => indent + " ".repeat(keyword.length));
}, undefined, true);

/** A chain's head: a function, or a package or variable member — never the tail of a longer selector. */
const GO_CHAIN_HEAD = String.raw`(?<![\w.])((?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*)`;

/**
 * A method value a route registration names (`r.HandleFunc("/clubs", h.List)`, `Wrap(s.handler.Health)` around it)
 * is that route's handler, which the route links: the registering function does not also hand it on.
 */
function dropRouteHandlerValues(routes: readonly RouteInfo[], fns: readonly FunctionInfo[]): void {
  if (routes.length === 0) return;
  for (const fn of fns) {
    if (!fn.calls.some((c) => c.passed)) continue;
    const handlers = routes.filter((r) => r.handler && r.line >= fn.line && r.line <= fn.endLine).map((r) => r.handler!);
    if (handlers.length === 0) continue;
    fn.calls = fn.calls.filter((c) => !c.passed || !handlers.some((h) => h === c.name || h.endsWith(`.${c.name}`)));
  }
}

/** Whether a line declares a function or method; any other function the reader found is a package variable's. */
const isFuncLine = (line: string | undefined): boolean => /^\s*func\b/.test(line ?? "");

/** The first result that is not `error`, its bare type, so the data-model graph sees the meaningful return. */
function goReturnType(line: string, nameColumn = -1, lines: readonly string[] = [line], i = 0): string | null {
  const result = goStatedResult(goSignatureNamedAt(lines, i, nameColumn)?.results ?? []);
  return result ? stripTypeModifiers(result, "go") : null;
}

/**
 * The declared result as written (`[]*Club`, `map[string]*Club`, `chan *Club`), where the stripped return type keeps
 * only the element: a slice, a map and a channel have no methods of their own, so a call chained onto such a result
 * links nothing. A type parameter has none either: only a call says which type it stands for.
 */
function withGoDeclaredReturns(lines: string[], fns: FunctionInfo[]): FunctionInfo[] {
  for (const fn of fns) {
    if (fn.name === "<setup>" || fn.line < 1) continue;
    const signature = goSignature(lines, fn.line - 1, fn.name);
    const declared = signature && goDeclaredReturn(signature.results, signature.typeParams || signature.receiverParams);
    if (declared) fn.declaredReturnType = declared;
  }
  return fns;
}

/** A composite literal `Club{…}` / `&models.Club{…}` constructs its struct (`shared/struct-literals.ts`). */
const GO_LITERALS = {
  separator: ".",
  capitalized: false,
  leadWords: ["return", "case"],
  notTypes: new Set(["struct", "interface", "map", "func", "chan", "var", "type", "if", "for", "switch", "else", "select", "go", "defer", "range"]),
} as const;

export const goSpec: RegexLangSpec = {
  language: "go",
  keywordsCaseSensitive: true,
  extensions: [".go"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  referenceParam: (name) => new RegExp(`\\b${name}(?:\\s*,\\s*\\w+)*\\s+\\*`),

  functionPatterns: [
    {
      // `func Name(`, `func (r *T) Name(`, generic `func Map[T any](`.
      pattern: /^func\s+(?:\([^)]+\)\s*)?([a-zA-Z_]\w*)\s*[[(]/,
      isExported: (_l, name) => /^[A-Z]/.test(name),
      isAsync: () => false,
      // Not a commented-out function, nor one in a code template held in a raw string.
      accept: GO_CODE.startsInCode,
      // `func` precedes the name, which no Go keyword can be: `With`, `Do`, `Not`, `Try` are plain names here, though
      // other languages' control-flow words.
      keywordNames: true,
    },
    {
      // A package-level function variable — `var saveClub = func(…) {…}`, an entry of a `var ( … )` block, or a
      // literal its initializer hands on (`var handler = http.HandlerFunc(func(w, r) {…})`): a function named for
      // the var (func-vars.ts).
      pattern: /^(?:var\s+|\s+)([a-zA-Z_]\w*)\b/,
      isExported: (_l, name) => /^[A-Z]/.test(name),
      isAsync: () => false,
      accept: (lines, i) => goFuncVars(GO_CODE.codeLines(lines)).has(i),
    },
  ],
  // A function variable's own calls start in its literal's body, past the initializer around it.
  inlineBodyColumn: goInlineBodyColumn,
  // Package-level initializers run at init: their calls are the package's `<setup>` (a function variable's body
  // is its own function).
  topLevelCalls: true,

  parseParam: parseGoParam,
  // Read to the end of the signature (signature.ts); a function variable's come from its literal (`extractGoClasses`).
  extractParams: (lines, i, name) => (isFuncLine(lines[i]) ? groupedParams(goSignature(lines, i, name)?.params ?? [], parseGoParam) : undefined),
  // A method called on a call's result, named as the chain — `pb.NewOrderServiceClient(conn).GetOrder(ctx, req)`
  // is `pb.NewOrderServiceClient().GetOrder` (the gRPC stub pass reads that name too).
  callPatterns: [
    ...memberChainPatterns(GO_CHAIN_HEAD, {}),
  ],
  blockEnds: GO_CODE.blockEnds,
  callSourceLines: GO_CODE.callSourceLines,
  // The methods of an interface that a function declares for itself.
  ownBlocks: { starts: /^\s*(?:type\s+)?[A-Za-z_]\w*\s+interface\s*\{\s*$/g, lines: GO_CODE.codeLines },
  parseReturnType: goReturnType,

  /**
   * Structs, interfaces and the methods declared on them (see classes.ts):
   * methods are attached to their receiver type here rather than found in a
   * class body, struct fields are read there (`Name Type \`tags\``, kept AS
   * WRITTEN — `*Address`, `[]string` — for the request-schema hooks, with
   * each backtick tag as one decorator), and locals get their types.
   * Overriding `extractClasses` also makes the core drop the attached
   * methods from the top-level function list.
   */
  classPatterns: [],
  extractClasses: (lines, fns) => extractGoClasses(lines, fns, parseGoParam),
  // A composite literal handed to a call names the type the callee receives (`DoReadAll(ctx, &models.Club{}, a)`).
  // Where each call's arguments come from (a parameter, a request read), for `paramColumns`.
  // Both post-passes add calls, returns and origins to what they are given, never a function of their own.
  postProcessKeepsStructure: true,
  postProcessFunctions: (lines, fns) => {
    const out = markGoTests(lines, withGoArgOrigins(lines, withCompositeArgs(lines, withGoDeclaredReturns(lines, withStructLiteralCalls(lines, fns, GO_LITERALS, "//")))));
    for (const fn of out) hideShadowedTypes(lines, fn);
    return out;
  },
  postProcessClasses: (lines, classes) => {
    for (const cls of classes) withStructLiteralCalls(lines, cls.methods, GO_LITERALS, "//");
    for (const cls of classes) withGoDeclaredReturns(lines, cls.methods);
    const out = withGoArgOriginsInClasses(lines, withCompositeArgsInClasses(lines, classes));
    for (const cls of out) for (const fn of cls.methods) hideShadowedTypes(lines, fn);
    markGoSuiteTests(lines, out);
    withReturnedStrings(lines, out);
    return out;
  },

  // wire / fx / dig interface bindings (see di-bindings.ts).
  extractDiBindings: (lines) => extractGoDiBindings(lines),
  extractTypeAliases: extractGoTypeAliases,
  extractCollectionTypes: extractGoCollectionTypes,
  extractAddressedTypes: goAddressedTypes,
  extractTestSuites: goTestSuites,
  // Scheduled jobs: entry points a clock runs.
  extractEntryPoints: (lines) => extractGoScheduledJobs(lines),

  importPatterns: [],
  // Its imports, and scripts it starts as processes (`exec.Command("./scripts/run.sh")`): run, not loaded.
  extractImports: (lines) => [...extractGoImports(lines), ...spawnImports(lines.join("\n"), "go")],

  // Read with comments blanked, and strings that hold code: a commented-out registration, or one a template or a
  // test sample spells (`` const sample = `r.GET("/x", h)` ``), serves nothing.
  extractRoutes: (lines, classes, _file, fns, facts, parsed) => {
    const code = blankCodeInStrings(GO_CODE.commentFreeLines(lines));
    // A route handled by an inline closure carries its own body's calls.
    const callLines = GO_CODE.callSourceLines(lines) as string[];
    const codeLines = GO_CODE.codeLines(lines);
    const closureCalls: ClosureCalls = (begin, end) => {
      const last = callLines[end.row]!;
      // The end is told on the code: a `;` of the call lines may stand for a word (`func`).
      callLines[end.row] = last.slice(0, statementEnd(codeLines[end.row]!, end.column + 1));
      const calls = extractCallsFromBody(callLines, begin.row + 1, end.row + 1, ["//"], goSpec.callPatterns, { line: begin.row, column: begin.column }, undefined, goSpec.keywordsCaseSensitive);
      callLines[end.row] = last;
      return calls;
    };
    const routes = [...extractGoRoutes(code, facts, closureCalls, codeLines), ...extractHumaRoutes(code, facts, closureCalls)];
    if (facts) facts.push(...thriftHandlerFacts(code.join("\n"), "go"), ...grpcRegisterFacts(code.join("\n"), "go"));
    if (facts) {
      const valueNames = goFunctionValueNames(code);
      if (valueNames.length > 0) facts.push({ kind: FUNC_REF, line: 0, data: { names: valueNames } });
    }
    const members = [...(fns ?? []), ...classes.flatMap((c) => c.methods)];
    // A parser reads method values handed on itself; the regex reading does it here, also for a file that has a syntax
    // error, whose functions the patterns read.
    if (!parsed) addRegexMethodValues(code, members);
    dropRouteHandlerValues(routes, members);
    return routes;
  },
  extractDataSources: (lines) => {
    const rows = extractGoDataSources(lines);
    // The fields an ORM statement filters on with a parameter or a request value.
    addGoWhereFields(lines, rows);
    return rows;
  },
  // Package-level string values another package's `config.ApiUri` resolves to (core/module-values.ts).
  extractModuleValues: extractGoModuleValues,
  // A resty client or URL holder with a stated base: the origin of the requests made through it.
  extractHttpClientRegistrations: extractGoHttpClientRegistrations,
  // Typed package-level variables (`var first = &Club{}`) a bare name in the file's functions reaches.
  extractModuleBindings: (lines) => goPackageVars(lines).map((v) => ({ name: v.name, type: v.type, ...(v.from ? { from: v.from } : {}), line: v.line, exported: false })),
  // Every package-level `var` name, typed or not: what a function's bare assignment joins (core/member-effects.ts).
  extractPackageVariables: goPackageVariableNames,
  // `package club_test`: an external test package shares no name with the package it tests.
  extractPackageClause: goPackageClause,
  // Calls naming the endpoint of a request factory (`NewInternalRequest(ctx, reqURL, "POST")`).
  extractPathArgCalls: extractGoPathArgCalls,
  extractRequestAccess: extractGoRequestAccess,
  extractResponses: extractGoResponses,
};
