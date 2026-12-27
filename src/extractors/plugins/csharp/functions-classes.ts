import { markMarkedTests } from "../shared/test-attributes.js";
import { boundParameters, boundedType, typeParameterBounds } from "./type-bounds.js";
import { typeParameterNamesField } from "../shared/type-parameter-bounds.js";
import { constantString } from "./constant-expr.js";
import { attachCommandHandlers } from "./command-handlers.js";
import type { Node } from "web-tree-sitter";
import { FunctionClassExtractor } from "../../functions-classes/base.js";
import type { FunctionInfo, ClassInfo, ParamInfo, PropertyInfo, Language } from "../../functions-classes/base.js";
import type { CallInfo } from "../../../types/analysis.js";
import {
  getVisibility,
  hasModifier as sharedHasModifier,
  extractCsharpAttributes,
} from "../../shared/node-helpers.js";
import { extractCalls, stateHanded } from "../../shared/call-graph.js";
import { csharpPropertyReads } from "./property-reads.js";
import { csharpArgKinds, typeCsharpVariableArgs } from "./arg-kinds.js";
import { csharpElementFacts, stateMethodGroups } from "./element-types.js";
import { classValueContext, csharpFieldInitFacts, csharpValueFlow, fileDelegateNames } from "./value-flow.js";
import type { ClassValueContext } from "./value-flow.js";
import { csharpMemberEffects } from "./member-effects.js";
import { unanchoredType } from "./local-types.js";
import {
  FileScopeNodes,
  injectionKey,
  unwrapExpression,
  PARAM_KEY_ATTRIBUTES,
  PROPERTY_KEY_ATTRIBUTES,
} from "./local-types.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Whether every type parameter a method declares (`Fail<T>(…)`) is named in a parameter's type, so a call writing no type
 * arguments infers it: `Pass<T>(T value)` and `Wrap<T>(List<T> items)` do, `Fail<T>(Exception error)` does not, and only a
 * call writing `Fail<Club>(error)` reaches it (`FunctionInfo.requiresTemplateArgs`). A `params T[] rest` names it as well.
 */
function inferableFromParameters(paramsNode: Node, typeParameters: readonly string[]): boolean {
  const named = new Set<string>();
  const kids = paramsNode.children;
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i]!;
    // `params T[] rest` is loose tokens in the list (`params`, the type, the name), not a `parameter` node.
    const type = kid.type === "params" ? kids[i + 1] : kid.type === "parameter" ? kid.childForFieldName("type") : null;
    if (!type) continue;
    if (type.type === "identifier") named.add(type.text);
    for (const id of type.descendantsOfType("identifier")) if (id) named.add(id.text);
  }
  return typeParameters.every((t) => named.has(t));
}

/** xUnit, NUnit and MSTest: the attributes that make a method a test, and the ones that run around them. */
const CSHARP_CASES: ReadonlySet<string> = new Set(["Fact", "Theory", "SkippableFact", "SkippableTheory", "Test", "TestCase", "TestCaseSource", "TestMethod", "DataTestMethod"]);
const CSHARP_HOOKS: ReadonlySet<string> = new Set(["SetUp", "TearDown", "OneTimeSetUp", "OneTimeTearDown", "TestInitialize", "TestCleanup", "ClassInitialize", "ClassCleanup", "AssemblyInitialize", "AssemblyCleanup"]);

export class CSharpExtractor extends FunctionClassExtractor {
  readonly languages: Language[] = ["csharp"];

  /**
   * Methods live in classes (collectClasses). The exception is a local
   * function declared among top-level statements — `Program.cs`, and every
   * `.csx` script, whose helpers are all written that way: it is the file's
   * own function, callable from anywhere in those statements.
   */
  protected collectFunctions(node: Node, functions: FunctionInfo[]): void {
    this.scope = new FileScopeNodes(node);
    this.valueCtx = null;
    this.fileDelegates = fileDelegateNames(node);
    try {
      for (const stmt of node.namedChildren) {
        if (stmt.type !== "global_statement") continue;
        const fnNode = stmt.namedChildren.find((c) => c.type === "local_function_statement");
        if (fnNode) functions.push(this.parseCsharpMethod(fnNode));
      }
    } finally {
      this.scope = null;
      this.fileDelegates = null;
    }
  }

  /** The file being extracted's declaration/assignment nodes (one query per file). */
  private scope: FileScopeNodes | null = null;
  /** The delegate types of the file being extracted, when it says anything about delegates (else null: no value-flow facts). */
  private fileDelegates: ReadonlySet<string> | null = null;
  /** What the class being extracted declares (for its members' value-flow facts). */
  private valueCtx: ClassValueContext | null = null;

