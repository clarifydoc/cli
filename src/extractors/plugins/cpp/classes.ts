import type { ClassInfo, FunctionInfo } from "../../../types/analysis.js";
import type { ParsedClassHead } from "../../../types/language-plugin.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import {
  blankStringLiterals,
  extractClassesWithSpec,
  extractParamsFromDeclaration,
  isControlFlowKeyword,
  type RegexLangSpec,
} from "../shared/regex-base.js";
import { nameOpening } from "./arg-count.js";
import { compilerView } from "../shared/preprocessor-branches.js";
import { stripAngleGroups, statePathIds, escapeRegex, stripTypeArguments } from "../shared/path-utils.js";

/**
 * What may stand between `class` and the class's name: an all-caps export macro (`CLUB_API`, `Q_DECL_EXPORT`),
 * `__declspec(…)`, `__attribute__((…))`, `alignas(…)`, `[[…]]` — each only when a name, or another all-caps macro and
 * then a name, follows it (`class CLUB_LOCKABLE CLUB_WARN_UNUSED Garage {`), so `class URL {` is still `URL`.
 */
const CLASS_ATTRIBUTES = String.raw`(?:(?:[A-Z][A-Z0-9_]+(?:\s*\([^()]*\))?|__declspec\s*\([^()]*\)|__attribute__\s*\(\((?:[^()]|\([^()]*\))*\)\)|alignas\s*\([^()]*\)|\[\[[^\]]*\]\])\s+(?=[A-Za-z_]\w*\s*(?:final\b|[:{;]|$)|[A-Z][A-Z0-9_]+(?:\s*\([^()]*\))?\s+[A-Za-z_]))*`;

/** A `class` or `struct` head. An export or attribute macro may stand before the name: `class CLUB_API Kit {`, `struct __declspec(dllexport) Car`. */
export const CLASS_PATTERN = new RegExp(String.raw`^\s*(?:template\s*<[^>]*>\s*)?(?:class|struct)\s+${CLASS_ATTRIBUTES}([A-Za-z_]\w*)(?:\s*:\s*(?:public|private|protected)?\s*([\w:]+))?\s*\{?`);

/**
 * C++ classes as the linker needs them: a method belongs to its class wherever
 * its body is written.
 *
 * - A definition outside the class body (`std::string User::displayName() const {`
 *   in User.cpp) is attached to a ClassInfo for `User` in THAT file — the
 *   class's own ClassInfo when the file declares it, else a stub carrying only
 *   the file's definitions. Core finds `User.displayName` beside the header's
 *   class (same directory, or a file of the sub-project declaring the same
 *   class) and merges a stub's members with the declaration's. Without this
 *   the definition was a free function `displayName`, so two classes' bodies
 *   collided by name and a call through a `const User&` reached neither.
 * - A pure virtual declaration (`virtual Repo* find(int id) = 0;`) is the only
 *   body that method has: it becomes a method of the class (name + line, no
 *   calls). Other body-less declarations are NOT methods here — their
 *   definition lives in a .cpp, and a header declaration of the same
 *   `Class.method` would be found first and take the call away from it.
 *
 * Owners of out-of-line definitions are only trusted when they can be told
 * from a namespace (`void app::helper() {` defines a FREE function): a class
 * declared in the file, a constructor/destructor (`X::X`, `X::~X`), or a
 * capitalized name the file does not open as a namespace, or a lowercase one the file defines a constructor or
 * destructor of, written with no return type (`garage::garage() {…}` makes `garage garage::park() {…}` a member;
 * `int tally::tally(…)` is a namespace's own function and makes nothing a member). A member defined outside a
 * lowercase class with no such sign in its file (`void garage::park() {…}`) therefore reads as a free function of
 * namespace `garage`; the linker
 * (`outOfLineNamespaceMember`) takes it as the member of the project class of that name when the one file defining it
 * includes the class's header.
 *
 * A nested class is named by its path (`Outer::Inner`, manifest `nestedTypePaths`), the class id carrying the path so
 * no line-range lookup is needed; free functions record `FunctionInfo.namespace`, so `league::util::to_hex()` and
 * `using namespace` calls join across files, and a class path keeps its lowercase namespace on the call's
 * `receiverType` (`league::Table::make()`), which core resolves against `ClassInfo.namespace`. A type written through
 * a CamelCase namespace (`LeagueCore::Valve`) reads as a nested class path; where no class bears that path but `Valve`
 * is declared in namespace `LeagueCore`, the member type and `declaredTypeName` mean that class, never the file's own
 * anonymous-namespace `Valve`. A class in an anonymous namespace is `ClassInfo.fileLocal`, seen only by its own file
 * and the files including it; a one-line `namespace { … }` (`namespace { struct Valve {…}; }`) marks its classes
 * `fileLocal`, and a type written through a namespace (`other::Valve`) is never that class (`typeRefFor`'s
 * `declaredInOtherNamespace`, and `fileOf(…, skipOwnLocal)` for fields).
 *
 * A class written on one line reads as its multi-line spelling (`struct Base { First actions; void Work() {} };`).
 * `splitHeaderLineMembers` cuts a one-line brace class into member declarations at its top-level `;` and closing `}`
 * (`headerLineSegments`, strings and comments blanked) before the function and property patterns read them, so a field
 * in front of a method does not hide it; each class's members stop at its own closing `}`, and a further
 * `class`/`struct` on the same line is its own `ClassInfo` (`pushOneLineSiblingClasses`). `adoptParsedMembers` pairs a
 * parsed function with a class method by line AND name, and the free-function filter drops a function on a member line
 * only when its name is a member: a free function written after every sibling one-line class stays
 * (`functionsAfterHeaderLineClass` skips those siblings before reading the tail). The order-check input is
 * `parsers/antlr/order-inputs/one-line-bodies.cpp`.
 */
export function extractCppClasses(sourceLines: string[], fns: FunctionInfo[], spec: RegexLangSpec): ClassInfo[] {
  // `namespace league { struct Club { … }; }` on one line: the class pass reads the line without its wrapper.
  const { lines, opened } = unwrapOneLineNamespaces(sourceLines);
  // `class Slice;` only says a class exists: its declaration is the header defining it, which a forward declaration
  // in every header that names it must not stand in for.
  const classes = extractClassesWithSpec(withoutSplitClassHeads(withoutSplitTemplateHeads(lines)), spec).filter((cls) => !FORWARD_DECLARATION.test(lines[cls.line - 1] ?? "") && !USES_A_TYPE.test(lines[cls.line - 1] ?? ""));
  const inheriting = lines.flatMap((line, i) => (inheritsConstructors(line) ? [i + 1] : []));
  for (const cls of classes) {
    addPureVirtualMethods(lines, cls, spec);
    if (inheriting.some((at) => at >= cls.line && at <= cls.endLine)) cls.inheritsConstructors = true;
    const refused = deletedTemporaryConstructors(lines, cls);
    if (refused.length > 0) cls.refusesTemporaryOf = refused;
  }

  const namespaces = declaredNamespaces(sourceLines);
  const anonymousAt: boolean[] = [];
  const scopeAt: Array<string | undefined> = [];
  const nsAt = namespacesByLine(sourceLines, anonymousAt, scopeAt);
  for (const [row, names] of opened) {
    const outer = nsAt[row] ?? scopeAt[row];
    nsAt[row] = joinNamespaces(nsAt[row], names);
    if (!names.includes("")) continue;
    anonymousAt[row] = true;
    // `namespace league { namespace { … } }` on one line: the named ones around the anonymous one are its scope.
    scopeAt[row] = joinNamespaces(outer, names.filter((n) => n !== ""));
  }
  qualifyNestedClasses(lines, classes, namespaces, nsAt);
  const templateAliases = classes.length > 0 ? templateAliasNames(lines) : new Set<string>();
  const baseTexts = new Map<ClassInfo, Map<string, string>>();
  for (const cls of classes) {
    const head = lines[cls.line - 1] ?? "";
    if (cls.kind === "enum" || /\b(?:enum|typedef)\b/.test(head)) {
      // The class pattern leaves its bases to this pass; a head this pass skips keeps what its own line says.
      if (cls.kind !== "enum" && CLASS_PATTERN.test(head)) {
        const own = cppBases([head], 0);
        cls.extends = own.extends;
        cls.implements = own.implements;
      }
      continue;
    }
    const bases = cppBases(lines, cls.line - 1);
    cls.extends = bases.extends;
    cls.implements = bases.implements;
    if (bases.written.size > 0) baseTexts.set(cls, bases.written);
    if (bases.paths) cls.basePaths = bases.paths;
    if (bases.opaque || [bases.extends, ...bases.implements].some((b) => !!b && templateAliases.has(b))) cls.opaqueBase = true;
  }
  markDependentBases(lines, classes, baseTexts);
  const declared = new Map<string, ClassInfo>();
  for (const cls of classes) if (!declared.has(cls.name)) declared.set(cls.name, cls);
  const stubs = new Map<string, ClassInfo>();

  for (const fn of fns) {
    const ns = nsAt[fn.line - 1];
    if (ns) fn.namespace = ns;
    else if (scopeAt[fn.line - 1]) fn.scopeNamespace = scopeAt[fn.line - 1];
  }
  // A lowercase owner the file defines a constructor or destructor of (`garage::garage() {`) is a class: its other
  // out-of-line definitions (`garage garage::park(int) {`) are members too, never free functions of a namespace `garage`.
  // A definition with a return type in front (`int tally::tally(const char*)`) is a namespace's function, no constructor.
  const constructed = new Set<string>();
  let usings: NamespaceUsing[] | undefined;
  for (const fn of fns) {
    const path = constructorOwner(lines[fn.line - 1] ?? "", fn);
    if (path) constructed.add(`${nsAt[fn.line - 1] ?? ""}\0${path}`);
  }
  for (const fn of fns) {
    const path = outOfLineOwner(lines[fn.line - 1] ?? "", fn.name);
    if (!path) continue;
    // `league::Paddock::Iterator::Next`: the namespaces in front name no class.
    const segments = path.split("::");
    const scopes: string[] = [];
    while (segments.length > 0 && (namespaces.has(segments[0]!) || (/^[a-z_]/.test(segments[0]!) && !declared.has(segments[0]!))) && segments.length > 1) scopes.push(segments.shift()!);
    const owner = segments.join("::");
    const last = segments.at(-1)!;
    // The namespace the class is a member of: the one the definition sits in, then the ones its name is written through.
    const namespace = writtenFrom(nsAt[fn.line - 1], scopes);
    const named = declared.get(owner);
    // The file's own class of that name, unless it is plainly another namespace's (one inside an anonymous
    // namespace has none to compare).
    const own = named && (!named.namespace || !namespace || named.namespace === namespace) ? named : undefined;
    const isClass = own !== undefined || fn.name === last || fn.name === `~${last}` ||
      (/^[A-Z]/.test(last) && !namespaces.has(last)) || (!namespaces.has(last) && constructed.has(`${nsAt[fn.line - 1] ?? ""}\0${path}`));
    if (!isClass) {
      if (namespaces.has(last)) delete fn.openOwner;
      // `std::string league::util::to_hex(int x) {`: a free function of that namespace.
      if (path.split("::").every((seg) => /^[a-z_]/.test(seg) && !declared.has(seg))) {
        // Template arguments may name a specialization (`box<int>::put`), whose body is none of the class's other instances.
        if (outOfLineDefinition(lines[fn.line - 1] ?? "", fn.name)?.ownerArgs === undefined) {
          usings ??= namespaceUsings(sourceLines);
          const through = usedOwnerPaths(usings, nsAt[fn.line - 1], fn.line, path);
          if (through.length > 0) fn.usedOwnerPaths = through;
        }
        fn.namespace = writtenFrom(fn.namespace, path.split("::"));
      }
      continue;
    }
    // A body inside the class's own braces is already one of its methods.
    if (own && fn.line > own.line && fn.line <= own.endLine) continue;
    const target = own ?? stubs.get(`${namespace ?? ""}\0${owner}`) ?? newStub(owner, namespace, fn, stubs);
    target.methods.push(fn);
    delete fn.openOwner;
    // A stub spans its definitions — unless a free function sits between them (`static void Release(…)`
    // among `Table::` bodies): a span over it would make it one of the class's methods.
    if (target !== own && !fns.some((g) => g.line > target.endLine && g.line < fn.line && !outOfLineOwner(lines[g.line - 1] ?? "", g.name))) {
      target.endLine = Math.max(target.endLine, fn.endLine);
    }
  }
  const all = [...classes, ...stubs.values()].sort((a, b) => a.line - b.line);
  // A class inside an anonymous namespace has internal linkage: no other file's `Worker` is it.
  for (const cls of all) {
    if (!anonymousAt[cls.line - 1]) continue;
    cls.fileLocal = true;
    if (!cls.namespace && scopeAt[cls.line - 1]) cls.scopeNamespace = scopeAt[cls.line - 1];
  }
  nameTwinsByPath([...stubs.values()]);
  scopeNestedTypeNames(all, fns, lines);
  untypeTemplateParameters(all, fns, lines);
  // The label stays `Left::Builder`; the id spells the path with `.` like every language (`core/owner-paths.ts`).
  statePathIds(all);
  return all;
}

