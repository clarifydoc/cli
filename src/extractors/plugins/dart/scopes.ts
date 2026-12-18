/**
 * Which declaration a name means at one place of a Dart file, read off its tokens: the local, the parameter (a typed
 * one, a closure's bare `(dio) => …`, a `for (final dio in all)`), the class's member or the file's variable that is
 * nearest. Built once per file, in one pass; a lookup is a binary search over the name's own scopes.
 *
 * Hand in text with comments and strings blanked (offsets kept). What no declaration of the file explains — an
 * inherited member, another file's variable — is answered with nothing, never with a namesake.
 */
export interface DartClass {
  name: string;
  /** Token index of the body's braces. */
  open: number;
  close: number;
  /** The simple names after `extends`, `with` and `on`. */
  supers: string[];
}

export interface DartDecl {
  name: string;
  /** Token index of the name; -1 for a member no declaration of the file states. */
  tok: number;
  kind: "file" | "member" | "local" | "param";
  /** Token range the name is visible in, both ends exclusive. */
  from: number;
  to: number;
  cls?: DartClass;
  /** `final` or `const`. */
  fixed: boolean;
  getter: boolean;
  /** First token of the value it is declared with. */
  value?: number;
}

/** The dotted names in front of a token: `ApiService.dio.options`; a call is `name()`, anything else `?`. */
export interface DartChain {
  names: string[];
  /** Token index of the first name. */
  start: number;
  /** The call the chain starts from (`Dio(…)..options`): token index of its name. */
  call?: number;
}

export interface DartScopes {
  text: string[];
  /** Offset of each token. */
  at: number[];
  /** Closing bracket of each opening one. */
  close: number[];
  /** Getters, in order. */
  getters: DartDecl[];
  /** `this.name` parameters of constructors: the member takes the caller's value. */
  formals: Array<{ cls: DartClass; name: string }>;
  /** Index of the token at `offset`, or of the last one before it. */
  tokenAt(offset: number): number;
  classAt(tok: number): DartClass | undefined;
  classNamed(name: string): DartClass | undefined;
  /** The declaration whose name is this token. */
  declaredAt(tok: number): DartDecl | undefined;
  /** The nearest declaration of `name` seen from a token; undefined when there is none, or two in one scope. */
  lookup(name: string, tok: number): DartDecl | undefined;
  /** The file declares `name` in a scope around the token. */
  declares(name: string, tok: number): boolean;
  member(cls: DartClass, name: string): DartDecl | undefined;
  /** The chain of names ending before the token; a cascade section (`dio.options..baseUrl =`) continues its target. */
  chainBefore(tok: number): DartChain;
  /** The token ending the expression that starts at `tok`: its `;`, `,` or closing bracket. */
  expressionEnd(tok: number): number;
}

const TOKEN = /[A-Za-z_$][\w$]*|\d\w*(?:\.\d\w*)?|=>|\?\?=|\?\?|\?\.\.|\?\.|\.\.\.|\.\.|[=!<>]=|[-+*/%&|^~]=|\S/g;
const IDENT = /^[A-Za-z_$]/;
const PAIR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** Words that can stand before a name without being its type, and are no name themselves. */
const NOT_TYPE = new Set([
  "return", "await", "in", "is", "as", "else", "throw", "new", "case", "yield", "assert", "default", "do", "extends",
  "with", "implements", "on", "show", "hide", "operator", "class", "enum", "mixin", "extension", "static", "if", "for",
  "while", "switch", "try", "catch", "finally", "when", "this", "super", "null", "true", "false", "break", "continue",
]);
/** Words a declared name follows directly: `final dio`, `required dio`. */
const BINDS = new Set(["final", "var", "late", "const", "required", "covariant"]);
const AFTER_NAME = new Set(["=", ";", ",", ")", "}", "]", "in", "=>", "("]);
const ELEMENT_BEFORE = new Set(["(", ",", "[", "{", ":"]);
const ELEMENT_AFTER = new Set([",", ")", "]", "}"]);
const STATEMENT_HEADS = new Set(["for", "if", "while"]);
const NO_PARAMETERS = new Set(["if", "while", "switch", "for", "assert", "super", "this"]);
const isCascade = (t: string | undefined) => t === ".." || t === "?..";
const isDot = (t: string | undefined) => t === "." || t === "?.";