  protected collectClasses(node: Node, classes: ClassInfo[]): void {
    this.scope = new FileScopeNodes(node);
    this.fileDelegates = fileDelegateNames(node);
    try {
      this.extractCsharpClasses(node, classes);
    } finally {
      this.scope = null;
      this.fileDelegates = null;
    }
  }

  private extractCsharpClasses(node: Node, classes: ClassInfo[]): void {
    for (const child of node.children) {

      if (
        child.type === "namespace_declaration" ||
        child.type === "file_scoped_namespace_declaration"
      ) {
        const body = child.childForFieldName("body");
        if (body) this.extractCsharpClasses(body, classes);
        this.extractCsharpClasses(child, classes);
      } else if (
        child.type === "class_declaration" ||
        // Records (`record X(...)`, `record struct`, `record class`) and structs
        // are named types referenced across files exactly like classes — the CQRS
        // commands/queries in this codebase are ALL records, so without these the
        // symbol linker can't resolve `new XQuery()` / `Error.Forbidden` to their
        // definitions (it has no entry in the class catalog).
        child.type === "record_declaration" ||
        child.type === "struct_declaration"
      ) {
        classes.push(this.parseCsharpClass(child, "class"));
        // Nested types are types of their own (`Outer.Handler` is referred to as `Handler`).
        const body = child.childForFieldName("body");
        if (body) this.extractCsharpClasses(body, classes);
      } else if (child.type === "interface_declaration") {
        classes.push(this.parseCsharpClass(child, "interface"));
      } else if (child.type === "enum_declaration") {
        classes.push(this.parseCsharpEnum(child));
      }
    }
  }