/** The type-parameter names of a template head's `<…>` text: `class Player, typename... Ts, int N` → Player, Ts. */
export function templateParameterNames(params: string): string[] {
  // Only the name each parameter declares — never a `class X` inside a default argument; a template template parameter's own head is skipped.
  return templateParameterParts(params).flatMap((part) => {
    const m = TYPE_PARAMETER.exec(part);
    return m ? [m[1]!] : [];
  });
}

/** One type parameter's declaration (`class Player`, `typename Ts`; a pack's `...` is allowed) — its name is group 1. */
const TYPE_PARAMETER = /^\s*(?:template\s*<(?:[^<>]|<[^<>]*>)*>\s*)?(?:typename|class)\s*(?:\.\.\.)?\s*(\w+)/;

/** The parameters of a template head's `<…>` text, split at its top-level commas. */
function templateParameterParts(params: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of params) {
    if (c === "<" || c === "(") depth++;
    else if ((c === ">" || c === ")") && depth > 0) depth--;
    if (c === "," && depth === 0) { parts.push(current); current = ""; } else current += c;
  }
  parts.push(current);
  return parts;
}

/** The wrappers a type passes through to what it holds: a pointer's pointee, a container's element, a pair's members. */
const TRANSPARENT_WRAPPER = /^(?:::)?(?:std::)?(?:unique_ptr|shared_ptr|weak_ptr|optional|vector|list|deque|array|set|multiset|unordered_set|initializer_list|reference_wrapper|atomic|map|multimap|unordered_map|pair|tuple|queue|stack|priority_queue|forward_list|variant)$|^(?:::)?std::span$/;

/**
 * Whether a type IS a template parameter, or reaches one through a transparent wrapper: judged on the type's head
 * (`const T&`, `T*`, `T::value_type`, `unique_ptr<T>`, `vector<T>`), never on a mere mention — `Fixture<T>` and
 * `Table<K, V>` are classes of the project, and a call on one is a call on that class. The element or pointee a std
 * wrapper exposes (`unique_ptr<T>`, `vector<T>`) counts as the parameter; a wrapper name the file declares as its own
 * class (`template<class T> struct queue`) is no std wrapper (`declaresClass`). A transparent wrapper
 * (`transparentTypeWrappers`, a smart pointer) lets a member call pass straight through.
 */
export function namesTemplateParameter(type: string, names: readonly string[], declaresClass?: (name: string) => boolean): boolean {
  const t = type.replace(/\b(?:const|volatile|typename|struct|class)\b/g, " ").replace(/[&*]+|\.\.\.|\[[^\]]*\]/g, " ").trim();
  const open = t.indexOf("<");
  const head = (open < 0 ? t : t.slice(0, open)).replace(/\s+/g, "");
  // `Ledger<M>::Row`: a name written after a template-argument list that mentions a parameter depends on it
  // (the specialization may declare anything under that name), whatever class `Ledger` is.
  if (open >= 0) {
    let depth = 0;
    for (let i = open; i < t.length; i++) {
      if (t[i] === "<") depth++;
      else if (t[i] === ">" && --depth === 0) {
        if (/^\s*::\s*\w/.test(t.slice(i + 1)) && names.some((n) => new RegExp(String.raw`(?<![\w:.])${n}(?!\w)`).test(t.slice(open, i)))) return true;
        break;
      }
    }
  }
  // A wrapper's name the file declares as its own class (`template<class T> struct queue`) is that class, not the standard one.
  if (open >= 0 && TRANSPARENT_WRAPPER.test(head) && !declaresClass?.(head.replace(/^::/, "").split("::").pop()!)) {
    let depth = 0;
    let current = "";
    const args: string[] = [];
    for (let i = open + 1; i < t.length; i++) {
      const c = t[i]!;
      if (c === "<" || c === "(") depth++;
      else if ((c === ">" || c === ")") && depth-- === 0) break;
      if (c === "," && depth === 0) { args.push(current); current = ""; } else current += c;
    }
    args.push(current);
    return args.some((a) => namesTemplateParameter(a, names, declaresClass));
  }
  return names.includes(head.replace(/^::/, "").split("::")[0]!);
}

/**
 * Whether a type is a template-id over a template parameter whose head no class of the file declares
 * (`range_value_t<T>`, `std::decay_t<T>`, `merge<Ts...>`, `type_identity_t<Token>`): what the parameter decides, which
 * the file cannot say. A class of the project may be spelled the same way (`use_coro_t<Executor>`), and only the
 * linker knows the project's classes, so this states the fact (`FunctionInfo.dependentTyped`) and leaves the type as
 * written; the overload pass reads such a variable as unknown unless its head is a project class, and as exact
 * against a parameter spelled the same. A head the file declares as its own class is that class.
 */
export function namesDependentAlias(type: string, names: readonly string[], declaresClass?: (name: string) => boolean): boolean {
  const t = type.replace(/\b(?:const|volatile|typename)\b/g, " ").replace(/[&*]+|\.\.\./g, " ").trim();
  const open = t.indexOf("<");
  if (open < 0) return false;
  const head = t.slice(0, open).replace(/\s+/g, "").replace(/^::/, "");
  if (!/^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$/.test(head) || declaresClass?.(head.split("::").pop()!)) return false;
  return names.some((n) => new RegExp(String.raw`(?<![\w:.])${escapeRegex(n)}(?!\w)`).test(t.slice(open)));
}

/**
 * The `Class::Member` types a text writes through template arguments that mention a parameter
 * (`typename Ledger<M>::Row`): parameter and local types are kept without the arguments (`Ledger::Row`), so the
 * dependent ones are found here, in the text they were read from. The class's own name with its own parameters
 * (`Squad<K, C>::Slot` inside `Squad<K, C>::first`) is the class being defined, so its nested types are not dependent.
 */
function dependentTypes(text: string, names: readonly string[], ownerName?: string): Set<string> {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![\w:.])(?:[A-Za-z_]\w*\s*::\s*)*([A-Za-z_]\w*)\s*<((?:[^<>;{}()]|<[^<>;{}()]*>)*)>\s*::\s*([A-Za-z_]\w*)/g)) {
    // The class's own name with its own parameters (`Squad<K, C>::Slot` inside `Squad<K, C>::Find`, or in its
    // body) is the class being defined: its nested types are not dependent.
    const own = m[1] === ownerName || (m[2]!.replace(/\s+/g, "") === names.join(",") && new RegExp(String.raw`(?<![\w:.])${m[1]}\s*<[^;{}()]*>\s*::\s*~?\w+\s*\(`).test(text));
    if (m[1] !== "template" && !own && names.some((n) => new RegExp(String.raw`(?<![\w:.])${n}(?!\w)`).test(m[2]!))) found.add(`${m[1]}::${m[3]}`);
  }
  return found;
}

/** `typename Ledger::Row*` → `Ledger::Row`: the class and the name under it, as `dependentTypes` writes them. */
function scopedTail(type: string): string {
  return type.replace(/\b(?:const|volatile|typename|struct|class)\b|[&*\s]/g, "").split("::").slice(-2).join("::");
}

/**
 * The template heads a file writes: where each ends (`closeColumn`, the 0-based column of its closing `>` on
 * `endLine`), and the type parameters it binds. A head closes at the `>` that balances its `<`, never one inside
 * parentheses (`template<int N = (A > B), class Player>`).
 */
export interface TemplateHead { /** Each parameter's declaration as written (`auto Fn`, `class... A`, `int N = 3`). */ parts: string[]; line: number; endLine: number; closeColumn: number; rest: string; names: string[]; nested: boolean; /** Every parameter is a plain type parameter (no pack, non-type or template template one), so a name's index is its argument's position. */ positional: boolean }

/** Every type-parameter name a template head of the file declares (`FileAnalysis.templateParameterNames`). */
export function templateParameterNamesOf(lines: readonly string[]): string[] {
  return [...new Set(templateHeads(lines).flatMap((h) => h.names))];
}

/** The template heads `markNonDeducibleTemplates` and `markTemplatedFunctions` read: those binding a type parameter or any other. */
export function valueTemplateHeads(lines: readonly string[]): TemplateHead[] {
  return templateHeads(lines, true);
}

