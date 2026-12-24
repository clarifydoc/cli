import type { FunctionInfo } from "../../../types/analysis.js";
import { isBuiltinType } from "../../shared/builtin-types.js";
import { matchingParen, splitTopLevelCommas } from "../shared/text-scan.js";
import { readVbType, splitGeneric } from "./request-schema.js";
import { bodyStart, continuesStatement } from "./with-blocks.js";

/**
 * The declared type of an object as a procedure writes it, read from the one file: what `With mSquads(0)`,
 * `With Build()` or `With other.Captain` names.
 *
 *   Private mSquads(3) As Club           ← `mSquads(0)` is a Club
 *   Function Build() As Club             ← so is `Build()`, and `Build().Captain` what `Captain` is declared as
 *
 * An expression goes through locals and parameters, then the members of the class around the procedure, then the class
 * names of the file. Whatever the file does not state (a member of a class of another file, a call without `As`, a name
 * declared twice with two types) has no type: null, never a guess. Lines are handed in with strings and comments blanked.
 */
export interface ObjectTypes {
  /** The type of `expression` as written (`League.Club`, `List(Of Club)`), or null when the file does not state it. */
  typeOf(expression: string): string | null;
  /** The expression is the procedure's own instance, or in a VB6 class or form module a value of the class the file is. */
  isOwn(expression: string): boolean;
  /**
   * The class to look a member of `expression` up in by its name, one an `Imports` renames under its own; null in VB6, whose
   * types the linker does not read, and for a type parameter, whose members its constraint has.
   */
  subjectType(expression: string): string | null;
  /** `expression` names a type of the file (`Garage`, `Garage.Bay`) that is not seen to hold `member`: a nested type, or one another part of it declares. */
  isTypeWithout(expression: string, member: string): boolean;
}

/** What a name is declared as. */
interface Declared {
  type: string | null;
  /** A function or a property: the argument list after its name is the call's own, not an index into the value. */
  call?: "bare" | "takes arguments";
  /** Without a stated type: the expression it is given, or whose items it runs through. */
  from?: { expression: string; item: boolean };
}
type Names = Map<string, Declared>;

const ME = /^(?:Me|MyClass)$/i;
/** Collections whose index gives an item, by their last name segment (a keyed one's last type argument is the item). */
const INDEXED = /^(?:List|IList|IReadOnlyList|Collection|ReadOnlyCollection|ObservableCollection|BindingList|Dictionary|IDictionary|IReadOnlyDictionary|ConcurrentDictionary|SortedDictionary|SortedList)$/i;
/** Collections a `For Each` runs through item by item. */
const ITERATED = /^(?:List|IList|IReadOnlyList|Collection|ReadOnlyCollection|ObservableCollection|BindingList|IEnumerable|ICollection|IReadOnlyCollection|HashSet|ISet|SortedSet|Queue|Stack|LinkedList)$/i;

