import type { FunctionInfo, ParamInfo } from "../../../types/analysis.js";
import { blankCFamilyLine } from "./regex-base.js";
import { AliasFlow } from "./alias-flow.js";
import { splitTopLevelCommas as topLevelCommas } from "./text-scan.js";

type LocalTypes = NonNullable<FunctionInfo["localTypes"]>;

/** Words before a declaration's type that say nothing of which type it is. */
const SPECIFIERS = new Set(["const", "constexpr", "constinit", "static", "volatile", "register", "thread_local", "inline", "mutable", "struct", "class", "enum", "union", "typename", "extern"]);
/** Names that open a statement which declares nothing. */
const NOT_A_TYPE = new Set([
  "return", "delete", "throw", "goto", "case", "default", "else", "new", "using", "typedef", "namespace", "template",
  "public", "private", "protected", "friend", "operator", "break", "continue", "do", "if", "while", "for", "switch",
  "co_return", "co_yield", "co_await", "sizeof", "alignof", "decltype", "static_assert", "this", "asm", "requires",
  "emit", "Q_EMIT",
]);
/** Types whose values have no members to call: never written out. */
const PRIMITIVES = new Set([
  "void", "bool", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "wchar_t", "char8_t",
  "char16_t", "char32_t", "size_t", "ssize_t", "ptrdiff_t", "intptr_t", "uintptr_t", "int8_t", "int16_t", "int32_t",
  "int64_t", "uint8_t", "uint16_t", "uint32_t", "uint64_t", "_Bool",
]);
/** Factories whose result is a pointer to their type argument: `std::make_unique<Club>(…)` is a `Club` to call. */
const POINTER_FACTORIES = /^(?:std\s*::\s*)?(?:make_unique|make_shared|allocate_shared)\s*</;
/** Casts whose result is their type argument. */
const CASTS = /^(?:std\s*::\s*)?(?:static_cast|dynamic_cast|reinterpret_cast|const_cast|static_pointer_cast|dynamic_pointer_cast|qobject_cast)\s*</;
/** A declaration of an alias inside a body: `using Al = Second;` (groups 2, 3) or `typedef Second Al;` (groups 4, 5). Reads the aliased type, so only the typedef shapes it can type; `ALIAS_NAME` in c-family-callables.ts reads just the name of the same syntax. */
const LOCAL_ALIAS = /^(\s*(?:[{}]\s*)*)(?:using\s+([A-Za-z_]\w*)\s*=\s*(?:typename\s+)?([^;{}]+);|typedef\s+((?:(?:const|struct|class)\s+)*[A-Za-z_][\w:]*(?:<[^;{}]*>)?(?:::\w+)*)\s*(?:[*&]\s*)?([A-Za-z_]\w*)\s*;)/;
/**
 * A line that may declare: a type's last word or template argument (`Squad<Coach, 2>`, a number closing it too) before a
 * declarator's name; or template arguments whose last one ends in parentheses (`Bay<int, decltype(cmp)*> bay`), or none at all (`Table<Club, Steward<>> table`).
 */