function templateHeads(lines: readonly string[], valueOnly = false): TemplateHead[] {
  const heads: TemplateHead[] = [];
  /** The column of a head's `<` on the line read next: a line's first head, or one behind another (`template <class T> template <class U>`). */
  let open: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const start = open ?? (/^\s*(?:export\s+)?template\s*</.exec(lines[i]!)?.[0].length ?? 0) - 1;
    open = undefined;
    if (start < 0) continue;
    let depth = 0;
    // A `>` inside parentheses compares (`int N = (A > B)`); it never closes the head.
    let parens = 0;
    let text = "";
    for (let k = i; k < Math.min(lines.length, i + 16); k++) {
      const line = k === i ? lines[k]!.slice(start) : lines[k]!;
      let closed = -1;
      for (let c = 0; c < line.length && closed < 0; c++) {
        if (line[c] === "(") parens++;
        else if (line[c] === ")") parens = Math.max(0, parens - 1);
        else if (parens > 0) continue;
        else if (line[c] === "<") depth++;
        else if (line[c] === ">" && line[c - 1] !== "-" && --depth === 0) closed = c;
      }
      if (closed < 0) {
        text += line.replace(/\/\/.*$/, "") + " ";
        continue;
      }
      text += line.slice(0, closed + 1);
      const names = templateParameterNames(text.slice(1, -1));
      const closeColumn = closed + (k === i ? start : 0);
      const rest = line.slice(closed + 1);
      if (names.length > 0 || (valueOnly && text.length > 2)) {
        const parts = templateParameterParts(text.slice(1, -1));
        heads.push({ parts, line: i + 1, endLine: k + 1, closeColumn, rest, names, nested: /\btemplate\s*</.test(text.slice(1)), positional: parts.every((part) => TYPE_PARAMETER.test(part) && !/\.\.\./.test(part) && !/^\s*template/.test(part)) });
      }
      // A member template's own head behind its class's, a constraint or a macro in between: read next, from the same line.
      const behind = /^[^;{}"/]*?\btemplate\s*</.exec(rest);
      if (behind) open = closeColumn + behind[0].length;
      i = behind ? k - 1 : k;
      break;
    }
  }
  return heads;
}

/**
 * `FunctionInfo.requiresTemplateArgs` for the free functions whose template head declares a type parameter or `auto` (not a
 * pack, no default) that no function parameter's type mentions (`template <auto Fn, class... A> auto bind(A&&... a)`: `Fn` is
 * never deduced, so only a call writing template arguments reaches it), and `FunctionInfo.deducingArgCount` where the first
 * parameter to mention one has a default (`template <class T, class C> void load(Club&, T t, C c = C())`: a call writing no
 * template arguments passes `c`, or `C` is never deduced). A non-type parameter (`size_t N`) is left out: an
 * array bound the parameter's text drops may deduce it. A member, an explicit specialization and a head separated from its
 * function by a `;`, `{` or `}` are left alone. The same head states `FunctionInfo.templateParameterKinds`.
 */
export function markNonDeducibleTemplates(lines: readonly string[], fns: readonly FunctionInfo[], heads: readonly TemplateHead[] = valueTemplateHeads(lines)): void {
  if (heads.length === 0) return;
  for (const fn of fns) {
    if (fn.name.includes(".")) continue;
    const head = ownTemplateHead(lines, heads, fn);
    if (!head) continue;
    if (isOwnersTemplateHead(lines, head, fn)) {
      // …unless a head of the function's own may stand behind it, unread: a macro's, or one that starts no line.
      if (!/\btemplate\s*<|\b[A-Z][A-Z0-9_]+\s*\(/.test([...betweenHeadAndName(lines, head, fn)].join(" "))) fn.templateParameterKinds = [];
      continue;
    }
    const typeOf = (p: FunctionInfo["params"][number]): string => p.typeAsWritten ?? p.type ?? "";
    const written = fn.params.map(typeOf).join(" ");
    // The type parameters and `auto` a call must deduce: no default, no pack; a non-type one (`size_t N`) may be deduced
    // from an array bound the parameter's text drops.
    const deduced = head.parts.flatMap((part) => {
      if (/=|\.\.\.|\btemplate\b/.test(part) || !/^\s*(?:typename|class|auto)\b/.test(part)) return [];
      const name = /([A-Za-z_]\w*)\s*$/.exec(part)?.[1];
      return name && !/^(?:class|typename|auto|int|bool|size_t|char|long|unsigned)$/.test(name) ? [new RegExp(String.raw`(?<![\w:.])${escapeRegex(name)}(?!\w)`)] : [];
    });
    if (deduced.some((mention) => !mention.test(written))) fn.requiresTemplateArgs = true;
    else {
      // A default argument deduces nothing: a parameter that alone names a type parameter is one a call must pass.
      const passed = fn.params.filter((p) => !p.isReceiver && !p.phantom && !p.variadic);
      let needed = 0;
      for (const mention of deduced) {
        const first = passed.findIndex((p) => mention.test(typeOf(p)));
        if (first >= 0 && passed[first]!.defaultValue != null) needed = Math.max(needed, first + 1);
      }
      if (needed > 0 && !fn.params.some((p) => p.variadic)) fn.deducingArgCount = needed;
    }
    if (head.parts.length > 0) fn.templateParameterKinds = head.parts.map(templateParameterKind);
  }
  // A plain function beside a template of its name (`int twin(int)` after `template <class T> int twin(T)`) is stated no template
  // (`[]`) where the code line before it ends a declaration: not after a preprocessor line (a twin under `#else` shares the head
  // above the `#if`), a head the reading missed or an attribute line.
  const templated = new Set(fns.filter((f) => f.templateParameterKinds?.length && !f.name.includes(".")).map((f) => f.name));
  for (const fn of fns) {
    if (fn.templateParameterKinds || fn.name.includes(".") || !templated.has(fn.name)) continue;
    let k = fn.line - 2;
    while (k >= 0 && /^\s*(?:\/\/.*|\/\*.*\*\/\s*|\*.*)?$/.test(lines[k]!)) k--;
    if (k < 0 || /[};]\s*(?:\/\/.*)?$/.test(lines[k]!)) fn.templateParameterKinds = [];
  }
}

/** The names a template head's parameters declare (`T`, `N`, `Args` of `class T, int N = 3, class... Args`). */
function declaredParameterNames(head: TemplateHead): string[] {
  return head.parts.flatMap((part) => /([A-Za-z_]\w*)\s*(?:=.*)?$/s.exec(part)?.[1] ?? []);
}

/**
 * Whether `head` is the head of the class template `fn` is a member of (`template <typename T> int box<T>::put(int n) {`), whose
 * parameters the object binds and no call has to deduce.
 */
function isOwnersTemplateHead(lines: readonly string[], head: TemplateHead, fn: FunctionInfo): boolean {
  const args = outOfLineDefinition(lines[fn.line - 1] ?? "", fn.name)?.ownerArgs;
  return !!args && declaredParameterNames(head).some((name) => namesWord(args, name));
}

/** Whether `text` holds `name` as a name of its own, no member of another. */
function namesWord(text: string, name: string): boolean {
  return new RegExp(String.raw`(?<![\w:.])${escapeRegex(name)}(?!\w)`).test(text);
}

/** A word that starts a non-type template parameter's declaration: a built-in integral type, `auto`, or a standard size type. */
const NON_TYPE_HEAD = /^\s*(?:(?:const|volatile|unsigned|signed)\s+)*(?:auto|bool|char|short|int|long|float|double|wchar_t|char8_t|char16_t|char32_t|(?:std::)?(?:size_t|ptrdiff_t|u?int\w*_t))\b/;

/**
 * The kind of one template parameter's declaration (`class T` type, `auto Fn` and `size_t N` value, `class... A` pack). A part
 * naming a concept (`std::integral T`, `Hashable T`) or any other name before its own is a type parameter or a class-typed
 * value as far as the reading can tell: `unknown`, which no written argument rules out.
 */
function templateParameterKind(part: string): NonNullable<FunctionInfo["templateParameterKinds"]>[number] {
  if (/\btemplate\s*</.test(part)) return "template";
  if (/\.\.\./.test(part)) return "pack";
  if (/^\s*(?:typename|class)\b/.test(part)) return "type";
  return NON_TYPE_HEAD.test(part) || /\*|&/.test(part) ? "value" : "unknown";
}

/**
 * `FunctionInfo.templated` for every function (members of a class template included) declared under a template head of
 * its own: the head closest before it, with no `;`, `{` or `}` between the head and the function's name. A class template's
 * head is closed off by its `{`, so its methods have none unless they write one.
 */
export function markTemplatedFunctions(lines: readonly string[], fns: readonly FunctionInfo[], heads: readonly TemplateHead[] = valueTemplateHeads(lines)): void {
  if (heads.length === 0) return;
  for (const fn of fns) if (ownTemplateHead(lines, heads, fn)) fn.templated = true;
}

/**
 * `FunctionInfo.specializedOn` and `specializedIn` of the explicit specializations the patterns read, each on one line with
 * its `template <>` (`template <> void Garage::park<Car>(const Car& c) {`), as the grammar states them.
 */
export function markSpecializations(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    const own = lines[fn.line - 1] ?? "";
    if (!/^\s*template\s*<\s*>/.test(own)) continue;
    const name = new RegExp(String.raw`(?<!\w)${escapeRegex(fn.name)}\s*<([^;(){}]*)>\s*\(`).exec(own);
    // An unpaired `>` is of a type before the name (`Bay<Car> Garage::Bay<int>(`).
    if (!name?.[1]?.trim() || stripAngleGroups(name[1]).includes(">")) continue;
    fn.specializedOn = splitTopLevel(name[1], { brackets: "[]<>", trim: true });
    const path = /(?:[A-Za-z_]\w*\s*::\s*)+$/.exec(stripAngleGroups(own.slice(0, name.index)));
    if (path) fn.specializedIn = path[0].replace(/\s/g, "").slice(0, -2);
  }
}

