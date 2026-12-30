import type { ParamInfo } from "../../../types/analysis.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { escapeRegex } from "../shared/path-utils.js";
import type { ParamParser } from "../shared/regex-base.js";
import { GO_NAME, goResultTypes, matchingClose, namesGoEntry, splitGoTopLevel } from "./syntax.js";

/**
 * A `func`'s signature read off the source to its end: over as many lines as it takes, comments left out, brackets matched
 * (`<-chan T` opens none). Every pass that asks for a parameter, a result or a type parameter of a declaration reads it here.
 */
export interface GoSignature {
  name: string;
  /** Declared on a receiver (`func (s *Squad) Add(…)`). */
  method: boolean;
  /** What the receiver names of its type's parameters (`Car` of `func (s *Squad[Car]) Add(…)`), empty for none. */
  receiverParams: string;
  /** The type parameter list between its brackets, empty for a function without one. */
  typeParams: string;
  /** One entry per parameter as written (`a`, `b *Club`, `ch <-chan []byte`), a line break inside one read as a blank. */
  params: string[];
  /** The parameter list between its parentheses, with its line breaks and tags. */
  paramText: string;
  /** The result types as written, one per result. */
  results: string[];
  /** The 0-based line the signature ends on: that of the body's `{`, where there is one. */
  endLine: number;
}

