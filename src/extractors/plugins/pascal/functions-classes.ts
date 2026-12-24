import type { Node, Tree } from "web-tree-sitter";
import { FunctionClassExtractor } from "../../functions-classes/base.js";
import type { FunctionInfo, ClassInfo, ParamInfo, PropertyInfo, Language } from "../../functions-classes/base.js";
import type { CallInfo } from "../../../types/analysis.js";
import { extractCalls, holdNoiseCall, restoreHeldCalls } from "../../shared/call-graph.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { pascalMemberEffects } from "./member-effects.js";
import { pascalLocalTypes } from "./di.js";
import { isCompilerDirective } from "./directives.js";

/** A property's `read` name until its class's methods are known. */
const PENDING_GETTERS = new WeakMap<PropertyInfo, string>();

/**
 * A property whose `read` names a method of its class reads through that method
 * (`readAccessor`, spelled as the method is declared); one read straight from a field runs no code.
 */
function linkReadAccessors(properties: PropertyInfo[], methods: FunctionInfo[]): void {
  for (const prop of properties) {
    const getter = PENDING_GETTERS.get(prop)?.toLowerCase();
    if (!getter) continue;
    const method = methods.find((m) => m.name.toLowerCase() === getter);
    if (method) prop.readAccessor = method.name;
  }
}

/** Containers whose children are routines / type sections at unit level. */
const UNIT_CONTAINERS = new Set(["unit", "program", "library", "implementation", "root"]);

/** Type declarations that own methods: class / record / object, class & record helpers, interfaces. */
const OWNER_DECLS = new Set(["declClass", "declHelper", "declIntf"]);

/** `type` sections nested in a class body, directly or under a visibility section. */
function nestedTypeSections(decl: Node): Node[] {
  const out: Node[] = [];
  for (const child of decl.children) {
    if (child.type === "declTypes") out.push(child);
    else if (child.type === "declSection") for (const inner of child.children) if (inner.type === "declTypes") out.push(inner);
  }
  return out;
}

/**
 * Whether a unit can hold a local filled from an assignment — a container
 * lookup (`R := GlobalContainer.Resolve<IRepo>`) or an inline variable
 * (`var C := TFoo.Create`). Most units hold neither, and then no routine's
 * assignments are visited.
 */
const ASSIGNED_LOCAL_RE = /:=\s*[\w.]*\b(?:Resolve|GetService)\s*<|\bvar\s+\w+\s*:=/i;

const NO_NAMES: ReadonlySet<string> = new Set();

/** One routine implementation (`defProc`): its calls, span and stated locals. */
interface RoutineBody {
  calls: CallInfo[];
  line: number;
  endLine: number;
  localTypes: NonNullable<FunctionInfo["localTypes"]>;
}

/** A method as its class declares it: `key` names it as its implementation does (`TClub.Create`). */
interface DeclaredMethod {
  fn: FunctionInfo;
  key: string;
}

/** A declared method takes its implementation's calls, span and locals. */
function adoptBody(fn: FunctionInfo, body: RoutineBody): void {
  fn.calls = body.calls;
  fn.line = body.line;
  fn.endLine = body.endLine;
  if (body.localTypes.length > 0) fn.localTypes = body.localTypes;
}

/** The parameter and result types of a routine header, by which an implementation is told from the other overloads'. */
function signatureOf({ params, returnType }: Pick<FunctionInfo, "params" | "returnType">): string {
  return `${params.map((p) => p.type ?? "").join(";")}:${returnType ?? ""}`.replace(/\s+/g, "").toLowerCase();
}

/** What a routine's header states. */
type RoutineHeader = Pick<FunctionInfo, "params" | "returnType">;

/**
 * A routine takes from the header the unit declares it by (the interface part, `forward;`) what its implementation may leave out:
 * a parameter's default, and, where the name is declared and written once, the whole list and the result.
 */