const LIST_OPENING = /\s*\(/y;
/** How many lines above its name a declaration is searched for its `friend`. */
const FRIEND_HEAD_LINES = 4;

/** `FunctionInfo.friend` for the functions a class defines in its braces after the word `friend`, on the name's line or above it. */
export function markFriends(lines: readonly string[], classes: readonly ClassInfo[]): void {
  if (!lines.some((l) => l.includes("friend"))) return;
  for (const cls of classes) {
    for (const m of cls.methods) {
      if (m.line < cls.line || m.line > cls.endLine) continue;
      const own = lines[m.line - 1] ?? "";
      let head = own.slice(0, nameOpening(own, m.name, LIST_OPENING)?.at ?? 0);
      for (let at = m.line - 2, k = 0; ; at--, k++) {
        const written = head.split("//", 1)[0]!;
        // Only what follows the last statement, body or comment is this declaration's.
        const cut = Math.max(written.lastIndexOf(";"), written.lastIndexOf("{"), written.lastIndexOf("}"), written.lastIndexOf("*/"));
        if (/\bfriend\b/.test(written.slice(cut + 1))) m.friend = true;
        if (m.friend || cut >= 0 || k >= FRIEND_HEAD_LINES || at < cls.line - 1) break;
        head = lines[at] ?? "";
      }
    }
  }
}

/** The template head a function's declaration is written under (`markNonDeducibleTemplates`), or undefined. */
function ownTemplateHead(lines: readonly string[], heads: readonly TemplateHead[], fn: FunctionInfo): TemplateHead | undefined {
  // The heads come in line order: the last whose end is not past the function.
  let lo = 0;
  let hi = heads.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (heads[mid]!.endLine <= fn.line) lo = mid + 1;
    else hi = mid;
  }
  const head = heads[lo - 1];
  const at = (lines[fn.line - 1] ?? "").indexOf(fn.name);
  if (!head || at < 0 || (head.endLine === fn.line && at <= head.closeColumn)) return undefined;
  for (const part of betweenHeadAndName(lines, head, fn)) if (/[;{}]/.test(part)) return undefined;
  return head;
}

/** What stands between a template head and the name of the function under it, line by line: a reader stops where it knows enough. */
function* betweenHeadAndName(lines: readonly string[], head: TemplateHead, fn: FunctionInfo): Generator<string> {
  const own = lines[fn.line - 1] ?? "";
  const at = own.indexOf(fn.name);
  if (head.endLine === fn.line) return yield own.slice(head.closeColumn + 1, at);
  yield head.rest;
  for (let n = head.endLine; n < fn.line - 1; n++) yield lines[n]!;
  yield own.slice(0, at);
}

/**
 * A class head whose keyword stands alone on its line and whose name follows only preprocessor and attribute lines
 * (`class` / `#if defined(FAST)` / `alignas(16)` / `#endif` / `gearbox {`), read as one head on the keyword's line:
 * the keyword line gets the name, the lines between go blank and the name line keeps what follows the name.
 */
function withoutSplitClassHeads(lines: readonly string[]): string[] {
  let out: string[] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const keyword = lines[i]!.trim();
    if (keyword !== "class" && keyword !== "struct") continue;
    let j = i + 1;
    let filler = 0;
    while (j < lines.length && j - i <= SPLIT_HEAD_FILLER_MAX && splitHeadFiller(lines[j]!.trim())) { j++; filler++; }
    const name = filler > 0 && j < lines.length ? SPLIT_HEAD_NAME.exec(lines[j]!.trim()) : null;
    if (!name || CLASS_HEAD_KEYWORDS.has(name[1]!)) continue;
    out ??= [...lines];
    out[i] = `${lines[i]!.trimEnd()} ${name[1]}`;
    for (let k = i + 1; k < j; k++) out[k] = " ".repeat(lines[k]!.length);
    const row = lines[j]!;
    const end = row.indexOf(name[1]!) + name[1]!.length;
    out[j] = " ".repeat(end) + row.slice(end);
    i = j;
  }
  return out ?? (lines as string[]);
}

/** The most lines a split class head may hold between its keyword and its name. */
const SPLIT_HEAD_FILLER_MAX = 8;
/** A name line of a split class head (trimmed): the name, then nothing, a base list or the body's brace. */
const SPLIT_HEAD_NAME = /^([A-Za-z_]\w*)(?:\s*(?:final\s*)?[:{].*)?$/;
/** Words that may follow a lone `class` keyword but name no class. */
const CLASS_HEAD_KEYWORDS: ReadonlySet<string> = new Set(["final", "public", "private", "protected", "alignas", "template"]);

/** A trimmed line that may stand between a split head's keyword and its name: a preprocessor line or an attribute. */
function splitHeadFiller(text: string): boolean {
  if (text.startsWith("#")) return true;
  return /^(?:alignas\s*\([^()]*(?:\([^()]*\)[^()]*)*\)|\[\[[^\]]*\]\]|__declspec\s*\([^()]*\)|[A-Z][A-Z0-9_]+(?:\s*\([^()]*\))?)$/.test(text);
}

/**
 * The lines as the class patterns read them: a template head written over several lines is blanked up to its closing
 * `>` (columns kept), so a parameter on a line of its own (`class Gearbox>` under `template <class Engine,`) is no
 * class `Gearbox`, and a class written after the head on its last line (`class Gearbox> struct Car {`) is still read.
 * A head on one line is left to the patterns, which read its `template<…>` prefix themselves, unless it holds a template
 * template parameter (`template <class T, template <class...> class Holder>`): the prefix pattern stops at the inner
 * `>`, so such a head is blanked too and `class Holder` is no class.
 */
function withoutSplitTemplateHeads(lines: readonly string[]): string[] {
  let out: string[] | undefined;
  for (const head of templateHeads(lines)) {
    if (head.endLine === head.line && !head.nested) continue;
    out ??= [...lines];
    for (let row = head.line - 1; row < head.endLine - 1; row++) out[row] = " ".repeat(out[row]!.length);
    const last = out[head.endLine - 1]!;
    out[head.endLine - 1] = " ".repeat(head.closeColumn + 1) + last.slice(head.closeColumn + 1);
  }
  return out ?? (lines as string[]);
}

/**
 * A template's type parameters are no classes: in `template<class Player> void Run(Player& x)` or
 * `template<class T> struct Box { void f(T& t); }` (and `template<class T> void Box<T>::f(T& t)`) the name stands
 * for whatever the caller passes, never for a class of the file or the project that happens to share it. A
 * parameter, local, return type or field whose type names one is left untyped, in the function the head
 * precedes and in every function and field of the class it precedes. An explicit specialization
 * (`template<> void Run<Player>(Player& x)`, `template<> void f<P>(…)`) binds nothing and is a function on both front
 * ends, and a name the head does not bind stays a class. A type written `X<T>::Y` over a head parameter is dependent and
 * untyped; a block-local alias inside a template argument is substituted (`using P = Player; using Q =
 * std::unique_ptr<P>`, `substituteAliases`). A bare call of a head's name (`new (p) T(value)`) constructs the
 * parameter: it is `CallInfo.boundLocally`, so it links no class `T`. An untyped parameter keeps its spelling in
 * `typeAsWritten`, so overloads that differ only in parameter types keep distinct ids. A member template is untyped in
 * both records of its body: the function list's and its class's method.
 */