  private parseCsharpClass(node: Node, kind: "class" | "interface"): ClassInfo {
    const name = node.childForFieldName("name")?.text ?? "anonymous";
    // C# cannot tell a base class from an interface syntactically: the first
    // base goes to `extends`, the rest to `implements` (consumers check both).
    const [extendsName = null, ...implementsList] = baseTypeTexts(node);

    const decorators = extractCsharpAttributes(node);
    // C#: default class visibility is internal, check for public
    const classVis = this.getCsharpVisibility(node);

    const body = node.childForFieldName("body");
    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    const events: string[] = [];
    const generatedProperties: PropertyInfo[] = [];

    // C# 12 primary constructor (`class S(IRepo repo)`, records, structs): its
    // parameters are in scope in every member, which is what lets the linker
    // type a bare `repo.Find()` — reported as the constructor they are.
    // A field that stores a keyed constructor parameter holds the keyed
    // instance: `_storage = storage;` with `[FromKeyedServices("disk")]
    // IStorage storage` gives `_storage` the qualifier `disk`.
    const fieldKeys = new Map<string, string | null>();
    // Non-public fields of a named type → every value the class stores in them
    // (initializer + assignments), to tell a constructed field from an injected one.
    const fieldValues = new Map<string, { prop: PropertyInfo; values: Node[] }>();
    let primaryKeys: ReadonlyMap<string, string> = new Map();
    const primaryParams = node.namedChildren.find((c) => c.type === "parameter_list");
    if (primaryParams && primaryParams.namedChildren.some((c) => c.type === "parameter")) {
      const params = this.parseCsharpParams(primaryParams);
      primaryKeys = keyedParams(params);
      methods.push({
        name,
        params,
        returnType: null,
        isAsync: false,
        isExported: classVis === "public" || classVis === null,
        decorators: [],
        calls: [],
        line: primaryParams.startPosition.row + 1,
        endLine: primaryParams.endPosition.row + 1,
      });
    }

    this.valueCtx = body && this.fileDelegates ? classValueContext(body, this.fileDelegates) : null;
    let ctorHost: FunctionInfo | null = methods[0] ?? null; // the primary constructor, when there is one
    if (body) {
      for (const member of body.children) {
        if (member.type === "method_declaration" || member.type === "constructor_declaration") {
          // Constructors keep the class's name (`isConstructor` in core): their
          // parameters are the injection points, their bodies make calls.
          const fn = this.parseCsharpMethod(member);
          methods.push(fn);
          if (member.type === "constructor_declaration" && !ctorHost && !this.hasModifier(member, "static")) ctorHost = fn;
          if (member.type === "constructor_declaration") {
            noteKeyedAssignments(this.assignmentsIn(member.childForFieldName("body")), keyedParams(fn.params), fieldKeys);
          }
        } else if (member.type === "operator_declaration" || member.type === "conversion_operator_declaration") {
          // `operator +(Score a, Score b)`, `implicit operator int(Score s)`: a
          // method under the compiler's name, so the calls in its body are kept.
          const name = csharpOperatorName(member);
          if (name) methods.push(this.parseCsharpMethod(member, name));
        } else if (member.type === "indexer_declaration") {
          // `public Player this[int i] => …`: a method named `Item` (the compiler's name), so `squad[3]` is a call of it.
          methods.push(this.parseCsharpIndexer(member));
        } else if (member.type === "event_declaration" || member.type === "event_field_declaration") {
          // `event Action Whistled;` / `event Action Whistled { add {…} remove {…} }`: not a property; value flow keys its subscribers.
          const names = member.type === "event_declaration"
            ? [member.childForFieldName("name")?.text]
            : (this.findChildByType(member, "variable_declaration")?.namedChildren ?? []).filter((d) => d.type === "variable_declarator").map((d) => d.childForFieldName("name")?.text);
          for (const n of names) if (n) events.push(n);
        } else if (member.type === "property_declaration") {
          const propName =
            member.childForFieldName("name")?.text ?? "unknown";
          const prop: PropertyInfo = {
            name: propName,
            type: unanchoredType(member.childForFieldName("type")?.text ?? null),
            visibility: this.getCsharpVisibility(member),
            isStatic: this.hasModifier(member, "static"),
            isReadonly: this.hasModifier(member, "readonly"),
          };
          if (prop.isStatic) prop.seesOuterTypeParameters = true;
          // `[Required]` / `[JsonPropertyName("x")]` and the C# 11 `required`
          // modifier are what a request schema needs; only set when present so
          // the per-file JSON of attribute-less models is unchanged in shape.
          const attrs = extractCsharpAttributes(member);
          if (attrs.length > 0) prop.decorators = attrs;
          if (this.hasModifier(member, "required")) prop.isRequired = true;
          // `[Inject(Key = "k")]` (Blazor), `[Dependency("n")]` (Unity).
          if (attrs.length > 0) {
            const key = injectionKey(member, PROPERTY_KEY_ATTRIBUTES);
            if (key) prop.qualifier = key;
          }
          properties.push(prop);
          // A property with a body (`get { … }`, `set { … }`, `=> …`) runs code: a method of the property's
          // name, so what its accessors call has a caller. `{ get; set; }` has none.
          const accessors = this.parseCsharpPropertyBody(member, prop);
          if (accessors) methods.push(accessors);
        } else if (member.type === "field_declaration") {
          // private readonly Foo _bar; — the tree-sitter shape is
          // field_declaration → variable_declaration { type, variable_declarator { name } }
          const typeText = unanchoredType(member.childForFieldName("type")?.text
            ?? this.findChildByType(member, "variable_declaration")
              ?.childForFieldName("type")?.text
            ?? null);
          const varDecl = this.findChildByType(member, "variable_declaration");
          if (varDecl) {
            for (const decl of varDecl.children) {
              if (decl.type === "variable_declarator") {
                const nameNode = decl.childForFieldName("name");
                const fieldName = nameNode?.text ?? decl.text;
                // `private readonly IStorage _s = storage;` from a keyed primary-constructor parameter.
                if (primaryKeys.size > 0) {
                  const init = decl.namedChildren.find((c) => c.id !== nameNode?.id);
                  const key = init ? primaryKeys.get(storedName(init) ?? "") : undefined;
                  if (key) noteKey(fieldKeys, fieldName, key);
                }
                const prop: PropertyInfo = {
                  name: fieldName,
                  type: typeText,
                  visibility: this.getCsharpVisibility(member),
                  isStatic: this.hasModifier(member, "static"),
                  isReadonly: this.hasModifier(member, "readonly"),
                };
                if (prop.isStatic) prop.seesOuterTypeParameters = true;
                properties.push(prop);
                // CommunityToolkit `[ObservableProperty] private string _clubName;`: the generator adds the public
                // property `ClubName` (a leading `_` / `m_` dropped, the first letter capitalized) over the field.
                const generated = observableProperty(extractCsharpAttributes(member), fieldName);
                if (generated) generatedProperties.push({ name: generated, type: typeText, visibility: "public", isStatic: false, isReadonly: false, accessor: true });
                const typeNode = varDecl.childForFieldName("type");
                if (prop.visibility !== "public" && typeNode && NAMED_FIELD_TYPES.has(typeNode.type)) {
                  const init = decl.namedChildren.find((c) => c.id !== nameNode?.id && c.type !== "bracketed_argument_list");
                  fieldValues.set(fieldName, { prop, values: init ? [init] : [] });
                }
              }
            }
          }
        }
      }
    }

    // A field's delegate initializer (`Action _onClose = Close;`) runs in a constructor: stated as the first one's facts.
    if (body && this.valueCtx) {
      const initFacts = csharpFieldInitFacts(body, this.valueCtx);
      // The first instance constructor (or the primary one), else the first member with a body: a class with
      // none has no constructor to run them, and the cell is the class's whichever member states it.
      const host = ctorHost ?? methods[0];
      if (initFacts.length > 0 && host) host.valueFlow = [...initFacts, ...(host.valueFlow ?? [])];
    }
    this.valueCtx = null;

    for (const g of generatedProperties) if (!properties.some((q) => q.name === g.name)) properties.push(g);
    for (const prop of properties) {
      const key = fieldKeys.get(prop.name);
      if (key && !prop.qualifier) prop.qualifier = key;
    }
    if (body && properties.length > 0) attachCommandHandlers(body.text, properties);
    if (body && fieldValues.size > 0) refineConstructedFields(this.assignmentsIn(body), fieldValues);
    const strings = body ? this.stringFieldValues(body) : null;
    const superArgs = body ? baseInitializerArgs(body) : null;

    const typeParameters = node.children
      .find((c) => c.type === "type_parameter_list")
      ?.namedChildren.filter((c) => c.type === "type_parameter")
      .map((c) => (c.childForFieldName("name") ?? c.namedChildren.find((n) => n.type === "identifier"))?.text ?? "")
      .filter(Boolean);

    markMarkedTests(methods, name, CSHARP_CASES, CSHARP_HOOKS);
    return {
      name,
      extends: extendsName,
      implements: implementsList,
      ...(typeParameters?.length ? { typeParameters } : {}),
      decorators,
      methods,
      properties,
      ...(events.length > 0 ? { events } : {}),
      ...(strings ? { fieldValues: strings } : {}),
      ...(superArgs ? { superArgs } : {}),
      isExported: classVis === "public" || classVis === null,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      kind,
      ...(kind === "class" && this.hasModifier(node, "abstract") ? { abstract: true as const } : {}),
      ...(this.hasModifier(node, "partial") ? { partial: true as const } : {}),
    };
  }