function adoptDeclaredHeaders(functions: readonly FunctionInfo[], declared: ReadonlyMap<string, RoutineHeader[]>): void {
  if (declared.size === 0) return;
  const written = new Map<string, number>();
  for (const fn of functions) written.set(fn.name.toLowerCase(), (written.get(fn.name.toLowerCase()) ?? 0) + 1);
  for (const fn of functions) {
    const headers = declared.get(fn.name.toLowerCase());
    if (!headers) continue;
    const signature = signatureOf(fn);
    const alone = headers.length === 1 && written.get(fn.name.toLowerCase()) === 1 ? headers[0] : undefined;
    const header = headers.find((h) => signatureOf(h) === signature) ?? alone;
    if (!header) continue;
    if (fn.params.length === 0) {
      fn.params = header.params;
      fn.returnType ??= header.returnType;
    } else if (fn.params.length === header.params.length) {
      fn.params = fn.params.map((p, i) => (p.defaultValue === null && header.params[i]!.defaultValue !== null ? { ...p, defaultValue: header.params[i]!.defaultValue } : p));
    }
  }
}

/** Marks the bare calls and reads of a local procedure among `local` (lower-cased names). */
function markLocalCalls(calls: readonly CallInfo[], local: ReadonlySet<string>): void {
  if (local.size > 0) for (const c of calls) if (local.has(c.name.toLowerCase())) c.boundLocally = true;
}

/** A method's implementation, with what tells it from the other overloads of its name. */
interface MethodImplementation {
  signature: string;
  body: RoutineBody;
}

export class PascalExtractor extends FunctionClassExtractor {
  readonly languages: Language[] = ["pascal"];

  /** "Owner.MethodName" (nested owners included: "TOuter.TInner.Go") →
   *  calls + line span of the IMPLEMENTATION blocks, one per overload in source order. The
   *  interface declaration is a single line; symbol attribution (and click-through)
   *  need the body span, like every other language. */
  private implementations = new Map<string, MethodImplementation[]>();

  /** Set per file: whether routine bodies' assignments can state a local's type. */
  private readAssignments = false;

  private lines: string[] = [];

  override extractFunctions(tree: Tree, sourceText: string): FunctionInfo[] {
    this.readAssignments = ASSIGNED_LOCAL_RE.test(sourceText);
    return super.extractFunctions(tree, sourceText);
  }

  override extractClasses(tree: Tree, sourceText: string): ClassInfo[] {
    this.lines = sourceText.split("\n");
    return super.extractClasses(tree, sourceText);
  }

  protected collectFunctions(node: Node, functions: FunctionInfo[]): void {
    // First pass: collect calls from all method implementations. Reset per
    // file — `TForm1.FormCreate` exists in half the units of a VCL app, and a
    // stale entry would attach another file's calls and line span.
    this.implementations.clear();
    this.buildMethodCallsMap(node);
    this.extractPascalFunctions(node, functions, this.declaredOwners(node));
    adoptDeclaredHeaders(functions, this.declaredRoutines(node));
  }

  protected collectClasses(node: Node, classes: ClassInfo[]): void {
    this.extractPascalClasses(node, classes, this.declaredInterfaces(node), "");
  }

  /** Walk the implementation section to collect calls from method bodies */
  private buildMethodCallsMap(node: Node): void {
    for (const child of node.children) {
      if (child.type === "defProc") {
        const declProc = this.findChildByType(child, "declProc");
        if (declProc && this.isPascalMethodDef(declProc)) {
          const key = this.getMethodKey(declProc);
          if (key && this.findChildByType(child, "block")) {
            const implementation = { signature: signatureOf(this.headerOf(declProc)), body: this.routineBody(child) };
            const overloads = this.implementations.get(key);
            if (overloads) overloads.push(implementation);
            else this.implementations.set(key, [implementation]);
          }
        }
      }
      if (UNIT_CONTAINERS.has(child.type)) this.buildMethodCallsMap(child);
    }
  }

