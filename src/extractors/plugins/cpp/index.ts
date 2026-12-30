import { inStandardNamespace, stripAngleGroups } from "../shared/path-utils.js";
import { conditionalBlocks } from "../shared/preprocessor-branches.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { cppMemberEffects } from "./member-effects.js";
import type { CallInfo, ClassInfo, FunctionInfo, ImportInfo, ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import { blankCFamilyLine, CALL_NOISE, extractImportsWithSpec, type CallPattern, type RegexLangSpec } from "../shared/regex-base.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { splitTopLevel } from "../../shared/split-top-level.js";
import { extractSqlStringDataSources } from "../shared/sql-string-sources.js";
import { extractCppConnectElements } from "./connect-elements.js";
import { CLASS_PATTERN, checkClassHeads, declaredNamespaces, extractCppClasses, inlineNamespacesOf, markNonDeducibleTemplates, markFriends, markSpecializations, markTemplatedFunctions, namespacesByLine, openUnclaimedMembers, templateParameterNamesOf, valueTemplateHeads } from "./classes.js";
import { markLocalCallables } from "../shared/c-family-callables.js";
import { markQtSlotPasses } from "./qt-slots.js";
import { extractCFamilyValueFlow } from "../shared/c-family-value-flow.js";
import { extractCFamilyLocalAliases, extractCFamilyLocalTypes, keepTypeScopes } from "../shared/c-family-locals.js";
import { cppCollectionElement, cppRangeBindings } from "./collection-element.js";
import { extractCFamilyRenamingMacros, extractCFamilyTypeAliases } from "../shared/c-family-aliases.js";
import { extractCppNamespaceAliases, extractCppNamespaceBodies } from "./namespace-aliases.js";
import { extractCFamilyMacros } from "../shared/c-family-macros.js";
import { CPP_CODE, definitionAt, functionPointerParamName } from "../shared/c-family-code.js";
import { callChainPatterns } from "../shared/call-chains.js";
import { isTestFile } from "../../../core/test-file-detector.js";
import { markCppTests } from "./test-macros.js";
import { countedArguments, markMacroCounts } from "./arg-count.js";
import { cppOverloadTypeKey, literalKind, numericLiteralKind, owningPointerReadonly, POINTER_QUALIFIER, withoutTypeArguments } from "./arg-kinds.js";

/** Not a keyword an expression follows: a `::` behind one is the global namespace's (`return ::league::rank(x)`), no path's. */
const NOT_EXPRESSION_KEYWORD = String.raw`(?!(?:return|else|do|case|throw|not|and|or|delete|sizeof|co_return|co_await|co_yield)\s)`;

/** Text a `::` goes on from after a space: a name or a template's `<…>`. */
const SCOPE_IN_FRONT = new RegExp(String.raw`(?:<[^<>;()]*>|(?<!\w)${NOT_EXPRESSION_KEYWORD}\w+)\s+$`);

/**
 * `::flush(x)`: the global namespace's function (`CallInfo.globalScope`), whatever namesake the caller's own namespace holds.
 * `SCOPE(league)::rank(x)` and `Table ::rank(x)` go through the scope in front, `new ::Club(x)` is the constructor's. For the
 * line scan alone: the parse states it from the callee it read.
 */
export const GLOBAL_CALL: CallPattern = {
  pattern: /(?<![\w:.>$)\]])::([A-Za-z_]\w*)(?:<[^<>;()]*>)?\s*\(/g,
  buildName: (m, line) => CALL_NOISE.has(m[1]!) || SCOPE_IN_FRONT.test((line ?? "").slice(Math.max(0, m.index - 40), m.index))
    ? { name: "", leafName: "" }
    : { name: m[1]!, leafName: m[1]!, nameAt: 2, globalScope: true },
};

/**
 * A class constructed by direct initialisation — `Club c(3);`, `Rank::Iterator it(2);`, `Table::Iterator it{2};`:
 * the constructor call the type names (`Club`, `Rank.Iterator`, …). A one-segment type is the call itself (as
 * `new Club(` is); a nested path keeps the owner as the receiver, or the whole path when it has several segments.
 * A statement ending in `;` only, so a method definition's `Club::Player pick(int id) {` is none. Refused after
 * `->` (a trailing return type: `auto stop() -> Gear override {`) or `class`/`struct` (a class-head's `final`:
 * `class Garage final {`), and a brace body that holds a statement (not an aggregate initializer). The grammar reads
 * the statement as a declaration, so the spec also lists it as a `declarationCallPatterns` entry. The call passes what
 * the declarator's parentheses or braces hold (`Club c(3, 4);` two arguments), so the constructor that takes them is chosen.
 */