  /** `enum Role { Guest, Admin = 2 }` → a class of kind "enum" whose members are its properties. */
  private parseCsharpEnum(node: Node): ClassInfo {
    const name = node.childForFieldName("name")?.text ?? "anonymous";
    const properties: PropertyInfo[] = [];
    const body = node.childForFieldName("body") ?? this.findChildByType(node, "enum_member_declaration_list");
    for (const member of body?.children ?? []) {
      if (member.type !== "enum_member_declaration") continue;
      const memberName = member.childForFieldName("name")?.text ?? this.findChildByType(member, "identifier")?.text;
      if (!memberName) continue;
      properties.push({ name: memberName, type: name, visibility: "public", isStatic: true, isReadonly: true });
    }
    const classVis = this.getCsharpVisibility(node);
    return {
      name,
      extends: null,
      implements: [],
      decorators: extractCsharpAttributes(node),
      methods: [],
      properties,
      isExported: classVis === "public" || classVis === null,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      kind: "enum",
    };
  }

  private parseCsharpPropertyBody(node: Node, prop: PropertyInfo): FunctionInfo | null {
    const list = node.namedChildren.find((c) => c.type === "accessor_list");
    const body = list && list.namedChildren.some((a) => a.type === "accessor_declaration" && (a.childForFieldName("body") ?? a.namedChildren.find((c) => c.type === "arrow_expression_clause")))
      ? list
      : node.namedChildren.find((c) => c.type === "arrow_expression_clause");
    if (!body) return null;
    const calls = extractCalls(body, "csharp");
    if (this.scope) stateMethodGroups(node, body, (b) => this.scope!.ownNodes(b), calls);
    return {
      name: prop.name,
      params: [],
      returnType: prop.type,
      isAsync: false,
      isExported: prop.visibility === "public",
      decorators: [],
      calls,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
    };
  }

  private parseCsharpIndexer(node: Node): FunctionInfo {
    const list = node.namedChildren.find((c) => c.type === "bracketed_parameter_list");
    const body = node.namedChildren.find((c) => c.type === "arrow_expression_clause" || c.type === "accessor_list") ?? null;
    return {
      name: "Item",
      params: list ? this.parseCsharpParams(list) : [],
      returnType: (node.childForFieldName("type") ?? node.childForFieldName("returns"))?.text ?? null,
      isAsync: false,
      isExported: this.getCsharpVisibility(node) === "public",
      decorators: extractCsharpAttributes(node),
      calls: extractCalls(body, "csharp"),
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
    };
  }