  /**
   * Calls, span and locals of one routine. Its body is a nested scope of its
   * own (see call-hooks.ts), so the calls made by its LOCAL procedures — which
   * are not extracted as symbols, and only run on its behalf — are attributed
   * to it here. A bare call or read of a local procedure's name runs that
   * procedure, never the class's method or the unit's routine of the name
   * (`CallInfo.boundLocally`).
   */
  private routineBody(defProc: Node): RoutineBody {
    const block = this.findChildByType(defProc, "block");
    const local = this.localProcNames(defProc, NO_NAMES);
    const calls = extractCalls(block, "pascal");
    markLocalCalls(calls, local);
    this.adoptLocalProcCalls(defProc, calls, local);
    return {
      calls,
      line: defProc.startPosition.row + 1,
      endLine: defProc.endPosition.row + 1,
      localTypes: pascalLocalTypes(defProc, this.readAssignments),
    };
  }

  /** The lower-cased names of `defProc`'s own local procedures, with those `around` it sees. */
  private localProcNames(defProc: Node, around: ReadonlySet<string>): ReadonlySet<string> {
    let names: Set<string> | null = null;
    for (const child of defProc.children) {
      const header = child.type === "defProc" ? this.findChildByType(child, "declProc") : null;
      if (header) (names ??= new Set(around)).add(this.declaredName(header).toLowerCase());
    }
    return names ?? around;
  }

  /**
   * Append the calls of `defProc`'s local procedures (recursively) to
   * `calls` in place, skipping names already recorded; `local` holds the local
   * procedures' names in scope in `defProc`'s own body. Calls those bodies
   * held back as noise (`repo.find`) move with them, so they are restored
   * against the enclosing routine's scope like its own.
   */
  private adoptLocalProcCalls(defProc: Node, calls: CallInfo[], local: ReadonlySet<string>): void {
    for (const child of defProc.children) {
      if (child.type !== "defProc") continue;
      const visible = this.localProcNames(child, local);
      const nested = extractCalls(this.findChildByType(child, "block"), "pascal");
      markLocalCalls(nested, visible);
      const seen = new Set(calls.map((c) => c.name));
      for (const c of nested) {
        if (seen.has(c.name)) continue;
        seen.add(c.name);
        calls.push(c);
      }
      restoreHeldCalls(nested, (held) => {
        if (!seen.has(held.name)) holdNoiseCall(calls, held);
        return false;
      });
      this.adoptLocalProcCalls(child, calls, visible);
    }
  }

  /**
   * `TOuter.TInner.Go` / `TBox<T>.Put` → its dotted owner path + name,
   * generic parameters dropped (`TBox.Put`).
   */
  private qualifiedParts(node: Node): string[] {
    if (node.type === "identifier") return [node.text];
    if (node.type === "genericTpl") {
      const entity = node.child(0);
      return entity ? this.qualifiedParts(entity) : [];
    }
    if (node.type === "genericDot") {
      const parts: string[] = [];
      for (const part of node.children) {
        if (part.type === "identifier" || part.type === "genericDot" || part.type === "genericTpl") {
          parts.push(...this.qualifiedParts(part));
        }
      }
      return parts;
    }
    return [];
  }

  /** "Owner.MethodName" key of a method declProc's genericDot name. */
  private getMethodKey(declProc: Node): string | null {
    for (const child of declProc.children) {
      if (child.type === "genericDot") {
        const parts = this.qualifiedParts(child);
        if (parts.length >= 2) return parts.join(".");
      }
    }
    return null;
  }

  /**
   * Dotted paths of every method-owning type declared in this file
   * (`TOrderService`, `TOuter.TInner`, `TStringsHelper`), so a method
   * implementation whose owner is declared elsewhere (an `{$I}` include) can
   * still be extracted.
   */
  private declaredOwners(root: Node): Set<string> {
    const owners = new Set<string>();
    const visit = (node: Node, prefix: string): void => {
      for (const child of node.children) {
        if (child.type === "declType") {
          const name = this.getPascalDeclTypeName(child);
          const decl = child.children.find((c) => OWNER_DECLS.has(c.type));
          if (decl) {
            const path = prefix ? `${prefix}.${name}` : name;
            owners.add(path);
            for (const nested of nestedTypeSections(decl)) visit(nested, path);
          }
        } else if (UNIT_CONTAINERS.has(child.type) || child.type === "interface" || child.type === "declTypes") {
          visit(child, prefix);
        }
      }
    };
    visit(root, "");
    return owners;
  }

