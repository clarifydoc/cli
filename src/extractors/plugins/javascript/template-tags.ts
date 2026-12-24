import { escapeRegex } from "../shared/path-utils.js";
import { CODE, readTemplates, type TemplateSpans } from "./literal-spans.js";
import { readOwnNames, type NameRead } from "./own-names.js";

/**
 * Which template literals hand their interpolated values over apart from their
 * text. A tag is called with the text pieces and the values as separate
 * arguments, so `` sql`… ${id}` ``, `` prisma.$queryRaw`… ${id}` `` and
 * `` getSql()`… ${id}` `` send `id` as a bound parameter: the statement is a
 * parameterized one. A few tags put the text back together instead
 * (`String.raw`, `dedent`): those bind nothing.
 */

/** Tags and helpers whose result is the text with the values written into it: `String.raw`, a query client's `raw`, the indentation helpers. */
const JOINS_TEXT = /^(?:raw|(?:de|out|en|un|re)dent|stripIndents?|oneLine\w*|(?:comma|inline)Lists\w*|codeBlock|\$(?:query|execute)RawUnsafe)$/;

/**
 * Packages whose tags do so: the indentation helpers, tags that only please an
 * editor, and Mosaic's `sql`, which builds an expression's text (its strings
 * are SQL) that is sent as one query string.
 */
const JOINS_TEXT_PACKAGES = ["dedent", "ts-dedent", "string-dedent", "outdent", "endent", "common-tags", "noop-tag", "fake-tag", "@uwdata/mosaic-sql", "@uwdata/vgplot"];

/** Such a package being imported or required. */
const JOINS_TEXT_IMPORT = new RegExp(`(?:\\bfrom\\s*|\\(\\s*)(["'])(?:${JOINS_TEXT_PACKAGES.map(escapeRegex).join("|")})(?:/[^"'\\n]*)?\\1`, "g");

/** How far before the package's name the names it is bound to are looked for. */
const MAX_IMPORT_CHARS = 2_000;

/** Words before a backtick that are syntax, not a tag. */
const NOT_A_TAG = new Set([
  "return", "await", "yield", "typeof", "void", "delete", "throw", "new", "case", "default", "in", "of", "instanceof",
  "do", "else", "extends", "if", "while", "for", "switch", "with", "catch", "as", "satisfies",
]);

/** How far back the opening `<` of a tag's type arguments is looked for, in steps (a bracketed group is one). */
const MAX_TYPE_ARGUMENT_STEPS = 1_000;

/**
 * The value a hole splices into the text whatever the tag: `${sql.raw(order)}`, `${Prisma.raw(name)}`,
 * `${sql.unsafe(where)}`, Kysely's `${sql.lit(value)}`, `${names.map(sql.raw)}`. A literal argument is text the code wrote.
 */