  private parseCsharpMethod(node: Node, compiledName?: string): FunctionInfo {
    const name = compiledName ?? node.childForFieldName("name")?.text ?? "anonymous";
    const paramsNode = node.childForFieldName("parameters");
    const params = paramsNode ? this.parseCsharpParams(paramsNode) : [];
    // A parameter written as a constrained type parameter (`M<U>(U u) where U : Boat`, class-level `where T : Car`) is its bound.
    const typeBounds = typeParameterBounds(node);
    boundParameters(params, typeBounds);

    // `returns` in the current grammar (`type` in older ones); a constructor has neither.
    const returnType = (node.childForFieldName("returns") ?? node.childForFieldName("type"))?.text ?? null;
    const isAsync = this.hasModifier(node, "async");
    const decorators = extractCsharpAttributes(node);
    const body = node.childForFieldName("body");

    // C#: methods default to private
    const methodVis = this.getCsharpVisibility(node);
    const fn: FunctionInfo = {
      name,
      params,
      returnType,
      isAsync,
      isExported: methodVis === "public",
      decorators,
      calls: extractCalls(body, "csharp"),
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...typeParameterNamesField(node),
    };
    if (!body && this.hasModifier(node, "abstract")) fn.abstract = true;
    // Stated only where written: `private protected` is a subclass's too, an explicit interface member (no modifier) its interface's.
    if (methodVis === "private" && !this.hasModifier(node, "protected")) fn.visibility = "private";
    if (paramsNode && fn.typeParameterNames && !inferableFromParameters(paramsNode, fn.typeParameterNames)) fn.requiresTemplateArgs = true;
    // Each closed generic type has its own statics: a `static` method sees its class's type parameters.
    if (this.hasModifier(node, "static")) fn.seesOuterTypeParameters = true;
    const explicit = node.namedChildren.find((c) => c.type === "explicit_interface_specifier");
    if (explicit) {
      const iface = explicit.text.replace(/<.*$/s, "").replace(/\.\s*$/, "").trim().replace(/^global::/, "").replace(/.*[.:]/, "");
      if (iface) fn.explicitInterface = iface;
    }
    const propertyReads = isAsync ? csharpPropertyReads(body) : undefined;
    if (propertyReads) fn.propertyReads = propertyReads;
    const localTypes = this.scope?.localTypesOf(body);
    if (localTypes) fn.localTypes = localTypes;
    if (typeBounds.size > 0) for (const l of fn.localTypes ?? []) if (l.type) l.type = boundedType(l.type, typeBounds) ?? l.type;
    // What a loop, a LINQ callback, a `catch` or an element access states (see element-types.ts).
    const elements = body && this.scope ? csharpElementFacts(node, body, params, this.scope.ownNodes(body), fn.calls) : null;
    if (elements) {
      for (const l of elements.locals) {
        const same = fn.localTypes?.filter((t) => t.name === l.name) ?? [];
        // A stated type replaces the initializer calls a name was waiting on; beside declarations that state their
        // lines it types the calls outside those (a `catch` after a `switch` of the same name).
        const scoped = same.length > 0 && same.every((t) => t.line !== undefined);
        if (same.length > 0 && !scoped && !(l.type && same.every((t) => !t.type))) continue;
        if (same.length > 0 && !scoped) fn.localTypes = fn.localTypes!.filter((t) => t.name !== l.name);
        (fn.localTypes ??= []).push(l);
      }
      for (const call of fn.calls) elements.typeReceiver(call);
      stateHanded(fn.calls, elements.handedOf);
    }
    // An entry under a parameter's name is a lambda's or local function's own binding: the calls inside state it themselves
    // (`csharpNearerReceiver`), and any other call on the name is the parameter's.
    if (fn.localTypes?.some((l) => params.some((p) => p.name === l.name))) {
      fn.localTypes = fn.localTypes.filter((l) => !params.some((p) => p.name === l.name));
      if (fn.localTypes.length === 0) delete fn.localTypes;
    }
    // `: this(name)` / `: base(n, 1)` runs the constructor the arguments choose: a construction of the own
    // or the base class (the linker's `constructor` strategy), read before the body's own calls.
    let chainCall: string | undefined;
    const bodyCalls = fn.calls;
    const chain = node.type === "constructor_declaration" ? node.namedChildren.find((c) => c.type === "constructor_initializer") : undefined;
    if (chain) {
      const decl = node.parent?.parent;
      const own0 = decl?.childForFieldName("name")?.text;
      const target = chain.children.some((c) => c.type === "base") ? (decl ? baseTypeTexts(decl)[0] : undefined) : own0;
      const own = extractCalls(chain, "csharp");
      if (target) chainCall = `new ${target}`;
      if (target) {
        const args = chain.children.find((c) => c.type === "argument_list");
        const call: CallInfo = { name: `new ${target}`, kind: "internal", target: null, line: chain.startPosition.row + 1, column: chain.startPosition.column };
        if (args) call.argCount = args.namedChildren.filter((c) => c.type === "argument").length;
        const kinds = csharpArgKinds(chain);
        if (kinds) call.argKinds = kinds;
        own.unshift(call);
      }
      fn.calls = [...own, ...fn.calls];
    }
    typeCsharpVariableArgs(fn.calls, params, body ?? chain ?? null, fn.localTypes);
    if (this.fileDelegates && body) {
      const flow = csharpValueFlow(body, params, returnType, this.valueCtx, chain && chainCall ? { node: chain, call: chainCall } : null, bodyCalls);
      if (flow.length > 0) fn.valueFlow = flow;
    }
    const effects = csharpMemberEffects(node, body, params, (fn.localTypes ?? []).filter((l) => l.type).map((l) => l.name));
    if (effects) Object.assign(fn, effects);
    return fn;
  }