  /** Names of the interfaces this file declares — a class's first parent may be one. */
  private declaredInterfaces(root: Node): Set<string> {
    const names = new Set<string>();
    const visit = (node: Node): void => {
      for (const child of node.children) {
        if (child.type === "declType") {
          if (child.children.some((c) => c.type === "declIntf")) names.add(this.getPascalDeclTypeName(child).toLowerCase());
        } else if (UNIT_CONTAINERS.has(child.type) || child.type === "interface" || child.type === "declTypes") {
          visit(child);
        }
      }
    };
    visit(root);
    return names;
  }

  private extractPascalFunctions(node: Node, functions: FunctionInfo[], owners: Set<string>): void {
    for (const child of node.children) {

      if (child.type === "defProc") {
        const declProc = this.findChildByType(child, "declProc");
        if (declProc && !this.isPascalMethodDef(declProc)) {
          functions.push(this.parsePascalProc(declProc, child));
        } else if (declProc) {
          // A method whose owner is not declared in this unit (an include
          // file's class) has no class here to adopt it: keep it as a
          // routine under its qualified name rather than lose its calls.
          const key = this.getMethodKey(declProc);
          const owner = key ? key.slice(0, key.lastIndexOf(".")) : null;
          if (key && owner && !owners.has(owner)) {
            const fn = this.parsePascalProc(declProc, child);
            fn.name = key;
            functions.push(fn);
          }
        }
      }

      if (UNIT_CONTAINERS.has(child.type)) this.extractPascalFunctions(child, functions, owners);
    }
  }

  /** The headers of the unit's own routines written apart from their bodies (the interface part, `forward;`), by lower-cased name. */
  private declaredRoutines(node: Node, into = new Map<string, RoutineHeader[]>()): Map<string, RoutineHeader[]> {
    for (const child of node.children) {
      if (child.type === "declProc") {
        const name = this.declaredName(child).toLowerCase();
        const header = this.headerOf(child);
        const same = into.get(name);
        if (same) same.push(header);
        else into.set(name, [header]);
      } else if (UNIT_CONTAINERS.has(child.type) || child.type === "interface") this.declaredRoutines(child, into);
    }
    return into;
  }

  private isPascalMethodDef(declProc: Node): boolean {
    for (const child of declProc.children) {
      if (child.type === "genericDot") return true;
    }
    return false;
  }

  /** The routine's name as declared (`Create` for a constructor, the last part of `TFoo.Bar`). */
  private declaredName(declProc: Node): string {
    let name = "anonymous";
    for (const child of declProc.children) {
      if (child.type === "identifier") name = child.text;
      else if (child.type === "genericDot") name = this.qualifiedParts(child).pop() ?? "anonymous";
    }
    return name;
  }

  private parsePascalProc(declProc: Node, parentNode?: Node): FunctionInfo {
    let isConstructor = false;
    let isDestructor = false;

    for (const child of declProc.children) {
      if (child.type === "kConstructor") {
        isConstructor = true;
      } else if (child.type === "kDestructor") {
        isDestructor = true;
      }
    }
    const name = this.declaredName(declProc);

    const { params, returnType } = this.headerOf(declProc);

    const refNode = parentNode ?? declProc;
    // Pascal function body is the block child of defProc (the parent)
    const body = parentNode ? this.routineBody(parentNode) : null;
    const fn: FunctionInfo = {
      // A constructor of another name (`CreateFrom(…)`) is called by it and is no overload of `Create`.
      name: isConstructor && /^create$/i.test(name) ? "constructor" : isDestructor ? "destructor" : name,
      params,
      returnType,
      isAsync: false,
      isExported: true,
      decorators: [],
      calls: body?.calls ?? [],
      line: refNode.startPosition.row + 1,
      endLine: refNode.endPosition.row + 1,
    };
    if (isConstructor && fn.name !== "constructor") fn.isConstructor = true;
    if (body && body.localTypes.length > 0) fn.localTypes = body.localTypes;
    return fn;
  }

