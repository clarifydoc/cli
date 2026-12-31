/**
 * Small Go lexical helpers shared by the class, local-type and DI-binding
 * passes. Everything here works on raw source text: strings, raw strings and
 * runes are skipped so a brace or `//` inside a struct tag or a literal never
 * moves a boundary.
 */

/** `line` without its `//` comment (a `//` inside a string, raw string or rune is kept). */
export function stripGoComment(line: string): string {
  if (!line.includes("//")) return line;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote !== "`") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "`" || c === "'") quote = c;
    else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
  }
  return line;
}

/** Go string and rune literals, blanked so a call written inside one is not read. */
const GO_LITERAL = /"(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'/g;

/** `line` with each of its literals blanked to `""`. One that is not closed (an apostrophe in a comment) stays. */
export function blankGoLiterals(line: string): string {
  return line.replace(GO_LITERAL, '""');
}

/** Where the statement around column `from` ends on `line`: at its `;` or at the `}` of what it stands in, else with the line. */
export function statementEnd(line: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote !== "`") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "`" || c === "'") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if ((c === ";" || c === "}") && depth <= 0) return i;
    else if (c === ")" || c === "]" || c === "}") depth--;
  }
  return line.length;
}

/** Line `ln` (1-based) as code: its comment cut and its literals blanked. */
export function codeOfLine(lines: readonly string[], ln: number): string {
  return blankGoLiterals(stripGoComment(lines[ln - 1] ?? ""));
}

const isWordChar = (c: string | undefined): boolean => c !== undefined && /\w/.test(c);
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/**
 * The names each short declaration on `code` binds (`a, b :=` → a, b), in order: for every `:=`, the run of
 * comma-separated identifiers written just before it, less any head that is a selector's member (`x.a, b :=` → b).
 * Read back from each `:=` and stopped at the first character outside the list, so a line is read in linear time.
 */
export function shortDeclNames(code: string): string[] {
  const out: string[] = [];
  for (let at = code.indexOf(":="); at >= 0; at = code.indexOf(":=", at + 2)) {
    const names: string[] = [];
    let i = at - 1;
    while (isSpace(code[i])) i--;
    for (;;) {
      const end = i + 1;
      while (isWordChar(code[i])) i--;
      const name = code.slice(i + 1, end);
      if (name === "" || /^\d/.test(name) || code[i] === ".") break;
      names.push(name);
      while (isSpace(code[i])) i--;
      if (code[i] !== ",") break;
      i--;
      while (isSpace(code[i])) i--;
    }
    for (let k = names.length - 1; k >= 0; k--) out.push(names[k]!);
  }
  return out;
}