/** The lower-cased last segment of a type as written, less its arguments (`League.Squad` → `squad`). */
function typeLeaf(type: string): string {
  const name = type.replace(/[(?].*$/s, "");
  return name.slice(name.lastIndexOf(".") + 1).toLowerCase();
}

/** The type of one item of an array or a generic collection the pattern lists, else null. */
function itemType(type: string | null, collections: RegExp): string | null {
  if (!type) return null;
  const { name, args, array } = splitGeneric(type);
  if (array) return name;
  return collections.test(typeLeaf(type)) ? args.at(-1) ?? null : null;
}

/** One declarator (`mPeer As Squad`, `peers(3) As New Squad`, `c = Build()`), or null when it is none. */
function readDeclarator(text: string): { name: string; declared: Declared } | null {
  const head = /^\s*(?:(?:WithEvents|ByVal|ByRef|Optional|ParamArray)\s+)*([A-Za-z_]\w*)[$%&!#@]?\s*/i.exec(text);
  if (!head) return null;
  let at = head[0].length;
  const array = text[at] === "(";
  if (array) {
    const close = matchingParen(text, at);
    if (close < 0) return null;
    at = close + 1;
  }
  const name = head[1]!.toLowerCase();
  const as = /^\s*As\s+(New\s+)?/i.exec(text.slice(at));
  if (as) {
    const read = readVbType(text, at + as[0].length)?.type ?? null;
    // `As New Squad()`: the parentheses are the constructor's.
    const type = read && as[1] ? read.replace(/\(\s*\)$/, "") : read;
    return { name, declared: { type: type && array ? `${type}()` : type } };
  }
  const given = array ? null : /^\s*=(.*)$/s.exec(text.slice(at));
  return { name, declared: { type: null, ...(given ? { from: { expression: given[1]!, item: false } } : {}) } };
}

/** Adds a name; one declared again with another type has none. */
function declare(out: Names, name: string, declared: Declared): void {
  const had = out.get(name);
  if (!had) out.set(name, declared);
  else if (had.type?.toLowerCase() !== declared.type?.toLowerCase() || had.from?.expression !== declared.from?.expression) out.set(name, { type: null });
}

/** Adds the names of a declarator list; in VB.NET `Dim a, b As Club` types both. */
function declareList(out: Names, list: string, shareType: boolean): void {
  let next: string | null = null;
  for (const text of splitTopLevelCommas(list).reverse()) {
    const read = readDeclarator(text);
    if (!read) continue;
    const { name, declared } = read;
    if (declared.type) next = declared.type;
    else if (shareType && !declared.from) declared.type = next;
    declare(out, name, declared);
  }
}

/** A statement that declares locals (`Dim a, b(3) As Long`, `Static n`, `Const k = 1`); statements after a `:` are read apart. */
export const DECLARES = /^\s*(?:Dim|Static|Const)\s+(.*)$/i;
const BLOCK_DECLARES = /^\s*(?:Using|Catch)\s+(.*)$/i;
const FOR_EACH = /^\s*For\s+Each\s+([A-Za-z_]\w*)\b(.*?)\sIn\s(.*)$/i;
/** The names a query binds (`From club In clubs`), hidden behind which no field of the name is read; `As` types one. */
const QUERY_BINDS = /\b(?:From|Join|Aggregate)\s+([A-Za-z_]\w*)(\s+As\s+[\w.]+)?\s+In\b/gi;

/** The parameters and locals of a procedure, those of a lambda or a query in it included. */
function localNames(code: readonly string[], fn: FunctionInfo, shareType: boolean): Names {
  const out: Names = new Map();
  for (const p of fn.params) out.set(p.name.toLowerCase(), { type: p.type });
  for (let n = bodyStart(code, fn); n <= Math.min(fn.endLine, code.length); n++) {
    const line = code[n - 1] ?? "";
    for (const m of line.matchAll(/\b(?:Sub|Function)\s*\(/gi)) {
      const open = m.index! + m[0].length - 1;
      const close = matchingParen(line, open);
      if (close > open) for (const p of splitTopLevelCommas(line.slice(open + 1, close))) declareList(out, p, false);
    }
    for (const m of line.matchAll(QUERY_BINDS)) declareList(out, m[1]! + (m[2] ?? ""), false);
    for (const part of line.split(/:(?!=)/)) {
      const list = (DECLARES.exec(part) ?? BLOCK_DECLARES.exec(part))?.[1];
      if (list !== undefined) declareList(out, list, shareType);
      const each = FOR_EACH.exec(part);
      if (!each) continue;
      const name = each[1]!.toLowerCase();
      if (/^\s*As\s/i.test(each[2]!)) declareList(out, name + each[2]!, false);
      else if (!out.has(name)) out.set(name, { type: null, from: { expression: each[3]!, item: true } });
    }
  }
  return out;
}

const SETS = /\bSet\s+([A-Za-z_]\w*)\s*=\s*([^:]*)/gi;

/** What a VB6 or VBScript procedure sets each name to (`Set s = New Squad`), `Nothing` left out. */
function objectsSet(code: readonly string[], fn: FunctionInfo): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (let n = fn.line; n <= Math.min(fn.endLine, code.length); n++) {
    for (const m of (code[n - 1] ?? "").matchAll(SETS)) {
      const value = m[2]!.trim();
      if (/^Nothing$/i.test(value)) continue;
      const name = m[1]!.toLowerCase();
      const had = out.get(name);
      if (had) had.push(value);
      else out.set(name, [value]);
    }
  }
  return out;
}

/** The names a file renames by an import (`Imports M = League.Match`), with what each stands for. */
const RENAMES = /^\s*Imports\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w.]*)/i;
/** The type parameters a type or a procedure declares after its name (`Class Squad(Of TPlayer As Player)`). */
const TYPE_PARAMETERS = /\b(?:Class|Structure|Interface|Sub|Function)\s+\w+\s*\(\s*Of\s+((?:[^()]|\([^()]*\))*)\)/i;