const DECLARATION_HINT = /\w[\s*&>]+[A-Za-z_[]|[)<][\s*&]*>[\s*&>]*[A-Za-z_[]/;
/** Statements a body opens that hold a declaration in their parentheses: `for (Club* c : clubs)`, `catch (const Foul& f)`. */
const HEADS = /\b(for|if|while|switch|catch)\s*\(/g;

/**
 * Locals whose type a C or C++ body states, for the linker to type a member call on them (`c.seal()`, `p->drill()`):
 *
 *   Crate c;  Crate c(3);  Crate c{3};  Crate c = Crate();     → Crate
 *   Coach* p = new Coach();  const Coach& r = pick();          → Coach (the declared type wins)
 *   std::unique_ptr<Coach> sp;                                → unique_ptr<Coach> (core unwraps the manifest's wrappers)
 *   auto p = new Coach(…);  auto c = Crate{};                 → Coach, Crate
 *   auto o = std::unique_ptr<Coach>(new Coach);              → unique_ptr<Coach>
 *   auto sp = std::make_unique<Coach>(…);                     → Coach
 *   auto* c = dynamic_cast<Coach*>(x);                        → Coach
 *   auto r = repo.find(id);  auto s = Store::open(p);          → `from` the call, typed by its declared return
 *   auto c = Crate(3);                                        → `from`: a construction, or a function's result
 *   auto r = read<Opts>(buf);                                 → read<Opts>, `calledAs` `read(buf)`: a class template's
 *                                                               construction, or a function template's result
 *   for (Coach* c : coaches)  catch (const Foul& f)           → Coach, Foul
 *
 * Types are written as the parameters' are (namespaces, `const`, `*` and `&` dropped, template arguments kept).
 * Primitives are left out. A name declared again with another or an unknown type (`auto x = …` the reading cannot
 * type, a structured binding, a range-for over `auto`), or shadowing a parameter of another type (`{ Brake T; … }`
 * in `Shadow(Engine T)`), is written untyped (`type: ""`): which binding a call sees cannot be told, and neither the
 * parameter nor a field of that name may answer it. Where `firstLine` is given, a name declared with different types in
 * blocks apart (`{ Squad<A> v; … } { Squad<B> v; … }`) is written once per block, with the lines it is visible on.
 */
export function extractCFamilyLocalTypes(
  rawBodyLines: readonly string[],
  params: readonly ParamInfo[],
  /** C++: the element a declared container type states (`vector<Club>` → `Club`); unset where there is no range-for. */
  elementOf?: (type: string, as?: "iterated" | "dereferenced") => string | null,
  /** C++: the key and value classes a declared map type states, each null when it is no class; null for a type that is no map. */
  pairOf?: (type: string) => readonly (string | null)[] | null,
  /** The 1-based line of the body's first line: a block's bindings then state the lines they are visible on. */
  firstLine?: number,
): LocalTypes {
  const bodyLines = joinSplitDeclarations(joinSplitTypedefs(rawBodyLines));
  // The block each typed declaration stands in (null: the body itself), by name, and the innermost block open.
  type Block = { parent: Block | null; end?: number };
  let block: Block | null = null;
  let lineAt = 0;
  const placed = new Map<string, Array<{ type: string; index: number; block: Block | null }>>();
  const seen = new Map<string, Set<string>>();
  // Per name, whether each declaration of it is a pointer (`Word* w`): the flag is written only where every one is.
  const pointerSeen = new Map<string, Set<boolean>>();
  const unknown = new Set<string>();
  const fromCalls = new Map<string, Set<string>>();
  // Per name, the call each `Name<args>(…)` declaration of it may be (`calledAs`), and the names some other declaration types.
  const calledAs = new Map<string, string>();
  const typedOtherwise = new Set<string>();
  // `auto& q = p;`: the name another name was assigned from; `code` is the cleaned text, searched for later assignments.
  const aliasFroms = new Map<string, Set<string>>();
  const aliasBinds = new Map<string, number>();
  const code: string[] = [];
  // `for (auto& p : <source>)`: what the loop variable is the element of, settled once every declaration is read.
  const ranges: Array<{ name: string; source: string; iterator?: { call: string | undefined }; pairIndex?: number }> = [];
  // Every name's bindings in text order: an alias of a name bound more than once takes the one before it.
  const flow = new AliasFlow();
  // `using Al = Second;` / `typedef Second Al;` inside the body: the name stands for its type until the block closes,
  // so a local declared `Al x;` is a `Second` whatever a file-level `Al` names.
  const localAliases: Array<{ name: string; type: string; depth: number }> = [];
  let depth = 0;
  const mayAlias = bodyLines.some((l) => /\b(?:using|typedef)\b/.test(l));
  const record = (d: Declared, outside = false): void => {
    if (d.type !== null && localAliases.length > 0) {
      // Only an unqualified written name is the alias: `typename std::iterator_traits<T>::value_type` is not `value_type`.
      const alias = d.qualified ? undefined : [...localAliases].reverse().find((a) => a.name === d.type);
      // An alias inside a template argument (`unique_ptr<Ride>`) stands for its type as well.
      const inner = alias ? alias.type : substituteAliases(d.type, localAliases);
      if (inner !== d.type) d = { ...d, type: inner };
    }
    flow.bind(d.name, d.rangeOver === undefined && d.alias === undefined && d.from === undefined ? d.type : null, outside);
    if (d.alias !== undefined) flow.alias(d.name, d.alias);
    if (d.rangeOver !== undefined && elementOf) { ranges.push({ name: d.name, source: d.rangeOver, ...(d.iterator ? { iterator: { call: d.from } } : {}), ...(d.pairIndex !== undefined ? { pairIndex: d.pairIndex } : {}) }); return; }
    if (d.alias !== undefined) {
      (aliasFroms.get(d.name) ?? aliasFroms.set(d.name, new Set()).get(d.name)!).add(d.alias);
      aliasBinds.set(d.name, (aliasBinds.get(d.name) ?? 0) + 1);
      return;
    }
    if (d.type === null && d.from === undefined) { unknown.add(d.name); return; }
    if (d.from !== undefined) {
      const calls = fromCalls.get(d.name) ?? fromCalls.set(d.name, new Set()).get(d.name)!;
      calls.add(`${d.fromIndex ?? ""}\u0000${d.from}`);
      return;
    }
    const types = seen.get(d.name) ?? seen.set(d.name, new Set()).get(d.name)!;
    types.add(d.type!);
    if (!outside) (placed.get(d.name) ?? placed.set(d.name, []).get(d.name)!).push({ type: d.type!, index: lineAt, block });
    if (d.calledAs === undefined) typedOtherwise.add(d.name);
    else if (!calledAs.has(d.name)) calledAs.set(d.name, d.calledAs);
    (pointerSeen.get(d.name) ?? pointerSeen.set(d.name, new Set()).get(d.name)!).add(!!d.pointer);
  };

  for (const [index, raw] of bodyLines.entries()) {
    lineAt = index;
    if (firstLine !== undefined && index > 0) block = closeBlocks(blankCFamilyLine(bodyLines[index - 1]!), block, index - 1);
    if (!DECLARATION_HINT.test(raw) && !(mayAlias && /[{}]/.test(raw))) continue;
    const line = blankCFamilyLine(raw);
    // Block depth, and the aliases this line declares at it; those of a block this line closes end with it.
    const alias = mayAlias ? LOCAL_ALIAS.exec(line) : null;
    for (let at = 0; mayAlias && at < line.length; at++) {
      if (alias && at === alias.index + alias[1]!.length) {
        const name = alias[2] ?? alias[5]!;
        const written = alias[3] ?? alias[4]!;
        // An alias of an earlier one in scope is its target; one of a type no class names (`int`) still shadows the outer name.
        const target = cFamilyTypeName(written) ?? written.trim();
        const chained = [...localAliases].reverse().find((a) => a.name === target);
        if (target && target !== name) localAliases.push({ name, type: chained?.type ?? substituteAliases(target, localAliases), depth });
      }
      if (line[at] === "{") depth++;
      else if (line[at] === "}") {
        depth--;
        while (localAliases.length > 0 && localAliases[localAliases.length - 1]!.depth > depth) localAliases.pop();
      }
    }
    if (!DECLARATION_HINT.test(raw)) continue;
    // A statement's own head: `for (…)`'s declaration is read apart from the statement it controls. In a condition
    // only one with an initializer declares (`if (Club* c = find())`); `if (a < b && c > d)` compares.
    let rest = line;
    HEADS.lastIndex = 0;
    for (let m = HEADS.exec(line); m; m = HEADS.exec(line)) {
      const open = m.index + m[0].length - 1;
      const close = closing(line, open);
      if (close < 0) continue;
      // `for (int i = 0; i < n; i++)`, `if (auto c = pick(); c)`: the declaration is the first clause.
      const inner = line.slice(open + 1, close).split(";")[0]!;
      for (const d of declarations(inner, m[1] !== "catch")) record(d, true);
      rest = rest.slice(0, open) + " ".repeat(close - open + 1) + rest.slice(close + 1);
    }
    code.push(rest);
    // Only a statement a `;` ends on this line is an alias: `auto club = league` may go on below (`.first();`).
    const pieces = rest.split(";");
    for (const [at, piece] of pieces.entries()) {
      const lead = /^(?:\s*(?:[{}]|else\b|do\b|(?:case\b[^:]*|default|public|private|protected)\s*:(?!:)))*\s*/.exec(piece)![0].length;
      flow.advance(piece.slice(0, lead));
      const declared = declarations(piece, false);
      // `p = new Garage();` writes a name declared earlier.
      const write = declared.length === 0 ? /^((?:else\s+)?(?:(?:if|while|for)\b\s*)?)([A-Za-z_]\w*)\s*((?:[-+*/%&|^]|<<|>>)?)=(?![=>])\s*(.*)$/s.exec(piece.slice(lead)) : null;
      // A braceless `if (c) p = …;` / `else p = …;` writes in a block of its own.
      if (write) flow.bind(write[2]!, write[3] ? null : constructedType(write[4]!), write[1]! !== "" || /\belse\b/.test(piece.slice(0, lead)));
      for (const d of declared) record(at < pieces.length - 1 || d.alias === undefined ? d : { name: d.name, type: null });
      flow.advance(piece.slice(lead));
      if (at < pieces.length - 1) flow.terminate();
    }
  }

  const out: LocalTypes = [];
  if (firstLine !== undefined && bodyLines.length > 0) closeBlocks(blankCFamilyLine(bodyLines[bodyLines.length - 1]!), block, bodyLines.length - 1);
  // A range-for over a name typed as a container takes its element; over a call or a field it is the linker's to read.
  const elementFroms = new Map<string, Set<string>>();
  const rangeUnknown = new Set<string>();
  const iterators = new Set<string>();
  let joined: string | null = null;
  const bodyText = (): string => (joined ??= bodyLines.join("\n"));
  // The call an iterator local is initialized from, per container name: `from` of its `iterator` entry.
  const iteratorCalls = new Map<string, string>();
  // `it->second` (an iterator) or `p.second` (a range-for local) is read in the body.
  const pairUsed = (name: string, arrow: boolean): boolean => new RegExp(`(?<![\\w.>$])${name}\\s*${arrow ? "(?:->|\\.)" : "\\."}\\s*(?:first|second)\\b`).test(bodyText());
  // `for (auto& [id, club] : clubs)`: the name bound at a position of a map's pair, typed by the key or value the declaration states.
  const pairFroms = new Map<string, Set<string>>();
  for (const { name, source, iterator, pairIndex } of ranges) {
    if (iterator) iterators.add(name);
    if (pairIndex !== undefined) {
      const over = /^(?:this\s*->\s*)?([A-Za-z_]\w*)$/.exec(source.replace(/;?\s*$/, "").trim())?.[1];
      const param = over ? params.find((p) => p.name === over) : undefined;
      const types = over ? seen.get(over) : undefined;
      const held = param ? cFamilyTypeName(param.type ?? "") : types?.size === 1 && over && !unknown.has(over) && !fromCalls.has(over) ? [...types][0]! : null;
      const side = held && pairOf ? pairOf(held)?.[pairIndex] : null;
      if (side && !PRIMITIVES.has(side)) (seen.get(name) ?? seen.set(name, new Set()).get(name)!).add(side);
      // A name the body does not declare is a field of the class (or a global): read off its declaration.
      else if (over && !held && !param && !seen.has(over) && !unknown.has(over) && !fromCalls.has(over)) (pairFroms.get(name) ?? pairFroms.set(name, new Set()).get(name)!).add(`${pairIndex}\u0000${over}`);
      else rangeUnknown.add(name);
      continue;
    }
    const text = source.replace(/;?\s*$/, "").replace(/\s*->\s*/g, ".").replace(/^\*+/, "").trim();
    let element: string | null = null;
    let from: string | null = null;
    if (/^[A-Za-z_]\w*$/.test(text)) {
      const param = params.find((p) => p.name === text);
      const types = seen.get(text);
      const declared = param ? cFamilyTypeName(param.type ?? "") : types?.size === 1 && !unknown.has(text) && !fromCalls.has(text) ? [...types][0]! : null;
      element = declared ? elementOf!(declared, iterator ? "iterated" : undefined) : null;
      // A name the body does not declare is a field of the class: read off its declaration.
      if (!element && !param && !seen.has(text) && !unknown.has(text) && !fromCalls.has(text)) from = text;
    } else if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(text)) from = text;
    else from = initializerCall(text);
    if (element && !PRIMITIVES.has(element)) {
      (seen.get(name) ?? seen.set(name, new Set()).get(name)!).add(element);
    } else if (from) {
      (elementFroms.get(name) ?? elementFroms.set(name, new Set()).get(name)!).add(from);
      if (iterator?.call) iteratorCalls.set(`${name}\u0000${from}`, iterator.call);
    } else if (iterator?.call) {
      // Over a name the body declares that is no collection (`repo.find(2)` on a project class): an ordinary call.
      const calls = fromCalls.get(name) ?? fromCalls.set(name, new Set()).get(name)!;
      calls.add(`\u0000${iterator.call}`);
    } else rangeUnknown.add(name);
  }
  for (const name of rangeUnknown) unknown.add(name);
  // Names the body declares whose binding at a call cannot be told.
  const untold = new Set([...unknown, ...aliasFroms.keys()]);
  for (const [name, froms] of elementFroms) {
    if (seen.has(name) || unknown.has(name) || fromCalls.has(name) || params.some((p) => p.name === name)) {
      untold.add(name);
      continue;
    }
    for (const from of froms) {
      const call = iteratorCalls.get(`${name}\u0000${from}`);
      out.push(call ? { name, type: "", from: call, element: true, iterator: "iterated" } : { name, type: "", from, element: true });
      // `(*it)->kick()` over pointers a field holds: named `it$deref`, the element's pointee.
      if (call && new RegExp(`\\(\\s*\\*\\s*${name}\\s*\\)\\s*->`).test(bodyText())) {
        out.push({ name: `${name}$deref`, type: "", from: call, element: true, iterator: "dereferenced" });
      }
      // A map's iterator: `it->first` / `it->second` are named `it$first` / `it$second` by the reading, typed by the key and value the field declares.
      if (iterators.has(name) ? pairUsed(name, true) : !call && pairUsed(name, false)) {
        out.push({ name: `${name}$first`, type: "", from, fromIndex: 0 }, { name: `${name}$second`, type: "", from, fromIndex: 1 });
      }
    }
  }
  for (const [name, keys] of pairFroms) {
    if (seen.has(name) || unknown.has(name) || fromCalls.has(name) || params.some((p) => p.name === name)) {
      untold.add(name);
      continue;
    }
    for (const key of keys) {
      const [index, from] = key.split("\u0000") as [string, string];
      out.push({ name, type: "", from, fromIndex: Number(index) });
    }
  }
  for (const [name, calls] of fromCalls) {
    if (seen.has(name) || unknown.has(name) || params.some((p) => p.name === name)) {
      untold.add(name);
      continue;
    }
    for (const key of calls) {
      const [index, from] = key.split("\u0000") as [string, string];
      out.push({ name, type: "", from, ...(index ? { fromIndex: Number(index) } : {}) });
    }
  }
  const text = code.join("\n");
  for (const [name, heads] of aliasFroms) {
    const assigned = text.match(new RegExp(`(?<![\\w.>!<=])${name}\\s*=(?!=)`, "g"))?.length ?? 0;
    if (heads.size !== 1 || seen.has(name) || unknown.has(name) || fromCalls.has(name) || params.some((p) => p.name === name) || assigned !== aliasBinds.get(name)) {
      untold.add(name);
      continue;
    }
    // A head bound more than once: the binding before the alias, when it states a type.
    const flowed = flow.typeOf(name);
    if (flowed !== undefined) {
      if (flowed && !PRIMITIVES.has(flowed.split(/[ <]/)[0]!)) { untold.delete(name); out.push({ name, type: flowed }); }
      else untold.add(name);
      continue;
    }
    untold.delete(name);
    out.push({ name, type: "", aliasOf: [...heads][0]! });
  }
  for (const [name, types] of seen) {
    if (types.size > 1 && !unknown.has(name) && !fromCalls.has(name) && !params.some((p) => p.name === name) && firstLine !== undefined) {
      const apart = blockBindings(placed.get(name) ?? []);
      if (apart) {
        for (const b of apart) if (!PRIMITIVES.has(b.type.split(/[ <]/)[0]!)) out.push({ name, type: b.type, line: firstLine + b.index, endLine: firstLine + b.end });
        continue;
      }
    }
    if (unknown.has(name) || types.size !== 1 || fromCalls.has(name)) {
      untold.add(name);
      continue;
    }
    const type = [...types][0]!;
    const param = params.find((p) => p.name === name);
    if (param && cFamilyTypeName(param.type ?? "") !== type) {
      untold.add(name);
      continue;
    }
    if (PRIMITIVES.has(type.split(/[ <]/)[0]!)) continue;
    const pointers = pointerSeen.get(name);
    const called = typedOtherwise.has(name) ? undefined : calledAs.get(name);
    out.push({ name, type, ...(pointers?.size === 1 && pointers.has(true) ? { pointer: true as const } : {}), ...(called ? { calledAs: called } : {}) });
  }
  for (const name of untold) out.push({ name, type: "" });
  return out;
}

/** The innermost block open after `line` (index `index`), its braces read in order: a block it closes gets that line as its end. */
function closeBlocks<B extends { parent: B | null; end?: number }>(line: string, block: B | null, index: number): B | null {
  for (const c of line) {
    if (c === "{") block = { parent: block } as B;
    else if (c === "}" && block) {
      block.end = index;
      block = block.parent;
    }
  }
  return block;
}

/**
 * The bindings of one name declared in blocks apart, each with the last line of its block: every declaration stands in a
 * closed block of its own, none inside another's. Null otherwise (a declaration in the body itself, two in one block).
 */
function blockBindings<B extends { parent: B | null; end?: number }>(decls: ReadonlyArray<{ type: string; index: number; block: B | null }>): Array<{ type: string; index: number; end: number }> | null {
  if (decls.length < 2) return null;
  const blocks = new Set<B>();
  for (const d of decls) {
    if (!d.block || d.block.end === undefined || blocks.has(d.block)) return null;
    blocks.add(d.block);
  }
  for (const d of decls) for (let up = d.block!.parent; up; up = up.parent) if (blocks.has(up)) return null;
  return decls.map((d) => ({ type: d.type, index: d.index, end: d.block!.end! }));
}

interface Declared {
  name: string;
  /** The type written or constructed; null when the declaration states none the reading can tell. */
  type: string | null;
  /** The declarator is a pointer (`Word* w`). */
  pointer?: true;
  /** The type is written through a scope (`std::list<T>::value_type`, `::Ride`): its last name is no local alias. */
  qualified?: true;
  /** The call that initializes it, when that is all that says its type. */
  from?: string;
  /** With `type` read off `Name<args>(…)`: that initializer as a call of the function `Name` (`LocalTypes[].calledAs`). */
  calledAs?: string;
  /** The plain name that initializes it (`auto& q = p`, `= *p`, `= &p`). */
  alias?: string;
  /** A structured binding's position among the names bound from that call's result. */
  fromIndex?: number;
  /** A range-for's source expression, when the variable's type is `auto` (the element of what it iterates). */
  rangeOver?: string;
  /** A structured binding of a range-for: the position of this name in the element's pair. */
  pairIndex?: number;
  /** `auto it = squad.begin();` / `.find(x)`: an iterator over what `rangeOver` names, so it holds that collection's element (and a map's `it->first`/`it->second`). */
  iterator?: true;
}

/** `squad.begin()`, `this->squad.cbegin()`, `clubs.find(id)`: the member functions that return an iterator at an element of the receiver. */
export const ITERATOR_INIT = /^(?:this\s*->\s*)?(?!this\b)([A-Za-z_]\w*)\s*(?:\.|->)\s*(?:c?r?begin|find|lower_bound|upper_bound)\s*\([^()]*\)$/;

/** The declarations one statement makes: `Crate a, *b = make(), c(3)` declares three; `needsInit` in a condition. */
function declarations(statement: string, needsInit: boolean): Declared[] {
  // Braces and labels before the statement: `} else {`, `{ Crate c;`, `case 1:`.
  const text = statement.replace(/^(?:\s*(?:[{}]|else\b|do\b|(?:case\b[^:]*|default|public|private|protected)\s*:(?!:)))*\s*/, "");
  let at = 0;
  const word = (): string | null => {
    const m = /^\s*([A-Za-z_]\w*)/.exec(text.slice(at));
    if (!m) return null;
    at += m[0].length;
    return m[1]!;
  };
  // Specifiers, then the type: a name, `::` paths, template arguments.
  let first: string | null;
  for (;;) {
    const before = at;
    // `::league::Player r;`: a type written from the global namespace.
    if (/^\s*::\s*[A-Za-z_]/.test(text.slice(at))) { first = ""; break; }
    first = word();
    if (first === null) return [];
    if (!SPECIFIERS.has(first)) { at = before; break; }
  }
  const typeStart = at;
  if (/^\s*::/.test(text.slice(at))) at = text.indexOf("::", at) + 2;
  for (;;) {
    const name = word();
    if (name === null || NOT_A_TYPE.has(name)) return [];
    const angle = /^\s*</.exec(text.slice(at));
    if (angle) {
      const close = closingAngle(text, at + angle[0].length - 1);
      if (close < 0) return [];
      at = close + 1;
    }
    const scope = /^\s*::\s*/.exec(text.slice(at));
    if (!scope) break;
    at += scope[0].length;
  }
  // `unsigned long long x`, `long double d`: a primitive spelled in words.
  while (/^\s+(?:int|long|short|char|double|signed|unsigned)\b/.test(text.slice(at))) word();
  const typeText = text.slice(typeStart, at).trim();
  const out: Declared[] = [];
  for (const part of topLevelCommas(text.slice(at))) {
    const d = declarator(part, typeText, needsInit);
    if (!d) return out;
    out.push(...d);
  }
  return out;
}

/** One declarator after the type: `*p = new Club()`, `c(3)`, `&r`, `[a, b] = pair` (a structured binding). */
function declarator(part: string, typeText: string, needsInit: boolean): Declared[] | null {
  const m = /^\s*((?:[*&]|\bconst\b|\bvolatile\b|\s)*)([A-Za-z_]\w*|\[[^\]]*\])\s*(.*)$/s.exec(part);
  if (!m) return null;
  const name = m[2]!;
  const init = m[3]!.trim();
  if (needsInit && !/^(?:=(?!=)|:(?!:)|\{)/.test(init)) return null;
  if (name.startsWith("[")) {
    const names = [...name.slice(1, -1).matchAll(/[A-Za-z_]\w*/g)].map((n) => n[0]);
    // `auto [club, player] = pairOf();`: each name is the element at its position of what the call is declared to
    // return (a pair or tuple the manifest's `tupleElementsOf` reads); typed only when the declaration states it.
    // `for (auto& [id, club] : clubs)`: each name is a position of the map's pair.
    if (typeText === "auto" && init.startsWith(":") && !init.startsWith("::")) return names.map((n, i) => ({ name: n, type: null, rangeOver: init.slice(1).trim(), pairIndex: i }));
    const from = typeText === "auto" && init.startsWith("=") ? initializerCall(init.slice(1).trim()) : null;
    return names.map((n, i) => (from ? { name: n, type: null, from, fromIndex: i } : { name: n, type: null }));
  }
  if (NOT_A_TYPE.has(name) || SPECIFIERS.has(name)) return null;
  // What may follow a declared name: nothing, an initializer, an array bound, a range-for's `:`.
  if (init && !/^(?:=(?!=)|\(|\{|\[|:(?!:))/.test(init)) return null;
  // `Crate c(3)` constructs, `Crate f(int)` would declare a function: both name a Crate as far as calls on it go.
  if (typeText === "auto") {
    if (init.startsWith(":")) return [{ name, type: null, rangeOver: init.slice(1).trim() }];
    if (!init.startsWith("=")) return [{ name, type: null }];
    // `std::move(this->squad)` holds what it moves.
    const written = init.slice(1).trim();
    const moved = /^std\s*::\s*move\s*\(/.exec(written);
    const end = moved ? closing(written, moved[0].length - 1) : -1;
    const value = moved && /^;?$/.test(written.slice(end + 1).trim()) && end > 0 ? written.slice(moved[0].length, end).trim() : written;
    const built = constructedType(value);
    if (built) {
      const called = calledTemplate(value);
      return [{ name, type: built, ...(called ? { calledAs: called } : {}) }];
    }
    const iterOver = ITERATOR_INIT.exec(value.replace(/;\s*$/, ""))?.[1];
    const from = initializerCall(value);
    if (iterOver) return [{ name, type: null, rangeOver: iterOver, iterator: true, ...(from ? { from } : {}) }];
    if (from) return [{ name, type: null, from }];
    const alias = /^[*&]?\s*([A-Za-z_]\w*)$/.exec(value.replace(/;\s*$/, ""))?.[1];
    return alias && alias !== name && !NOT_A_TYPE.has(alias) && alias !== "nullptr" && alias !== "true" && alias !== "false" ? [{ name, type: null, alias }] : [{ name, type: null }];
  }
  const type = cFamilyTypeName(typeText);
  return type ? [{ name, type, ...(/\*/.test(m[1]!) ? { pointer: true as const } : {}), ...(scopedWithin(typeText) ? { qualified: true as const } : {}) }] : null;
}

/** Whether a written type has a `::` outside its template arguments (`a::B`, `X<T>::Y`, `::B`). */
function scopedWithin(typeText: string): boolean {
  let angle = 0;
  for (let i = 0; i < typeText.length; i++) {
    const c = typeText[i];
    if (c === "<") angle++;
    else if (c === ">") angle = Math.max(0, angle - 1);
    else if (angle === 0 && c === ":" && typeText[i + 1] === ":") return true;
  }
  return false;
}

/** A statement opening with a type whose template argument list the line leaves open: `league::Table<Club, int,`. */
const OPEN_TEMPLATE_HEAD = /^\s*(?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*\s*</;

/** How many lines below its head a split declaration is read (a longer one stays unread). */
const SPLIT_DECLARATION_LINES = 6;

/**
 * The lines of a body with each declaration whose template arguments run over several lines
 * (`league::Table<Club, int,` / `    ClubOrder>` / `    table;`) joined on its first line, the lines it took left blank so
 * every index stays the line it was. Joined only where the head leaves its `<` open, no line it takes opens or closes a
 * block, and the `<`s close before the `;` that ends it; each line is read by at most one head, and the span is bounded.
 */
export function joinSplitDeclarations(lines: readonly string[]): readonly string[] {
  let out: string[] | null = null;
  for (let i = 0; i < lines.length; i++) {
    const head = blankCFamilyLine(lines[i]!);
    if (!head.includes("<") || /[;{}]/.test(head) || !OPEN_TEMPLATE_HEAD.test(head)) continue;
    let depth = angleDepth(head);
    if (depth <= 0) continue;
    let joined = lines[i]!.trimEnd();
    for (let j = i + 1; j < lines.length && j <= i + SPLIT_DECLARATION_LINES; j++) {
      const next = blankCFamilyLine(lines[j]!);
      if (/[{}]/.test(next)) break;
      const semi = next.indexOf(";");
      depth += angleDepth(semi >= 0 ? next.slice(0, semi) : next);
      joined += ` ${lines[j]!.trim()}`;
      if (semi < 0) continue;
      if (depth === 0) {
        out ??= [...lines];
        out[i] = joined;
        for (let k = i + 1; k <= j; k++) out[k] = "";
        i = j;
      }
      break;
    }
  }
  return out ?? lines;
}

/** `<` minus `>` in a blanked line, a `->` and a `>>=`/`<<` operator left out. */
function angleDepth(line: string): number {
  let depth = 0;
  for (let k = 0; k < line.length; k++) {
    const c = line[k];
    if (c === "<") {
      if (line[k + 1] === "<") { k++; continue; }
      depth++;
    } else if (c === ">" && line[k - 1] !== "-") depth--;
  }
  return depth;
}

/**
 * The lines of a body with each `typedef` split over two or three lines (`typedef std::set<int>` / `    Squad;`) joined on
 * its first line, the lines it took left blank so every index stays the line it was.
 */
export function joinSplitTypedefs(lines: readonly string[]): readonly string[] {
  if (!lines.some((l) => /\btypedef\b/.test(l))) return lines;
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    if (!/^\s*(?:[{}]\s*)*typedef\b/.test(out[i]!) || /[;{}(]/.test(blankCFamilyLine(out[i]!).replace(/^\s*(?:[{}]\s*)*/, ""))) continue;
    let joined = out[i]!;
    for (let j = i + 1; j < out.length && j <= i + 2; j++) {
      const next = blankCFamilyLine(out[j]!);
      if (/[{}(]/.test(next)) break;
      joined += ` ${out[j]!.trim()}`;
      if (next.includes(";")) {
        out[i] = joined;
        for (let k = i + 1; k <= j; k++) out[k] = "";
        break;
      }
    }
  }
  return out;
}

/**
 * The aliases a function body declares (`using Al = Second;`, `typedef Second Al;`), with the line of the body each
 * is on (0-based) and as the file-level reading spells them. A name declared twice is listed twice; where one
 * ends is the linker's no business, it only asks whether a name is an alias in the function.
 */
export function extractCFamilyLocalAliases(rawBodyLines: readonly string[]): Array<{ name: string; type: string; index: number }> {
  const out: Array<{ name: string; type: string; index: number }> = [];
  const bodyLines = joinSplitTypedefs(rawBodyLines);
  for (let index = 0; index < bodyLines.length; index++) {
    const raw = bodyLines[index]!;
    if (!/\b(?:using|typedef)\b/.test(raw)) continue;
    const line = blankCFamilyLine(raw);
    const m = LOCAL_ALIAS.exec(line);
    if (!m) continue;
    const name = m[2] ?? m[5]!;
    const type = cFamilyTypeName(m[3] ?? m[4]!);
    if (type && type !== name) out.push({ name, type, index });
  }
  return out;
}

/**
 * The scopes a C-family type keeps in front of its name: a class scope, its template arguments dropped
 * (`Paddock<K, C>::Iterator` → `Paddock::Iterator`, a nested class), and the namespaces in front of a class
 * (`league::away::Club`, which another namespace's `Club` is not) — never the standard library's (`std::string`
 * → `string`) nor those in front of a lowercase name (`asio::io_context` → `io_context`).
 */
export function keepTypeScopes(text: string): string {
  return text
    .replace(/(?:^|(?<=[<,\s(]))::/g, "")
    .replace(/(?<![\w:])((?:[A-Za-z_]\w*\s*(?:<[^<>]*>\s*)?::\s*)+)(~?[A-Za-z_]\w*)/g, (_m, chain: string, leaf: string) => {
      const scopes = chain.split("::").map((s) => s.replace(/<[\s\S]*$/, "").trim()).filter(Boolean);
      const namespaces = /^[A-Z]/.test(leaf) && scopes[0] !== "std";
      return [...scopes.filter((s) => namespaces || /^[A-Z]/.test(s)), leaf].join("::");
    });
}

/**
 * A declared type as the parameters spell theirs: `const std::vector<league::Club>&` → `vector<league::Club>`;
 * scopes as `keepTypeScopes` keeps them.
 */
export function cFamilyTypeName(raw: string): string | null {
  const text = keepTypeScopes(raw.replace(/\b(?:const|volatile|struct|class|enum|union|typename)\b/g, " "))
    .replace(/(?<![*&\s])[*&\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return /^[A-Za-z_]\w*/.test(text) ? text.replace(/\s*([<>,])\s*/g, "$1") : null;
}

/** A local alias standing inside a type's template arguments (`unique_ptr<Ride>`) replaced by what it names. */
function substituteAliases(type: string, aliases: ReadonlyArray<{ name: string; type: string }>): string {
  if (aliases.length === 0 || !type.includes("<")) return type;
  return type.replace(/(?<![\w:.])[A-Za-z_]\w*(?![\w:(])/g, (word) => [...aliases].reverse().find((a) => a.name === word)?.type ?? word);
}

/** The type an initializer plainly constructs: `new Club(…)`, `Club()`, `Club{…}`, `std::make_unique<Club>(…)`, a cast. */
function constructedType(value: string): string | null {
  const v = value.replace(/;?\s*$/, "");
  const fresh = /^new\s+((?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*(?:\s*<[^;]*?>)?)\s*(?:[({][\s\S]*)?$/.exec(v);
  if (fresh) return cFamilyTypeName(fresh[1]!);
  const factory = POINTER_FACTORIES.exec(v) ?? CASTS.exec(v);
  if (factory) {
    const open = factory[0].length - 1;
    const close = closingAngle(v, open);
    return close > 0 ? cFamilyTypeName(v.slice(open + 1, close)) : null;
  }
  // `Club{…}`, `league::Club{…}`, `Box<int>()`, `std::unique_ptr<Club>(…)`: a type built whole. `Club(…)` may as well
  // call a function (`NewFixtureList(…)`, `Slot::Create(…)`): it is the linker's to tell, as an initializer call.
  const ctor = /^((?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*)(\s*<[^;()]*>)?\s*([({])/.exec(v);
  if (!ctor || closing(v, ctor[0].length - 1, ctor[3] === "(" ? ")" : "}") !== v.length - 1) return null;
  if (ctor[3] === "{" ? /^[A-Z]/.test(ctor[1]!.split("::").at(-1)!.trim()) || ctor[2] : ctor[2]) return cFamilyTypeName(ctor[1]! + (ctor[2] ?? ""));
  return null;
}

/** What the initializer of an `auto` states of its name: the type it constructs or casts to, or the call it is. */
export function initializerStated(value: string): { type: string } | { from: string } | null {
  const type = constructedType(value);
  const from = type ? null : initializerCall(value);
  return type ? { type } : from ? { from } : null;
}

/**
 * `read<Opts>(buf)`, `codec::read<Opts>(buf)`: a template-id called with parentheses, which constructs a class template or
 * calls a function template — only the project knows which `Name` is. Spelled as `from` spells a call, without the
 * template arguments (`codec::read(buf)`); null for anything else, for a pointer factory or a cast (their type is the
 * value's), and for a name under `std::`, which is never the project's function.
 */
function calledTemplate(value: string): string | null {
  const v = value.replace(/;?\s*$/, "");
  if (POINTER_FACTORIES.test(v) || CASTS.test(v)) return null;
  const call = /^((?:[A-Za-z_]\w*\s*::\s*)*[A-Za-z_]\w*)\s*<[^;()]*>\s*\(/.exec(v);
  if (!call || /^std\s*::/.test(call[1]!)) return null;
  return initializerCall(call[1]! + v.slice(call[0].length - 1));
}

/**
 * An initializer that is a call, for `localTypes[].from`: `repo.find(id)`, `Store::open(p)`, `this->pick()`, spelled
 * with `.` for `->` as the linker reads a receiver chain. Null for anything else (an operator, a literal).
 */
function initializerCall(value: string): string | null {
  const v = value.replace(/;?\s*$/, "").replace(/\s*->\s*/g, ".");
  const m = /^((?:[A-Za-z_]\w*(?:\s*\([^()]*(?:\([^()]*\)[^()]*)*\))?\s*(?:::|\.)\s*)*[A-Za-z_]\w*)\s*\(/.exec(v);
  if (!m || closing(v, m[0].length - 1) !== v.length - 1) return null;
  return v.replace(/\s+/g, " ");
}

/** Index of the bracket closing the one at `open`, or -1. */
function closing(text: string, open: number, close = ")"): number {
  const opener = text[open]!;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === opener) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

/** Index of the `>` closing the `<` at `open` (`>>` closes two), or -1 when a `;` or an unbalanced `)` comes first. */
function closingAngle(text: string, open: number): number {
  let depth = 0;
  let parens = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (c === "(") parens++;
    else if (c === ")" && --parens < 0) return -1;
    else if (c === ";" || c === "{") return -1;
    else if (c === "<" && parens === 0) depth++;
    else if (c === ">" && parens === 0 && --depth === 0) return i;
  }
  return -1;
}