  /**
   * A `parameter_list`'s parameters. The DI key on an injection point
   * (`[FromKeyedServices("k")]`, Autofac `[KeyFilter("k")]`) is its qualifier;
   * `[FromServices]` needs none — the declared type is the request.
   */
  private parseCsharpParams(paramsNode: Node): ParamInfo[] {
    const params: ParamInfo[] = [];
    const kids = paramsNode.children;
    for (let i = 0; i < kids.length; i++) {
      const p = kids[i]!;
      // `params string[] rest`: the grammar lays it out as loose tokens in the
      // list (`params`, the type, the name), not as a `parameter` node.
      if (p.type === "params") {
        const type = kids[i + 1];
        const name = kids[i + 2];
        if (type && name?.type === "identifier") {
          params.push({ name: name.text.replace(/^@/, ""), type: unanchoredType(type.text), defaultValue: null, variadic: true });
          i += 2;
        }
        continue;
      }
      if (p.type !== "parameter") continue;
      const param: ParamInfo = {
        name: (p.childForFieldName("name")?.text ?? p.text).replace(/^@/, ""),
        type: unanchoredType(p.childForFieldName("type")?.text ?? null),
        defaultValue: csharpDefaultValue(p),
      };
      if (p.firstChild?.type === "attribute_list") {
        const key = injectionKey(p, PARAM_KEY_ATTRIBUTES);
        if (key) param.qualifier = key;
        // `[FromServices]` (and a keyed one): the container supplies it.
        else if (/\[\s*(?:[\w.]+\.)?FromServices(?:Attribute)?\s*[\],(]/.test(p.text)) param.injected = true;
      }
      // `static T M(this IServiceCollection s, …)` — an extension method: the
      // call site writes this parameter as the receiver (`services.M(…)`).
      if (p.namedChildren.some((c) => c.type === "modifier" && c.text === "this")) {
        param.isReceiver = true;
      }
      params.push(param);
    }
    return params;
  }

  /**
   * The string a class gives each of its string fields (`ClassInfo.fieldValues`):
   * a literal initializer (`protected const string BasePath = "api";`) or a
   * constructor's assignment of a literal or of one of its parameters
   * (`BaseVersion = baseVersion;` → `${baseVersion}`, which the core fills
   * with what a subclass passes to `base(…)`). A field given two different
   * values is left out.
   */
  private stringFieldValues(body: Node): Record<string, string> | null {
    const values = new Map<string, string | null>();
    const note = (name: string, value: string | null): void => {
      values.set(name, values.has(name) && values.get(name) !== value ? null : value);
    };
    for (const member of body.namedChildren) {
      if (member.type === "field_declaration") {
        const decl = this.findChildByType(member, "variable_declaration");
        if (decl?.childForFieldName("type")?.text !== "string") continue;
        for (const d of decl.namedChildren) {
          if (d.type !== "variable_declarator") continue;
          const name = d.childForFieldName("name")?.text;
          const init = d.namedChildren.find((c) => c.type === "string_literal" || c.type === "verbatim_string_literal");
          if (name && init) note(name, plainString(init));
          // `const string Club = Clubs + "/{id}"`: a constant built from others, the names kept as holes.
          else if (name && /\bconst\b/.test(member.namedChildren.filter((c) => c.type === "modifier").map((c) => c.text).join(" "))) {
            const built = constantString(d.namedChildren[d.namedChildren.length - 1] ?? null);
            if (built !== null && built.includes("${")) note(name, built);
          }
        }
      } else if (member.type === "constructor_declaration") {
        const paramList = member.childForFieldName("parameters");
        const params = new Set(paramList ? this.parseCsharpParams(paramList).map((p) => p.name) : []);
        for (const a of this.assignmentsIn(member.childForFieldName("body"))) {
          const left = a.childForFieldName("left");
          const right = a.childForFieldName("right");
          if (!left || !right) continue;
          const name = left.type === "identifier" ? left.text
            : left.type === "member_access_expression" && left.firstChild?.type === "this" ? left.childForFieldName("name")?.text : undefined;
          if (!name) continue;
          if (right.type === "identifier" && params.has(right.text)) note(name, `\${${right.text}}`);
          else if (right.type === "string_literal" || right.type === "verbatim_string_literal") note(name, plainString(right));
        }
      }
    }
    const out: Record<string, string> = {};
    for (const [name, value] of values) if (value !== null) out[name] = value;
    return Object.keys(out).length > 0 ? out : null;
  }

  private assignmentsIn(scope: Node | null): Node[] {
    return scope && this.scope ? this.scope.within(scope, ASSIGNMENT) : [];
  }

  /**
   * Visibility: C# methods default to package-private (`isExported = false` unless `public`).
   */
  private getCsharpVisibility(
    node: Node,
  ): "public" | "private" | "protected" | null {
    return getVisibility(node);
  }

  private hasModifier(node: Node, modifier: string): boolean {
    return sharedHasModifier(node, modifier);
  }

}

/**
 * The base types a type declaration names, as written (`IRepo<User>`,
 * `N.IBar`, `IRequestHandler<Q, R>` — consumers strip what they need). A
 * primary-constructor base call (`: Base(x)`) contributes its type, never its
 * argument list.
 */
export function baseTypeTexts(decl: Node): string[] {
  const bases = decl.childForFieldName("bases") ?? decl.namedChildren.find((c) => c.type === "base_list") ?? null;
  const out: string[] = [];
  for (const base of bases?.namedChildren ?? []) {
    if (base.type === "argument_list" || base.type === "comment") continue;
    if (base.type === "primary_constructor_base_type") {
      const t = base.childForFieldName("type") ?? base.namedChild(0);
      if (t) out.push(t.text);
      continue;
    }
    out.push(base.text);
  }
  return out;
}

/**
 * The name the compiler gives an overloaded operator (`operator +` →
 * `op_Addition`); `+`/`-` with one operand are the unary ones. Keyed by the
 * token the grammar writes in the `operator` field.
 */
const CSHARP_OPERATOR_NAMES: Readonly<Record<string, string>> = {
  "+": "op_Addition", "-": "op_Subtraction", "*": "op_Multiply", "/": "op_Division", "%": "op_Modulus",
  "&": "op_BitwiseAnd", "|": "op_BitwiseOr", "^": "op_ExclusiveOr", "<<": "op_LeftShift", ">>": "op_RightShift",
  ">>>": "op_UnsignedRightShift", "==": "op_Equality", "!=": "op_Inequality", "<": "op_LessThan",
  ">": "op_GreaterThan", "<=": "op_LessThanOrEqual", ">=": "op_GreaterThanOrEqual", "!": "op_LogicalNot",
  "~": "op_OnesComplement", "++": "op_Increment", "--": "op_Decrement", "true": "op_True", "false": "op_False",
};

/** `operator_declaration` / `conversion_operator_declaration` → `op_Addition`, `op_Implicit`, …; null when unreadable. */
export function csharpOperatorName(node: Node): string | null {
  if (node.type === "conversion_operator_declaration") {
    return node.children.some((c) => c.type === "explicit") ? "op_Explicit" : "op_Implicit";
  }
  const op = node.childForFieldName("operator")?.text;
  if (!op) return null;
  if (op === "+" || op === "-") {
    const operands = node.childForFieldName("parameters")?.namedChildren.filter((c) => c.type === "parameter").length ?? 0;
    if (operands === 1) return op === "+" ? "op_UnaryPlus" : "op_UnaryNegation";
  }
  return ownValue(CSHARP_OPERATOR_NAMES, op) ?? null;
}

const ASSIGNMENT: ReadonlySet<string> = new Set(["assignment_expression"]);

/** Declared field types that can name a project class (an interface the container could bind). */
const NAMED_FIELD_TYPES: ReadonlySet<string> = new Set(["identifier", "generic_name", "qualified_name", "nullable_type"]);

/**
 * A private field the class only ever fills with `new X(..)` (initializer or
 * assignments, all the same class) holds an X — not whatever a container
 * binds for its declared interface. `private readonly IClock _clock = new
 * SystemClock();` is typed `SystemClock`, so `_clock.Now()` never follows an
 * `AddSingleton<IClock, …>` meant for injected clocks. A field assigned
 * anything else anywhere (a constructor parameter, a factory call) keeps its
 * declared type.
 */
function refineConstructedFields(assignments: Node[], fields: Map<string, { prop: PropertyInfo; values: Node[] }>): void {
  for (const a of assignments) {
    const left = a.childForFieldName("left");
    if (!left) continue;
    let target: string | null = null;
    if (left.type === "identifier") target = left.text;
    else if (left.type === "member_access_expression" && left.childForFieldName("expression")?.text === "this") {
      target = left.childForFieldName("name")?.text ?? null;
    }
    const entry = target ? fields.get(target) : undefined;
    const right = a.childForFieldName("right");
    if (entry && right) entry.values.push(right);
  }
  for (const { prop, values } of fields.values()) {
    if (values.length === 0) continue;
    let built: string | null = null;
    for (const v of values) {
      const node = unwrapExpression(v);
      const t = node.type === "object_creation_expression" ? node.childForFieldName("type")?.text ?? null : null;
      if (!t || (built !== null && t !== built)) {
        built = null;
        break;
      }
      built = t;
    }
    if (built) prop.type = built;
  }
}

/** A non-interpolated string literal's content, or null. */
function plainString(node: Node): string | null {
  const m = /^@?"((?:[^"\\]|\\.)*)"$/.exec(node.text);
  return m ? m[1]! : null;
}

