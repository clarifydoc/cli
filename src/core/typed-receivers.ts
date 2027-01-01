import type { ClassInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";
import { extensionFamily } from "../extractors/plugins/shared/path-utils.js";
import { heldCallsOf, isHandedOnName, isHeldBareCall, restoreHeldCalls } from "../extractors/shared/call-graph.js";
import { receiverTypeName } from "../extractors/shared/type-parser.js";
import { manifestFor } from "../extractors/registry.js";
import { factsFor, loadedFactsFor } from "./plugin-facts.js";
import { ownValue } from "../extractors/shared/own-value.js";

/** Receiver heads that name the current instance (VB spells it `Me`). */
export const SELF_HEADS: ReadonlySet<string> = new Set(["this", "self", "Self", "$this", "cls", "Me", "me"]);

/** Method names that construct an instance of their class. */
const CTOR_NAMES: ReadonlySet<string> = new Set(["constructor", "__init__", "__construct", "New", "new", "init", "initialize"]);

/** Is `method` a constructor of `cls` (named one, or Java/C#-style class-named)? */
export function isConstructor(method: FunctionInfo, cls: ClassInfo): boolean {
  // A nested class named by its path (`Paddock::Iterator`) is constructed by its own name.
  return CTOR_NAMES.has(method.name) || method.name === cls.name || method.name === cls.name.slice(cls.name.lastIndexOf("::") + 2);
}

/**
 * Put back the member calls `extractCalls` held as noise (`repo.find(…)`,
 * `notifier.send(…)` — see `restoreHeldCalls`) whose receiver has a DECLARED
 * object type in scope: a parameter, a typed local, or a field of the
 * enclosing class (own, promoted constructor parameter, or inherited from a
 * base class in the same file). On such a receiver the leaf is a method of a
 * class, not `Array#find` or `res.send`, and the linker can follow it.
 *
 * Run once per file, after extraction and before call classification. Calls
 * whose receiver type is unknown stay dropped — exactly the old behaviour —
 * so untyped code (plain JS, Ruby) sees no new noise. A call of the enclosing
 * class's own method (`this.send(…)`, and a bare `send(…)` where members need
 * no `this.`) — declared by it or a base class in the same file — comes back too.
 */
export function restoreTypedReceiverCalls(analysis: FileAnalysis, caseInsensitive = false, factoryHeads: ReadonlySet<string> = new Set()): void {
  const language = analysis.language;
  const bareIsMember = factsFor(language)?.explicitSelfMembers !== true;
  const fold = (n: string): string => (caseInsensitive ? n.toLowerCase() : n);
  const predeclared = manifestFor(language)?.predeclaredCalls;
  const predeclaredNames = predeclared ? new Set(predeclared.map(fold)) : undefined;
  // A function the file declares itself and keeps to itself (a C `static int write(…)`, an unexported Go `delete`) is what its
  // own bare call means, whatever the language predeclares under that name.
  const ownPrivate = predeclaredNames ? new Set(analysis.functions.filter((f) => f.isExported === false && !/[.:>]/.test(f.name)).map((f) => fold(f.name))) : undefined;
  const declared = (type: string | null | undefined): boolean => receiverTypeName(type, language) !== null;
  const classByName = new Map(analysis.classes.map((c) => [c.name, c]));
  // Where a dotted path is always a path of values, a member called through fields of a typed head (`c.Status.String(`)
  // is the field type's method, as one called on the head itself.
  const valuePaths = !!factsFor(language)?.valuePathsNameNoType;

  const membersOf = (cls: ClassInfo): Set<string> => {
    const names = new Set<string>();
    const seen = new Set<string>();
    for (let c: ClassInfo | undefined = cls; c && !seen.has(c.name); c = c.extends ? classByName.get(c.extends) : undefined) {
      seen.add(c.name);
      for (const p of c.properties) if (declared(p.type) || p.qualifier) names.add(fold(p.name));
      for (const m of c.methods) {
        if (!isConstructor(m, c)) continue;
        for (const p of m.params) if (declared(p.type) || p.qualifier) names.add(fold(p.name));
      }
    }
    return names;
  };

  const scopeOf = (fn: FunctionInfo, members: ReadonlySet<string>): Set<string> => {
    const names = new Set(members);
    for (const p of fn.params) if (declared(p.type) || p.qualifier) names.add(fold(p.name));
    // A local typed only by its initializer call (`from`) counts too: the linker types it by that call's declared return type.
    for (const l of fn.localTypes ?? []) if (declared(l.type) || l.qualifier || (!l.type && l.from && !l.destructured) || (!l.type && l.aliasOf !== undefined) || (!l.type && l.elementOfType !== undefined)) names.add(fold(l.name));
    return names;
  };

  const methodsOf = (cls: ClassInfo, classLevelOnly = false): Set<string> => {
    const names = new Set<string>();
    const seen = new Set<string>();
    for (let c: ClassInfo | undefined = cls; c && !seen.has(c.name); c = c.extends ? classByName.get(c.extends) : undefined) {
      seen.add(c.name);
      for (const m of c.methods) if (!isConstructor(m, c) && (!classLevelOnly || m.classLevel)) names.add(fold(m.name));
    }
    return names;
  };

  // A class the file can name: one it declares, one an import binds (where imports name what a
  // module uses), or — where a package's types need no import — any name shaped like a type.
  const bindsNames = factsFor(language)?.importsBindNames !== undefined;
  const imported = new Set<string>();
  for (const imp of analysis.imports) for (const n of [...imp.specifiers, ...Object.keys(imp.aliases ?? {})]) imported.add(fold(n));
  // A name a named import binds (`import { send } from "./match"`, `from m import parse`): a bare call of it
  // is the imported function, whatever noise its leaf looks like. A namespace import binds a module, not a function.
  const importedFns = new Set<string>();
  for (const imp of analysis.imports) {
    if (imp.isNamespace || imp.executes) continue;
    for (const n of imp.specifiers) importedFns.add(fold(n));
  }
  // A name an import brings into scope as a member of a module (`ImportInfo.inScope`, Scala `import util.Fmt.format`) is no
  // library's: the project pass keeps it where the module is a type the project declares (`dropUnseenNoiseCalls`).
  const scopedByImport = new Set<string>();
  for (const imp of analysis.imports) if (imp.inScope?.names && !imp.isNamespace) for (const n of imp.specifiers) if (imp.inScope.names.includes(ownValue(imp.aliases, n) ?? n)) scopedByImport.add(fold(n));
  const namesClass = (head: string): boolean => {
    // A constant path (`League::Helper`, `V2::Reports::Builder`) names a class when its last name could.
    const names = head.split("::");
    if (!TYPE_SHAPED.test(names.pop()!) || !names.every((n) => /^[A-Z]\w*$/.test(n)) || receiverTypeName(head, language) === null) return false;
    return classByName.has(head) || imported.has(fold(head)) || !bindsNames;
  };

  const restore = (fn: FunctionInfo, members: ReadonlySet<string>, own: ReadonlySet<string>, owner?: ClassInfo): void => {
    if (heldCallsOf(fn.calls).length === 0) return;
    const scope = scopeOf(fn, members);
    // A parameter of that name is a value handed in, not the import.
    const params = new Set(fn.params.map((p) => fold(p.name)));
    // A class method's bare call runs on the class: an instance method of the name is not what it calls.
    const reachable = fn.classLevel && owner ? methodsOf(owner, true) : own;
    restoreHeldCalls(fn.calls, (call, held) => {
      if (isHeldBareCall(held)) {
        // A bare name a scan dropped as noise. Where the front end states `bareSelf` and the enclosing type declares the
        // name, it is that member (`receiverType`: the linker picks among the type's overloads, never among global
        // functions). Otherwise it may be a function of the project: kept as `noiseNamed` for `dropUnseenNoiseCalls`,
        // unless the language predeclares the name, `::format(…)` names the global one, a parameter or typed local
        // holds the name, or an import binds it (a library's `format`).
        if (call.bareSelf && !call.globalScope && owner && ownMethodCall(call.name, reachable, bareIsMember, fold)) {
          call.receiverType = owner.name;
          return true;
        }
        if (!predeclaredNames || call.globalScope || /[.:>]/.test(call.name)) return false;
        const key = fold(call.name);
        if ((predeclaredNames.has(key) && !ownPrivate!.has(key)) || params.has(key) || scope.has(key) || (importedFns.has(key) && !scopedByImport.has(key))) return false;
        call.noiseNamed = true;
        return true;
      }
      // A nearer binding holds the receiver's name: what that one states decides, never the type of the outer one.
      if (call.receiverUntyped) return !!(call.receiverType || call.receiverFrom);
      return (!call.name.includes(".") && importedFns.has(fold(call.name)) && !params.has(fold(call.name))) || factoryProduct(call.name, factoryHeads, params) || receiverIn(call.name, scope, fold, valuePaths) || ownMethodCall(call.name, own, bareIsMember, fold) || classReceiver(call.name, scope, fold, namesClass);
    });
  };

  const none: ReadonlySet<string> = new Set();
  for (const fn of analysis.functions) {
    // A callback written in place in a method (`settings.compareFn = (o) => this.clubs.filter(o)`) runs on its instance.
    const cls = isHandedOnName(fn.name) ? analysis.classes.filter((c) => fn.line >= c.line && fn.endLine <= c.endLine).sort((a, b) => a.endLine - a.line - (b.endLine - b.line))[0] : undefined;
    restore(fn, cls ? membersOf(cls) : none, cls ? methodsOf(cls) : none, cls);
  }
  for (const cls of analysis.classes) {
    if (cls.methods.every((m) => heldCallsOf(m.calls).length === 0)) continue;
    const members = membersOf(cls);
    const own = methodsOf(cls);
    for (const m of cls.methods) restore(m, members, own, cls);
  }
}

/** `store.get` on a local a project factory's call bound (`factoryHeads`): a member of what the factory returns, never `Map#get`. */
function factoryProduct(callName: string, factoryHeads: ReadonlySet<string>, params: ReadonlySet<string>): boolean {
  const parts = callName.split(".");
  return parts.length === 2 && factoryHeads.has(parts[0]!) && !params.has(parts[0]!);
}

/** `send` / `this.send` naming a method of the enclosing class (a bare name only where members need no `this.`). */
function ownMethodCall(callName: string, own: ReadonlySet<string>, bareIsMember: boolean, fold: (n: string) => string): boolean {
  if (own.size === 0) return false;
  const parts = callName.split(".");
  if (parts.length === 1) return bareIsMember && own.has(fold(parts[0]!));
  return parts.length === 2 && SELF_HEADS.has(parts[0]!) && own.has(fold(parts[1]!));
}

/** A type's spelling: capitalized, with a lower-case letter (`ClubStore`, never a `LOG` constant). */
const TYPE_SHAPED = /^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/;

/**
 * `ClubStore.find(…)` — a static call on a class (no name in scope spells the
 * head): the leaf is the class's method, never `Array#find` or a logger's
 * `log`. Whether the project declares the class is the linker's to say.
 */
function classReceiver(callName: string, scope: ReadonlySet<string>, fold: (n: string) => string, namesClass: (head: string) => boolean): boolean {
  const parts = callName.split(".");
  return parts.length === 2 && !scope.has(fold(parts[0]!)) && namesClass(parts[0]!);
}

/**
 * `repo.find` / `this.repo.find` / `self.repo.find` with `repo` in scope; and a method on a chain whose head is
 * typed — a type's function (`Season.named().close`) or a member of a name in scope (`repo.find().close`) —
 * which the linker types step by step through declared return types.
 */
function receiverIn(callName: string, scope: ReadonlySet<string>, fold: (n: string) => string, valuePaths = false): boolean {
  const parts = callName.split(".");
  if (parts.length < 2) return false;
  const call = parts.findIndex((p) => p.endsWith("()"));
  if (call >= 0 && call < parts.length - 1) {
    const head = parts.slice(0, call + 1).map((p) => p.replace(/\(\)$/, ""));
    if (head.length >= 2 && /^[A-Z]/.test(head[0]!)) return true;
    const names = head.length >= 2 && SELF_HEADS.has(head[0]!) ? head.slice(1) : head;
    return names.length === 2 && scope.has(fold(names[0]!));
  }
  // `x?.find`, `x!.find`, `x!!.find` and a line-broken chain all call through `x`.
  let receiver = parts.slice(0, -1).map((seg) => seg.replace(/\s+/g, "").replace(/(?:\?|!+)$/, ""));
  if (receiver.length === 2 && SELF_HEADS.has(receiver[0]!)) receiver = receiver.slice(1);
  return (receiver.length === 1 || (valuePaths && receiver.length > 1 && receiver.every((seg) => /^[A-Za-z_]\w*$/.test(seg)))) && scope.has(fold(receiver[0]!));
}

/**
 * The supertypes a class DECLARES — its base class and implemented
 * interfaces/protocols/traits/mixins. Entity extractors also list a model's
 * relation targets in `implements` (an EF `License` "implements" `Owner`
 * because it navigates to one); those are associations, not supertypes, and
 * are left out.
 */
export function declaredSupertypes(cls: ClassInfo, analysis: FileAnalysis): string[] {
  const related = new Set<string>();
  for (const r of analysis.entityRelations ?? []) if (r.fromEntity === cls.name && (r.fromLine === undefined || r.fromLine === cls.line)) related.add(r.toEntity);
  const out: string[] = [];
  if (cls.extends) out.push(cls.extends);
  for (const i of cls.implements) if (!related.has(bareSupertypeName(i))) out.push(i);
  return out;
}

/** `Base<T>` / `App.Domain.IRepo` / `\\App\\Repo\\IRepo` / `Mod::Name` → the simple name. */
export function bareSupertypeName(raw: string | null | undefined): string {
  if (!raw) return "";
  return writtenPath(raw).filter(Boolean).pop() ?? "";
}

/** The names of the path a type is written with, without what its brackets hold: `league.Club<T>`, `League\Club`, `league::Club` → `league`, `Club`. */
export function writtenPath(written: string): string[] {
  return written.replace(/[<[(].*$/s, "").trim().split(/\\|::|\./);
}

/** The prefixes that alone lead to what their import brings in (Dart `import 'club.dart' as away;`). */
export function importPrefixes(a: FileAnalysis): ReadonlySet<string> {
  return new Set(a.imports.flatMap((i) => (i.isNamespace && i.namesOnly ? i.specifiers : [])));
}

/**
 * Could code in file `a` (language `langA`) name a type defined in file `b`?
 * Same language family by extension, or — where a format has no family
 * (`.prisma`, `.graphql`) — the same language. A Ruby model and a Prisma
 * model of the same name are unrelated.
 */
export function sameTypeSpace(a: string, langA: string, b: string, langB: string): boolean {
  const fa = extensionFamily(a);
  const fb = extensionFamily(b);
  if (fa && fb) return fa === fb;
  return langA === langB;
}