/** A selector call written out (`r.GET(`): code, never a value a literal holds. */
const SELECTOR_CALL = /[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*\s*\(/;

/**
 * The lines with each one-line string literal that holds code blanked — one whose text quotes a string of its own
 * (`` `r.GET("/x", h)` ``, `"r.PUT(\"/x\", h)"`) or writes out a selector call — delimiters and length kept, so a
 * route scan never reads a registration a template, a test sample or an error message spells. A path, a prefix or a
 * content type quotes nothing and is kept. Expects comments and multi-line literals blanked already (each literal
 * left opens and closes on its line).
 */
export function blankCodeInStrings(lines: readonly string[]): string[] {
  return lines.map((line) => {
    if (!/["`]/.test(line)) return line;
    let out = "";
    let at = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!;
      if (c === "'") {
        // A rune: `'"'` holds a quote and opens no string.
        const m = /^'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.)|[^\\'])'/.exec(line.slice(i));
        if (m) i += m[0].length - 1;
        continue;
      }
      if (c !== '"' && c !== "`") continue;
      let k = i + 1;
      while (k < line.length && line[k] !== c) k += c === '"' && line[k] === "\\" ? 2 : 1;
      const text = line.slice(i + 1, Math.min(k, line.length));
      if (/["`]/.test(text) || SELECTOR_CALL.test(text)) {
        out += line.slice(at, i + 1) + " ".repeat(text.length);
        at = i + 1 + text.length;
      }
      i = k;
    }
    return out + line.slice(at);
  });
}

/**
 * Index of the bracket closing the one at `open` (`(`, `[` or `{`), skipping
 * strings, raw strings and runes; -1 when it never closes.
 */
export function matchingClose(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\" && quote !== "`") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "`" || c === "'") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Split on commas at bracket depth 0 (strings skipped). */
/** Split `text` on `sep` at bracket depth 0, outside strings and backtick tags. */
function splitGoOutside(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\" && quote !== "`") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "`" || c === "'") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** Struct/interface members: split on `;` — a GORM tag is full of them, so strings and tags are skipped. */
export function splitGoStatements(text: string): string[] {
  return splitGoOutside(text, ";");
}

/** Split on commas at bracket depth 0 (a parameter list, a type-argument list), trimmed, no trailing empty. */
export function splitGoTopLevel(text: string): string[] {
  const parts = splitGoOutside(text, ",").map((s) => s.trim());
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Net `{`/`(`/`[` depth change across `line`, strings skipped. */
export function bracketDelta(line: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote !== "`") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "`" || c === "'") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
  }
  return depth;
}

/**
 * The simple name of a named type as a DI container sees it — `*pkg.PgRepo`
 * → `PgRepo`, `Repo[T]` → `Repo`. Null for anything that is not one named
 * type (a slice, map, func, channel, literal struct).
 */
export function goSimpleTypeName(raw: string): string | null {
  const t = raw.trim().replace(/^\*+\s*/, "").replace(/\[.*\]$/s, "").trim();
  if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$/.test(t)) return null;
  const name = t.split(".").pop()!;
  return GO_TYPE_KEYWORDS.has(name) ? null : name;
}

/** Keywords that open a type literal rather than name a type. */
export const GO_TYPE_KEYWORDS: ReadonlySet<string> = new Set(["struct", "interface", "map", "func", "chan"]);

/** A Go name as pattern text; a letter outside ASCII (`func Ω(…)`) is one too. */
export const GO_NAME = String.raw`[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*`;

const NAMED_RESULT = new RegExp(String.raw`^${GO_NAME}\s+(.+)$`, "s");
const NAMED_ENTRY = new RegExp(String.raw`^${GO_NAME}\s+\S`);

/** Whether an entry of a parameter or result list writes a name before its type (`club *Club`), not a type alone (`chan int`, `func(a int) error`). */
export function namesGoEntry(entry: string): boolean {
  return NAMED_ENTRY.test(entry) && !/^(?:chan|func|map|struct|interface)\b/.test(entry);
}

/**
 * A function signature's result types, one entry per result, as written:
 * `*PgRepo` → [`*PgRepo`]; `(*PgRepo, error)` → [`*PgRepo`, `error`];
 * named results `(repo *PgRepo, err error)` → [`*PgRepo`, `error`]. `text` is
 * whatever follows the parameter list's closing paren, up to the body.
 */
export function goResultTypes(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  if (!t.startsWith("(")) return [t];
  const close = matchingClose(t, 0);
  if (close < 0) return [];
  const parts = splitGoTopLevel(t.slice(1, close));
  if (!parts.some(namesGoEntry)) return parts;
  // `(a, b int, err error)`: a bare name shares the type that follows it.
  const types: string[] = new Array(parts.length).fill("");
  let pending = "";
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = NAMED_RESULT.exec(parts[i]!);
    if (m) pending = m[1]!.trim();
    types[i] = pending;
  }
  return types;
}

/**
 * Where the result list of the func whose parameter list opens at `open`
 * ends: the index of the body's `{` (or the text's end for a body-less
 * declaration), and the result text before it. A `{` inside a result type
 * (`interface{}`, `struct{ … }`) belongs to the type.
 */
export function goResultTextAt(code: string, open: number): { text: string; bodyOpen: number } | null {
  const close = matchingClose(code, open);
  if (close < 0) return null;
  let depth = 0;
  for (let i = close + 1; i < code.length; i++) {
    const c = code[i]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "{" && depth === 0) {
      if (/\b(?:interface|struct)\s*$/.test(code.slice(close + 1, i))) {
        const end = matchingClose(code, i);
        if (end < 0) return null;
        i = end;
        continue;
      }
      return { text: code.slice(close + 1, i), bodyOpen: i };
    } else if (c === "\n" && depth === 0) {
      return { text: code.slice(close + 1, i), bodyOpen: -1 };
    }
  }
  return { text: code.slice(close + 1), bodyOpen: -1 };
}

/**
 * The signature of the func whose parameter list opens at `open` in `code`:
 * its result types and the span of its `{ … }` body. Null when it has no
 * body that closes.
 */
export function goSignatureAt(code: string, open: number): { results: string[]; bodyStart: number; bodyEnd: number } | null {
  const head = goResultTextAt(code, open);
  if (!head || head.bodyOpen < 0) return null;
  const bodyEnd = matchingClose(code, head.bodyOpen);
  if (bodyEnd < 0) return null;
  return { results: goResultTypes(head.text), bodyStart: head.bodyOpen + 1, bodyEnd };
}

/**
 * A result type as written (`[]*Club`, `map[string]*Club`, `chan *Club`) when it is a slice, array, map or channel —
 * the stripped return type keeps only its element, but a call on such a result has no methods of that element.
 * Null for any other type.
 */
export function goContainerResult(type: string | null | undefined): string | null {
  const written = type?.replace(/\s+/g, "");
  return written && /^\*?(?:\[\d*\]|map\[|chan\b|<-chan\b)/.test(written) ? written : null;
}