const DIRECT_INIT_CALL: CallPattern = {
  pattern: /(?<![\w:])((?:[a-z_]\w*\s*::\s*)*)((?:[A-Z]\w*\s*::\s*)*[A-Z]\w*)(?:<[^<>;()]*>)?\s+[A-Za-z_]\w*\s*[({][^;]*[)}]\s*;/g,
  buildName: (m, line) => {
    const before = (line ?? "").slice(0, m.index);
    if (/->\s*$/.test(before) || /\b(?:class|struct|union|enum)\s+$/.test(before)) return { name: "", leafName: "" };
    // `Gear override { return shift(); }`: a function body, not `Club c{3};`.
    if (/\{/.test(m[0]!) && /\b(?:return|void|auto|if|for|while|switch|class|struct|try|throw)\b/.test(m[0]!)) {
      return { name: "", leafName: "" };
    }
    const segments = m[2]!.replace(/\s+/g, "").split("::");
    const leaf = segments.pop()!;
    const owner = segments.join("::");
    const passed = declaredArguments(m[0]!);
    const args = passed ? { args: passed } : {};
    if (segments.length === 0) return { name: leaf, leafName: leaf, ...args };
    return segments.length > 1
      ? { name: `${owner}::${leaf}`, leafName: leaf, ...args }
      : { name: `${owner}.${leaf}`, leafName: leaf, receiverType: m[1]!.replace(/\s+/g, "") + owner, ...args };
  },
};

/**
 * How many arguments a direct initialization passes, the top-level pieces between its declarator's brackets, and what each
 * is where its text alone says (`CallInfo.argKinds`): a plain name `@name` (typed by the linker from the function's
 * parameters, locals and fields, as a call's), a numeric literal the type its suffix says (`7ull` `ulong`, `2.5L` `ldouble`; a user-defined `10ms` none),
 * a character `char`, a string literal `string`, `true`/`false`
 * `boolean`, `nullptr` `null`; `?` otherwise. `std::move(name)` is `@name`, given away (`CallInfo.argValues`).
 */
function declaredArguments(statement: string): { argCount: number; argKinds?: string[]; values?: string } | undefined {
  const open = /\s[A-Za-z_]\w*\s*([({])/.exec(statement);
  if (!open) return undefined;
  const from = open.index + open[0].length;
  const to = statement.lastIndexOf(open[1] === "(" ? ")" : "}");
  if (to < from) return undefined;
  const inner = statement.slice(from, to);
  if (inner.trim() === "") return { argCount: 0 };
  const pieces = splitTopLevel(inner, { tail: "keep" }).map((p) => p.trim());
  const moved = pieces.map((p) => /^std\s*::\s*move\s*\(\s*([A-Za-z_]\w*)\s*\)$/.exec(p)?.[1]);
  const kinds = pieces.map((p, i) => directArgumentKind(moved[i] ?? p));
  const values = kinds.map((k, i) => (moved[i] ? "r" : k.startsWith("@") ? "l" : k === "?" || k === "string" ? "-" : "r")).join("");
  return { argCount: pieces.length, ...(kinds.some((k) => k !== "?") ? { argKinds: kinds } : {}), ...(/[^-]/.test(values) ? { values } : {}) };
}

/**
 * An operator defined as a friend in its class (`friend Slot operator-(Slot a, long k) { … }`) takes the operand on its left as
 * its first parameter (`ParamInfo.isOperand`); `long + Slot`, whose second alone is of the class, is no call on a `Slot` and keeps its two.
 */
function markFriendOperands(lines: readonly string[], classes: readonly ClassInfo[]): void {
  for (const cls of classes) {
    const own = cls.name.split("::").pop()!;
    const isOwn = (p: ParamInfo): boolean => !!p.type && cppOverloadTypeKey(p.type).replace(/<.*$/s, "") === own;
    for (const m of cls.methods) {
      const [left, right] = m.params;
      if (!left || m.line > cls.endLine || !/^operator[^\w\s([]/.test(m.name)) continue;
      // A member operator takes one operand at most: one of two parameters is a friend, whatever its head's line says.
      const head = lines[m.line - 1] ?? "";
      if (right ? !isOwn(left) && isOwn(right) : !/\bfriend\b/.test(head.slice(0, Math.max(head.indexOf("operator"), 0)))) continue;
      left.isOperand = true;
    }
  }
}

/**
 * What a call through a field declared as `line` reaches where the object holding it does not decide (`PropertyInfo.reaches`):
 * the target of a pointer, an owning pointer or a reference by its own `const`, a `mutable` or `static` field always one to change.
 */
function reachedByField(line: string, type: string, pointer: boolean): { reaches?: "readonly" | "mutable" } {
  const held = owningPointerReadonly(type);
  if (held !== null) return { reaches: held ? "readonly" : "mutable" };
  const head = /^\s*(?:alignas\s*\([^()]*\)\s*)?((?:mutable\s+|static\s+|const\s+)*)/.exec(line)?.[1] ?? "";
  if (pointer || type.trimEnd().endsWith("&")) return { reaches: /\bconst\b/.test(`${head}${withoutTypeArguments(type).split("*")[0]!}`) ? "readonly" : "mutable" };
  return /\b(?:mutable|static)\b/.test(head) && !/\bconst\b/.test(head) ? { reaches: "mutable" } : {};
}

/** One direct-initialization argument's kind, read from its text (see `declaredArguments`). */
function directArgumentKind(text: string): string {
  const kind = literalKind(text) ?? numericLiteralKind(text.replace(/^[-+]/, ""));
  if (kind) return kind;
  if (/^[A-Za-z_]\w*$/.test(text)) return `@${text}`;
  return /^'(?:[^'\\]|\\.[^']*)'$/.test(text) ? "char" : "?";
}

/**
 * A call through a field path of three or more names — `kit.actions.Go(`, `g->doors.lock(` (spelled `g?.doors.lock`
 * for the scan): named whole, so the baseline does not keep only the last two with `receiverCut` and refuse to type
 * the cut head as a binding of the caller.
 */
const FIELD_PATH_CALL: CallPattern = {
  pattern: /(?<![\w.:>])([A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*){2,})\s*\(/g,
  buildName: (m) => {
    const name = m[1]!.replace(/\?\./g, ".");
    return { name, leafName: name.split(".").pop()! };
  },
};

/** A chain's head: a function or a `ns::Type::function` path — never the tail of a longer path, selector or `->`. */
const CPP_CHAIN_HEAD = String.raw`(?<![\w.:>])((?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*)`;
/** `league::app` → `app`, `Router::instance` → `Router.instance`: namespaces dropped, a type kept as the receiver. */
function cppChainHead(raw: string): string {
  const parts = raw.split(/\s*::\s*/);
  while (parts.length > 1 && !/^[A-Z]/.test(parts[0]!)) parts.shift();
  return parts.slice(-2).join(".");
}

/** Not a statement keyword that reads like a call (`if (x)`, `return f(x)`). */
const NOT_A_STATEMENT = String.raw`(?!(?:if|while|for|switch|do|else|return|case|sizeof|catch|delete|new|throw|co_return|co_await|co_yield|static_assert|decltype|alignof|typeid)\b)`;
/** Declaration specifiers before the return type. */
const MODIFIERS = String.raw`(?:(?:static|inline|virtual|constexpr|consteval|explicit|friend|const|extern)\s+)*`;
/** A qualified name's scopes: `league::squad::Roster<T>::`. */
const QUALIFIER = String.raw`(?:[A-Za-z_]\w*(?:<[^<>;()]*>)?::)*`;
/** One character of a return type: the word `operator` starts a name (a conversion operator's), never a return type. */
const RETURN_CHAR = String.raw`(?:(?!(?<!\w)operator\b)[\w:<>,*&\s])`;
/**
 * A parameter list that may hold a nested declarator in parentheses (`void (*fn)(int)`, `const char (&name)[8]`): a
 * parenthesis opening on `*` or `&`, one level deep, without the list's outer pair. Any other nested parenthesis
 * (`m_part(MOVE(part)) {` in a member-initializer list) is no parameter.
 */
const PARAMS = String.raw`(?:[^()]|\(\s*[*&][^()]*\)(?:\s*\(\s*(?:[^\s()*&][^()]*)?\))?)*`;
/** The defined name: an identifier, a destructor, an operator (`operator==`, or a conversion `operator std::string`). */
const NAME = String.raw`(?!(?:constexpr|consteval|requires|decltype|noexcept|alignas|static_assert)\b)(~?[A-Za-z_]\w*|operator\s+(?:(?:const|unsigned|signed|long|short|typename)\s+)*(?:::)?[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*(?:<[^<>;()]*(?:<[^<>;()]*>[^<>;()]*)*>)?(?:\s*[*&]+)?(?:\s*\[\])?|operator\s*(?:\(\)|\[\]|[^\s\w(]+))`;


/** `#define NAME "value"` — how DAOs name their tables (trackschema.h). */
const DEFINE_STRING_RE = /^\s*#\s*define\s+([A-Za-z_]\w*)\s+"((?:[^"\\]|\\.)*)"\s*$/;
/** `[static] const[expr] <type> NAME = [QStringLiteral(]"value"[)];` */
const CONST_STRING_RE =
  /^\s*(?:static\s+)?const(?:expr)?\s+[\w:<>]+\s*(?:\*|&)?\s*([A-Za-z_]\w*)(?:\[\])?\s*=\s*(?:QStringLiteral\s*\(\s*)?"((?:[^"\\]|\\.)*)"\s*\)?\s*;/;

/** Named string constants — feeds project-level table-macro resolution. */
export function extractCppStringConstants(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) {
    const m = line.match(DEFINE_STRING_RE) ?? line.match(CONST_STRING_RE);
    if (m && m[2] !== "") out[m[1]!] = m[2]!;
  }
  return out;
}

/** `QML_NAMED_ELEMENT(Name)` / `QML_ELEMENT` / `QML_SINGLETON` inside a class
 *  body register the class as a QML type — tag it so the QML→C++ bridge
 *  resolver can join component usages in .qml files onto this class. */
export function tagQmlElementClasses(lines: string[], classes: ClassInfo[]): ClassInfo[] {
  for (const cls of classes) {
    for (let i = cls.line - 1; i < Math.min(cls.endLine, lines.length); i++) {
      const named = lines[i]!.match(/^\s*QML_NAMED_ELEMENT\s*\(\s*(\w+)\s*\)/);
      if (named) (cls.markers ??= []).push(`qml-element:${named[1]}`);
      else if (/^\s*QML_ELEMENT\b/.test(lines[i]!)) (cls.markers ??= []).push(`qml-element:${cls.name}`);
      if (/^\s*QML_SINGLETON\b/.test(lines[i]!)) (cls.markers ??= []).push("qml-singleton");
    }
  }
  return classes;
}

/**
 * A call through a namespace the file itself opens (`detail::rank(` beside `namespace detail {`) is the file's own
 * function as much as a bare `rank(` is: it goes back to the bare name the linker finds in the file or its includes. Not
 * where the file declares a function of that name outside the namespace, beside the namespace's own or alone
 * (`detail::print(f, …)` in a file whose `print` sits in the enclosing namespace, `league::Flush()` beside a global
 * `Flush`): the bare name would find that namesake, so the call keeps its qualifier and the linker looks the namespace up. Nor from code nested deeper than the namespace written (`league::FlushScores()` inside
 * `league::match_internal`): the bare name would be looked up from the inner namespace first and find its namesake there,
 * which may sit in another file. Nor inside a member where a class of the file declares a member of the name
 * (`league::Kick(x)` in `Club::Play` beside `Coach::Kick`): the bare name would be that member. `std` stays: a
 * file opening it (`namespace std { template <> struct hash<Club> … }`) only specializes the library's templates.
 */
export function unqualifyOwnNamespaces(lines: readonly string[], fns: readonly FunctionInfo[], classes: readonly ClassInfo[] = []): void {
  const own = declaredNamespaces(lines as string[]);
  own.delete("std");
  if (own.size === 0) return;
  // The lines inside a class: a function declared there is a member, no `ns::name`'s target (counted once per line, linear).
  const covered = new Int32Array(lines.length + 2);
  for (const c of classes) { covered[Math.min(c.line, lines.length + 1)]!++; covered[Math.min(c.endLine + 1, lines.length + 1)]!--; }
  for (let i = 1; i < covered.length; i++) covered[i] = covered[i]! + covered[i - 1]!;
  const inClass = (line: number): boolean => covered[Math.min(Math.max(line, 0), lines.length + 1)]! > 0;
  // The namespaces of the file that declare each free function name (`""`: none).
  const declaredIn = new Map<string, Set<string>>();
  for (const fn of fns) {
    if (fn.name.includes(".") || inClass(fn.line)) continue;
    (declaredIn.get(fn.name) ?? declaredIn.set(fn.name, new Set()).get(fn.name)!).add(fn.namespace ?? fn.scopeNamespace ?? "");
  }
  // The names the file's classes declare members of: inside a member, a bare name of one is the member, never `ns::name`.
  const memberNames = new Set(classes.flatMap((c) => c.methods.map((m) => m.name)));
  // An out-of-line definition is one object in `fns` and in its class's methods: read once, as a member.
  const owners = new Map(classes.flatMap((c) => c.methods.map((m) => [m, c] as const)));
  const listed = new Set(fns);
  const callers = [
    ...fns.map((fn) => {
      const owner = owners.get(fn);
      return { fn, ns: fn.namespace ?? fn.scopeNamespace ?? owner?.namespace ?? owner?.scopeNamespace, member: !!owner || /[.:]/.test(fn.name) || inClass(fn.line) };
    }),
    ...classes.flatMap((c) => c.methods.filter((fn) => !listed.has(fn)).map((fn) => ({ fn, ns: fn.namespace ?? c.namespace ?? c.scopeNamespace, member: true }))),
  ];
  for (const { fn, ns: callerNs, member } of callers) {
    for (let i = fn.calls.length - 1; i >= 0; i--) {
      const call = fn.calls[i]!;
      const ns = call.receiverType;
      if (!ns || !/^[a-z_]/.test(ns) || !own.has(ns.split("::").at(-1)!) || call.name !== `${ns.split("::").at(-1)}.${call.name.slice(call.name.indexOf(".") + 1)}`) continue;
      const bare = call.name.slice(call.name.indexOf(".") + 1);
      const path = ns.replace(/^::/, "");
      if (callerNs && namesEnclosingNamespace(callerNs, path)) continue;
      if (member && memberNames.has(bare)) continue;
      const where = [...(declaredIn.get(bare) ?? [])];
      if (where.length > 0 && !where.every((d) => d === path || d.endsWith(`::${path}`))) continue;
      if (fn.calls.some((c) => c.name === bare && sameArguments(c, call))) { fn.calls.splice(i, 1); continue; }
      call.name = bare;
      call.namespaceQualified = path;
      delete call.receiverType;
    }
  }
}

/** Two rows of one name the call recorder would have kept as one: the same argument count, kinds and template arguments. */
function sameArguments(a: CallInfo, b: CallInfo): boolean {
  return a.argCount === b.argCount && (a.argKinds ?? []).join() === (b.argKinds ?? []).join() && (a.templateArgs ?? []).join() === (b.templateArgs ?? []).join();
}

/**
 * A capitalized name behind a qualifier the file declares as a type (`using squad_type = roster_node<P>;` or a template
 * parameter, then `squad_type::SlotSize(3)`) is a static member of that type, no namespace's function: it goes back to the
 * bare name, which the linker reads as before (the call patterns name every `lower::Upper(` on the namespace path).
 */
export function unqualifyTypeQualifiers(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  const candidate = (c: CallInfo): boolean => !!c.receiverType && /^[a-z_]\w*$/.test(c.receiverType) && /^[A-Z]/.test(c.name.slice(c.receiverType.length + 1));
  if (!fns.some((fn) => fn.calls.some(candidate))) return;
  const types = new Set([...extractCFamilyTypeAliases(lines).map((a) => a.name.split("::").at(-1)!), ...templateParameterNamesOf(lines)]);
  for (const fn of fns) {
    for (let i = fn.calls.length - 1; i >= 0; i--) {
      const call = fn.calls[i]!;
      const q = call.receiverType;
      if (!q || !/^[a-z_]\w*$/.test(q) || !call.name.startsWith(`${q}.`)) continue;
      const bare = call.name.slice(q.length + 1);
      if (!/^[A-Z]\w*$/.test(bare) || !(types.has(q) || fn.localAliases?.some((a) => a.name === q))) continue;
      if (fn.calls.some((c) => c.name === bare && !c.receiverType && sameArguments(c, call))) { fn.calls.splice(i, 1); continue; }
      call.name = bare;
      delete call.receiverType;
    }
  }
}

/**
 * Does qualifier `path`, looked up from namespace `callerNs` outwards, name a namespace that strictly encloses the
 * caller (`league` from `league::match_internal`)? Then a bare call would be looked up from the inner namespace first.
 */
function namesEnclosingNamespace(callerNs: string, path: string): boolean {
  const segs = callerNs.split("::");
  for (let k = segs.length; k >= 0; k--) {
    const full = [...segs.slice(0, k), path].join("::");
    if (callerNs === full) return false;
    if (callerNs.startsWith(`${full}::`)) return true;
  }
  return false;
}

/**
 * A bare call named by a type alias its own class declares (`using Base = Engine<T>;` then `: Base(args)` in a constructor's
 * initializer list) is the construction of the type the alias names: the call takes that class's bare name, so a namesake
 * `Base` elsewhere in the project is not taken for it. A member called through the alias (`Base::swap(other)`) is read
 * as one called through the aliased path (`Engine.swap`, receiver `league::Engine`), the injected name of a base
 * (`using Base = typename Map::raw_set;`) included. Only an alias of a plain (project-looking) class path, never a
 * library type, a template parameter, a pointer or a function type.
 */
export function followClassAliasCalls(lines: readonly string[], classes: readonly ClassInfo[]): void {
  if (!lines.some((l) => /\busing\b/.test(l))) return;
  // Each alias's target: its bare name and its path as written (`league::Engine`), template arguments dropped.
  const aliases = new Map<string, { name: string; path: string }>();
  // A template parameter (`using allocator_type = Alloc;`) names whatever the instantiation passes, never a class of the project.
  const parameters = new Set(templateParameterNamesOf(lines));
  for (const a of extractCFamilyTypeAliases(lines)) {
    if (!a.name.includes("::")) continue;
    const head = stripAngleGroups(a.type).trim();
    if (!/^(?:::)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*$/.test(head) || inStandardNamespace(head.replace(/^::/, "").replace(/\s+/g, ""))) continue;
    const path = head.replace(/^::/, "").replace(/\s+/g, "");
    if (!parameters.has(path.split("::")[0]!)) aliases.set(a.name, { name: path.split("::").at(-1)!, path });
  }
  if (aliases.size === 0) return;
  for (const cls of classes) {
    for (const method of cls.methods) {
      for (let i = method.calls.length - 1; i >= 0; i--) {
        const call = method.calls[i]!;
        // `Base::swap(other)`: a member called through the alias is the aliased class's (`Engine.swap`, receiver
        // `league::Engine`), read as if the path were written, so a namesake class `Base` is not its owner.
        const dot = call.name.indexOf(".");
        if (dot > 0 && call.receiverType === call.name.slice(0, dot)) {
          const through = aliases.get(`${cls.name}::${call.receiverType}`);
          if (!through || through.name === call.receiverType) continue;
          call.name = `${through.name}${call.name.slice(dot)}`;
          call.receiverType = through.path;
          continue;
        }
        const target = call.receiverType || dot >= 0 ? undefined : aliases.get(`${cls.name}::${call.name}`)?.name;
        if (!target || target === call.name) continue;
        if (method.calls.some((c) => c.name === target && c.argCount === call.argCount && c.line === call.line)) { method.calls.splice(i, 1); continue; }
        call.name = target;
      }
    }
  }
}

/** A type without its template arguments: `Engine<T>` → `Engine`, `Box<Pair<A, B>>::Item` → `Box::Item`. */
function stripCppType(raw: string): string {
  // Drop the standard library's namespace: `std::vector<User>` → `vector<User>` → `vector`; and a constant
  // pointer's `const` (`Env* const` is an `Env*`). A class scope stays (`Paddock::Iterator`, a nested class), its
  // template arguments dropped, and so does a namespace in front of a class (`league::Club`).
  const noNs = keepTypeScopes(raw).replace(/([*&])\s*(?:const|volatile)\b/g, "$1");
  return stripTypeModifiers(noNs, "cpp");
}

/** Parameter type as written for overload ids (`const std::string&`), whitespace collapsed to one space between words. */
function rawCppParamType(raw: string): string {
  return raw.trim().replace(/\s+/g, (run, at: number, s: string) => (/\w/.test(s[at - 1] ?? "") && /\w/.test(s[at + run.length] ?? "") ? " " : ""));
}

/**
 * A trailing attribute macro after a parameter's name (`const Car* car CLUB_LIFETIME_BOUND`, `Car* car CLUB_GUARDED_BY(mu)`):
 * an all-caps word with an underscore, which no parameter name is, behind a `type name` that stands on its own. The
 * parameter is read without it, so the name is `car`, not the macro.
 */
const ATTRIBUTE_MACRO = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;
const TYPE_WORD = /^(?:u?(?:int|long|short|char)|unsigned|signed|float|double|bool|auto|const|volatile|struct|class|enum|union|typename)$/;

/** The identifier ending `text` and where it starts, read once backwards. */
function trailingWord(text: string): { word: string; index: number } | null {
  let at = text.length;
  while (at > 0 && /\w/.test(text[at - 1]!)) at--;
  return at < text.length && /[A-Za-z_]/.test(text[at]!) ? { word: text.slice(at), index: at } : null;
}

function withoutAttributeMacro(core: string): string {
  // The macro's own arguments, `(mu)`, then its name: each read once from the end.
  let head = core.trimEnd();
  if (head.endsWith(")")) {
    const open = head.lastIndexOf("(");
    if (open < 0 || head.slice(open + 1, -1).includes(")")) return core;
    head = head.slice(0, open).trimEnd();
  }
  const macro = trailingWord(head);
  if (!macro || !ATTRIBUTE_MACRO.test(macro.word) || !/\s/.test(head[macro.index - 1] ?? "")) return core;
  const rest = head.slice(0, macro.index).trimEnd();
  // What stays is a `type name` of its own: a name, then something before it that is no type word (`unsigned long SIZE_T`).
  const name = trailingWord(rest);
  if (!name || TYPE_WORD.test(name.word) || !/[\w>*&\]\s]/.test(rest[name.index - 1] ?? "")) return core;
  return rest.slice(0, name.index).trim() === "" ? core : rest;
}

/**
 * An unnamed parameter written as a SFINAE gadget: an `enable_if`/`constraint` template-id (`constraint_t<is_x<E>::value>`,
 * `std::enable_if_t<cond, int>`) or a template-id whose last argument is a boolean trait (`Gate<is_x<E>::value>`,
 * `Gate<std::is_integral_v<T>>`, the latter only where it has a default value, the gadget idiom): no call passes it. A pointer or
 * reference one is no gadget, nor is a tag a call passes (`std::integral_constant<bool, kFast_v>` without a default).
 */
function isOverloadConstraint(written: string, defaulted: boolean): boolean {
  // A pointer or reference (`enable_if_t<cond>*`, passed `0`) is an argument the overload takes, a priority trick, no gadget.
  if (/[*&]$/.test(written)) return false;
  if (/\b(?:enable_if|disable_if|constraint)\w*\s*</i.test(written)) return true;
  return defaulted && !/\b(?:integral_constant|bool_constant|true_type|false_type)\b/.test(written) && /^[A-Za-z_][\w:]*<.*(?:::value|_v)>$/s.test(written);
}

/**
 * A word after the last `*` or `&` that is no qualifier is a nullability or lifetime annotation (`char* absl_nonnull`,
 * `Car* _Nonnull`): no part of the type, which a pointer parameter's key must not carry.
 */
function withoutAnnotationWords(typePart: string): string {
  const sign = Math.max(typePart.lastIndexOf("*"), typePart.lastIndexOf("&"));
  const tail = typePart.slice(sign + 1);
  if (sign < 0 || !/^[\w\s]*$/.test(tail)) return typePart;
  const words = tail.split(/\s+/).filter((w) => w !== "");
  const kept = words.filter((w) => POINTER_QUALIFIER.test(w));
  return kept.length === words.length ? typePart : typePart.slice(0, sign + 1) + kept.map((w) => ` ${w}`).join("");
}

function parseCppParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim().replace(/\/\*.*?\*\//g, "");
  if (!trimmed || trimmed === "void") return null;
  // C's `...`: the arguments past the typed parameters, any number of them.
  if (trimmed === "...") return { name: "...", type: null, defaultValue: null, variadic: true };

  // Split off a default value (`= expr`) — keep it for the param info.
  let defaultValue: string | null = null;
  let core = trimmed;
  const eq = core.indexOf("=");
  if (eq >= 0) {
    defaultValue = core.slice(eq + 1).trim();
    core = core.slice(0, eq).trim();
  }
  // A blanked comment leaves a gap in the type (`const   Squad<T>`).
  core = withoutAttributeMacro(core).replace(/\s{2,}/g, " ");

  // An array reference or pointer (`const char (&name)[N]`, `Car (*cars)[4]`) is its element type as an array.
  const arrayRef = /^(.+?)\(\s*[*&]+\s*([a-zA-Z_]\w*)?\s*\)\s*\[[^\]]*\]$/.exec(core);
  if (arrayRef && /[\w>]\s*$/.test(arrayRef[1]!)) {
    // The type keeps the array marker (`Car[]`), so the variable is no `Car` and an overload pick tells the array from one element.
    return { name: arrayRef[2] ?? "_", type: `${stripCppType(arrayRef[1]!)}[]`, defaultValue, typeAsWritten: `${rawCppParamType(arrayRef[1]!)}[]` };
  }
  const arrayStripped = core.replace(/\s*\[[^\]]*\]\s*$/, "");
  const m = arrayStripped.match(/^(.+?)([*&\s])\s*([a-zA-Z_]\w*)\s*$/);
  // A parameter pack (`Args&&... args`, an unnamed `Args&&...`) takes any number of arguments, none included.
  const pack = /\.\.\.$/.test(m ? m[1]!.trimEnd() : arrayStripped.trimEnd());
  if (!m) {
    const stripped = stripCppType(arrayStripped);
    const written = rawCppParamType(arrayStripped);
    const name = functionPointerParamName(arrayStripped) ?? "_";
    return {
      name,
      type: stripped,
      defaultValue,
      ...(pack ? { variadic: true } : {}),
      ...(written && written !== stripped ? { typeAsWritten: written } : {}),
      ...(name === "_" && isOverloadConstraint(written, defaultValue !== null) ? { phantom: true as const } : {}),
    };
  }
  // An array parameter (`int row[]`, `const int row[4]`) is a pointer to its element: it takes a pointer argument.
  const decayed = arrayStripped !== core;
  const typePart = withoutAnnotationWords((m[1] + m[2]).trim()) + (decayed ? "*" : "");
  // A pointer to a character is a C string, which a string literal is: the pointer stays, so overloads can tell
  // `log(const char*)` from `log(char)` (every other pointer and reference is dropped, as a receiver's type is).
  const type = stripCppType(typePart);
  const stripped = type && /\bchar\s*\*/.test(typePart) ? `${type}*` : type;
  const written = rawCppParamType(typePart);
  // `type` stays stripped for linking; `typeAsWritten` keeps `const std::string&` for overload ids.
  return {
    name: m[3]!,
    type: stripped,
    defaultValue,
    ...(pack ? { variadic: true } : {}),
    ...(written && written !== stripped ? { typeAsWritten: written } : {}),
  };
}