const TYPE_HEADER = /^\s*(?:<[^>]*>\s*)*(?:(?:Public|Private|Friend|Protected|Partial|Shadows|MustInherit|NotInheritable|Default)\s+)*(?:Class|Structure|Module|Interface)\s+([A-Za-z_]\w*)/i;
const TYPE_END = /^\s*End\s+(?:Class|Structure|Module|Interface)\b/i;
const TYPE_END_ON_LINE = /:\s*End\s+(?:Class|Structure|Module|Interface)\b/i;

/**
 * The class, structure or module each line sits in, lower-cased, "" outside one (index = line - 1); `nested` holds the paths
 * its nested types may be written by (`Match.Kickoff`).
 */
function typeByLine(code: readonly string[]): { ownerAt: string[]; nested: Set<string> } {
  const open: string[] = [];
  const nested = new Set<string>();
  const ownerAt = code.map((line) => {
    if (TYPE_END.test(line)) return open.pop() ?? "";
    const name = TYPE_HEADER.exec(line)?.[1]?.toLowerCase();
    if (!name) return open[open.length - 1] ?? "";
    for (let from = open.length - 1; from >= 0; from--) nested.add([...open.slice(from), name].join("."));
    // `Class CupError : Inherits Exception : End Class` holds no other line.
    if (!TYPE_END_ON_LINE.test(line)) open.push(name);
    return name;
  });
  return { ownerAt, nested };
}