/** A line that starts a declaration of its own: a list still open there is broken code, never read on. */
const NEXT_DECLARATION = /^(?:func\s+[\w(]|type\s+\w|(?:var|const|import)\b|package\s+\w)/;

/** A type literal's keyword right before a `{`: the brace is the type's, not the body's. */
const TYPE_BRACE = /\b(?:interface|struct)\s*$/;

/**
 * The declaration that starts at `column` of `lines[i]` up to its body's `{` or, without one, to its end: comments left
 * out, line breaks kept, so a line of the source is the number of breaks before it.
 */
function declarationText(lines: readonly string[], i: number, column: number): string {
  let text = "";
  let depth = 0;
  let comment = false;
  let raw = false;
  for (let k = i; k < lines.length; k++) {
    const line = lines[k]!;
    if (k > i) {
      if (!comment && !raw && (depth <= 0 || NEXT_DECLARATION.test(line))) break;
      text += "\n";
    }
    let quote: string | null = null;
    for (let c = k === i ? column : 0; c < line.length; c++) {
      const ch = line[c]!;
      if (comment) {
        if (ch === "*" && line[c + 1] === "/") { comment = false; c++; }
        continue;
      }
      if (raw || quote) {
        text += ch;
        if (quote && ch === "\\") text += line[++c] ?? "";
        else if (raw ? ch === "`" : ch === quote) { raw = false; quote = null; }
        continue;
      }
      if (ch === "/" && line[c + 1] === "/") break;
      if (ch === "/" && line[c + 1] === "*") { comment = true; text += " "; c++; continue; }
      if (ch === "`") raw = true;
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") depth--;
      else if (ch === "{") {
        if (depth <= 0 && !TYPE_BRACE.test(text.slice(-24))) return text;
        depth++;
      } else if (ch === ";" && depth <= 0) return text;
      text += ch;
    }
  }
  return text;
}

/** The entries of a list, each on one line. */
const entries = (list: string): string[] => splitGoTopLevel(list).filter((e) => e !== "").map(onOneLine);
const onOneLine = (text: string): string => (text.includes("\n") ? text.replace(/\s*\n\s*/g, " ") : text);

/** What follows a name: the lists of the signature whose parameters open at `open`; null where they never close. */
function listsAt(text: string, open: number): Pick<GoSignature, "params" | "paramText" | "results"> | null {
  const close = matchingClose(text, open);
  if (close < 0) return null;
  const paramText = text.slice(open + 1, close);
  return { params: entries(paramText), paramText, results: goResultTypes(text.slice(close + 1)).map(onOneLine) };
}

const FUNC = /^\s*func\s+(?=[^\s[{])/;
const NAME = new RegExp(String.raw`\s*(${GO_NAME})\s*`, "y");
const BARE_NAME = new RegExp(String.raw`^${GO_NAME}$`);

/**
 * The signature of the `func` declared at `lines[i]` (0-based). With `name`, of the declaration of that name, which a line
 * holding two may write second. Null for a line that declares none, and for one whose parameter list never closes.
 */
export function goSignature(lines: readonly string[], i: number, name?: string): GoSignature | null {
  const line = lines[i];
  if (line === undefined || !FUNC.test(line)) return null;
  const first = signatureFrom(lines, i, 0);
  if (name === undefined || first?.name === name || line.indexOf("func", line.indexOf("func") + 4) < 0) return first;
  const second = new RegExp(`\\bfunc\\s+(?:\\([^()]*\\)\\s*)?${escapeRegex(name)}\\s*[[(]`).exec(line);
  return second ? signatureFrom(lines, i, second.index) : first;
}

/** What stands before the name of a `func`, from the keyword on. */
const BEFORE_NAME = /\bfunc\s+(?:\([^()]*\)\s*)?$/;

/** `goSignature` of the declaration whose name starts at `nameColumn` of `lines[i]`; of the line's first where no `func` stands before it. */
export function goSignatureNamedAt(lines: readonly string[], i: number, nameColumn: number): GoSignature | null {
  const start = nameColumn < 0 ? -1 : (lines[i] ?? "").slice(0, nameColumn).search(BEFORE_NAME);
  return start > 0 ? signatureFrom(lines, i, start) : goSignature(lines, i);
}

function signatureFrom(lines: readonly string[], i: number, column: number): GoSignature | null {
  const text = declarationText(lines, i, column);
  let at = FUNC.exec(text)?.[0].length ?? -1;
  if (at < 0) return null;
  const method = text[at] === "(";
  let receiverParams = "";
  if (method) {
    const open = at;
    at = matchingClose(text, at) + 1;
    if (at <= 0) return null;
    receiverParams = /\[([^\]]*)\]/.exec(text.slice(open, at))?.[1] ?? "";
  }
  NAME.lastIndex = at;
  const name = NAME.exec(text)?.[1];
  if (!name) return null;
  at = NAME.lastIndex;
  let typeParams = "";
  if (text[at] === "[") {
    const close = matchingClose(text, at);
    if (close < 0) return null;
    typeParams = text.slice(at + 1, close);
    at = close + 1;
    while (/\s/.test(text[at] ?? "")) at++;
  }
  if (text[at] !== "(") return null;
  const lists = listsAt(text, at);
  return lists && { name, method, receiverParams, typeParams, ...lists, endLine: i + text.split("\n").length - 1 };
}

/** The parameters, as written, of the function literal whose `func` stands at `column` of `lines[i]`. */
export function goLiteralParamList(lines: readonly string[], i: number, column: number): string[] {
  const text = declarationText(lines, i, column);
  const open = text.indexOf("(");
  return (open < 0 ? null : listsAt(text, open))?.params ?? [];
}

/** The lists of an interface's method, `spec` its text from the name on (`Find(id int) (*Club, error)`). */
export function goMethodSpecLists(spec: string): { params: string[]; results: string[] } {
  const text = declarationText([spec], 0, 0);
  const open = text.indexOf("(");
  return (open < 0 ? null : listsAt(text, open)) ?? { params: [], results: [] };
}

/** The result a function's return type states: the first that is not `error`, as written. */
export function goStatedResult(results: readonly string[]): string | null {
  return results.find((t) => stripTypeModifiers(t, "go") !== "error") ?? results[0] ?? null;
}

export function parseGoParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim();
  if (!trimmed) return null;
  // Bare type: an anonymous parameter (`func(int)`, an interface's method).
  if (!namesGoEntry(trimmed)) return { name: "_", type: stripTypeModifiers(trimmed, "go"), defaultValue: null };
  // Everything after the name is the type: `ch chan int`, `f func(T) error`.
  const tokens = trimmed.split(/\s+/);
  return { name: tokens[0]!, type: stripTypeModifiers(tokens.slice(1).join(" "), "go"), defaultValue: null };
}

/**
 * The parameters of a list with Go's grouping rule: in `(a, b *Club, id int)` the bare `a` shares the type written after
 * it, which an entry read alone cannot tell from an anonymous parameter of type `a`.
 */
export function groupedParams(raw: readonly string[], parseParam: ParamParser): ParamInfo[] {
  const parsed = raw.map((r) => parseParam(r)).filter((p): p is ParamInfo => p !== null);
  if (parsed.length !== raw.length || !raw.some(namesGoEntry)) return parsed;
  let pendingType: string | null = null;
  for (let i = raw.length - 1; i >= 0; i--) {
    const token = raw[i]!.trim();
    if (BARE_NAME.test(token)) parsed[i] = { name: token, type: pendingType, defaultValue: null };
    else pendingType = parsed[i]!.type;
  }
  return parsed;
}