/**
 * What the class's constructor passes to its base (`: base("v2", httpClient)`
 * → `["v2", "${httpClient}"]`), rendered as `fieldValues` are. Only when
 * every constructor that calls `base(…)` passes the same.
 */
function baseInitializerArgs(body: Node): string[] | null {
  let found: string[] | null = null;
  for (const member of body.namedChildren) {
    if (member.type !== "constructor_declaration") continue;
    const init = member.namedChildren.find((c) => c.type === "constructor_initializer");
    if (!init || init.firstChild?.nextSibling?.type !== "base") continue;
    const list = init.namedChildren.find((c) => c.type === "argument_list");
    const args = (list?.namedChildren ?? []).filter((c) => c.type === "argument").map((arg) => {
      const expr = arg.namedChildren[arg.namedChildren.length - 1];
      if (!expr) return "${}";
      if (expr.type === "string_literal" || expr.type === "verbatim_string_literal") {
        const lit = plainString(expr);
        if (lit !== null) return lit;
      }
      return `\${${expr.text}}`;
    });
    if (found && found.join("\0") !== args.join("\0")) return null;
    found = args;
  }
  return found;
}

/** Parameter name → the DI key it is injected by. */
function keyedParams(params: ParamInfo[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of params) if (p.qualifier) out.set(p.name, p.qualifier);
  return out;
}