export function dartScopes(code: string): DartScopes {
  const text: string[] = [];
  const at: number[] = [];
  for (const m of code.matchAll(TOKEN)) {
    text.push(m[0]);
    at.push(m.index);
  }
  const n = text.length;
  const isIdent = (i: number) => IDENT.test(text[i] ?? "");

  // ── Brackets, statements and cascades ──
  const up = new Array<number>(n).fill(-1);
  const close = new Array<number>(n).fill(n);
  const open = new Array<number>(n).fill(-1);
  const stmt = new Array<number>(n).fill(0);
  const fixed = new Array<boolean>(n).fill(false);
  /** The first `..` of the expression a token is in, at its own bracket level. */
  const cascade = new Array<number>(n).fill(-1);
  const frames = [{ open: -1, stmt: 0, fixed: false, cascade: -1 }];
  const pending: Record<string, number> = { "(": 0, "[": 0, "{": 0 };
  for (let i = 0; i < n; i++) {
    const t = text[i]!;
    const opening = PAIR[t];
    if (opening && pending[opening]! > 0) {
      for (;;) {
        const f = frames.pop()!;
        pending[text[f.open]!]!--;
        close[f.open] = i;
        if (text[f.open] !== opening) continue;
        open[i] = f.open;
        break;
      }
    }
    const f = frames[frames.length - 1]!;
    if (isCascade(t) && f.cascade < 0) f.cascade = i;
    up[i] = f.open;
    stmt[i] = f.stmt;
    fixed[i] = f.fixed;
    cascade[i] = f.cascade;
    if (t === "final" || t === "const") f.fixed = true;
    if (t === ";" || (t === "}" && text[f.open] !== "(" && text[f.open] !== "[")) Object.assign(f, { stmt: i + 1, fixed: false, cascade: -1 });
    else if (t === "," || t === "=>") f.cascade = -1;
    if (t === "(" || t === "[" || t === "{") {
      pending[t]!++;
      frames.push({ open: i, stmt: i + 1, fixed: false, cascade: -1 });
    }
  }

  // ── Classes ──
  const classes: DartClass[] = [];
  const bodies = new Map<number, DartClass>();
  for (let i = 0; i < n; i++) {
    const t = text[i];
    if ((t !== "class" && t !== "mixin" && t !== "extension" && t !== "enum") || up[i] !== -1 || !isIdent(i + 1)) continue;
    // `mixin class ClubApi` is named by its `class`; `extension type ClubId(…)` by the word after `type`.
    if (t === "mixin" && text[i + 1] === "class") continue;
    const name = text[i + (t === "extension" && text[i + 1] === "type" && isIdent(i + 2) ? 2 : 1)]!;
    const supers: string[] = [];
    let inherits = false;
    let generic = 0;
    let j = i + 2;
    // An alias (`class Held = Base with Log;`) ends without a body.
    for (; j < n && !/^(?:\{|;|class|mixin|enum|extension)$/.test(text[j]!); j++) {
      const w = text[j]!;
      if (w === "(") j = Math.min(close[j]!, n - 1);
      else if (w === "<") generic++;
      else if (w === ">") generic--;
      else if (generic > 0) continue;
      else if (w === "extends" || w === "with" || w === "on") inherits = true;
      else if (w === "implements") inherits = false;
      else if (inherits && isIdent(j)) supers.push(w);
    }
    if (text[j] !== "{") continue;
    const cls = { name, open: j, close: close[j]!, supers };
    classes.push(cls);
    bodies.set(j, cls);
  }

  // ── How far a parameter list, or a loop's head, reaches ──
  // From each token, the token ending its expression and its statement, brackets stepped over: read from the end once.
  const expressionEnds = new Int32Array(n + 2).fill(n);
  const statementEnds = new Int32Array(n + 2).fill(n);
  for (let i = n - 1; i >= 0; i--) {
    const t = text[i]!;
    const next = t === "(" || t === "[" || t === "{" ? Math.min(close[i]! + 1, n) : i + 1;
    expressionEnds[i] = t === ";" || t === "," || PAIR[t] ? i : expressionEnds[next]!;
    statementEnds[i] = t === ";" || PAIR[t] ? i : t === "{" ? close[i]! : statementEnds[next]!;
  }
  const expressionEnd = (from: number) => expressionEnds[Math.min(from, n)]!;
  const extents = new Map<number, number>();
  const extentOf = (paren: number): number => {
    let end = extents.get(paren);
    if (end === undefined) extents.set(paren, (end = readExtent(paren)));
    return end;
  };
  /** From the `:` after a constructor's parameters: the token ending its initializer list (its body's `{`, a `;`, or a closer). */
  const initializersEnd = (colon: number): number => {
    let j = colon + 1;
    // A `{` after an operator is a literal's.
    for (; j < n && text[j] !== ";" && !PAIR[text[j]!]; j++) {
      if (text[j] === "{" && !/^(?:=|,|:|\?|\?\?|>)$/.test(text[j - 1]!)) break;
      if (text[j] === "(" || text[j] === "[" || text[j] === "{") j = close[j]!;
    }
    return j;
  };
  /** Constructor bodies that follow an initializer list: the `(` of its last call (`: _repo = Repo(dio) {`) takes no parameters. */
  const initializedBodies = new Set<number>();
  for (let i = 0; i < n; i++) {
    if (text[i] !== "(" || text[close[i]! + 1] !== ":" || !bodies.has(up[i]!)) continue;
    const j = initializersEnd(close[i]! + 1);
    if (text[j] === "{") initializedBodies.add(j);
    i = j - 1;
  }
  const readExtent = (paren: number): number => {
    const end = close[paren]!;
    let j = end + 1;
    if (STATEMENT_HEADS.has(text[paren - 1] ?? "")) return statementEnds[Math.min(j, n)]!;
    while (text[j] === "async" || text[j] === "sync" || text[j] === "*") j++;
    // The initializer list, up to the constructor's body.
    if (text[j] === ":" && bodies.has(up[paren]!)) j = initializersEnd(j);
    if (text[j] === "{") return close[j]!;
    if (text[j] === "=>") return expressionEnd(j + 1);
    return text[j] === ";" ? j : end;
  };
  /** The parenthesis whose parameters hold a token: around it, or around its `{named}` / `[optional]` group. */
  const parametersAround = (i: number): number => {
    const u = up[i]!;
    if (u < 0) return -1;
    if (text[u] === "(") return u;
    const grouped = (text[u] === "{" || text[u] === "[") && up[u]! >= 0 && text[up[u]!] === "(" && (text[u - 1] === "(" || text[u - 1] === ",");
    return grouped ? up[u]! : -1;
  };
  /** A function, closure, constructor or `catch` has this parenthesis as its parameters. */
  const takesParameters = (paren: number): boolean => {
    if (paren < 0 || NO_PARAMETERS.has(text[paren - 1] ?? "")) return false;
    const after = text[close[paren]! + 1];
    return after === "=>" || (after === "{" && !initializedBodies.has(close[paren]! + 1)) || after === "async" || after === "sync" || (after === ":" && bodies.has(up[paren]!));
  };
  /** The outermost bracket of the pattern a token is in (`final (dio, _) = …`, `var Club(:dio) = …`), or -1. */
  const patternAround = (i: number): number => {
    for (let o = up[i]!, depth = 0; o >= 0 && depth < 4; o = up[o]!, depth++) {
      const before = isIdent(o - 1) && !BINDS.has(text[o - 1]!) ? text[o - 2] : text[o - 1];
      if (before === "final" || before === "var") return o;
    }
    return -1;
  };

  // ── Declarations ──
  const decls = new Map<string, DartDecl[]>();
  const byToken = new Map<number, DartDecl>();
  const getters: DartDecl[] = [];
  const formals: DartScopes["formals"] = [];
  /** Statements a variable is declared in: `final a = 1, dio = …;` declares the names after its commas too. */
  const declaring = new Set<number>();
  const typedBefore = (i: number): boolean => {
    const p = text[i - 1];
    if (p === undefined) return false;
    if (p === "?") return isIdent(i - 2) || text[i - 2] === ">" || text[i - 2] === ")";
    if (p === ">") return true;
    if (p === ")") {
      const o = open[i - 1]!;
      return text[o - 1] === "Function" || BINDS.has(text[o - 1] ?? "") || o === stmt[i];
    }
    return IDENT.test(p) && !NOT_TYPE.has(p) && !BINDS.has(p);
  };
  for (let i = 0; i < n; i++) {
    const name = text[i]!;
    if (!IDENT.test(name) || NOT_TYPE.has(name) || BINDS.has(name)) continue;
    const before = text[i - 1] ?? ";";
    const after = text[i + 1] ?? ";";
    if (isDot(before)) {
      const paren = text[i - 2] === "this" && (ELEMENT_AFTER.has(after) || after === "=") ? parametersAround(i) : -1;
      const cls = paren < 0 ? undefined : bodies.get(up[paren]!);
      if (cls && (text[paren - 1] === cls.name || (isDot(text[paren - 2]) && text[paren - 3] === cls.name))) formals.push({ cls, name });
      continue;
    }
    // A setter hands its value on; what the name gives is its getter's or its field's.
    if (before === "set" && after === "(") continue;
    const pattern = patternAround(i);
    const bound = BINDS.has(before) && (!isIdent(i + 1) || after === "in" || after === "when") && !["?", "<", ".", "("].includes(after);
    const typed = typedBefore(i) && (AFTER_NAME.has(after) || (after === "{" && before === "get"));
    const listed = before === "," && (after === "=" || after === ";" || after === ",") && declaring.has(stmt[i]!) && (up[i] === -1 || text[up[i]!] === "{");
    const element = ELEMENT_BEFORE.has(before) && (ELEMENT_AFTER.has(after) || (after === "=" && before !== ":")) &&
      (pattern >= 0 ? after !== "=" : before !== ":" && takesParameters(parametersAround(i)));
    if (!bound && !typed && !listed && !element) continue;
    const site = pattern >= 0 ? pattern : i;
    const paren = pattern >= 0 && text[up[site]!] !== "(" ? -1 : parametersAround(site);
    const u = up[site]!;
    const cls = u >= 0 ? bodies.get(u) : undefined;
    const d: DartDecl = {
      name, tok: i, fixed: fixed[i]!, getter: before === "get",
      ...(paren >= 0
        ? { kind: STATEMENT_HEADS.has(text[paren - 1] ?? "") ? "local" : "param", from: paren, to: extentOf(paren) }
        : u < 0 ? { kind: "file", from: -1, to: n } : { kind: cls ? "member" : "local", from: u, to: close[u]! }),
      ...(cls && paren < 0 ? { cls } : {}),
      ...(after === "=" ? { value: i + 2 } : {}),
    };
    if (after === "=" || after === ";" || after === ",") declaring.add(stmt[i]!);
    if (d.getter) getters.push(d);
    byToken.set(i, d);
    const own = decls.get(name);
    if (own) own.push(d);
    else decls.set(name, [d]);
  }

  // ── Lookups ──
  /** One scope of a name: its declarations, and the next scope around it that declares the name too. */
  interface NameScope { from: number; to: number; decls: DartDecl[]; parent: number }
  const indexed = new Map<string, NameScope[]>();
  const scopesOf = (name: string): NameScope[] => {
    let found = indexed.get(name);
    if (found) return found;
    indexed.set(name, (found = []));
    const around: number[] = [];
    for (const d of [...(decls.get(name) ?? [])].sort((a, b) => a.from - b.from || b.to - a.to)) {
      const last = found[found.length - 1];
      if (last && last.from === d.from && last.to === d.to) {
        last.decls.push(d);
        continue;
      }
      while (around.length && found[around[around.length - 1]!]!.to <= d.from) around.pop();
      found.push({ from: d.from, to: d.to, decls: [d], parent: around[around.length - 1] ?? -1 });
      around.push(found.length - 1);
    }
    return found;
  };
  const scopeOf = (name: string, tok: number): NameScope | undefined => {
    const all = scopesOf(name);
    let k = lastBefore(all.length, (i) => all[i]!.from < tok);
    while (k >= 0 && all[k]!.to <= tok) k = all[k]!.parent;
    return all[k];
  };
  const classAt = (tok: number) => {
    const c = classes[lastBefore(classes.length, (i) => classes[i]!.open < tok)];
    return c && tok < c.close ? c : undefined;
  };
  const chainBefore = (tok: number): DartChain => {
    const names: string[] = [];
    let j = tok - 1;
    let call: number | undefined;
    for (;;) {
      while (text[j] === "!") j--;
      call = undefined;
      if (isIdent(j)) names.push(text[j]!);
      else if (text[j] === ")" && open[j]! > 0 && isIdent(open[j]! - 1)) {
        j = open[j]! - 1;
        call = j;
        names.push(`${text[j]}()`);
      } else {
        names.push("?");
        break;
      }
      if (!isDot(text[j - 1])) break;
      j -= 2;
    }
    names.reverse();
    if (isCascade(text[j - 1])) {
      const first = cascade[j - 1]!;
      if (isCascade(text[first]) && first <= j - 1) {
        const target = chainBefore(first);
        return { ...target, names: [...target.names, ...names] };
      }
    }
    return { names, start: j, ...(call !== undefined ? { call } : {}) };
  };

  return {
    text, at, close, getters, formals, classAt, chainBefore, expressionEnd,
    tokenAt: (offset) => lastBefore(n, (i) => at[i]! <= offset),
    classNamed: (name) => classes.find((c) => c.name === name),
    declaredAt: (tok) => byToken.get(tok),
    lookup(name, tok) {
      const scope = scopeOf(name, tok);
      return scope?.decls.length === 1 ? scope.decls[0] : undefined;
    },
    declares: (name, tok) => scopeOf(name, tok) !== undefined,
    member(cls, name) {
      const own = scopesOf(name).find((s) => s.from === cls.open)?.decls;
      return own?.length === 1 ? own[0] : undefined;
    },
  };
}

/** The last index below `count` the test holds for (it holds for a prefix), or -1. */
function lastBefore(count: number, holds: (i: number) => boolean): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (holds(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