/** `line` past the `template <…>` heads it opens with: `Garage pick(…)` of `template <class T> Garage pick(…)`. */
function pastTemplateHeads(line: string): string {
  for (let m; (m = /^\s*template\s*</.exec(line)); ) {
    let angles = 1;
    let parens = 0;
    let i = m[0].length;
    for (; i < line.length && angles > 0; i++) {
      const ch = line[i];
      if (ch === "(") parens++;
      else if (ch === ")") parens--;
      else if (parens === 0 && ch === "<") angles++;
      else if (parens === 0 && ch === ">") angles--;
    }
    if (angles > 0) return line;
    line = line.slice(i);
  }
  return line;
}

function parseCppReturnType(line: string): string | null {
  line = pastTemplateHeads(line);
  // Skip constructors/destructors (`MyClass::MyClass(...)`, `~MyClass()`).
  if (/^\s*~/.test(line)) return null;
  // `Car* operator->()` (or `Car* CarHolder::operator->()`): the type the member-access operator hands a holder's members on to.
  const arrow = /\boperator\s*->\s*\(/.exec(line);
  let head: string | undefined;
  if (arrow) {
    let end = arrow.index;
    if (line.slice(0, end).endsWith("::")) while (end > 0 && /[\w:<>,]/.test(line[end - 1]!)) end--;
    head = line.slice(0, end);
    if (/[^\w:<>,*&\s]/.test(head)) return null;
  } else head = line.match(/^\s*((?:[\w:<>,*&\s]+?))\s+([a-zA-Z_]\w*(?:::~?[a-zA-Z_]\w*)?)\s*\(/)?.[1];
  if (head === undefined) return null;
  const raw = head.trim()
    .replace(/^(?:(?:static|inline|extern|virtual|constexpr|explicit|friend|const|volatile)\b\s*)+/, "")
    .trim();
  if (!raw || raw === "void") return null;
  return stripCppType(raw);
}

/** A `using` that follows a brace or another statement, and the names of one that lists several (C++17 `using league::rank, league::seed;`). */
const USING_BEHIND = /[{};](?=\s*using\s+(?:namespace\s+)?[\w:]+(?:\s*,\s*[\w:]+)*\s*;)/g;
const USING_LIST = /^(\s*using\s+)([\w:]+(?:\s*,\s*[\w:]+)+)(?=\s*;)/;

/** One line cut before each `using` on it, and a `using` of several names into one of each. */
function usingPieces(line: string): string[] {
  const pieces: string[] = [];
  let from = 0;
  for (const m of blankCFamilyLine(line).matchAll(USING_BEHIND)) {
    pieces.push(line.slice(from, m.index + 1));
    from = m.index + 1;
  }
  pieces.push(from ? line.slice(from) : line);
  return pieces.flatMap((piece) => {
    const list = USING_LIST.exec(piece);
    if (!list) return [piece];
    const names = list[2]!.split(",");
    return names.map((name, k) => `${list[1]}${name.trim()}${k < names.length - 1 ? ";" : piece.slice(list[0].length)}`);
  });
}

/**
 * The lines with each `using` that follows a brace or another statement (`namespace pitch { using league::rank;`), and each
 * name of one that lists several, put on a line of its own, as the import pattern reads one, and the line each came from
 * (undefined: nothing was split).
 */
function usingsOnOwnLines(lines: string[]): { lines: string[]; lineOf?: number[] } {
  let split: string[] | undefined;
  let lineOf: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const pieces = line.includes("using") && !/^\s*#/.test(line) ? usingPieces(line) : [line];
    if (pieces.length > 1 && !split) { split = lines.slice(0, i); lineOf = split.map((_, k) => k + 1); }
    if (!split) continue;
    for (const piece of pieces) {
      split.push(piece);
      lineOf.push(i + 1);
    }
  }
  return split ? { lines: split, lineOf } : { lines };
}

export const cppSpec: RegexLangSpec = {
  language: "cpp",
  extensions: [".h", ".cpp", ".cc", ".cxx", ".hpp", ".hxx", ".hh", ".cu", ".cuh", ".ipp", ".tpp"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  conditionalBlocks: (lines) => conditionalBlocks(lines, true),

  // CUDA kernel launch `vecAdd<<<grid, block>>>(a, b, n)` (or
  // `scale<float><<<…>>>(…)`): the call the baseline `name(` never sees.
  // Kernel definitions need nothing — `__global__` reads as part of the type.
  // Read over each parsed function's lines after the grammar's own calls, never the baseline `name(`: `Club c(3);` is a
  // declaration to the grammar and a constructor call to the linker (`RegexLangSpec.declarationCallPatterns`). Without a
  // front end `callPatterns` carries the same pattern. An undeclared-namespace fallback (`league::Table` → bare
  // `Table`) is deliberately not built.
  declarationCallPatterns: [DIRECT_INIT_CALL],
  callPatterns: [
    // A noise-named leaf behind `::` (`::select(…)`, `fmt::format(…)`, `Box<T>::print(…)`) is a path's leaf, never a bare call
    // of the project's own function of the name: this pattern matches nothing and only claims such a leaf from the baseline
    // scan (the parse front end states the same through `CalleeStep.scoped`).
    {
      pattern: /(?!)/,
      buildName: () => ({ name: "", leafName: "" }),
      claimsLeafAt: (line, at) => at >= 2 && line[at - 1] === ":" && line[at - 2] === ":" && CALL_NOISE.has(/^\w+/.exec(line.slice(at, at + 40))?.[0] ?? ""),
      // What these patterns scan the grammar did not read (a file it refused, a macro's block), so no other count is stated.
      argumentsAt: countedArguments,
    },
    GLOBAL_CALL,
    {
      pattern: /\b([A-Za-z_]\w*)\s*(?:<[^<>]*>)?\s*<<<[^;]*?>>>\s*\(/,
      buildName: (m) => ({ name: m[1]!, leafName: m[1]! }),
    },
    // A static member called through its class, `Router::instance()`: the type
    // names the receiver (the baseline reads only `instance`, which any
    // same-named function would capture).
    {
      // A one-letter head is a template parameter (`T::create()`), whose type only the instantiation says.
      // A class path (`Away::Club::create()`, `Table::Iterator::next()`) keeps its capitalized segments: the namespace
      // a capitalized project writes is part of which `Club` is meant, and two of them in one function stay two calls.
      pattern: /(?<![\w:])((?:[a-z_]\w*\s*::\s*)*)((?:[A-Z]\w+\s*::\s*)*[A-Z]\w+)(?:<[^<>;()]*>)?\s*::\s*([a-zA-Z_]\w*)\s*\(/g,
      buildName: (m, line) => {
        const namespaces = m[1]!.replace(/\s+/g, "");
        const path = m[2]!.replace(/\s+/g, "");
        // `new Home::Table::Iterator(…)` constructs the nested class at that path, as `new Club(` constructs `Club`. A one-segment
        // scope (`new Rank::Iterator(…)`, an alias maybe) keeps the owner as the receiver, which the alias follows.
        if (/\bnew\s+(?:::\s*)?$/.test((line ?? "").slice(0, m.index)) && path.includes("::") && /^[A-Z]/.test(m[3]!)) return { name: `${path}::${m[3]}`, leafName: m[3]! };
        // A lowercase namespace in front (`league::Table::make()`) stays on the receiver, so the namesake `rally::Table` is not taken.
        return { name: `${path.includes("::") ? path : m[2]}.${m[3]}`, leafName: m[3]!, receiverType: namespaces + path };
      },
    },
    // `new league::Player(…)`: the constructor call keeps the namespace path it is written through, so the namesake
    // `club::Player` is not taken for it. A nested class path (`new Table::Iterator(`) is read above.
    {
      pattern: /(?<![\w:])new\s+(?:::\s*)?((?:[a-z_]\w*\s*::\s*)+)([A-Z]\w*)\s*\(/g,
      buildName: (m) => {
        const path = m[1]!.replace(/\s+/g, "");
        return inStandardNamespace(path) ? { name: m[2]!, leafName: m[2]! } : { name: m[2]!, leafName: m[2]!, receiverType: path + m[2]! };
      },
    },
    DIRECT_INIT_CALL,
    FIELD_PATH_CALL,
    // A method on a call's result, named as the chain: `Router::instance().addPath(p)` is `Router.instance().addPath`,
    // `Router::instance()->addPath(p)` too (`?.` is how the call scan's lines spell `->`, see c-family-code.ts).
    ...callChainPatterns(CPP_CHAIN_HEAD, cppChainHead, 3, String.raw`(?:\??\.|->)`),
    // A free function called through its namespace, `std::find(` or `league::detail::rank<T>(`: named on the namespace,
    // whose path is the receiver type, so no project member of the same name takes the call (`std::find` is never
    // `Table::find`). A capitalized name (`league::FlushScores(`, `league::Club(`) is named the same way: a function or a
    // class constructed, which only the linker tells apart (its namespaced-function step falls back to the class of that
    // path), so a namesake in a nearer namespace (`league::match_internal::FlushScores`) is not taken for it. `new league::Club(`
    // is the `new` pattern's. `unqualifyOwnNamespaces` gives a namespace the file itself opens back its bare names.
    {
      // Written from the global namespace (`::league::rank(`) it is the same path; behind a macro's scope (`SCOPE(cup)::`) it is not.
      pattern: new RegExp(String.raw`(?<![\w:.>$])${NOT_EXPRESSION_KEYWORD}(?:(?<![)\]])::\s*)?((?:[a-z_]\w*\s*::\s*)+)([A-Za-z_]\w*)\s*(?:<[^<>;()]*(?:<[^<>;()]*>[^<>;()]*)*>)?\s*\(`, "g"),
      buildName: (m, line) => {
        if (/^[A-Z]/.test(m[2]!) && /\bnew\s+(?:::\s*)?$/.test((line ?? "").slice(0, m.index))) return { name: "", leafName: "" };
        const path = m[1]!.split("::").map((s) => s.trim()).filter(Boolean);
        return { name: `${path.at(-1)}.${m[2]}`, leafName: m[2]!, receiverType: path.join("::") };
      },
    },
  ],

  functionPatterns: [
    {
      // Definitions: `[modifiers] [return] Name(...)` or `ns::Class::Name(...)`
      // followed by `{` or `:` (member-init list) on the same line.
      pattern: new RegExp(String.raw`^\s*(?!\s)${NOT_A_STATEMENT}${MODIFIERS}(?:${RETURN_CHAR}+?[*&\s>])?${QUALIFIER}${NAME}\s*\(${PARAMS}\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?(?:\{|:[^;:])`),
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: definitionAt(CPP_CODE),
    },
    {
      // An explicit specialization (`template<> void Run<Player>(Player& x) {`): the template arguments follow the name.
      pattern: new RegExp(String.raw`^\s*template\s*<\s*>\s*${MODIFIERS}(?:${RETURN_CHAR}+?[*&\s>])?${QUALIFIER}${NAME}\s*<[^;(){}]*>\s*\(${PARAMS}\)\s*(?:const\s*)?(?:noexcept\s*)?(?:override\s*)?(?:\{|:[^;:])`),
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: definitionAt(CPP_CODE),
    },
    {
      // A signature whose parameter list wraps onto later lines
      // (`Status Convert(ServerContext* context,` …), or one whose body opens
      // on the next line (`void Club::play() const` / `{`): taken when a body
      // follows the closing `)` — a prototype ends with `;`, a call too.
      pattern: new RegExp(String.raw`^\s*(?!\s)${NOT_A_STATEMENT}${MODIFIERS}(?:${RETURN_CHAR}+?[*&\s>])?${QUALIFIER}${NAME}\s*\((?:[^;]*\)[^;{]*|[^;)]*)$`),
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: definitionAt(CPP_CODE),
    },
  ],
  blockEnds: CPP_CODE.blockEnds,
  callSourceLines: CPP_CODE.callSourceLines,

  parseParam: parseCppParam,
  paramComments: true,
  parseReturnType: parseCppReturnType,

  // `struct Base { First actions; void Work() {} };`: the members are on the header line.
  splitHeaderLineMembers: true,

  propertyPatterns: [
    {
      // A field declared with a function type written out: `void (*on_fire)(int);`, `std::function<void(int)> on_sign;`.
      // Its type is kept as written (a function type names no class), flagged `callable` for the value-flow pass.
      pattern: /^\s+(?:mutable\s+|static\s+)*(?:([\w:<>,*&\s]+?)\s*\(\s*\*\s*([A-Za-z_]\w*)\s*\)\s*\(((?:[^()]|\([^()]*\))*)\)\s*(?:noexcept\s*)?|((?:std\s*::\s*)?function\s*<[^;]*>)\s*([A-Za-z_]\w*)\s*)(?:=\s*[^;]+|\{[^;]*\})?\s*;\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/,
      build: (m, line): PropertyInfo | null => {
        const name = m[2] ?? m[5];
        if (!name) return null;
        const ret = m[1]?.trim();
        if (ret && /^(?:return|typedef|using|friend|else|delete|throw|new|case|co_return|co_yield|co_await)\b/.test(ret)) return null;
        const type = m[4] ? m[4].replace(/\s+/g, " ").trim() : `${ret} (*)(${m[3]!.trim()})`;
        return { name, type, visibility: "public", isStatic: /^\s*static\b/.test(line ?? ""), isReadonly: false, callable: true };
      },
    },
    {
      // An annotation macro may follow the declarator: `Coach coach_ GUARDED_BY(mu_);`.
      // A trailing comment may follow it: `Version* current_;  // == dummy_versions_.prev_`.
      // An alignment specifier may lead it: `alignas(8) detail::Lift& lift_;`.
      pattern: /^\s+(?:alignas\s*\([^()]*\)\s*)?(?:mutable\s+|static\s+|const\s+)*((?:struct\s+|class\s+|enum\s+)?[\w:<>,*&\s]+?)[\s*&]+([a-zA-Z_]\w*)\s*(?:\[[^\]]*\])?(?:\s+[A-Z][A-Z0-9_]+(?:\s*\([^()]*\))?)*\s*(?:=\s*[^;]+)?\s*;\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/,
      build: (m): PropertyInfo | null => {
        const rawType = m[1]!.trim();
        const name = m[2]!;
        if (!rawType || /[(){}]/.test(rawType)) return null;
        if (["public", "private", "protected", "return"].includes(rawType)) return null;
        // `friend class Club;`, `class Builder;`, `typedef … T;`, `X& operator=(…) = delete;` declare no field.
        if (name === "operator" || /^(?:friend|typedef|using)\b|\b(?:class|struct|enum|union)$/.test(rawType)) return null;
        // The stars sit in the lazy type or in the separator before the name: `Word* w_`, `Word *w_`.
        const separator = /^[\s*&]+/.exec(m[0].slice(m[0].indexOf(m[1]!) + m[1]!.length))?.[0] ?? "";
        const pointer = /\*$/.test(cppOverloadTypeKey(`${rawType} ${separator}`));
        return {
          name,
          type: stripCppType(rawType),
          visibility: "public",
          isStatic: /^\s*(?:alignas\s*\([^()]*\)\s*)?static\b/.test(m.input ?? ""),
          isReadonly: /^\s*(?:alignas\s*\([^()]*\)\s*)?(?:[\w\s]*\s)?const\b/.test(m.input ?? ""),
          ...(pointer ? { pointer: true as const } : {}),
          ...reachedByField(m.input ?? "", `${rawType}${separator}`, pointer),
        };
      },
    },
  ],

  classPatterns: [
    {
      // An export or attribute macro may stand before the name: `class CLUB_API Kit {`, `struct __declspec(dllexport) Car`.
      // Its bases are read once, over the whole head, by `extractCppClasses`.
      pattern: CLASS_PATTERN,
      getExtends: () => null,
    },
    { pattern: /^\s*(?:typedef\s+)?enum(?:\s+class)?\s+([A-Za-z_]\w*)\s*[:{]?/, getExtends: () => null },
    { pattern: /^\s*typedef\s+struct\s+([A-Za-z_]\w*)\s*\{?/, getExtends: () => null },
    { pattern: /^\s*typedef\s+union\s+([A-Za-z_]\w*)\s*\{?/, getExtends: () => null },
  ],

  // A using-declaration inside a named namespace (`using detail::rank;`) re-exports the name under it (`ImportInfo.declaredIn`).
  extractImports: (written) => {
    const { lines, lineOf } = usingsOnOwnLines(written);
    const imports = extractImportsWithSpec(lines, cppSpec);
    const placed = (): ImportInfo[] => { if (lineOf) for (const i of imports) i.line = lineOf[i.line - 1]!; return imports; };
    const declarations = imports.filter((i) => i.includeStem === undefined && i.specifiers.length === 1 && i.source.includes("::"));
    if (declarations.length === 0) return placed();
    const atNamespaceLevel: boolean[] = [];
    const inNamespace = namespacesByLine(lines, undefined, undefined, atNamespaceLevel);
    for (const i of declarations) {
      const ns = inNamespace[i.line - 1];
      if (ns && atNamespaceLevel[i.line - 1] && !/^\s*using\s+namespace\b/.test(lines[i.line - 1]!)) i.declaredIn = ns;
    }
    return placed();
  },
  importPatterns: [
    {
      pattern: /^\s*#\s*include\s*[<"]([^>"]+)[>"]/,
      getSource: (m) => m[1],
      getIncludeStem: (m) => (m[1].split(/[\\/]/).pop() ?? m[1]).replace(/\.[hH](pp)?$/, ""),
    },
    {
      // `using namespace foo;` / `using foo::bar;`
      pattern: /^\s*using\s+(?:namespace\s+)?([\w:]+)\s*;/,
      getSource: (m) => m[1],
      getSpecifiers: (m) => [m[1].split("::").pop()!],
    },
  ],

  // Raw SQL in string literals — QSqlQuery prepare/exec, sqlite3, ODBC. This is
  // how Qt desktop apps talk to their database (no ORM), so without it the
  // whole DAO layer is invisible to the data-access graph.
  extractDataSources: (lines) => extractSqlStringDataSources(lines),

  // Out-of-line definitions (`User::displayName() {` in User.cpp) belong to
  // their class, and pure virtual declarations are the abstract base's
  // methods (see classes.ts). Overriding `extractClasses` also makes the core
  // drop class methods from the top-level function list.
  extractClasses: (lines, fns) => {
    const classes = extractCppClasses(lines, fns, cppSpec);
    unqualifyOwnNamespaces(lines, fns, classes);
    unqualifyTypeQualifiers(lines, fns);
    return classes;
  },
  postProcessClasses: (lines, classes, _filePath, parsed) => {
    if (parsed?.classHeads) checkClassHeads(classes, parsed.classHeads);
    if (parsed) markMacroCounts(lines, classes.flatMap((c) => c.methods));
    tagQmlElementClasses(lines, classes);
    unqualifyTypeQualifiers(lines, classes.flatMap((c) => c.methods));
    followClassAliasCalls(lines, classes);
    // Writes and throws of a method, inline or out of line (a bare name core keeps where the class declares it).
    for (const cls of classes) {
      for (const m of cls.methods) applyEffects(m, cppMemberEffects(lines, m, true, m.name === cls.name.split("::").pop()));
    }
    markTemplatedFunctions(lines, classes.flatMap((c) => c.methods));
    markFriendOperands(lines, classes);
    markFriends(lines, classes);
    return classes;
  },
  // Writes through typed parameters and locals, and the types a free function throws.
  postProcessFunctions: (lines, fns, filePath, parsed) => {
    if (parsed?.classHeads) openUnclaimedMembers(fns, parsed.classHeads);
    if (parsed) markMacroCounts(lines, fns);
    else markSpecializations(lines, fns);
    for (const fn of fns) applyEffects(fn, cppMemberEffects(lines, fn, false, false));
    const heads = valueTemplateHeads(lines);
    markNonDeducibleTemplates(lines, fns, heads);
    markTemplatedFunctions(lines, fns, heads);
    if (filePath && isTestFile(filePath, "cpp")) markCppTests(fns);
    return fns;
  },
  markLocalCalls: (code, fns) => {
    markLocalCallables(code, fns);
    markQtSlotPasses(code, fns);
  },
  extractValueFlow: (lines, analysis) => extractCFamilyValueFlow(lines, analysis, true),
  extractLocalTypes: (body, fn, first) => extractCFamilyLocalTypes(body, fn.params, cppCollectionElement, cppRangeBindings, first),
  // `using Ride = Car;`, `typedef struct car car_t;`: core types a receiver declared with the alias by what it names.
  extractTypeAliases: extractCFamilyTypeAliases,
  extractLocalAliases: extractCFamilyLocalAliases,
  // `namespace fixtures = club::league_internal::fixtures;`: core reads a call qualified by the alias in the namespace it names.
  extractNamespaceAliases: extractCppNamespaceAliases,
  // `inline namespace v2 {`: its members are the enclosing namespace's too, as core reads a path written through it.
  extractInlineNamespaces: inlineNamespacesOf,
  // `namespace league { namespace pitch {`, `namespace kit { using motors::Car; }`: core reads `pitch` and `kit` as the
  // project's namespaces even where no function or class was read in them.
  extractNamespaceBodies: extractCppNamespaceBodies,
  extractTemplateParameterNames: templateParameterNamesOf,
  extractRenamingMacros: extractCFamilyRenamingMacros,
  // `#define for_each_club(c, l) …` outside a function: a call of it links to the definition (and, through
  // `MacroInfo.calls`, to the calls its body makes).
  extractMacros: (lines, analysis) => extractCFamilyMacros(lines, analysis, true),
  extractStringConstants: extractCppStringConstants,

  // Qt Widgets `connect(Widget, &QClass::signal, this, &Dlg::slot)` wiring —
  // the handlers that Designer .ui forms don't carry (see connect-elements.ts).
  extractInteractiveElements: extractCppConnectElements,

};

/** The call patterns that name a call the parse read: it states a global call (`GLOBAL_CALL`) from the callee itself. */
export const PARSED_CALL_PATTERNS: readonly CallPattern[] = (cppSpec.callPatterns ?? []).filter((p) => p !== GLOBAL_CALL);
