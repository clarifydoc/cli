import type { FileAnalysis, RouteAuthInfo, RouteFact, RouteInfo } from "../../../../types/analysis.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { blankCode } from "../../shared/brace-code.js";
import { lineIndex, matchingBracket } from "../../shared/text-scan.js";
import { splitTopLevel } from "../../../shared/split-top-level.js";
import { jvmLexicon } from "../lexicon.js";

/**
 * Spring Security's URL rules, as the routes' guards.
 *
 *   http.authorizeHttpRequests(auth -> auth
 *       .requestMatchers("/api/public/**").permitAll()
 *       .requestMatchers(HttpMethod.DELETE, "/api/orders/**").hasRole("ADMIN")
 *       .anyRequest().authenticated());
 *
 * Read in declaration order (`requestMatchers`, `antMatchers`, `mvcMatchers`,
 * `regexMatchers`, WebFlux `pathMatchers`, `anyRequest`/`anyExchange`; the
 * Kotlin DSL's `authorize("/x/**", hasRole("ADMIN"))`), the first rule a
 * request matches decides — as Spring evaluates them. Each route takes the
 * first rule its method and path match: the rule as middleware, and its
 * `auth` when the route states none of its own (a method annotation such as
 * `@PreAuthorize` is the narrower statement and is kept). The chains of one file
 * are read as one ordered list, and files whose rules disagree on a route leave
 * it alone. A chain limited to paths (`securityMatcher("/ops/**")`) speaks for
 * those only, and before the chains of its project that take every request, as
 * Spring asks the narrower chain first.
 */

export const SPRING_SECURITY_FACT = "spring:security-rules";

export interface SecurityRule {
  /** Ant-style patterns; empty = any request. */
  patterns: string[];
  /** Upper-case HTTP method the matcher is limited to, or null. */
  method: string | null;
  /** As written: `permitAll`, `authenticated`, `hasRole("ADMIN")`. */
  rule: string;
  line: number;
  /** The paths of the rule's own chain (`securityMatcher("/ops/**")`); absent = every request reaches the chain; null = the file limits it to paths it does not say. */
  scope?: string[] | null;
}

const GATE = /authorizeHttpRequests|authorizeRequests|authorizeExchange|\bauthorize\s*\(/;
/** Read over text whose strings are blanked: a bracket in a pattern closes nothing. */
const MATCHER_RE = /\.(requestMatchers|antMatchers|mvcMatchers|regexMatchers|pathMatchers)\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)|\.(anyRequest|anyExchange)\s*\(\s*\)/g;
const RULE_RE = /\s*\.\s*(permitAll|authenticated|fullyAuthenticated|denyAll|anonymous|rememberMe|hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|access|hasIpAddress)\s*\(/y;
const KOTLIN_RE = /\bauthorize\s*\(/g;
const KOTLIN_RULE_RE = /^([A-Za-z]+)\s*(?:\(([\s\S]*)\))?$/;
const SCOPE_RE = /\bsecurityMatchers?\s*[({]/g;
/** The head of a lambda `securityMatchers` takes: `m ->`, `(matchers) ->`, also with a block. */
const LAMBDA_HEAD = /^\s*(?:\(\s*(?:\w+\s+)?\w+\s*\)|\w+)\s*->/;
/** The names that build a matcher out of nothing but paths, one or any of several. */
const PATH_MATCHERS = new Set([
  "new", "requestMatchers", "antMatchers", "pathMatchers", "antMatcher", "pathMatcher", "matcher", "withDefaults", "AntPathRequestMatcher",
  "PathPatternRequestMatcher", "OrRequestMatcher", "PathPatternParserServerWebExchangeMatcher", "OrServerWebExchangeMatcher",
]);
const STRING_RE = /"""([\s\S]*?)"""|"((?:[^"\\]|\\.)*)"/g;

/** A version written out in a rule's path (`/api/v1/clubs`), and the route segment that stands for all of them (`/api/v{version}/clubs`), each after its lead. */
const VERSION_SEGMENT = /^((?:\/[^/]+)*?)\/(v\d+(?:\.\d+)*)(?=\/|$)/;
const VERSION_VARIABLE = /^((?:\/[^/]+)*?)\/v\{[^}/]*\}(?=\/|$)/;

/**
 * The path patterns an argument list writes out; `code` is `text` with its strings blanked. Literals joined with `+` are one pattern, and
 * a literal that is only a part of a value (`OPEN + "/**"`, `open ? "/a" : "/b"`) is none: `/**` on its own would open every route.
 */