/** A function or a readable property, declared with or without a body. */
const VALUE_HEADER = /^\s*(?:<[^>]*>\s*)?(?:(?:Public|Private|Friend|Protected|Static|Shared|Overrides|Overridable|NotOverridable|MustOverride|Overloads|Shadows|Default|Partial|Async|Iterator|ReadOnly)\s+)*(?:Function|Property(?:\s+Get)?)\s+([A-Za-z_]\w*)[$%&!#@]?\s*/i;
/** How many lines a header may take before its parameter list closes. */
const MAX_HEADER_LINES = 60;

/** How many expressions are read to type one (`Set a = b`, `Set b = c`, …). */
const MAX_DEPTH = 40;

/** The function or property declared on line `n` (1-based), with the type it gives. */
function valueDeclaredAt(code: readonly string[], n: number): { name: string; declared: Declared } | null {
  let text = code[n - 1]!;
  const head = VALUE_HEADER.exec(text);
  if (!head) return null;
  const open = head[0].length;
  let close = -1;
  for (let next = n; ; next++) {
    close = text[open] === "(" ? matchingParen(text, open) : open - 1;
    if ((close >= 0 && !/\s_\s*$/.test(text)) || next >= code.length || next - n >= MAX_HEADER_LINES) break;
    text = `${text.replace(/\s_\s*$/, " ")} ${code[next]!}`;
  }
  if (close < 0) return null;
  const read = readDeclarator(`x ${text.slice(close + 1)}`);
  const takes = text.slice(open + 1, close).trim() !== "";
  return { name: head[1]!.toLowerCase(), declared: { type: read?.declared.type ?? null, call: takes ? "takes arguments" : "bare" } };
}

/**
 * A statement at module level that declares variables (`Private mGoals(10) As Long, mSize As Long`), with the list
 * after the keywords; a modifier or a keyword after them (`Private Sub`, `Public Default Property`) declares no variable.
 */
const MODULE_DECLARES = /^\s*(?:(?:Dim|Private|Public|Global|Friend|Protected|Shared|Static|ReadOnly)\s+(?=\S))+(?!(?:Dim|Private|Public|Global|Friend|Protected|Shared|Static|ReadOnly|Default|Overrides|Overridable|NotOverridable|MustOverride|Overloads|Shadows|Partial|Async|Iterator|WriteOnly|Custom|Sub|Function|Property|Declare|Type|Enum|Event|Const|Class|Module|Structure|Interface|Delegate|Operator|Implements)\b)(.*)$/i;
/** A user-defined type's block (`Private Type Lineup` … `End Type`), whose lines declare its fields. */
const TYPE_OPEN = /^\s*(?:(?:Public|Private|Friend)\s+)?Type\s+[A-Za-z_]/i;
const TYPE_CLOSE = /^\s*End\s+Type\b/i;

/** The declarator lists, each with its line (1-based), of the variables declared outside a file's procedures (`Private a As Long, b(3) As Long`); `onField` is handed each line of a `Type` block. */
export function moduleVariableLists(code: readonly string[], fns: readonly FunctionInfo[], onField?: (line: string) => void): Array<{ list: string; line: number }> {
  const inside = new Uint8Array(code.length + 1);
  for (const fn of fns) inside.fill(1, fn.line, Math.min(fn.endLine, code.length) + 1);
  const out: Array<{ list: string; line: number }> = [];
  let inType = false;
  for (let n = 1; n <= code.length; n++) {
    if (inside[n]) continue;
    let text = code[n - 1] ?? "";
    if (inType) {
      if (TYPE_CLOSE.test(text)) inType = false;
      else onField?.(text);
      continue;
    }
    if (TYPE_OPEN.test(text)) {
      inType = true;
      continue;
    }
    const line = n;
    // A declaration continued with ` _` reads on.
    while (continuesStatement(code, n + 1) && n < code.length && !inside[n + 1]) text = text.replace(/_\s*$/, " ") + (code[n++] ?? "");
    for (const part of text.split(/:(?!=)/)) {
      const list = MODULE_DECLARES.exec(part)?.[1];
      if (list !== undefined) out.push({ list, line });
    }
  }
  return out;
}

/**
 * Per procedure of a file, the reader of its objects' types (`ObjectTypes`). `moduleName` names a VB6 class or form module,
 * whose members are the file's; a VB.NET or VBScript file states its classes. A VB6 standard module (`.bas`) is no class.
 */
export function typeReaders(code: readonly string[], fns: readonly FunctionInfo[], filePath: string, moduleName: () => string): (fn: FunctionInfo) => ObjectTypes {
  const dialect = /\.(vbs?|bas)$/i.exec(filePath)?.[1]!.toLowerCase();
  const isClassModule = dialect === undefined;
  const net = dialect === "vb";
  let file: { own: string; ownerAt: string[]; nested: Set<string>; members: Map<string, Names>; renamed: Map<string, string>; parameters: Set<string> } | undefined;
  const read = (): NonNullable<typeof file> => {
    if (file) return file;
    const own = isClassModule ? moduleName().toLowerCase() : "";
    const { ownerAt, nested } = isClassModule ? { ownerAt: code.map(() => own), nested: new Set<string>() } : typeByLine(code);
    const members = new Map<string, Names>();
    const namesAt = (line: number): Names => {
      const owner = ownerAt[line - 1] ?? "";
      let names = members.get(owner);
      if (!names) members.set(owner, (names = new Map()));
      return names;
    };
    // A type of the file is one by its name without a member of its own too: it may hold nested ones.
    for (const owner of ownerAt) if (owner && !members.has(owner)) members.set(owner, new Map());
    for (const { list, line } of moduleVariableLists(code, fns)) declareList(namesAt(line), list, net);
    for (let n = 1; n <= code.length; n++) {
      const value = valueDeclaredAt(code, n);
      if (value) declare(namesAt(n), value.name, value.declared);
    }
    const renamed = new Map<string, string>();
    const parameters = new Set<string>();
    for (const line of code) {
      const alias = RENAMES.exec(line);
      if (alias) renamed.set(alias[1]!.toLowerCase(), alias[2]!);
      const generic = TYPE_PARAMETERS.exec(line)?.[1];
      if (generic) for (const p of splitTopLevelCommas(generic)) parameters.add((/^\s*(?:In\s+|Out\s+)?(\w+)/i.exec(p)?.[1] ?? "").toLowerCase());
    }
    return (file = { own, ownerAt, nested, members, renamed, parameters });
  };

  return (fn) => {
    let locals: Names | undefined;
    let set: Map<string, string[]> | undefined;
    const answers = new Map<string, string | null>();

    /** A type nested in one of the file's own (`Match.Kickoff`) by its own name; a qualified name else is kept whole. */
    const ownName = (type: string): string => (type.includes(".") && read().nested.has(type.toLowerCase()) ? type.slice(type.lastIndexOf(".") + 1) : type);

    /** The members of a type the file declares. A qualified VB.NET name (`Legacy.Club`) may be another namespace's. */
    const membersOf = (type: string): Names | undefined => {
      const name = net ? ownName(type) : type;
      return net && /^[^(]*\./.test(name) ? undefined : read().members.get(typeLeaf(name));
    };

    let depth = 0;
    const typeOf = (expression: string): string | null => {
      const key = expression.trim();
      const had = answers.get(key);
      if (had !== undefined) return had;
      if (depth >= MAX_DEPTH) return null;
      // A name given a value of itself has no type while it is being read.
      answers.set(key, null);
      depth++;
      const type = readType(key);
      depth--;
      answers.set(key, type);
      return type;
    };

    const typeOfDeclared = (name: string, d: Declared): string | null => {
      if (d.type && (net || !/^(?:Object|Variant)$/i.test(d.type))) return d.type;
      if (d.from) {
        const given = typeOf(d.from.expression);
        return d.from.item ? itemType(given, ITERATED) : given;
      }
      return net ? null : typeSet(name);
    };

    /** The one type of everything the procedure sets the name to, else null. */
    const typeSet = (name: string): string | null => {
      const values = (set ??= objectsSet(code, fn)).get(name);
      if (!values) return null;
      const types = new Set(values.map((v) => typeOf(v)?.toLowerCase()));
      return types.size === 1 ? typeOf(values[0]!) : null;
    };

    /** `New Club(…)`, `CType(x, Club)`, `(x)` or a name at the start of an expression: its type and where it ends. */
    const headOf = (text: string): { type: string | null; end: number } | null => {
      if (text.startsWith("(")) {
        const close = matchingParen(text, 0);
        return close < 0 ? null : { type: typeOf(text.slice(1, close)), end: close + 1 };
      }
      const made = /^New\s+(?!With\b)/i.exec(text);
      if (made) {
        const type = readVbType(text, made[0].length);
        if (!type) return null;
        const open = /^\s*\(/.exec(text.slice(type.end));
        const close = open ? matchingParen(text, type.end + open[0].length - 1) : type.end - 1;
        if (close < 0) return null;
        // An initializer ends the expression; `New Club() {…}` makes an array.
        const rest = text.slice(close + 1);
        return { type: /^\s*\{/.test(rest) ? null : type.type.replace(/\(\s*\)$/, ""), end: /^\s*(?:With|From)\b/i.test(rest) ? text.length : close + 1 };
      }
      const cast = /^(?:CType|DirectCast|TryCast)\s*\(/i.exec(text);
      if (cast) {
        const close = matchingParen(text, cast[0].length - 1);
        const args = splitTopLevelCommas(text.slice(cast[0].length, Math.max(close, 0)));
        return close < 0 || args.length !== 2 ? null : { type: readVbType(args[1]!, 0)?.type ?? null, end: close + 1 };
      }
      const name = /^[A-Za-z_]\w*/.exec(text)?.[0];
      if (!name) return null;
      const file = read();
      const owner = file.ownerAt[fn.line - 1] ?? "";
      if (ME.test(name)) return { type: owner || null, end: name.length };
      const lower = name.toLowerCase();
      const local = (locals ??= localNames(code, fn, net)).get(lower);
      if (local) return { type: typeOfDeclared(lower, local), end: name.length };
      const member = file.members.get(owner)?.get(lower);
      if (member) return afterMember(text, name.length, member);
      // A class by its name: its shared members, or a form's default instance.
      if (lower && (lower === file.own || (!isClassModule && file.members.has(lower)))) return { type: name, end: name.length };
      return { type: net ? null : typeSet(lower), end: name.length };
    };

    /** The type a member gives: a function's or property's argument list belongs to it. */
    const afterMember = (text: string, end: number, member: Declared): { type: string | null; end: number } => {
      const type = member.call ? member.type : typeOfDeclared("", member);
      const open = /^\s*\(/.exec(text.slice(end));
      if (!member.call || !open) return { type, end };
      const close = matchingParen(text, end + open[0].length - 1);
      if (close < 0) return { type: null, end };
      const empty = text.slice(end + open[0].length, close).trim() === "";
      return member.call === "bare" && !empty ? { type, end } : { type, end: close + 1 };
    };

    const readType = (text: string): string | null => {
      let at = headOf(text);
      while (at?.type && text.slice(at.end).trim() !== "") {
        const step: RegExpExecArray | null = /^\s*(?:\(|\.\s*([A-Za-z_]\w*))/.exec(text.slice(at.end));
        if (!step) return null;
        const next: number = at.end + step[0].length;
        if (step[1]) {
          const member: Declared | undefined = membersOf(at.type)?.get(step[1].toLowerCase());
          const path: string = `${at.type}.${step[1]}`;
          at = member ? afterMember(text, next, member) : read().nested.has(path.toLowerCase()) ? { type: path, end: next } : null;
        } else {
          const close = matchingParen(text, next - 1);
          at = close < 0 ? null : { type: itemType(at.type, INDEXED), end: close + 1 };
        }
      }
      return at?.type ?? null;
    };

    return {
      typeOf,
      isOwn: (expression) => {
        if (ME.test(expression.trim())) return true;
        const type = isClassModule ? typeOf(expression) : null;
        return type !== null && !type.includes("(") && typeLeaf(type) === read().own;
      },
      subjectType: (expression) => {
        const type = net || dialect === "vbs" ? typeOf(expression)?.replace(/\?$/, "") : null;
        if (!type || /\(\s*\)$/.test(type)) return null;
        const written = type.replace(/\(.*$/s, "").trim();
        const head = /^\w+/.exec(written)?.[0] ?? "";
        const renamed = net && !read().members.has(head.toLowerCase()) ? read().renamed.get(head.toLowerCase()) : undefined;
        const name = renamed ? renamed + written.slice(head.length) : written;
        const leaf = typeLeaf(name);
        if (isBuiltinType(leaf, "vb") || INDEXED.test(leaf) || ITERATED.test(leaf) || read().parameters.has(name.toLowerCase())) return null;
        return ownName(name);
      },
      isTypeWithout: (expression, member) => {
        const type = /^\w+(?:\.\w+)*$/.test(expression) ? typeOf(expression) : null;
        const path = expression.toLowerCase();
        if (type?.toLowerCase() !== path || (locals ??= localNames(code, fn, net)).has(path) || read().members.get(read().ownerAt[fn.line - 1] ?? "")?.has(path)) return false;
        return !membersOf(type)?.has(member.toLowerCase());
      },
    };
  };
}