  /** The parameters a routine header declares and, for a function, its result type. */
  private headerOf(declProc: Node): RoutineHeader {
    const kids = declProc.children;
    const result = kids.some((c) => c.type === "kFunction")
      ? kids.find((c, i) => c.type === "typeref" || (c.type === "type" && kids[i - 1]?.type !== "declArg"))
      : undefined;
    return { params: this.extractPascalParams(declProc), returnType: result?.text ?? null };
  }

  private extractPascalParams(declProc: Node): ParamInfo[] {
    const params: ParamInfo[] = [];
    for (const child of declProc.children) {
      if (child.type === "declArgs") {
        // A parameter inside a compiler directive's group (`{$IFDEF VCL}; Bay: Integer{$ENDIF}`) is one some builds do not have.
        let conditional = 0;
        for (const arg of child.children) {
          if (isCompilerDirective(arg)) conditional += /^\W+IF(?!END)/i.test(arg.text) ? 1 : /^\W+(?:ENDIF|IFEND)/i.test(arg.text) ? -1 : 0;
          if (arg.type === "declArg") {
            const argParams = this.parsePascalArg(arg);
            params.push(...(conditional > 0 ? argParams.map((p) => ({ ...p, optional: true })) : argParams));
          }
        }
      }
    }
    return params;
  }

  private parsePascalArg(arg: Node): ParamInfo[] {
    const names: string[] = [];
    let type: string | null = null;
    let hasDefault = false;
    let defaultValue: string | null = null;

    for (const child of arg.children) {
      if (child.type === "identifier") {
        names.push(child.text);
      } else if (child.type === "type") {
        type = child.text;
      } else if (child.type === "defaultValue") {
        hasDefault = true;
        defaultValue = child.text.replace(/^=\s*/, "");
      }
    }

    return names.map((n) => ({
      name: n,
      type,
      defaultValue: hasDefault ? defaultValue : null,
    }));
  }

  /**
   * Classes, records, objects, helpers and interfaces — nested types too
   * (`TOuter = class type TInner = class … end; …`), whose methods are
   * implemented as `TOuter.TInner.Go`. `prefix` is the enclosing type path.
   */
  private extractPascalClasses(node: Node, classes: ClassInfo[], interfaces: Set<string>, prefix: string): void {
    for (const child of node.children) {

      if (child.type === "declType") {
        const typeName = this.getPascalDeclTypeName(child);
        const path = prefix ? `${prefix}.${typeName}` : typeName;
        for (const inner of child.children) {
          if (inner.type === "declClass" || inner.type === "declHelper") {
            classes.push(this.parsePascalClass(inner, typeName, path, child, interfaces));
            for (const nested of nestedTypeSections(inner)) this.extractPascalClasses(nested, classes, interfaces, path);
          } else if (inner.type === "declIntf") {
            classes.push(this.parsePascalInterface(inner, typeName, child));
          }
        }
      }

      if (
        child.type === "unit" ||
        child.type === "program" ||
        child.type === "library" ||
        child.type === "interface" ||
        child.type === "implementation" ||
        child.type === "declTypes" ||
        child.type === "root"
      ) {
        this.extractPascalClasses(child, classes, interfaces, prefix);
      }
    }
  }

  /** `TFoo` of `TFoo = class …`, `TBox` of `TBox<T> = class …`. */
  private getPascalDeclTypeName(declType: Node): string {
    for (const child of declType.children) {
      if (child.type === "identifier") return child.text;
      if (child.type === "genericTpl") return this.qualifiedParts(child)[0] ?? "anonymous";
    }
    return "anonymous";
  }