function patternsIn(code: string, text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i <= code.length; i++) {
    if (i < code.length && !"(),;{}[]".includes(code[i]!)) continue;
    const literals = [...text.slice(from, i).matchAll(STRING_RE)].map((m) => (m[1] ?? m[2])!);
    const rest = code.slice(from, i).replace(/\s+/g, "");
    if (literals.length > 0 && rest === "+".repeat(literals.length - 1)) out.push(literals.join(""));
    from = i + 1;
  }
  return out;
}

/** The paths a `securityMatcher` argument limits its chain to, or null where it says anything but paths (a constant, a method, another matcher). */
function scopePaths(code: string, text: string): string[] | null {
  const head = LAMBDA_HEAD.exec(code)?.[0].length ?? 0;
  const body = code.slice(head);
  if (/[^\w\s.,;(){}+]/.test(body)) return null;
  // A receiver (`matchers.requestMatchers(…)`) says nothing of its own; any other name does.
  for (const m of body.matchAll(/(\w+)(\s*\.)?/g)) if (!m[2] && !PATH_MATCHERS.has(m[1]!)) return null;
  const paths = patternsIn(body, text.slice(head));
  // An HTTP method beside the path (`new AntPathRequestMatcher("/ops/**", "GET")`) limits the chain to more than paths.
  return paths.length > 0 && paths.every((p) => /^[/*]/.test(p)) ? paths : null;
}

const methodIn = (args: string): string | null => /\bHttpMethod\.(\w+)/.exec(args)?.[1]?.toUpperCase() ?? null;

/** The stretch of a file one filter chain is written in, and the paths it is limited to; null where the file does not say them. */
interface ChainScope {
  from: number;
  to: number;
  paths: string[] | null;
}

/** Every chain the file limits to paths: the innermost block around its `securityMatcher(…)` call (the bean's body, Kotlin's `http { }`). */
function chainScopes(code: string, text: string, kotlin: boolean): ChainScope[] {
  // Java calls it on the builder; Kotlin also bare inside `http { }`, where only a declaration of that name is none.
  const isCall = (at: number): boolean => {
    const before = code.slice(Math.max(0, at - 80), at).trimEnd();
    return before.endsWith(".") || (kotlin && !/\bfun$/.test(before));
  };
  const calls = [...code.matchAll(SCOPE_RE)].filter((m) => isCall(m.index));
  if (calls.length === 0) return [];
  const out: ChainScope[] = [];
  const open: Array<{ from: number; chains: ChainScope[] }> = [];
  let next = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "{") open.push({ from: i, chains: [] });
    else if (code[i] === "}") for (const chain of open.pop()?.chains ?? []) chain.to = i;
    if (i !== calls[next]?.index) continue;
    const start = i + calls[next]![0].length;
    next++;
    const close = matchingBracket(code, start - 1, { pair: code[start - 1] === "{" ? "{}" : "()" });
    const holder = open[open.length - 1];
    const chain: ChainScope = { from: holder?.from ?? 0, to: code.length, paths: close < 0 ? null : scopePaths(code.slice(start, close), text.slice(start, close)) };
    holder?.chains.push(chain);
    out.push(chain);
  }
  return out;
}

/** The chain a rule at `at` belongs to: the innermost; two of one block are two chains the text does not tell apart. */
function chainAt(chains: readonly ChainScope[], at: number): Pick<ChainScope, "paths"> | null {
  const holding = chains.filter((c) => c.from <= at && at <= c.to);
  const from = Math.max(...holding.map((c) => c.from));
  const nearest = holding.filter((c) => c.from === from);
  return nearest.length > 1 ? { paths: null } : nearest[0] ?? null;
}

/** The `authorizeHttpRequests` rules a configuration file declares, in order; `kotlin` picks the literal forms the text is read with. */
export function extractSecurityRules(sourceText: string, kotlin = false): SecurityRule[] {
  if (!GATE.test(sourceText)) return [];
  // Two forms of the file with every offset kept: brackets and names are read off `code`, what a string says off `text`.
  const lexicon = jvmLexicon(kotlin);
  const code = blankCode(sourceText, lexicon);
  const text = blankCode(sourceText, lexicon, true);
  const lineOf = lineIndex(text);
  const chains = chainScopes(code, text, kotlin);
  const rules: Array<SecurityRule & { at: number }> = [];
  const add = (at: number, patterns: string[], method: string | null, rule: string): void => {
    const chain = chainAt(chains, at);
    rules.push({ patterns, method, rule, line: lineOf(at), ...(chain ? { scope: chain.paths } : {}), at });
  };
  for (const m of code.matchAll(MATCHER_RE)) {
    const end = m.index + m[0].length;
    RULE_RE.lastIndex = end;
    const after = RULE_RE.exec(code);
    if (!after) continue;
    const open = RULE_RE.lastIndex - 1;
    const close = matchingBracket(code, open, { pair: "()" });
    if (close < 0) break; // never closed: the rest of the file is inside it
    const argsAt = m.index + m[0].indexOf("(") + 1;
    const patterns = m[1] ? patternsIn(code.slice(argsAt, end - 1), text.slice(argsAt, end - 1)) : [];
    if (m[1] && patterns.length === 0) continue; // a matcher object we cannot read (`PathRequest.toStaticResources()`)
    add(m.index, patterns, methodIn(m[2] ?? ""), ruleText(after[1]!, code.slice(open + 1, close), text.slice(open + 1, close)));
  }
  for (const m of code.matchAll(KOTLIN_RE)) {
    const open = m.index + m[0].length - 1;
    const close = matchingBracket(code, open, { pair: "()" });
    if (close < 0) break;
    const args = splitTopLevel(text.slice(open + 1, close), { brackets: "()[]{}", quotes: '"', escapes: '"', trim: true, tail: "keep" });
    const method = /^HttpMethod\.\w+$/.test(args[0] ?? "") ? methodIn(args.shift()!) : null;
    const rule = args.length === 2 ? KOTLIN_RULE_RE.exec(args[1]!) : null;
    if (!rule) continue;
    const patterns = args[0] === "anyRequest" ? [] : args[0]!.startsWith('"') ? patternsIn(blankCode(args[0]!, lexicon), args[0]!) : null;
    if (!patterns || (patterns.length !== 1 && args[0] !== "anyRequest")) continue;
    const said = rule[2] ?? "";
    add(m.index, patterns, method, ruleText(rule[1]!, blankCode(said, lexicon), said));
  }
  return rules.sort((a, b) => a.at - b.at).map(({ at: _at, ...rule }) => rule);
}

/** A rule as written, on one line; one that asks a function (`access((auth, ctx) -> …)`) by its name alone. */
function ruleText(name: string, codeArgs: string, args: string): string {
  const said = args.replace(/\s+/g, " ").trim();
  return said && !/->|::|\{/.test(codeArgs) ? `${name}(${said})` : name;
}

/** An Ant path pattern as a test on route paths: `**` any segments, `*` one segment's text, `{x}` a segment. */
function antMatcher(pattern: string): (path: string) => boolean {
  const norm = (p: string) => p.replace(/\{[^}]*\}|:[A-Za-z_]\w*/g, "{}").replace(/(?<!\/)\/+$/, "") || "/";
  const src = norm(pattern)
    .split(/(\*\*|\*|\{\})/)
    .map((part) => (part === "**" ? "\u0000" : part === "*" ? "[^/]*" : part === "{}" ? "[^/]+" : part.replace(/[.+?^$()|[\]\\]/g, "\\$&")))
    .join("")
    // `/x/**` also matches `/x` itself.
    .replace(/\/\u0000/g, "(?:/.*)?")
    .replace(/\u0000/g, ".*");
  const re = new RegExp(`^${src}$`);
  return (path) => re.test(norm(path));
}

/** What a rule says about who may call, as a route's `auth`. */
function authOfRule(rule: string): RouteAuthInfo {
  const args = [...rule.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]!);
  const name = rule.replace(/\(.*$/, "");
  const roles = /^has(?:Any)?Role$/.test(name) ? args : [];
  const anonymous = name === "permitAll" || name === "anonymous";
  // A constant or a function in place of a string: the rule's own name is what is known.
  const policies = anonymous || roles.length > 0 ? [] : args.length > 0 && /^has(?:Any)?Authority$|^access$|^hasIpAddress$/.test(name) ? args : [name];
  return { policies, roles, schemes: [], anonymous, inherited: true };
}

/** A rule with its patterns, and its chain's paths, as tests. */
type CompiledRule = SecurityRule & { tests: PathTest[]; reach: PathTest[] | undefined };
type PathTest = (path: string) => boolean;

/** The one rule all of them state, or null. */
const agreed = (rules: ReadonlyArray<SecurityRule | null>): SecurityRule | null => {
  const last = rules[rules.length - 1];
  return last && rules.every((r) => r?.rule === last.rule) ? last : null;
};

/** What one project's chains, a list per file, say of a request: a rule, null where they leave it open, undefined where they say nothing. */
function answerOf(files: ReadonlyArray<readonly CompiledRule[]>, method: RouteInfo["httpMethod"], path: string): SecurityRule | null | undefined {
  const holds = (tests: readonly PathTest[]): boolean => tests.some((t) => t(path));
  const first = (rules: readonly CompiledRule[]): CompiledRule | undefined =>
    rules.find((r) => (!r.method || r.method === method) && (r.tests.length === 0 || holds(r.tests)));
  // The chains limited to paths that hold this one are asked first, and alone.
  const limited = files.map((rules) => rules.filter((r) => r.reach && holds(r.reach))).filter((rules) => rules.length > 0);
  if (limited.length > 0) {
    const hits = limited.map(first).filter((r) => r !== undefined);
    return hits.length > 0 ? agreed(hits) : undefined;
  }
  // Of a chain whose paths the file does not say, a rule that names the path speaks for it; "any request" is not any request of the app.
  const named = files.map((rules) => first(rules.filter((r) => r.scope === undefined || (r.scope === null && r.tests.length > 0)))).filter((r) => r !== undefined);
  if (named.length === 0) return undefined;
  const answer = agreed(named);
  // Such a chain may still be the one that guards the path, so a differing "any request" of the open chains is no answer.
  const doubted = answer && named.every((r) => r.tests.length === 0) && files.some((rules) => rules.some((r) => r.scope === null && r.tests.length === 0 && r.rule !== answer.rule));
  return doubted ? null : answer;
}

export const springSecurityResolver: RouteResolver = {
  id: "spring-security-rules",
  languages: ["java", "kotlin"],
  priority: 90,
  consumes: [SPRING_SECURITY_FACT],
  resolve(analyses: FileAnalysis[]): void {
    const lists: Array<{ project: string; rules: SecurityRule[] }> = [];
    for (const a of analyses) {
      const rules = (a.routeFacts ?? []).filter((f) => f.kind === SPRING_SECURITY_FACT).flatMap((f) => (f.data as { rules: SecurityRule[] }).rules);
      if (rules.length > 0) lists.push({ project: a.projectId ?? "", rules });
    }
    if (lists.length === 0) return;
    const projects = new Map<string, CompiledRule[][]>();
    const versions = new Map<string, Set<string>>();
    for (const { project, rules } of lists) {
      const compiled = rules.map((r) => ({ ...r, tests: r.patterns.map(antMatcher), reach: r.scope?.map(antMatcher) }));
      projects.set(project, [...(projects.get(project) ?? []), compiled]);
      for (const pattern of rules.flatMap((r) => [...r.patterns, ...(r.scope ?? [])])) {
        const [, lead, version] = VERSION_SEGMENT.exec(pattern) ?? [];
        if (version) versions.set(lead!, (versions.get(lead!) ?? new Set()).add(version));
      }
    }
    // Every project's configuration answers for itself; where two differ, which one guards the route is not known.
    const ruleAt = (method: RouteInfo["httpMethod"], path: string): SecurityRule | null => {
      const answers = [...projects.values()].map((files) => answerOf(files, method, path)).filter((r) => r !== undefined);
      return agreed(answers);
    };
    // `/api/v{version}/clubs` answers under each version the rules name at that place: asked as each, and left alone where they differ.
    const ruleFor = (route: RouteInfo): SecurityRule | null => {
      const written = VERSION_VARIABLE.exec(route.path);
      const named = written && versions.get(written[1]!);
      if (!named) return ruleAt(route.httpMethod, route.path);
      const [first, ...others] = [...named].map((v) => ruleAt(route.httpMethod, `${written[1]}/${v}${route.path.slice(written[0].length)}`));
      return first && others.every((o) => o?.rule === first.rule) ? first : null;
    };
    for (const a of analyses) {
      if (!a.routes.some((r) => r.kind === "api" && !r.mount)) continue;
      a.routes = a.routes.map((r) => {
        if (r.kind !== "api" || r.mount) return r;
        const rule = ruleFor(r);
        if (!rule) return r;
        return { ...r, middleware: [...r.middleware, rule.rule], ...(r.auth ? {} : { auth: authOfRule(rule.rule) }) };
      });
    }
  },
};

/** Per-file: the rules as a route fact for the resolver. */
export function collectSecurityRules(sourceText: string, facts: RouteFact[] | undefined, kotlin: boolean): void {
  if (!facts) return;
  const rules = extractSecurityRules(sourceText, kotlin);
  if (rules.length > 0) facts.push({ kind: SPRING_SECURITY_FACT, line: rules[0]!.line, data: { rules } });
}