function untypeTemplateParameters(classes: readonly ClassInfo[], fns: readonly FunctionInfo[], lines: readonly string[]): void {
  const heads = templateHeads(lines);
  if (heads.length === 0) return;
  const declaresClass = (name: string): boolean => classes.some((c) => c.name === name);
  const all = [...new Set([...fns, ...classes.flatMap((c) => c.methods)])].sort((a, b) => a.line - b.line);
  const bodies = [...classes].sort((a, b) => a.line - b.line);
  // Nothing but the declaration's own words stands between a head and what it binds: no `;`, `{` or `}`. The
  // words are read in order and the reading stops at the first of those, or at a `//`, whose comment runs to the
  // end of what is read (the words are joined by spaces, so it hides every line after it).
  const bound = (head: TemplateHead, line: number, stop: RegExp): boolean => {
    const clean = (words: string): boolean | null => {
      const comment = words.indexOf("//");
      if (/[;{}]/.test(comment < 0 ? words : words.slice(0, comment))) return false;
      return comment < 0 ? null : true;
    };
    const at = head.endLine === line ? head.rest : lines[line - 1] ?? "";
    if (head.endLine !== line) {
      const first = clean(head.rest + " ");
      if (first !== null) return first;
      for (let k = head.endLine; k < line - 1; k++) {
        const verdict = clean(lines[k]! + " ");
        if (verdict !== null) return verdict;
      }
    }
    const cut = at.search(stop);
    return clean(cut < 0 ? at : at.slice(0, cut)) !== false;
  };
  // The first class at or after `line`, by the line each starts on.
  const firstBodyFrom = (line: number): number => {
    let low = 0;
    let high = bodies.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (bodies[mid]!.line < line) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  // What the head's names type becomes untyped, and the call on it an unknown type's: the linker's unique-name guess
  // must not pick the namesake class's member either.
  const untype = (names: readonly string[], fn: FunctionInfo, fields: readonly string[] = [], scopeText = ""): void => {
    const dependent = dependentTypes(`${scopeText}\n${lines.slice(fn.line - 1, Math.max(fn.line, fn.endLine)).join("\n")}`, names);
    const word = { test: (type: string) => namesTemplateParameter(type, names, declaresClass) || (dependent.size > 0 && dependent.has(scopedTail(type))) };
    const untyped = new Set(fn.untypedLocals);
    for (const p of fn.params) {
      // An array of the parameter (`V (&value)[N]`) keeps its type: no class, only an array, can be passed to it.
      if (p.type && !p.type.endsWith("[]") && word.test(p.type)) {
        // The overload id keeps the spelling (`assign(InputIt,InputIt)` beside `assign(size_type,const_reference)`).
        p.typeAsWritten ??= p.type;
        p.type = null;
        untyped.add(p.name);
      }
    }
    if (fn.returnType && word.test(fn.returnType)) fn.returnType = null;
    for (const l of fn.localTypes ?? []) {
      if (l.type && word.test(l.type)) {
        l.type = "";
        untyped.add(l.name);
      }
    }
    // A variable typed by a library alias template over a parameter keeps its type; the linker reads it as unknown unless a project class.
    const dependentTyped = new Set(fn.dependentTyped);
    for (const p of fn.params) if (p.type && namesDependentAlias(p.type, names, declaresClass)) dependentTyped.add(p.name);
    for (const l of fn.localTypes ?? []) if (l.type && namesDependentAlias(l.type, names, declaresClass)) dependentTyped.add(l.name);
    if (dependentTyped.size > (fn.dependentTyped?.length ?? 0)) fn.dependentTyped = [...dependentTyped];
    // A field of the class template the function does not shadow.
    for (const f of fields) if (!fn.params.some((p) => p.name === f) && !(fn.localTypes ?? []).some((l) => l.name === f)) untyped.add(f);
    if (untyped.size > (fn.untypedLocals?.length ?? 0)) fn.untypedLocals = [...untyped];
    // `new (p) T(value)`, `T()`: the head's name constructs whatever the caller passes, never the project's `T`.
    for (const call of fn.calls) {
      if (names.includes(call.name) && !call.receiverType && !call.receiverQualifier && !call.globalScope) call.boundLocally = true;
    }
  };
  for (const head of heads) {
    let owner: ClassInfo | undefined;
    for (let b = firstBodyFrom(head.endLine); b < bodies.length && !owner; b++) {
      const c = bodies[b]!;
      if (/\b(?:class|struct)\b/.test(lines[c.line - 1] ?? "") && bound(head, c.line, /\b(?:class|struct)\b/)) owner = c;
    }
    if (owner) {
      // A partial specialization (`class Box<std::vector<T>>`) binds its parameters to parts of the arguments, not to the arguments: no names.
      const specialized = new RegExp(`\\b(?:class|struct)\\b[^<{]*?\\b${escapeRegex(owner.name.split("::").pop()!)}\\s*<`).test(lines[owner.line - 1] ?? "");
      if (head.positional && !head.nested && !specialized) owner.typeParameterNames = [...head.names];
      const bodyText = lines.slice(owner.line - 1, owner.endLine).join("\n");
      const dependent = dependentTypes(bodyText, head.names, owner.name);
      const word = { test: (type: string) => namesTemplateParameter(type, head.names, declaresClass) || (dependent.size > 0 && dependent.has(scopedTail(type))) };
      const fields: string[] = [];
      for (const c of bodies) {
        if (c.line < head.line || c.line > owner.endLine) continue;
        for (const prop of c.properties) {
          if (prop.type && word.test(prop.type)) {
            prop.type = null;
            fields.push(prop.name);
          }
        }
      }
      // A one-line body states its fields on no line of their own: read `T value;` off the text between members.
      const text = lines.slice(owner.line - 1, owner.endLine).join("\n");
      for (const m of text.matchAll(new RegExp(String.raw`(?<![\w:])(?:${head.names.join("|")})(?:\s*<[^;{}()]*>)?[\s*&]+(\w+)\s*(?:;|=[^;(){}]*;)`, "g"))) fields.push(m[1]!);
      for (const fn of all) if (fn.line >= head.line && fn.line <= owner.endLine) untype(head.names, fn, fields, bodyText);
      continue;
    }
    // The function the head precedes, as the free-function list and as its class's method (two records of one body).
    const fn = all.find((f) => f.line >= head.endLine);
    if (fn && bound(head, fn.line, /\(/)) for (const same of all) if (same.line === fn.line && same.name === fn.name) untype(head.names, same);
  }
}

/**
 * `namespace league { struct Club { void Play() {} }; }` written on one line: the class patterns are anchored at the
 * line's start, so the line is read without its `namespace x {` openers and the `}` that close them (blanked, so
 * every column stays), and `opened` says which namespaces enclose what is left (by 0-based row; an anonymous one is
 * the empty name). Also reads `namespace x { struct Y {…}; }`; `extractCppClasses` qualifies each class by the namespaces
 * opened this way.
 */
function unwrapOneLineNamespaces(source: readonly string[]): { lines: string[]; opened: Map<number, string[]> } {
  const opened = new Map<number, string[]>();
  let lines: string[] | undefined;
  for (let i = 0; i < source.length; i++) {
    let line = source[i]!;
    if (!line.includes("namespace")) continue;
    const names: string[] = [];
    // Each head with its brace and something after it (`namespace league::inline v2 { struct Club {…}; }` too).
    for (let m = namespaceHeadAt(line, 0); m?.[4] && /^\s*[^\s}]/.test(line.slice(m.index + m[0].length)); m = namespaceHeadAt(line, m.index + m[0].length)) {
      names.push(namespaceHeadPath(m).path);
      line = " ".repeat(m.index + m[0].length) + line.slice(m.index + m[0].length);
    }
    if (names.length === 0) continue;
    // Each opener's `}` is the one the rest of the line leaves unmatched.
    const code = blankStringLiterals(line, ["//"]);
    let depth = 0;
    let unmatched = 0;
    const chars = line.split("");
    for (let k = 0; k < code.length && unmatched < names.length; k++) {
      if (code[k] === "{") depth++;
      else if (code[k] === "}") {
        if (depth > 0) depth--;
        else { chars[k] = " "; unmatched++; }
      }
    }
    lines ??= [...source];
    lines[i] = chars.join("");
    opened.set(i, names);
  }
  return { lines: lines ?? (source as string[]), opened };
}

/** The namespace `outer` (the one at the line's start) and the one-line wrappers `names` make together. */
function joinNamespaces(outer: string | undefined, names: readonly string[]): string | undefined {
  if (names.includes("")) return undefined;
  const all = [...(outer ? outer.split("::") : []), ...names.flatMap((n) => n.split("::"))];
  return all.length > 0 && all[0] !== "std" ? all.join("::") : undefined;
}

/**
 * Inside `Paddock` (its body or an out-of-line `Paddock::Insert`), a type written `Iterator` is the
 * nested `Paddock::Iterator` when the file declares one — as the compiler looks the name up in the
 * class first. Parameters, locals, return types and fields are rewritten so — on the class's methods
 * and on the file's functions read inside its body, which a parser's reading of them replaces.
 */
function scopeNestedTypeNames(classes: readonly ClassInfo[], fns: readonly FunctionInfo[], lines: readonly string[]): void {
  const known = new Set(classes.map((c) => c.name).filter((n) => n.includes("::")));
  if (known.size === 0) return;
  const rewrite = (owner: string, fn: FunctionInfo): void => {
    const text = lines.slice(fn.line - 1, fn.endLine).join("\n");
    for (const p of fn.params) p.type = scopedType(p.type, owner, known, text);
    fn.returnType = scopedType(fn.returnType, owner, known, text);
    for (const l of fn.localTypes ?? []) l.type = scopedType(l.type, owner, known, text) ?? l.type;
  };
  for (const cls of classes) {
    const text = lines.slice(cls.line - 1, cls.endLine).join("\n");
    for (const prop of cls.properties) prop.type = scopedType(prop.type, cls.name, known, text);
    for (const m of cls.methods) rewrite(cls.name, m);
  }
  const bodies = classes.filter((c) => !c.extension);
  for (const fn of fns) {
    let owner: ClassInfo | null = null;
    for (const c of bodies) if (c.line < fn.line && fn.endLine <= c.endLine && (!owner || c.line > owner.line)) owner = c;
    if (owner && !owner.methods.includes(fn)) rewrite(owner.name, fn);
  }
}

/**
 * `T` as class `owner` (or a class around it) sees it: its nested `owner::T` when the file declares one,
 * unless the text spells the name through a namespace (`log::Writer log(file);` is that namespace's).
 */
function scopedType(type: string | null, owner: string, known: ReadonlySet<string>, text: string): string | null {
  const m = type ? /^([A-Z]\w*)(?!\w|::)/.exec(type) : null;
  if (!m || new RegExp(String.raw`\b[a-z_]\w*\s*::\s*${m[1]}\b`).test(text)) return type;
  for (let scope = owner; scope; scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "") {
    const q = `${scope}::${m[1]}`;
    if (known.has(q)) return q + type!.slice(m[1]!.length);
  }
  return type;
}

/**
 * The namespace a definition written through `scopes` inside namespace `ns` belongs to: `ns` with the scopes under it, or, where
 * the first scope names a namespace around the definition (`void league::Club::sign() {` inside `namespace league {`), the path
 * read from there: it names that namespace again, never a `league::league`.
 */
function writtenFrom(ns: string | undefined, scopes: readonly string[]): string | undefined {
  const around = ns ? ns.split("::") : [];
  const at = scopes.length > 0 ? around.lastIndexOf(scopes[0]!) : -1;
  return [...(at < 0 ? around : around.slice(0, at)), ...scopes].join("::") || undefined;
}

/** A `using namespace league;` or `using league::clock;` no function or class body holds. */
interface NamespaceUsing {
  /** The path as written, without a leading `::`. */
  source: string;
  directive: boolean;
  /** Written `::league`: read from the top alone. */
  global: boolean;
  /** The namespace it stands in, empty at the file's own scope. */
  scope: string;
  line: number;
}

/** The usings at namespace level, each from a line it starts, but for the standard library's and those of a block no compiler takes (`#if 0`). */
function namespaceUsings(sourceLines: readonly string[]): NamespaceUsing[] {
  if (!sourceLines.some((l) => /^\s*using\b/.test(l))) return [];
  const lines = compilerView(sourceLines.join("\n"), true).split("\n");
  const direct: boolean[] = [];
  const scopeAt: Array<string | undefined> = [];
  const nsAt = namespacesByLine(lines, undefined, scopeAt, direct);
  const out: NamespaceUsing[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!direct[i] || !lines[i]!.includes("using") || lines[i - 1]?.endsWith("\\")) continue;
    const using = /\s*using\s+(namespace\s+)?(::)?((?:\w+::)*\w+)\s*;/y;
    for (let m = using.exec(lines[i]!); m; m = using.exec(lines[i]!)) {
      const source = m[3]!;
      if (/^std\b/.test(source) || (!m[1] && !source.includes("::"))) continue;
      out.push({ source, directive: !!m[1], global: !!m[2], scope: nsAt[i] ?? scopeAt[i] ?? "", line: i + 1 });
    }
  }
  return out;
}

/** The most paths a qualifier is read as through the usings before it. */
const USED_OWNER_PATHS_MAX = 64;

/**
 * `FunctionInfo.usedOwnerPaths`: what the qualifier `path` of a definition on `line`, in namespace `ns`, names through the
 * usings before it (`clock` after `using namespace league;` or `using league::clock;` → `league::clock`), a namespace written
 * inside another read from there outwards.
 */
function usedOwnerPaths(usings: readonly NamespaceUsing[], ns: string | undefined, line: number, path: string): string[] {
  const head = path.split("::")[0]!;
  const out = new Set<string>();
  for (const u of usings) {
    if (u.line >= line || (u.scope && u.scope !== ns && !ns?.startsWith(`${u.scope}::`))) continue;
    if (!u.directive && u.source.split("::").pop() !== head) continue;
    const named = u.directive ? `${u.source}::${path}` : `${u.source}${path.slice(head.length)}`;
    const around = u.global || !u.scope ? [] : u.scope.split("::");
    for (let n = around.length; n >= 0; n--) out.add([...around.slice(0, n), named].join("::"));
    // So many say nothing about the one meant, and each definition would hold them all.
    if (out.size > USED_OWNER_PATHS_MAX) return [];
  }
  return [...out];
}