  /**
   * Each declared method adopts its implementation's calls, span and locals.
   * Overloads of one name take the implementation whose header repeats their
   * parameter and result types; those none repeats (a type spelled through its
   * unit) take what is left in source order, and one with nothing left
   * (`abstract`, `external`) keeps its declaration.
   */
  private adoptImplementations(declared: readonly DeclaredMethod[]): void {
    const byKey = new Map<string, DeclaredMethod[]>();
    for (const d of declared) {
      const same = byKey.get(d.key);
      if (same) same.push(d);
      else byKey.set(d.key, [d]);
    }
    for (const [key, overloads] of byKey) {
      const written = this.implementations.get(key);
      if (!written) continue;
      if (overloads.length === 1) {
        adoptBody(overloads[0]!.fn, written.at(-1)!.body);
        continue;
      }
      const left = [...written];
      const unmatched = overloads.filter(({ fn }) => {
        const signature = signatureOf(fn);
        const at = left.findIndex((w) => w.signature === signature);
        if (at < 0) return true;
        adoptBody(fn, left.splice(at, 1)[0]!.body);
        return false;
      });
      for (const { fn } of unmatched) {
        const next = left.shift();
        if (next) adoptBody(fn, next.body);
      }
    }
  }

  private parsePascalClass(
    node: Node,
    name: string,
    path: string,
    declTypeNode: Node,
    interfaces: Set<string>,
  ): ClassInfo {
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];

    // `class(TInterfacedObject, IFoo, IBar)`: the first parent is the base
    // class, the rest are implemented interfaces. A class may also list only
    // interfaces (`class(IFoo)` derives from TObject) — when the first parent
    // is an interface this unit declares, it is one of those.
    const parents = node.type === "declClass" ? node.children.filter((c) => c.type === "typeref").map((c) => c.text) : [];
    let extendsName: string | null = null;
    const implementsList: string[] = [];
    parents.forEach((parent, i) => {
      const bare = parent.replace(/<[\s\S]*$/, "").split(".").pop()!.toLowerCase();
      if (i === 0 && !interfaces.has(bare)) extendsName = parent;
      else implementsList.push(parent);
    });

    const declared: DeclaredMethod[] = [];
    const addMethod = (member: Node, visibility: "public" | "private" | "protected" | null | undefined): void => {
      const fn = this.parsePascalProc(member);
      if (visibility !== undefined) fn.isExported = visibility === "public" || visibility === null;
      // Adopt the implementation's calls AND line span (the interface
      // declaration is one line — useless for attribution/navigation). The
      // key is the name as declared: a constructor is `TFoo.Create` in the
      // implementation even though it is reported as `constructor`.
      declared.push({ fn, key: `${path}.${this.declaredName(member)}` });
      methods.push(fn);
    };

    for (const child of node.children) {
      if (child.type === "declSection") {
        const visibility = this.getPascalSectionVisibility(child);
        for (const member of child.children) {
          if (member.type === "declProc") {
            addMethod(member, visibility);
          } else if (member.type === "declField") {
            properties.push(...this.parsePascalField(member, visibility));
          } else if (member.type === "declProp") {
            properties.push(this.parsePascalProperty(member, visibility));
          }
        }
      }

      if (child.type === "declProc") {
        addMethod(child, undefined);
      } else if (child.type === "declField") {
        properties.push(...this.parsePascalField(child, null));
      } else if (child.type === "declProp") {
        properties.push(this.parsePascalProperty(child, null));
      }
    }