/** `_x = x;` / `this._x = x ?? throw …;` in a constructor body, `x` a keyed parameter. */
function noteKeyedAssignments(assignments: Node[], keyed: ReadonlyMap<string, string>, into: Map<string, string | null>): void {
  if (keyed.size === 0) return;
  for (const a of assignments) {
    const left = a.childForFieldName("left");
    const right = a.childForFieldName("right");
    if (!left || !right) continue;
    let field: string | null = null;
    if (left.type === "identifier") field = left.text;
    else if (left.type === "member_access_expression" && left.childForFieldName("expression")?.text === "this") {
      field = left.childForFieldName("name")?.text ?? null;
    }
    const key = keyed.get(storedName(right) ?? "");
    if (field && key) noteKey(into, field, key);
  }
}

/** The parameter an assignment stores: `x`, `(x)`, `x!`, `x ?? throw new …` (a guard, not a fallback). */
function storedName(value: Node): string | null {
  let node = unwrapExpression(value);
  if (node.type === "binary_expression" && node.childForFieldName("right")?.type === "throw_expression") {
    const lhs = node.childForFieldName("left");
    if (!lhs) return null;
    node = unwrapExpression(lhs);
  }
  return node.type === "identifier" ? node.text : null;
}

/** Two different keys stored into one field: neither. */
function noteKey(into: Map<string, string | null>, field: string, key: string): void {
  const prev = into.get(field);
  into.set(field, prev === undefined || prev === key ? key : null);
}

/**
 * A parameter's default (`string tag = "x"`): the grammar names no field for
 * it, so it is the node after the `=`. Older grammars called it `default_value`.
 */
function csharpDefaultValue(p: Node): string | null {
  const field = p.childForFieldName("default_value");
  if (field) return field.text;
  const eq = p.children.findIndex((c) => c.type === "=");
  return eq >= 0 ? p.children[eq + 1]?.text ?? null : null;
}

/** The property CommunityToolkit's generator makes for a field carrying `[ObservableProperty]`; null for any other field. */
function observableProperty(attributes: readonly string[], field: string): string | null {
  if (!attributes.some((a) => /^\[?\s*(?:ObservableProperty|ObservableProperty\w*Attribute)\b/.test(a))) return null;
  const bare = field.replace(/^(?:_|m_)/, "");
  return /^[A-Za-z]\w*$/.test(bare) ? bare[0]!.toUpperCase() + bare.slice(1) : null;
}