function newStub(name: string, namespace: string | undefined, first: FunctionInfo, stubs: Map<string, ClassInfo>): ClassInfo {
  const stub: ClassInfo = {
    name,
    ...(namespace ? { namespace } : {}),
    extends: null,
    implements: [],
    decorators: [],
    methods: [],
    properties: [],
    isExported: true,
    line: first.line,
    endLine: first.endLine,
    // The bodies of a class the file does not declare: a part of the class its header declares.
    extension: true,
  };
  stubs.set(`${namespace ?? ""}\0${name}`, stub);
  return stub;
}

/**
 * The text of a line before its body's `{`: scope openers in front (`namespace league {`, `extern "C++" {`) are skipped, and a
 * brace inside parentheses or angle brackets is no body.
 */
function definitionHead(line: string): string {
  let from = 0;
  for (let m: RegExpExecArray | null; (m = /^\s*(?:(?:inline\s+)?namespace(?:\s+(?:\w+\s*::\s*(?:inline\s+)?)*\w+)?|extern\s*"[^"]*")\s*\{/.exec(line.slice(from))); ) from += m[0].length;
  let round = 0;
  let angle = 0;
  for (let c = from; c < line.length; c++) {
    const ch = line[c]!;
    if (ch === "(") round++;
    else if (ch === ")" && round > 0) round--;
    else if (ch === "<" && /[\w>]/.test(line[c - 1] ?? "")) angle++;
    else if (ch === ">" && angle > 0 && line[c - 1] !== "-") angle--;
    else if (ch === "{" && round === 0 && angle === 0) return line.slice(from, c);
  }
  return line.slice(from);
}

/**
 * The scope qualifying the definition of `name` on its declaration line, template
 * arguments left off — `User` in `std::string User::displayName() const {`,
 * `Outer::Inner` in `Outer::Inner::run(`, `Stack` in `Stack<T>::push(` — or null
 * for a plain function. Namespaces in front stay: the caller knows which they are. Only the head counts: a
 * one-line body's `Base::clear(…)` (after the first `{`) is a call, not the definition of a `Base` method.
 */
export function outOfLineOwner(line: string, name: string): string | null {
  return outOfLineDefinition(line, name)?.path ?? null;
}

/**
 * `outOfLineOwner`'s path, with the head text in front of it (`int ` in `int tally::tally(`: return type, specifiers) and the
 * template arguments its last name is written with (`T` in `int box<T>::put(`), where it is.
 */
function outOfLineDefinition(line: string, name: string): { path: string; before: string; ownerArgs?: string } | null {
  if (!line.includes("::")) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\~]/g, "\\$&");
  const head = definitionHead(line);
  const m = new RegExp(`(?:^|[^\\w:])((?:[A-Za-z_]\\w*(?:<[^<>;()]*>)?\\s*::\\s*)+)${escaped}\\s*\\(`).exec(head);
  if (!m) return null;
  const segments = m[1]!.split("::").map((s) => s.replace(/<.*$/s, "").trim()).filter(Boolean);
  // Group 1 starts after the one character `(?:^|[^\w:])` may take.
  const start = m.index + m[0].indexOf(m[1]!);
  const ownerArgs = /<([^<>]*)>\s*::\s*$/.exec(m[1]!)?.[1];
  return segments.length > 0 ? { path: segments.join("::"), before: head.slice(0, start), ...(ownerArgs !== undefined ? { ownerArgs } : {}) } : null;
}

/** Words that may stand before a constructor's or destructor's out-of-line name: no return type among them. */
const CONSTRUCTOR_SPECIFIERS = new Set(["inline", "constexpr", "consteval", "explicit"]);

/**
 * The owner path of `garage::garage() {` or `inline garage::~garage() {`: an out-of-line definition named like its owner
 * with no return type in front, as only a constructor or destructor is written (a template head in front is none).
 * `int tally::tally(const char*)` is a namespace's function of the namespace's name: null.
 */
function constructorOwner(line: string, fn: FunctionInfo): string | null {
  const found = outOfLineDefinition(line, fn.name);
  const last = found?.path.split("::").at(-1);
  if (!found || (fn.name !== last && fn.name !== `~${last}`)) return null;
  const words = found.before.replace(/template\s*<[^<>]*>/g, " ").trim();
  return words === "" || words.split(/\s+/).every((w) => CONSTRUCTOR_SPECIFIERS.has(w)) ? found.path : null;
}


/**
 * Every base of a class head, read from its header line and the lines a wrapped head continues over, up to the
 * `{` (never into the body): `class Sedan : public Chassis, protected virtual Tyre<int>, Plugin {`. Access keywords,
 * `virtual` and template arguments are dropped, a base that is the class template's own parameter (`template <class T>
 * class Crtp : public T`) names no class (`opaque`). The first is `extends`; the others are `implements`, as a Python class's
 * bases are. A protoc server base keeps its qualifier in `implements` — it names the service.
 */