    this.adoptImplementations(declared);
    linkReadAccessors(properties, methods);
    const fields = new Set(properties.map((p) => p.name));
    for (const m of methods) {
      // A `constructor`/`destructor` is named so here (`isConstructor` above); a `Create`/`Destroy` read elsewhere keeps its name.
      const isCtor = m.isConstructor || /^(?:constructor|destructor|Create|Destroy)$/i.test(m.name);
      applyEffects(m, pascalMemberEffects(this.lines, m, fields, isCtor));
    }
    return {
      name,
      extends: extendsName,
      implements: implementsList,
      decorators: [],
      methods,
      properties,
      isExported: true,
      line: declTypeNode.startPosition.row + 1,
      endLine: declTypeNode.endPosition.row + 1,
    };
  }

  /**
   * `IFoo = interface(IBase) ['{GUID}'] … end`: the methods are signatures
   * only (no implementation, no calls); the parent interface is `extends`.
   */
  private parsePascalInterface(node: Node, name: string, declTypeNode: Node): ClassInfo {
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    let extendsName: string | null = null;

    for (const child of node.children) {
      if (child.type === "declProc") {
        methods.push(this.parsePascalProc(child));
      } else if (child.type === "declProp") {
        properties.push(this.parsePascalProperty(child, null));
      } else if (child.type === "typeref" && !extendsName) {
        extendsName = child.text;
      }
    }

    linkReadAccessors(properties, methods);
    return {
      name,
      kind: "interface",
      extends: extendsName,
      implements: [],
      decorators: [],
      methods,
      properties,
      isExported: true,
      line: declTypeNode.startPosition.row + 1,
      endLine: declTypeNode.endPosition.row + 1,
    };
  }

  private getPascalSectionVisibility(
    section: Node,
  ): "public" | "private" | "protected" | null {
    const kids = section.children;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]!;
      if (child.type === "kPrivate") return "private";
      if (child.type === "kPublic") return "public";
      if (child.type === "kProtected") return "protected";
      if (child.type === "kPublished") return "public";
      if (child.type === "kStrict") {
        const next = kids[i + 1];
        if (next?.type === "kPrivate") return "private";
        if (next?.type === "kProtected") return "protected";
      }
    }
    return null;
  }

  /**
   * `[Inject('email')] FNotifier: INotifier;` / `FA, FB: IFoo;` — one
   * property per declared name. RTTI attributes are kept as decorators with
   * their arguments; Spring4D's `[Inject('name')]` names the registration the
   * container injects (`qualifier`).
   */
  private parsePascalField(
    node: Node,
    visibility: "public" | "private" | "protected" | null,
  ): PropertyInfo[] {
    const names: string[] = [];
    let type: string | null = null;
    const decorators: string[] = [];
    let qualifier: string | undefined;

    for (const child of node.children) {
      if (child.type === "identifier") names.push(child.text);
      else if (child.type === "type") type = child.text;
      else if (child.type === "rttiAttributes") {
        for (const attr of child.namedChildren) {
          if (attr.type !== "identifier" && attr.type !== "exprCall") continue;
          decorators.push(attr.text.replace(/\s+/g, " "));
          const injected = attr.type === "exprCall" ? this.injectName(attr) : null;
          if (injected) qualifier = injected;
        }
      }
    }

    return names.map((name) => {
      const prop: PropertyInfo = { name, type, visibility, isStatic: false, isReadonly: false };
      if (decorators.length > 0) prop.decorators = [...decorators];
      if (qualifier) prop.qualifier = qualifier;
      return prop;
    });
  }

  /** `Inject('email')` → `email`; any other attribute, or a non-literal argument, → null. */
  private injectName(attr: Node): string | null {
    const entity = attr.child(0);
    if (!entity || entity.type !== "identifier" || !/^Inject(?:Attribute)?$/i.test(entity.text)) return null;
    const args = this.findChildByType(attr, "exprArgs");
    const literal = args?.namedChildren.find((a) => a.type === "literalString");
    if (!literal) return null;
    const t = literal.text;
    return t.length >= 2 ? t.slice(1, -1).replace(/''/g, "'") : null;
  }

  private parsePascalProperty(
    node: Node,
    visibility: "public" | "private" | "protected" | null,
  ): PropertyInfo {
    let name = "unknown";
    let type: string | null = null;
    let hasWrite = false;

    for (const child of node.children) {
      if (child.type === "identifier" && name === "unknown") name = child.text;
      if (child.type === "type") type = child.text;
      if (child.type === "kWrite") hasWrite = true;
    }
    // `read GetPoints` — kept until the class's methods are known (`linkReadAccessors`).
    const kids = node.children;
    const getter = kids.findIndex((c) => c.type === "kRead");
    const read = getter >= 0 && kids[getter + 1]?.type === "identifier" ? kids[getter + 1]!.text : null;

    const prop: PropertyInfo = {
      name,
      type,
      visibility,
      isStatic: false,
      isReadonly: !hasWrite,
    };
    if (read) PENDING_GETTERS.set(prop, read);
    return prop;
  }
}
