import type { NamespaceAliasInfo } from "../../../types/analysis.js";
import { blankStringLiterals } from "../shared/regex-base.js";

/** `namespace lib = home;`, `namespace standings = ::club::table;` — the alias and the namespace path as written. */
const NAMESPACE_ALIAS = /^\s*namespace\s+([A-Za-z_]\w*)\s*=\s*((?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)\s*;/;
const NAMESPACE_HEAD = /^\s*(?:inline\s+)?namespace\b(?:\s*([A-Za-z_][\w:]*))?/;

interface Scope {
  /** A namespace's name (`""` when anonymous); null for any other brace (a class, a function body, a block). */
  namespace: string | null;
  /** Aliases declared directly in this block (never a namespace), waiting for its closing line. */
  aliases?: NamespaceAliasInfo[];
}

/**
 * The namespace aliases a C++ file declares (`namespace fixtures = club::league_internal::fixtures;`), each with the named
 * namespace around it (`declaredIn`, where core looks the target up from, outwards) and, for one inside a function
 * body or block, the line that block closes on (`endLine`): the alias names the namespace there only. The target
 * stays as written; core resolves it against the namespaces the project declares.
 */
export function extractCppNamespaceAliases(lines: readonly string[]): NamespaceAliasInfo[] {
  if (!lines.some((l) => /\bnamespace\s+\w+\s*=/.test(l))) return [];
  const out: NamespaceAliasInfo[] = [];
  const stack: Scope[] = [];
  let pending: string | null | undefined;
  let comment = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (comment) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      line = " ".repeat(end + 2) + line.slice(end + 2);
      comment = false;
    }
    line = blankStringLiterals(line.replace(/\/\*.*?\*\//g, (c) => " ".repeat(c.length)), ["//"]);
    const open = line.indexOf("/*");
    if (open >= 0) { line = line.slice(0, open); comment = true; }
    if (/^\s*#/.test(line)) continue;

    const alias = NAMESPACE_ALIAS.exec(line);
    if (alias) {
      const named = stack.filter((s) => s.namespace).map((s) => s.namespace!);
      const row: NamespaceAliasInfo = { name: alias[1]!, target: alias[2]!.replace(/\s+/g, ""), line: i + 1 };
      if (named.length > 0) row.declaredIn = named.join("::");
      out.push(row);
      const inner = stack.at(-1);
      if (inner && inner.namespace === null) (inner.aliases ??= []).push(row);
    }
    const head = alias ? null : NAMESPACE_HEAD.exec(line);
    let at = 0;
    if (head) {
      pending = head[1] ?? "";
      at = head.index + head[0].length;
    }
    for (let k = at; k < line.length; k++) {
      const ch = line[k];
      if (ch === "{") {
        stack.push({ namespace: pending === undefined ? null : pending });
        pending = undefined;
      } else if (ch === "}") {
        for (const a of stack.pop()?.aliases ?? []) a.endLine = i + 1;
      } else if (ch === ";" && pending !== undefined) pending = undefined;
    }
  }
  return out;
}

/** The token a namespace body scan stops at: a brace, the end of a statement or head, or the `namespace` keyword. */
const NAMESPACE_TOKEN = /[{};=]|\bnamespace\b/g;
/** The name after `namespace` (`league`, C++17 `league::pitch`, C++20 `league::inline pitch`), from where the keyword ends. */
const NAMESPACE_NAME = /\s*((?:inline\s+)?[A-Za-z_]\w*(?:\s*::\s*(?:inline\s+)?[A-Za-z_]\w*)*)/y;
/**
 * A statement that only forward-declares a type, whitespace runs read as one space and the `;` cut off:
 * `class Bench`, `template <class T, class A = Alloc<T>> class Locker`, `struct [[deprecated]] Seat`,
 * `enum class Colour : int`.
 */
const FORWARD_DECLARATION = /^(?:template ?<[^;{}]*> ?)?(?:class|struct|union|enum(?: class| struct)?) (?:\[\[[^\]]*\]\] ?)*(?:[A-Z][A-Z0-9_]* )?[A-Za-z_]\w*(?: ?: ?[\w:]+(?: [\w:]+)*)?$/;

/** One open brace of a namespace body scan. */
interface BodyScope {
  /** The namespace path the brace opens (`""` for an anonymous one), or null for any other brace. */
  path: string | null;
  /** Whether the body holds anything but forward declarations of types and namespace bodies that hold nothing else. */
  content: boolean;
}

/**
 * Every named namespace a C++ file opens a body of that holds more than forward declarations, as its full path
 * (`league`, `league::pitch`), each once in the order first opened: every head of a line counts
 * (`namespace league { namespace pitch {` opens both), and so does a body holding nothing but a using-declaration or
 * alias (`namespace kit { using motors::Car; }`). A body holding nothing but forward declarations (`namespace kit {
 * class Bench; }`, the usual way a header names a library's class without including it), or nothing at all, states
 * nothing of whose namespace it is and is left out; a body holding only such bodies too. A using-directive and a
 * namespace alias open none; an anonymous namespace adds no name to the paths inside it.
 */
export function extractCppNamespaceBodies(lines: readonly string[]): string[] {
  if (!lines.some((l) => l.includes("namespace"))) return [];
  /** Each named path in the order first opened, with whether some body of it holds content. */
  const opened = new Map<string, boolean>();
  const stack: BodyScope[] = [];
  let pending: string | null = null;
  /** The statement text read since the last brace or `;`. */
  let statement = "";
  let comment = false;
  const holdContent = (): void => {
    const top = stack.at(-1);
    if (top && top.path !== null) top.content = true;
  };
  for (const raw of lines) {
    let line = raw;
    if (comment) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      line = " ".repeat(end + 2) + line.slice(end + 2);
      comment = false;
    }
    line = blankStringLiterals(line.replace(/\/\*.*?\*\//g, (c) => " ".repeat(c.length)), ["//"]);
    const open = line.indexOf("/*");
    if (open >= 0) { line = line.slice(0, open); comment = true; }
    const slash = line.indexOf("//");
    if (slash >= 0) line = line.slice(0, slash);
    if (/^\s*#/.test(line)) continue;
    NAMESPACE_TOKEN.lastIndex = 0;
    let read = 0;
    for (let m = NAMESPACE_TOKEN.exec(line); m; m = NAMESPACE_TOKEN.exec(line)) {
      const token = m[0];
      statement += ` ${line.slice(read, m.index)}`;
      read = m.index + token.length;
      if (token === "{") {
        if (pending === null) holdContent();
        stack.push({ path: pending, content: false });
        if (pending && !opened.has(pending)) opened.set(pending, false);
        pending = null;
        statement = "";
      } else if (token === "}") {
        const closed = stack.pop();
        if (closed?.path !== null && closed?.content) {
          if (closed.path) opened.set(closed.path, true);
          holdContent();
        }
        statement = "";
      } else if (token === ";") {
        const text = statement.replace(/\s+/g, " ").trim();
        if (text && !FORWARD_DECLARATION.test(text)) holdContent();
        pending = null;
        statement = "";
      } else if (token === "=") {
        pending = null;
        statement += token;
      } else if (!/\busing\s*$/.test(line.slice(Math.max(0, m.index - 16), m.index))) {
        NAMESPACE_NAME.lastIndex = m.index + token.length;
        const name = NAMESPACE_NAME.exec(line);
        const written = name ? name[1]!.replace(/\binline\s+/g, "").replace(/\s+/g, "") : "";
        const around = stack.filter((s) => !!s.path).at(-1)?.path;
        pending = around && written ? `${around}::${written}` : written || (around ?? "");
        statement += token;
        if (name) {
          NAMESPACE_TOKEN.lastIndex = NAMESPACE_NAME.lastIndex;
          statement += name[0];
          read = NAMESPACE_NAME.lastIndex;
        }
      } else {
        statement += token;
      }
    }
    statement += ` ${line.slice(read)}`;
  }
  return [...opened].filter(([, content]) => content).map(([path]) => path);
}