const SPLICED_VALUE = /(?<![\w$])(?:(?:raw|unsafe|lit)\s*(?:<[^<>()]*>\s*)?\((?!\s*(["'`])[^"'`$\n]*\1\s*\))|(?:sql|SQL|Prisma)\s*\.\s*(?:raw|unsafe)\s*[),])/g;

/** A function written to be a tag, or `String.raw`: the text pieces, then the values as a rest parameter. */
const TAG_FUNCTION = /\bTemplateStringsArray\b|\bString\s*\.\s*raw\b|\(\s*[\w$]+\s*(?::[^(),]*)?,\s*\.\.\./g;

/** What a value is read from: `String.raw`, `postgres(url)`, `await getSql()`. */
const VALUE_PATH = /(?:(?:await|new)\s+)*([\w$]+(?:\s*(?:\?\s*)?\.\s*[\w$]+)*)\s*(?:<[^<>()]*>\s*)?(\(?)/y;

/** How many names are followed from one to the next. */
const MAX_NAME_STEPS = 50;

/** One name of a tag: `sql` and `db` of `db.sql`; `called` where the tag is what a call gives (`getSql()`). */
interface TagName {
  name: string;
  called: boolean;
}

/** The `<` of the type arguments that close at `close`, or -1: a comparison, an arrow, an element's tag. */
function typeArgumentsOpen(source: string, close: number, openerOf: ReadonlyMap<number, number>): number {
  // `=> \`…\``, `<br/>`
  if (source[close - 1] === "=" || source[close - 1] === "/") return -1;
  let depth = 1;
  let k = close - 1;
  for (let step = 0; k >= 0 && step < MAX_TYPE_ARGUMENT_STEPS; step++) {
    const c = source[k]!;
    if (c === ")" || c === "]" || c === "}") k = openerOf.get(k) ?? -1;
    else if (c === '"' || c === "'") k = source.lastIndexOf(c, k - 1);
    else if (c === ">" && source[k - 1] === "=") k--;
    else if (c === ">") depth++;
    else if (c === "<" && --depth === 0) return source[k + 1] === "/" ? -1 : k;
    else if (c === "(" || c === "[" || c === "{" || c === ";" || c === "=" || c === "`") return -1;
    if (k < 0) return -1;
    k--;
  }
  return -1;
}

/**
 * The names of the tag whose last character is at `end`, last one first
 * (`db.sql` → `sql`, `db`; `getSql()` → `getSql`), or null when what stands
 * there is no tag: an operator, a keyword, an opening bracket.
 */
function tagNames(source: string, end: number, openerOf: ReadonlyMap<number, number>): TagName[] | null {
  const names: TagName[] = [];
  let called = false;
  let k = end;
  while (k >= 0) {
    const c = source[k]!;
    if (/\s/.test(c)) k--;
    // `sql!`…``: the assertion says nothing about the tag. A bare `!` negates.
    else if (c === "!" && /[\w$)\]>]/.test(source[k - 1] ?? "")) k--;
    else if (c === ">") {
      const open = typeArgumentsOpen(source, k, openerOf);
      if (open < 1 || !/[\w$)]/.test(source[open - 1]!)) break;
      k = open - 1;
    } else if (c === ")") {
      const open = openerOf.get(k);
      if (open === undefined) break;
      let before = open - 1;
      while (before >= 0 && /\s/.test(source[before]!)) before--;
      // `(sql)`…``, `(String.raw as Tag)`…``: any name written inside may be the tag.
      if (before < 0 || !/[\w$)>\]!]/.test(source[before]!)) {
        for (const m of source.slice(open, k).matchAll(/([\w$]+)\s*(\(?)/g)) names.push({ name: m[1]!, called: m[2] !== "" });
        break;
      }
      k = before;
      called = true;
    } else if (/[\w$]/.test(c)) {
      const to = k + 1;
      while (k >= 0 && /[\w$]/.test(source[k]!)) k--;
      const word = source.slice(k + 1, to);
      if (source[k] === "#") k--;
      while (k >= 0 && /\s/.test(source[k]!)) k--;
      const member = source[k] === ".";
      if (!member && (NOT_A_TAG.has(word) || /^\d/.test(word))) break;
      names.push({ name: word, called });
      called = false;
      if (!member) break;
      k--;
      if (source[k] === "?") k--;
    } else break;
  }
  return names.length > 0 ? names : null;
}

/** Whether any of `positions`, ascending, stands in `[from, to)` (binary search). */
function anyWithin(positions: readonly number[], from: number, to: number): boolean {
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (positions[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < positions.length && positions[lo]! < to;
}

/** What a file's own names say about its templates. */
interface TemplateNames {
  /**
   * Whether a tag may write the values into its text: another name for one that does (`const sql = String.raw`,
   * `import sql from "dedent"`, `{ stripIndent as sql }`), or a tag function of the file's own, however it is written:
   * its body is not judged. A called name (`getSql()`) is one where that function hands such a tag out.
   */
  joins(tag: TagName): boolean;
  /**
   * Whether the code of a hole splices text in as written: `sql.raw(order)` there, or a name of the file that may hold
   * or return one (`const order = asc ? sql.raw(by) : none`, `parts.push(sql.raw(by))`, a fragment with such a hole).
   */
  splices(from: number, to: number): boolean;
}

/** The {@link TemplateNames} of a source. Each name is looked up once. */
function readTemplateNames(source: string, spans: TemplateSpans): TemplateNames {
  const own = readOwnNames(source, spans);
  const inCode = (pattern: RegExp): number[] => [...source.matchAll(pattern)].map((m) => m.index).filter((at) => spans.kinds[at] === CODE);
  const splicedAt = inCode(SPLICED_VALUE);
  const tagFunctionAt = inCode(TAG_FUNCTION);

  const joining = new Set<string>();
  for (const at of inCode(JOINS_TEXT_IMPORT)) {
    const head = source.slice(Math.max(0, at - MAX_IMPORT_CHARS), at);
    const from = Math.max(...(source[at] === "(" ? ["const", "let", "var"] : ["import", "export"]).map((word) => head.lastIndexOf(word)));
    if (from >= 0) for (const name of head.slice(from).match(/[\w$]+/g) ?? []) joining.add(name);
  }
  for (const m of source.matchAll(/(?<![\w$])([\w$]+)(?:\s+as\s+|\s*:\s*)([\w$]+)/g)) {
    if (JOINS_TEXT.test(m[1]!) && spans.kinds[m.index] === CODE) joining.add(m[2]!);
  }

  const joins = new Map<string, boolean>();
  const joinsText = ({ name, called }: TagName, step: number): boolean => {
    if (JOINS_TEXT.test(name) || joining.has(name) || step > MAX_NAME_STEPS) return true;
    const key = called ? `${name}()` : name;
    const known = joins.get(key);
    if (known !== undefined) return known;
    joins.set(key, false); // a name given its own value says nothing
    const found = own.valuesOf(name).some((value) => {
      if (anyWithin(tagFunctionAt, value.from, value.to)) return true;
      if (value.kind === "function") return !called;
      if (value.kind === "getter") return false;
      const at = own.startOf(value);
      VALUE_PATH.lastIndex = at;
      const path = spans.kinds[at] === CODE ? VALUE_PATH.exec(source) : null;
      if (!path) return false;
      const parts = path[1]!.split(/[\s?.]+/);
      return parts.some((part) => JOINS_TEXT.test(part) || joining.has(part)) || joinsText({ name: parts.at(-1)!, called: path[2] !== "" }, step + 1);
    });
    joins.set(key, found);
    return found;
  };

  const splices = new Map<string, boolean>();
  const holdsSpliced = (read: NameRead, step: number): boolean => {
    if (step > MAX_NAME_STEPS) return true;
    const key = `${read.own ? "this." : read.member ? "." : ""}${read.name}${read.opened ? "." : ""}`;
    const known = splices.get(key);
    if (known !== undefined) return known;
    splices.set(key, false);
    const found = own.valuesOf(read.name).some((value) => {
      if (value.kind === "function") return !read.opened && anyWithin(splicedAt, value.from, value.to);
      if (value.kind === "getter") return anyWithin(splicedAt, value.from, value.to);
      // `{ order: … }` is read through the object that holds it.
      if (value.kind === "property" || (value.dotted ? !read.member : read.member && !read.own)) return false;
      // What an awaited query gives is rows, not text.
      if (/^await\b/.test(source.slice(own.startOf(value), own.startOf(value) + 6))) return false;
      return anyWithin(splicedAt, value.from, value.to) || own.namesIn(value.from, value.to, true).some((name) => holdsSpliced(name, step + 1));
    });
    splices.set(key, found);
    return found;
  };

  return {
    joins: (tag) => joinsText(tag, 0),
    splices: (from, to) => anyWithin(splicedAt, from, to) || (splicedAt.length > 0 && own.namesIn(from, to).some((name) => holdsSpliced(name, 0))),
  };
}

/**
 * The plugin's `securityBoundTemplate`: whether an offset of the source is text
 * of a template whose tag takes the values apart from it. False wherever that
 * is not certain: no tag, a tag that joins text, one the file writes itself, a
 * hole that splices raw text (`${sql.raw(order)}`, or a name holding it).
 */
export function jsBoundTemplateAt(source: string): (offset: number) => boolean {
  const spans = readTemplates(source);
  let holesOf: Map<number, Hole[]> | undefined;
  const judged = new Map<number, boolean>();
  let own: TemplateNames | undefined;

  const judge = (open: number): boolean => {
    const names = tagNames(source, spans.codeBefore.get(open) ?? -1, spans.openerOf);
    if (!names || names.some(({ name }) => JOINS_TEXT.test(name))) return false;
    const file = (own ??= readTemplateNames(source, spans));
    if (names.some((name) => file.joins(name))) return false;
    holesOf ??= readHoles(spans);
    return !(holesOf.get(open) ?? []).some(({ from, to }) => file.splices(from, to));
  };

  return (offset) => {
    const open = templateAt(spans, offset);
    if (open < 0) return false;
    let bound = judged.get(open);
    if (bound === undefined) judged.set(open, (bound = judge(open)));
    return bound;
  };
}

/** The opening backtick of the template whose text holds `offset`, or -1 (binary search). */
function templateAt({ texts }: TemplateSpans, offset: number): number {
  let lo = 0;
  let hi = texts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const text = texts[mid]!;
    if (offset < text.from) hi = mid - 1;
    else if (offset >= text.to) lo = mid + 1;
    else return text.open;
  }
  return -1;
}

/** The code of one `${…}`, `to` exclusive. */
interface Hole {
  from: number;
  to: number;
}

/** Each template's holes: what stands between two runs of its text. */
function readHoles({ texts }: TemplateSpans): Map<number, Hole[]> {
  const holes = new Map<number, Hole[]>();
  const lastEnd = new Map<number, number>();
  for (const { from, to, open } of texts) {
    const end = lastEnd.get(open);
    if (end !== undefined) {
      const hole = { from: end, to: from - 1 };
      const of = holes.get(open);
      if (of) of.push(hole);
      else holes.set(open, [hole]);
    }
    lastEnd.set(open, to);
  }
  return holes;
}