export function cppBases(lines: readonly string[], index: number): { extends: string | null; implements: string[]; /** Per base name, its text where it writes template arguments. */ written: Map<string, string>; /** `ClassInfo.basePaths`. */ paths?: Record<string, string>; opaque?: true } {
  let text = (lines[index] ?? "").replace(/\/\/.*$/, "");
  for (let k = 1; k < 8 && !/[{;]/.test(text) && index + k < lines.length; k++) text += " " + lines[index + k]!.replace(/\/\/.*$/, "");
  const end = text.search(/[{;]/);
  if (end >= 0) text = text.slice(0, end);
  // No colon, no base clause: skip the template and keyword reading.
  const written = new Map<string, string>();
  if (!text.includes(":")) return { extends: null, implements: [], written };
  // A class template's parameter list may stand on the line above.
  if (index > 0 && /^\s*template\b[^;{]*>\s*$/.test(lines[index - 1] ?? "")) text = lines[index - 1]! + " " + text;
  const header = /^\s*template\s*<((?:[^<>]|<[^<>]*>)*)>/.exec(text);
  const templateParams = new Set([...(header?.[1] ?? "").matchAll(/(?:typename|class|\bint|\bbool|\bsize_t)\s*(?:\.\.\.)?\s*(\w+)/g)].map((m) => m[1]!));
  const keyword = /\b(?:class|struct)\b/.exec(text.slice(header?.[0].length ?? 0));
  if (!keyword) return { extends: null, implements: [], written };
  const after = text.slice((header?.[0].length ?? 0) + keyword.index + keyword[0].length);
  let depth = 0;
  let colon = -1;
  for (let i = 0; i < after.length && colon < 0; i++) {
    const c = after[i]!;
    if (c === "<" || c === "(" || c === "[") depth++;
    else if (c === ">" || c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (c === ":" && depth === 0) {
      if (after[i + 1] === ":") i++;
      else colon = i;
    }
  }
  if (colon < 0) return { extends: null, implements: [], written };
  const clause = after.slice(colon + 1);
  const parts: string[] = [];
  let current = "";
  depth = 0;
  for (const c of clause) {
    if (c === "<" || c === "(" || c === "[") depth++;
    else if (c === ">" || c === ")" || c === "]") depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) { parts.push(current); current = ""; } else current += c;
  }
  parts.push(current);
  const bases: string[] = [];
  const services: string[] = [];
  const paths = new Map<string, string>();
  let opaque = false;
  for (const part of parts) {
    let p = part.replace(/\b(?:public|private|protected|virtual)\b/g, " ").replace(/\.\.\./g, " ").trim();
    // `Instantiate<T>::type`: a member type of a template instantiation, which no class of the name stands for.
    if (/>\s*::\s*(?:template\s+)?\w+$/.test(p)) opaque = true;
    p = stripAngleGroups(p);
    const name = /^(?:::)?((?:\w+\s*::\s*)*\w+)\s*$/.exec(p)?.[1]?.replace(/\s+/g, "");
    // The template's own parameter, `decltype(…)`, a macro call: members no class of the project states.
    if (!name || templateParams.has(name)) {
      if (p) opaque = true;
      continue;
    }
    const leaf = name.replace(/.*::/, "");
    // One name written two ways (`: home::Kit, away::Kit`) is neither path's.
    paths.set(leaf, bases.includes(leaf) && paths.get(leaf) !== name ? "" : name);
    bases.push(leaf);
    if (part.includes("<")) written.set(leaf, `${written.get(leaf) ?? ""} ${part}`);
    if (name.endsWith("::Service")) services.push(name);
  }
  const rest = bases.slice(1).filter((b) => b !== bases[0]);
  const qualified = [...paths].filter(([, path]) => path.includes("::"));
  return { extends: bases[0] ?? null, implements: [...new Set([...services, ...rest])], written, ...(qualified.length > 0 ? { paths: Object.fromEntries(qualified) } : {}), ...(opaque ? { opaque: true as const } : {}) };
}

/** The name a template parameter's declaration ends in, whatever its kind (`class T`, `Kind... K`, `int* P`); none where it states only a type. */
const PARAMETER_NAME = /(?:\w\s+|[*&.>]\s*)(?!(?:int|long|short|char|bool|auto|class|typename)\s*$)(\w+)\s*$/;

/**
 * `ClassInfo.dependentBases`: the bases whose template arguments name a parameter of the class's own template head or of one
 * around the class (`template <class T> struct Car : Base<T> { struct Door : Hinge<T*> {…}; }`).
 */
function markDependentBases(lines: readonly string[], classes: readonly ClassInfo[], baseTexts: ReadonlyMap<ClassInfo, ReadonlyMap<string, string>>): void {
  if (baseTexts.size === 0) return;
  const heads = templateHeads(lines, true);
  if (heads.length === 0) return;
  const sorted = [...classes].sort((a, b) => a.line - b.line);
  const open: Array<{ cls: ClassInfo; names: string[] }> = [];
  let next = 0;
  let above: TemplateHead | undefined;
  for (const cls of sorted) {
    while (next < heads.length && heads[next]!.endLine <= cls.line) above = heads[next++];
    while (open.length > 0 && open.at(-1)!.cls.endLine < cls.line) open.pop();
    const own = above && headBindsClass(lines, above, cls) ? above.parts.flatMap((part) => PARAMETER_NAME.exec(part.split("=", 1)[0]!)?.[1] ?? []) : [];
    open.push({ cls, names: own });
    const written = baseTexts.get(cls);
    if (!written) continue;
    const names = open.flatMap((o) => o.names).map(escapeRegex);
    if (names.length === 0) continue;
    const mention = new RegExp(String.raw`(?<![\w:.])(?:${names.join("|")})(?!\w)`);
    const dependent = [...written].flatMap(([base, text]) => (mention.test(text.slice(text.indexOf("<"))) ? [base] : []));
    if (dependent.length > 0) cls.dependentBases = dependent;
  }
}

/** Whether nothing but the class's own words stands between a template head's `>` and its class (a `requires` clause is one of them). */
function headBindsClass(lines: readonly string[], head: TemplateHead, cls: ClassInfo): boolean {
  if (cls.line - head.endLine > 8) return false;
  const text = [head.rest, ...lines.slice(head.endLine, cls.line)].map((l) => l.replace(/\/\/.*$/, "")).join(" ");
  const at = text.search(new RegExp(String.raw`(?<!\w)${escapeRegex(cls.name.split("::").pop()!)}(?!\w)`));
  return at >= 0 && !/[;{}]/.test(text.slice(0, at));
}

/**
 * Holds the class pass to what the parse read of the file's class heads: a base this pass did not see (`class Car
 * /* a; b *\/ : public Lorry`) makes the class's bases open (`ClassInfo.opaqueBase`), and a method this pass gave to another
 * class than the one whose braces hold it (`struct Outer { struct Leaf : Lorry { int go(); }; };` on one line) or to a
 * class it did not read has an open owner (`FunctionInfo.openOwner`).
 */
export function checkClassHeads(classes: readonly ClassInfo[], heads: readonly ParsedClassHead[]): void {
  const leaf = (name: string): string => name.split("::").pop()!;
  const named = new Map<string, ClassInfo[]>();
  const holders = new Map<string, Array<{ cls: ClassInfo; fn: FunctionInfo }>>();
  const add = <T>(map: Map<string, T[]>, key: string, value: T): void => void (map.get(key)?.push(value) ?? map.set(key, [value]));
  for (const cls of classes) {
    if (!cls.extension) add(named, leaf(cls.name), cls);
    for (const fn of cls.methods) add(holders, `${fn.line}\0${fn.name}`, { cls, fn });
  }
  for (const head of heads) {
    const read = named.get(head.name ?? "")?.find((c) => c.line >= head.line && c.line <= head.bodyLine);
    if (read) {
      const bases = new Set([read.extends, ...read.implements].map((b) => (b ? leaf(b) : "")));
      if (head.bases.some((b) => !bases.has(b))) read.opaqueBase = true;
    }
    for (const m of head.members) {
      for (const { cls, fn } of holders.get(`${m.line}\0${m.name}`) ?? []) if (cls !== read) fn.openOwner = true;
    }
  }
}

/** `FunctionInfo.openOwner` for the functions no class took although the braces of one hold them (a class without a name, a `union`). */
export function openUnclaimedMembers(fns: readonly FunctionInfo[], heads: readonly ParsedClassHead[]): void {
  const members = new Set(heads.flatMap((h) => h.members.map((m) => `${m.line}\0${m.name}`)));
  if (members.size > 0) for (const fn of fns) if (members.has(`${fn.line}\0${fn.name}`)) fn.openOwner = true;
}

/** A `using Name =` statement, the name captured. */
const USING_NAME = /^\s*(?:template\s*<.*>\s*)?using\s+(\w+)\s*=/;

/**
 * The names the file declares as template aliases (`template <class T> using Base = Impl<T>;`, the head on the line
 * itself or the line above): a class over one of them has a base no class of the name stands for.
 */
function templateAliasNames(lines: readonly string[]): Set<string> {
  const out = new Set<string>();
  let templateAbove = false;
  for (const line of lines) {
    const m = line.includes("using") ? USING_NAME.exec(line) : null;
    if (m && (templateAbove || /^\s*template\b/.test(line))) out.add(m[1]!);
    if (line.trim()) templateAbove = /^\s*template\s*<[^;{}]*>\s*$/.test(line);
  }
  return out;
}

/** `class Season::FixtureIterator : public Iterator {`, `struct Paddock<K, C>::Node {`: a nested class defined outside its owner. */
const QUALIFIED_CLASS_HEAD = /^\s*(?:template\s*<[^>]*>\s*)?(?:class|struct)\s+(?:[A-Z][A-Z0-9_]+\s+)?((?:[A-Za-z_]\w*(?:\s*<[^<>{};]*>)?\s*::\s*)+)([A-Za-z_]\w*)\s*(?:final\s*)?(?::(?!:)\s*(?:virtual\s+)?(?:public|private|protected)?\s*(?:virtual\s+)?([\w:]+))?/;

/**
 * A class declared inside another is named by its path, `Paddock::Iterator`, as
 * the code outside names it — a bare `Iterator` would be every other header's
 * `Iterator` too. Read from the class's head when it says so (`class
 * Season::Helper {`), else from the class whose braces hold it. A namespace in
 * front is no class's name.
 */
function qualifyNestedClasses(
  lines: readonly string[],
  classes: ClassInfo[],
  namespaces: ReadonlySet<string>,
  nsAt: ReadonlyArray<string | undefined>,
): void {
  const byLine = [...classes].sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  for (const cls of byLine) {
    // `namespace Home { class Club {…} }` is `Club` of namespace `Home`: another namespace's `Club` is another class.
    const ns = nsAt[cls.line - 1];
    if (ns) cls.namespace = ns;
    const head = QUALIFIED_CLASS_HEAD.exec(lines[cls.line - 1] ?? "");
    if (head) {
      const outer = head[1]!.split("::").map((s) => s.replace(/<.*$/s, "").trim()).filter(Boolean);
      const scopes: string[] = [];
      while (outer.length > 0 && (namespaces.has(outer[0]!) || /^[a-z_]/.test(outer[0]!))) scopes.push(outer.shift()!);
      if (scopes.length > 0) cls.namespace = writtenFrom(ns, scopes);
      cls.name = [...outer, head[2]!].join("::");
      continue;
    }
    // The innermost class whose body holds this one (already named, being earlier).
    let holder: ClassInfo | null = null;
    for (const o of byLine) {
      if (o === cls || o.line >= cls.line || o.endLine < cls.endLine || o.kind === "enum") continue;
      if (!holder || o.line > holder.line) holder = o;
    }
    if (holder) cls.name = `${holder.name}::${cls.name}`;
  }
  // One file, two classes of one name in different namespaces (`namespace Home { class Club … } namespace Away { class
  // Club … }`): the linker keys a class by file and name, so each is named by its path, `Home::Club`.
  nameTwinsByPath(classes);
}

/**
 * Classes of one name in different namespaces of one file, each named by its path (`Home::Club`). Run over the
 * header's declarations and over the stubs a source file's out-of-line definitions make, so a header and the file
 * defining its methods name a class alike when both hold the twins.
 */
function nameTwinsByPath(classes: readonly ClassInfo[]): void {
  const byName = new Map<string, ClassInfo[]>();
  for (const cls of classes) (byName.get(cls.name) ?? byName.set(cls.name, []).get(cls.name)!).push(cls);
  for (const same of byName.values()) {
    if (same.length < 2 || new Set(same.map((c) => c.namespace ?? "")).size < 2) continue;
    for (const cls of same) if (cls.namespace) cls.name = `${cls.namespace}::${cls.name}`;
  }
}

/**
 * A line that names a struct as the TYPE of something and declares no type: a prototype returning a pointer
 * (`struct car *car_new(int wheels);`), a function returning one by value, a variable (`struct car spare;`).
 */
const USES_A_TYPE = /^\s*(?:class|struct)\s+[A-Za-z_]\w*\s*(?:[*&]|\s[A-Za-z_]\w*\s*[(;=[,)])/;

/**
 * `class Slice;`, `struct CLUB_API Car;`, `template <typename T> class Box;` — a declaration with no body, more of them
 * after it on the line included (`class Bench; struct Locker;`, a one-line namespace's body).
 */
const FORWARD_DECLARATION = /^\s*(?:template\s*<[^>]*>\s*)?(?:class|struct)\s+(?:[A-Za-z_][\w()"\s]*\s)?[A-Za-z_]\w*\s*;\s*(?:(?:class|struct)\s+[A-Za-z_]\w*\s*;\s*)*(?:\/\/.*)?$/;

/**
 * A namespace head from where it may start (a line's start, or just after a `{`, `}` or `;`): `namespace league {`,
 * `inline namespace v2` (its brace on a later line), `namespace league::inline v2 {` (C++20), `namespace {`. Group 1 is
 * the `inline` in front, 3 the path as written, 4 the brace; 2 is the run after `namespace`, taken whole
 * (`(?=(\s*))\2`) so a long one is read once. Never a namespace alias (`namespace fixtures = …;`) or a `using namespace`;
 * an attribute after the path (`namespace league __attribute__((visibility("default"))) {`) leaves the path whole.
 */
const NAMESPACE_HEAD = /\s*(inline\s+)?namespace\b(?=(\s*))\2([A-Za-z_]\w*(?:\s*::\s*(?:inline\s+)?[A-Za-z_]\w*)*)?(?!\w|\s*(?:=|::))\s*(\{)?/y;

/** A head's path read (`league::inline v2` is `league::v2`), with the indexes of the segments it declares inline. */
function namespaceHeadPath(head: RegExpExecArray): { path: string; inline: number[] } {
  const segs = (head[3] ?? "").split("::").map((s) => s.trim());
  const inline: number[] = [];
  segs.forEach((s, k) => {
    if (/^inline\s/.test(s)) { segs[k] = s.replace(/^inline\s+/, ""); inline.push(k); }
  });
  if (head[1] && head[3]) inline.push(segs.length - 1);
  return { path: head[3] ? segs.join("::") : "", inline };
}

/** The namespace head starting at `from` in `line`, else null. */
function namespaceHeadAt(line: string, from: number): RegExpExecArray | null {
  NAMESPACE_HEAD.lastIndex = from;
  return NAMESPACE_HEAD.exec(line);
}

/**
 * The named namespace each line sits in, `league::util` for a line inside `namespace league { namespace util {`
 * (or `namespace league::util {`), `undefined` outside any. A head is read at a line's start and after a `{`, `}` or `;`
 * (`namespace league { inline namespace v2 {` opens both), its brace on the same line or a later one; an inline
 * namespace is a step of the path like any other (`league::v2`). An anonymous namespace's functions are the file's own:
 * their lines name none, so no other file reaches them by a namespace; `anonymous`, when given, is filled with the
 * lines inside one. `std` is no project namespace. `scope`, when given, is filled for those same lines with the
 * named namespaces around the anonymous one (`league` for `namespace league { namespace { … } }`): where the code
 * looks names up, never what it is declared in. `direct`, when given, is filled for the lines whose innermost open
 * brace is a namespace's, those outside every brace included (a class or function body in between makes it false: a
 * block-scope `using` binds there only).
 * `inline`, when given, receives the full path of each named inline namespace opened outside a macro body
 * (`inline namespace v2` or C++20's `league::inline v2`).
 */
export function namespacesByLine(lines: readonly string[], anonymous?: boolean[], scope?: Array<string | undefined>, direct?: boolean[], inline?: Set<string>): Array<string | undefined> {
  const out: Array<string | undefined> = new Array(lines.length);
  if (!direct && !lines.some((l) => /\bnamespace\b|_BEGIN_NAMESPACE\b/.test(l))) return out;
  const stack: Array<string | null> = [];
  // The stack depths a macro opened (`LEAGUE_BEGIN_NAMESPACE`): the lowercase prefix names the namespace, `…_END_NAMESPACE` closes it.
  const macroDepths: number[] = [];
  let pending: { path: string; inline: number[]; inMacro: boolean } | undefined;
  let comment = false;
  let continued = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    // A line of a `#define` body (the one before ends in `\`): a namespace opened there is the macro's, not the file's.
    const inMacro = continued || /^\s*#/.test(line);
    continued = line.trimEnd().endsWith("\\");
    if (comment) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      line = " ".repeat(end + 2) + line.slice(end + 2);
      comment = false;
    }
    line = blankStringLiterals(line.replace(/\/\*.*?\*\//g, (c) => " ".repeat(c.length)), ["//"]);
    const open = line.indexOf("/*");
    if (open >= 0) { line = line.slice(0, open); comment = true; }
    const names = stack.filter((n): n is string => n !== null && n !== "");
    if (anonymous && stack.includes("")) anonymous[i] = true;
    if (direct && stack[stack.length - 1] !== null) direct[i] = true;
    const named = names.length > 0 && names[0] !== "std" ? names.join("::") : undefined;
    if (!stack.includes("")) out[i] = named;
    else if (scope) scope[i] = named;
    const macro = MACRO_NAMESPACE.exec(line);
    if (macro) { stack.push(macro[1]!.toLowerCase()); macroDepths.push(stack.length); continue; }
    if (macroDepths.length > 0 && MACRO_NAMESPACE_END.test(line)) {
      if (macroDepths.at(-1) === stack.length) { stack.pop(); macroDepths.pop(); }
      continue;
    }
    // Reads the head starting at `from`, if any, and returns where the scan goes on: at its brace, else after it.
    const readHead = (from: number): number => {
      const head = namespaceHeadAt(line, from);
      if (!head) return from;
      pending = { ...namespaceHeadPath(head), inMacro };
      return head.index + head[0].length - (head[4] ? 1 : 0);
    };
    for (let k = readHead(0); k < line.length; k++) {
      const ch = line[k];
      if (ch === "{") {
        if (pending && inline && pending.inline.length > 0 && !pending.inMacro && !stack.includes("")) {
          const around = stack.filter((n): n is string => n !== null && n !== "");
          const segs = pending.path.split("::");
          for (const at of pending.inline) {
            const path = [...around, ...segs.slice(0, at + 1)];
            if (path[0] !== "std") inline.add(path.join("::"));
          }
        }
        stack.push(pending === undefined ? null : pending.path);
        pending = undefined;
      } else if (ch === "}") stack.pop();
      else if (ch === ";" && pending !== undefined) pending = undefined;
      else continue;
      k = readHead(k + 1) - 1;
    }
  }
  return out;
}

/**
 * A line that is a macro opening a namespace, `LEAGUE_BEGIN_NAMESPACE`, read as `namespace league {` (the prefix, lowercased), and
 * the macro closing it. An inline-namespace macro (`LEAGUE_NAMESPACE_BEGIN` inside `namespace league`) names no namespace.
 */
const MACRO_NAMESPACE = /^\s*(?!STD_|QT_)([A-Z][A-Z0-9]*)_BEGIN_NAMESPACE\s*(?:\/\/.*)?$/;
const MACRO_NAMESPACE_END = /^\s*[A-Z][A-Z0-9]*_END_NAMESPACE\s*(?:\/\/.*)?$/;

/**
 * The full path of each named inline namespace the file opens (`league::v2` for `namespace league { inline namespace
 * v2 {`, its brace on that line or the next, or C++20's `namespace league::inline v2 {`), as `namespacesByLine` reads
 * the heads. One a macro body opens (`#define LEAGUE_BEGIN \` / `inline namespace LEAGUE_V {`) is not the file's.
 */
export function inlineNamespacesOf(lines: string[]): string[] {
  if (!lines.some((l) => /\binline\b/.test(l))) return [];
  const out = new Set<string>();
  namespacesByLine(lines, undefined, undefined, undefined, out);
  return [...out];
}

/**
 * `namespace app {` / `namespace app::detail {` — names that qualify free functions (an alias, `namespace lib = app;`, names none
 * here). Only the head a line starts with: C++20's `namespace app::inline v2 {` names `app` and `v2`.
 */
export function declaredNamespaces(lines: string[]): Set<string> {
  const out = new Set<string>();
  for (const line of lines) {
    const macro = MACRO_NAMESPACE.exec(line);
    if (macro) out.add(macro[1]!.toLowerCase());
    const head = namespaceHeadAt(line, 0);
    if (head) for (const seg of namespaceHeadPath(head).path.split("::")) if (seg) out.add(seg);
  }
  return out;
}

/** `virtual T name(params) [const] [noexcept] [override] = 0;` (possibly wrapped over a few lines). */
const PURE_VIRTUAL_RE =
  /^\s*virtual\s+[\w:<>,*&\s]+?[\s*&>](~?[A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*(?:const\s*)?(?:noexcept(?:\s*\([^)]*\))?\s*)?(?:override\s*|final\s*)*=\s*0\s*;\s*(?:\/\/.*)?$/;

/**
 * Pure virtual member declarations at the class body's own depth — the
 * contract an abstract base declares and nobody defines. Wrapped parameter
 * lists are joined (up to six lines) before matching.
 */
function addPureVirtualMethods(lines: string[], cls: ClassInfo, spec: RegexLangSpec): void {
  const have = new Set(cls.methods.map((m) => m.name));
  let depth = 0;
  let opened = false;
  for (let i = cls.line - 1; i < Math.min(cls.endLine, lines.length); i++) {
    const line = lines[i]!;
    if (opened && depth === 1 && /^\s*virtual\b/.test(line)) {
      let text = line;
      let end = i;
      while (!/;\s*(?:\/\/.*)?$/.test(text) && end < i + 5 && end + 1 < lines.length && !text.includes("{")) {
        end++;
        text += " " + lines[end]!.trim();
      }
      const m = PURE_VIRTUAL_RE.exec(text);
      if (m && !isControlFlowKeyword(m[1]!) && !have.has(m[1]!)) {
        have.add(m[1]!);
        cls.methods.push({
          name: m[1]!,
          params: extractParamsFromDeclaration(lines, i, m[1]!, spec.parseParam, false, spec.paramComments),
          returnType: spec.parseReturnType?.(line.replace(/^\s*virtual\s+/, "")) ?? null,
          isAsync: false,
          isExported: true,
          decorators: [],
          calls: [],
          line: i + 1,
          endLine: end + 1,
        });
      }
    }
    for (const ch of line) {
      if (ch === "{") { depth++; opened = true; }
      else if (ch === "}") depth--;
    }
    if (opened && depth <= 0) break;
  }
  cls.methods.sort((a, b) => a.line - b.line);
}

/** What follows a deleted constructor's parameter list: `= delete;`, after a `noexcept` at most. */
const DELETED_TAIL = /^(?:noexcept\s*)?=\s*delete\s*;$/;

/** The class a type names, its qualifiers, cv words and template arguments left off (`const league::Box<T>` → `Box`). */
function namedClass(type: string): string {
  const bare = type.replace(/\b(?:const|volatile)\b/g, " ").replace(/<.*$/s, "").trim();
  return bare.slice(bare.lastIndexOf(":") + 1).trim();
}

/**
 * Whether a template head's words declare the type (`template <typename Ref>` before `Garage(Ref&& r) = delete;`): `Ref&&`
 * is then a forwarding reference, which binds a named value too, never a refusal of a temporary.
 */
function templateParameterIn(head: readonly string[], type: string): boolean {
  for (let k = 1; k < head.length; k++) if (head[k] === type && (head[k - 1] === "typename" || head[k - 1] === "class")) return true;
  return false;
}

/** Whether a line takes over a base's constructors (`using Staff::Staff;`, `using Fleet<Car>::Fleet;`): the path's last two names are one. */
function inheritsConstructors(line: string): boolean {
  const at = line.indexOf("using ");
  if (at < 0 || !line.includes("::", at)) return false;
  return stripTypeArguments(line.slice(at + 6)).split(";").some((part) => /\b(\w+)\s*::\s*\1$/.test(part.trimEnd()));
}

/**
 * The types the class's deleted one-argument constructors take by rvalue reference, written at the class body's own depth
 * on one line (`Tolerant(std::string&& s) = delete;` → `std::string`, `ClassInfo.refusesTemporaryOf`). Such a constructor
 * is no method (it has no body to reach); what it says is that a temporary of the type builds no instance. The class's
 * own deleted move constructor (`Garage(Garage&&) = delete;`) says nothing of the kind: a temporary of the class still
 * binds to a `const Garage&` parameter, so it is never recorded; nor is a forwarding reference to the constructor's own
 * template parameter (`template <typename Ref> Garage(Ref&& r) = delete;`).
 */
function deletedTemporaryConstructors(lines: readonly string[], cls: ClassInfo): string[] {
  const leaf = cls.name.slice(cls.name.lastIndexOf(":") + 1);
  const types: string[] = [];
  let depth = 0;
  let opened = false;
  // The words of the declaration so far, on the lines before this one (a template head: `template <typename Ref>`).
  let head: string[] = [];
  for (let i = cls.line - 1; i < Math.min(cls.endLine, lines.length); i++) {
    const line = lines[i]!;
    if (opened && depth === 1) {
      const comment = line.indexOf("//");
      let text = (comment >= 0 ? line.slice(0, comment) : line).trim();
      if (text.startsWith("explicit ")) text = text.slice(9).trimStart();
      const open = text.indexOf("(");
      const close = text.indexOf(")");
      if (open > 0 && close > open && text.slice(0, open).trimEnd() === leaf && DELETED_TAIL.test(text.slice(close + 1).trim())) {
        const param = text.slice(open + 1, close);
        const ref = param.indexOf("&&");
        const type = param.slice(0, ref).trim();
        if (ref > 0 && !param.includes(",") && !param.includes("(") && !param.includes("...") && namedClass(type) !== namedClass(leaf) && !templateParameterIn(head, type)) types.push(type);
      }
      const last = text.at(-1);
      if (last === undefined || last === ";" || last === "{" || last === "}" || last === ":") head = [];
      else head.push(...text.split(/\W+/));
    } else head = [];
    for (const ch of line) {
      if (ch === "{") { depth++; opened = true; }
      else if (ch === "}") depth--;
    }
    if (opened && depth <= 0) break;
  }
  return types;
}
