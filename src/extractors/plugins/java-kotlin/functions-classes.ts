import { chainClassLiterals } from "./chain-class-literals.js";
import { constantString } from "./constant-expr.js";
import { markJUnit3Tests, staticMethods } from "./junit3.js";
import { markMarkedTests } from "../shared/test-attributes.js";
import { kotestRegistration, kotestRegistrations, kotestSpecBodies } from "./kotest.js";
import { jvmMemberEffects } from "./member-effects.js";
import type { CallInfo, ModuleBindingInfo } from "../../../types/analysis.js";
import type { Node } from "web-tree-sitter";
import { FunctionClassExtractor } from "../../functions-classes/base.js";
import type { FunctionInfo, ClassInfo, ParamInfo, PropertyInfo, Language } from "../../functions-classes/base.js";
import {
  getVisibility as sharedGetVisibility,
  extractAnnotations as sharedExtractAnnotations,
  getNameFromNode,
} from "../../shared/node-helpers.js";
import { callChainText, extractCalls, splitRepeatedCalls, stateHanded, stateNearerReceiver } from "../../shared/call-graph.js";
import { receiverHead } from "../../shared/nearer-binder.js";
import { ownerTypePath, simpleTypeName } from "../../shared/type-parser.js";
import { declaratorDimensions } from "./declarator-dimensions.js";
import { annotationNodes, classRefName, isInjectMarked, pointQualifier } from "./di-annotations.js";
import { javalinSparkAccess } from "./routes/javalin-spark.js";
import { callArguments, classLiteralArgTypes, expressionFact, koinQualifier, type ExprFact } from "./di-expressions.js";
import { withCallNarrowing } from "./call-hooks.js";
import { variableArguments } from "./arg-kinds.js";
import { boundParameters, boundedType, isStaticJavaMember, seesOuterTypeParameters, typeParameterBounds } from "./type-bounds.js";
import { typeParameterNamesField } from "../shared/type-parameter-bounds.js";
import { anonymousBaseOf, anonymousClassName, anonymousRefinesDeclared, isAnonymousClassCreation, mayHoldAnonymousClass } from "./java-anonymous.js";
import { kotlinDelegationCall, kotlinSuperConstruction } from "./kotlin-delegation.js";
import { jvmElementFacts, kotlinInvokeCalls, outerFieldLocals } from "./element-types.js";
import { statedType } from "./nearer-binding.js";
import { classFlowOf, constructorFieldFlow, libraryContextOf, methodValueFlow, type ClassFlow, type LibraryContext } from "./value-flow.js";
import { synthesizeEnumMembers, synthesizeGeneratedValueClasses, synthesizeJavaMembers, synthesizeKotlinAccessors, synthesizeKotlinDataMembers } from "./synthesized-members.js";

type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];

type JkLang = "java" | "kotlin";

/** JUnit 4/5 and TestNG: the annotations that make a method a test the runner calls, and the ones that run around them. */
const JUNIT_CASES: ReadonlySet<string> = new Set(["Test", "ParameterizedTest", "RepeatedTest", "TestFactory", "TestTemplate"]);
const JUNIT_HOOKS: ReadonlySet<string> = new Set(["BeforeEach", "AfterEach", "BeforeAll", "AfterAll", "Before", "After", "BeforeClass", "AfterClass"]);

export class JavaKotlinExtractor extends FunctionClassExtractor {
  readonly languages: Language[] = ["java", "kotlin"];

  /** What the class being read says about its function-valued members (value-flow facts); null outside a class body. */
  private classFlow: ClassFlow | null = null;

  /** The file's package, imports and declared methods (value-flow: which calls go into a library); set at the tree's root. */
  private library: LibraryContext | null = null;
  private libraryTree: unknown = null;

  private readLibrary(root: Node): void {
    if (root.parent || this.libraryTree === root.tree) return;
    this.libraryTree = root.tree;
    this.library = libraryContextOf(root);
  }

  protected collectFunctions(node: Node, functions: FunctionInfo[]): void {
    this.classFlow = null;
    this.readLibrary(node);
    // Only Kotlin has top-level functions; Java doesn't.
    const lang = detectLang(node);
    for (const child of node.children) {
      if (child.type === "function_declaration") {
        functions.push(this.parseMethod(child, "kotlin"));
      }
      // Kotlin top-level funcs may sit under a wrapping source_file node.
      if (child.type === "source_file" || child.type === "program") {
        this.collectFunctions(child, functions);
      }
    }
    void lang;
  }

  protected collectClasses(node: Node, classes: ClassInfo[]): void {
    const lang = detectLang(node);
    this.readLibrary(node);
    this.walkClasses(node, classes, lang);
    if (lang === "java") this.collectAnonymousClasses(node, classes);
  }

  /**
   * `Runnable handler = new Runnable() { public void run() { … } }`: the anonymous class a local is initialized
   * by, as a class of the file named `Runnable$<line>` (the local is typed by it, so `handler.run()` reaches
   * its `run`; a member it does not declare is its base's). Its members are synthetic and carry no calls — the
   * calls inside are the enclosing method's, which stays where they are attributed.
   */
  private collectAnonymousClasses(root: Node, classes: ClassInfo[]): void {
    if (!mayHoldAnonymousClass(root.text)) return;
    this.classFlow = null;
    for (const creation of root.descendantsOfType("object_creation_expression")) {
      if (!isAnonymousClassCreation(creation)) continue;
      // A local / field initializer (`Runnable r = new Runnable() { … }`), not an argument `new X() { }` alone.
      const parent = creation.parent;
      if (parent?.type !== "variable_declarator" && parent?.type !== "assignment_expression") continue;
      const name = anonymousClassName(creation);
      const base = anonymousBaseOf(creation);
      const body = creation.children.find((c) => c.type === "class_body");
      if (!name || !base || !body) continue;
      // The calls inside stay the enclosing method's (recorded once); the anonymous methods are only what a call reaches.
      const methods = body.children.filter((m) => m.type === "method_declaration").map((m) => ({ ...this.parseMethod(m, "java"), calls: [], synthetic: true as const }));
      if (methods.length === 0) continue;
      classes.push({
        name, extends: base, implements: [], decorators: [], methods, properties: [], isExported: false, kind: "class", synthetic: true,
        line: creation.startPosition.row + 1, endLine: creation.endPosition.row + 1,
      });
    }
  }

  private walkClasses(node: Node, classes: ClassInfo[], lang: JkLang): void {
    for (const child of node.children) {
      if (
        child.type === "class_declaration" ||
        child.type === "interface_declaration" ||
        child.type === "object_declaration" ||
        child.type === "enum_declaration" ||
        child.type === "record_declaration" ||
        child.type === "annotation_type_declaration"
      ) {
        this.pushClass(child, classes, lang);
        this.walkNestedClasses(child, classes, lang);
      } else if (child.type === "type_alias") {
        const alias = typeAliasClass(child);
        if (alias) classes.push(alias);
      }

      if (child.type === "program" || child.type === "source_file") {
        this.walkClasses(child, classes, lang);
      }
    }
  }

  /**
   * Types declared inside a class body (`static class Builder`, a JUnit
   * `@Nested` class, Kotlin `class Inner`) are classes of their own, named as
   * code refers to them (`Builder`). A Kotlin `object` / companion is not: its
   * members are folded onto the enclosing class.
   */
  private walkNestedClasses(owner: Node, classes: ClassInfo[], lang: JkLang): void {
    const body = owner.childForFieldName("body") ?? this.findChildByType(owner, "class_body") ?? this.findChildByType(owner, "enum_class_body");
    // A Java enum keeps its members after the constants, inside `enum_body_declarations`.
    const members = (body?.children ?? []).flatMap((m) => (m.type === "enum_body_declarations" ? m.children : [m]));
    for (const member of members) {
      if (
        member.type === "class_declaration" ||
        member.type === "interface_declaration" ||
        member.type === "enum_declaration" ||
        member.type === "record_declaration" ||
        member.type === "annotation_type_declaration"
      ) {
        const at = classes.length;
        this.pushClass(member, classes, lang);
        if (!seesOuterTypeParameters(member, owner, lang)) classes[at]!.seesOuterTypeParameters = false;
        this.walkNestedClasses(member, classes, lang);
      }
    }
  }

  /** The class, with the members the language or Lombok generates for it, and a Lombok builder class after it. */
  private pushClass(node: Node, classes: ClassInfo[], lang: JkLang): void {
    const cls = this.parseClass(node, lang);
    classes.push(cls);
    synthesizeEnumMembers(cls, lang);
    if (lang === "kotlin") {
      synthesizeKotlinDataMembers(node, cls);
      synthesizeKotlinAccessors(cls);
      return;
    }
    const body = node.childForFieldName("body");
    const nested = new Set<string>();
    for (const m of body?.namedChildren ?? []) {
      if (m.type === "class_declaration") {
        const name = m.childForFieldName("name")?.text;
        if (name) nested.add(name);
      }
    }
    classes.push(...synthesizeJavaMembers(node, cls, body, nested));
    classes.push(...synthesizeGeneratedValueClasses(node, cls, body));
  }

  private parseClass(node: Node, lang: JkLang): ClassInfo {
    const name = this.getJkName(node);

    const { extendsName, implementsList } = jvmSupertypes(node);

    const decorators = this.extractAnnotations(node);

    const methods: FunctionInfo[] = [];
    const properties: PropertyInfo[] = [];
    // Java exposes the class body via the `body` field (class_body / interface_body /
    // enum_body); Kotlin's `class_declaration` has no such field — the body is a
    // `class_body` / `enum_class_body` CHILD. Falling through here is what left every
    // Kotlin class method-less (and the call graph blind to the whole server).
    const body =
      node.childForFieldName("body") ??
      this.findChildByType(node, "class_body") ??
      this.findChildByType(node, "enum_class_body") ??
      this.findChildByType(node, "interface_body") ??
      this.findChildByType(node, "annotation_type_body") ??
      this.findChildByType(node, "enum_body");

    // Kotlin primary constructor: ALL its parameters (a plain `repo: Repo` is
    // an injection point too — copied into a property, or used by `init`), as
    // a `constructor` method the DI resolution reads.
    const headerFields = headerFieldsOf(node, lang);
    this.classFlow = body ? classFlowOf(body, lang, headerFields, this.library) : null;
    const primary = lang === "kotlin" ? this.parsePrimaryConstructor(node) : null;
    if (primary) {
      methods.push(primary);
      // A `val cb: () -> Unit` parameter is the field of that name.
      const fieldFlow = constructorFieldFlow(headerFields, primary.line);
      if (fieldFlow.length > 0) primary.valueFlow = fieldFlow;
    }
    // Kotlin parses `interface X` as a class_declaration carrying an `interface`
    // keyword token; Java uses a dedicated `interface_declaration`. Marking
    // `kind` is what lets `buildInterfaceImplMap` seed the interface (and thus
    // redirect `this.service.X()` to the implementing class's method).
    // A Java `@interface` is read as an interface whose elements are methods (`since.value()`); an annotation
    // type is marked by a `@interface` decorator.
    const isAnnotationType = node.type === "annotation_type_declaration";
    const isInterface =
      node.type === "interface_declaration" ||
      isAnnotationType ||
      node.children.some((c) => c.type === "interface");
    if (body) this.collectMembers(body, lang, methods, properties, primary, isInterface);
    if (lang === "kotlin") this.collectKotestTests(node, name, methods);
    // Kotlin `data class Dto(val a: String)` and a Java `record Dto(String a)`
    // declare their fields in the header, not the body — the request-model
    // shape in both languages. Without these, DTOs have zero properties.
    this.collectHeaderProperties(node, lang, properties, primary);
    if (lang === "java") propagateCtorQualifiers(methods, properties, body, name);

    // Java: default visibility is package-private (not public)
    // Kotlin: default visibility is public
    const vis = this.getVisibility(node);
    const isExported = lang === "kotlin" ? vis !== "private" : vis === "public" || vis === null;
    // Java `enum X { A, B }` / Kotlin `enum class X { A, B }`: the constants
    // are the members a request schema lists.
    const isEnum = node.type === "enum_declaration" || node.children.some((c) => c.type === "enum");
    if (isEnum && body) {
      for (const c of body.children) {
        const constName =
          c.type === "enum_constant" ? c.childForFieldName("name")?.text ?? this.findChildByType(c, "identifier")?.text
          : c.type === "enum_entry" ? this.findChildByType(c, "simple_identifier")?.text
          : undefined;
        if (constName) properties.push({ name: constName, type: name, visibility: "public", isStatic: true, isReadonly: true });
      }
    }

    // An enum constant's own body (`FAST { void go() { sign(); } }`) declares methods of the enum's anonymous subclass:
    // the enum keeps those it does not declare itself, so their calls have a symbol to belong to.
    if (isEnum && body) this.collectConstantBodies(body, lang, methods);

    // What the field initializers state (`private final Runnable task = this::save;`) belongs to the constructor,
    // else to the first method: the solver reads the field as the class's.
    const initFacts = this.classFlow?.initFacts ?? [];
    this.classFlow = null;
    if (initFacts.length > 0) {
      const holder = methods.find((m) => m.name === "constructor") ?? methods.find((m) => !m.synthetic) ?? methods[0];
      if (holder) holder.valueFlow = [...(holder.valueFlow ?? []), ...initFacts];
    }

    const strings = body ? stringConstants(body) : null;
    // `companion object Factory { … }`: Java reaches its members as `Club.Factory.create()`, not `Club.Companion…`.
    const companion = lang === "kotlin" ? body?.children.find((c) => c.type === "companion_object") : undefined;
    const memberHolder = companion?.children.find((c) => c.type === "type_identifier")?.text;
    // `companion object : Drills()`: the members of the companion's supertypes are called on the class (`Warmup.plan()`).
    const onClass = companion ? jvmSupertypes(companion) : undefined;
    // The superclass last, where the lookup starts: its member wins over an interface's.
    const mixins = onClass ? [...onClass.implementsList, ...(onClass.extendsName ? [onClass.extendsName] : [])].map((t) => ({ name: t, kind: "extend" as const })) : [];
    markMarkedTests(methods, name, JUNIT_CASES, JUNIT_HOOKS);
    markJUnit3Tests(methods, name, extendsName, () => node.tree.rootNode.text);
    return {
      name,
      ...(memberHolder ? { memberHolder } : {}),
      ...(mixins.length > 0 ? { mixins } : {}),
      kind: isInterface ? "interface" : isEnum ? "enum" : "class",
      ...(!isInterface && !isEnum && isAbstract(node) ? { abstract: true as const } : {}),
      // A `private` class (nested in Java, file-private in Kotlin) is nameable in its own file only.
      ...(vis === "private" ? { markers: ["private"] } : {}),
      extends: extendsName,
      implements: implementsList,
      decorators: isAnnotationType ? [...decorators, "@interface"] : decorators,
      methods,
      properties,
      ...(strings ? { fieldValues: strings } : {}),
      isExported,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...typeParameterNamesField(node),
    };
  }

  /**
   * A Kotest spec's registrations (`test("signs") { … }`, `"adds" { … }`, `beforeTest { … }`) as methods of the spec named by their
   * title path, each with the calls of its own lambda (a registration nested in it is a method of its own) and the locals the
   * suites around it declare. What the spec's own body does outside a registration is its constructor's.
   */
  private collectKotestTests(cls: Node, className: string, methods: FunctionInfo[]): void {
    const bodies = kotestSpecBodies(cls, () => cls.tree.rootNode.text);
    if (!bodies) return;
    const skip = (n: Node): boolean => kotestRegistration(n) !== null;
    const own = (root: Node): CallInfo[] => withCallNarrowing(undefined, () => extractCalls(root, "kotlin", skip));
    // What a lambda or `init` block declares directly, by name with the offset it is declared at, read once per scope: a registration
    // below it takes only the declarations (before it) of the names its own lambda writes, so a spec of thousands of tests stays linear.
    const scopes = new Map<number, Map<string, Array<{ at: number; local: LocalType }>>>();
    const declared = (root: Node): Map<string, Array<{ at: number; local: LocalType }>> => {
      let known = scopes.get(root.id);
      if (!known) {
        known = new Map();
        for (const c of root.children.find((x) => x.type === "statements")?.children ?? []) {
          if (c.type !== "property_declaration") continue;
          for (const local of extractLocalTypes(c, "kotlin")) (known.get(local.name) ?? known.set(local.name, []).get(local.name)!).push({ at: c.startIndex, local });
        }
        scopes.set(root.id, known);
      }
      return known;
    };
    const setup = methods.find((m) => m.name === "constructor");
    // What a spec's body does outside a registration (`val club by lazy { Club() }`, a `describe<Club> { }` body) builds the
    // state its cases use: a hook of the whole spec (marked below once a case is read), so a case reaches what the constructor calls.
    const used = new Set<string>();
    let cases = 0;
    const names = new Set<string>();
    for (const body of bodies) {
      const calls = own(body);
      if (setup && calls.length) setup.calls = [...setup.calls, ...calls];
      for (const reg of kotestRegistrations(body)) {
        const titles = reg.suites.map((s) => s.title);
        const localTypes = extractLocalTypes(reg.lambda, "kotlin");
        const have = new Set(localTypes.map((l) => l.name));
        names.clear();
        for (const id of reg.lambda.text.matchAll(/[A-Za-z_]\w*/g)) names.add(id[0]);
        for (const outer of [...reg.suites.map((x) => x.lambda).reverse(), body]) {
          const scope = declared(outer);
          for (const name of names) {
            if (have.has(name)) continue;
            const before = scope.get(name)?.filter((d) => d.at < reg.node.startIndex);
            if (!before?.length) continue;
            have.add(name);
            for (const d of before) localTypes.push(d.local);
          }
        }
        // A title a spec repeats names one symbol: the later ones carry their line.
        let name = [...titles, reg.title].join(" › ").replace(/::/g, ":");
        if (used.has(name)) name = `${name} at line ${reg.node.startPosition.row + 1}`;
        used.add(name);
        if (reg.kind === "case") cases++;
        const calls = own(reg.lambda);
        // A suite whose own body calls something (`val club = Club()` beside its cases) builds the state its cases run in: a hook scoped to it.
        const setupSuite = reg.kind === "suite" && calls.length > 0;
        methods.push({
          // `::` would read as the `file::symbol` separator; the title itself stays as written.
          name,
          params: [], returnType: null, isAsync: false, isExported: true, visibility: "public", decorators: [],
          calls,
          line: reg.node.startPosition.row + 1,
          endLine: reg.node.endPosition.row + 1,
          ...(localTypes.length > 0 ? { localTypes } : {}),
          testCase: setupSuite
            ? { title: reg.title, path: [className, ...titles, reg.title], kind: "hook" }
            : { title: reg.title, path: [className, ...titles], kind: reg.kind },
        });
      }
    }
    // A spec with no case read stays unmarked: a hooks-only file would credit nothing, and its helper classes lose their credit.
    if (cases > 0) {
      if (setup) setup.testCase = { title: "constructor", path: [className], kind: "hook" };
    } else {
      for (const m of methods) if (m.testCase?.kind === "hook") delete m.testCase;
    }
  }

  /**
   * The methods the bodies of an enum's constants declare, for those names the enum has no method of. A constant's
   * override of a method the enum declares (`ATTACK { void play() { coach.shout(); } }`) hands its calls to the enum's
   * own method of that name (same parameter count; an abstract declaration is the usual host).
   */
  private collectConstantBodies(enumBody: Node, lang: JkLang, methods: FunctionInfo[]): void {
    const have = new Set(methods.map((m) => m.name));
    const introduced = new Set<FunctionInfo>();
    for (const constant of enumBody.children) {
      if (constant.type !== "enum_constant" && constant.type !== "enum_entry") continue;
      const bodyNode = this.findChildByType(constant, "class_body");
      if (!bodyNode) continue;
      const found: FunctionInfo[] = [];
      this.collectMembers(bodyNode, lang, found, [], null);
      for (const m of found) {
        if (have.has(m.name)) {
          // The constant's override of a method the enum declares: its calls run as that method's, so the enum's
          // method owns them too (a body-less abstract declaration is the common case). Only for a method of the
          // enum's own, never one another constant introduced.
          const own = methods.find((x) => x.name === m.name && x.params?.length === m.params?.length && !introduced.has(x));
          if (own && m.calls?.length && own.params?.length === m.params?.length) {
            const seen = new Set((own.calls ?? []).map((c) => `${c.name}@${c.line}`));
            const extra = m.calls.filter((c) => !seen.has(`${c.name}@${c.line}`));
            if (extra.length) own.calls = [...(own.calls ?? []), ...extra];
          }
          continue;
        }
        have.add(m.name);
        introduced.add(m);
        methods.push(m);
      }
    }
  }

  /** Collect methods + properties from a class/interface/enum/companion body. */
  private collectMembers(
    body: Node,
    lang: JkLang,
    methods: FunctionInfo[],
    properties: PropertyInfo[],
    primary: FunctionInfo | null,
    interfaceMembers = false,
  ): void {
    for (const member of body.children) {
      // A Java enum's fields, constructor and methods follow its constants
      // inside an `enum_body_declarations` node.
      if (member.type === "enum_body_declarations") {
        this.collectMembers(member, lang, methods, properties, primary, interfaceMembers);
      } else if (
        member.type === "method_declaration" ||
        member.type === "function_declaration" ||
        member.type === "constructor_declaration" ||
        member.type === "secondary_constructor"
      ) {
        const method = this.parseMethod(member, lang, interfaceMembers);
        // A Java `static` method never sees its class's type parameters.
        if (lang === "java" && isStaticJavaMember(member)) method.seesOuterTypeParameters = false;
        methods.push(method);
      } else if (
        member.type === "field_declaration" ||
        member.type === "property_declaration" ||
        member.type === "constant_declaration"
      ) {
        // Kotlin nests the name + type inside a `variable_declaration`
        // (`service: IAppService`); Java uses a `variable_declarator` + `type`
        // field. Getting the name/type right is what lets the injection map
        // resolve `this.service.X()` → the service class (DI-style fields).
        const varDecl = this.findChildByType(member, "variable_declaration");
        const propName =
          member.childForFieldName("name")?.text ??
          this.findChildByType(member, "variable_declarator")?.childForFieldName("name")?.text ??
          (varDecl && this.findChildByType(varDecl, "simple_identifier")?.text) ??
          this.findChildByType(member, "simple_identifier")?.text ??
          "unknown";
        const typeNode =
          member.childForFieldName("type") ??
          (varDecl && (this.findChildByType(varDecl, "user_type") ?? this.findChildByType(varDecl, "nullable_type"))) ??
          this.findChildByType(member, "user_type") ??
          this.findChildByType(member, "nullable_type");
        const prop: PropertyInfo = {
          name: propName,
          type: typeNode?.text ?? null,
          visibility: this.getVisibility(member),
          // An interface's fields are implicitly `static final`.
          isStatic: member.type === "constant_declaration" || member.text.includes("static ") || member.text.includes("companion"),
          isReadonly: member.type === "constant_declaration" || member.text.includes("final ") || member.text.startsWith("val "),
        };
        // `@JsonProperty("x")` / `@NotNull` — what the request schema reads.
        const attrs = this.extractAnnotations(member).map((a) => a.replace(/\s+/g, " "));
        if (attrs.length > 0) prop.decorators = attrs;
        if (prop.isStatic) prop.seesOuterTypeParameters = false;
        // The DI key the field is injected by (`@Autowired @Qualifier("disk")`,
        // `@Inject @Named("x")`), and — for an untyped Kotlin property — the
        // type its delegate or initializer states (`by inject<Repo>()`,
        // `= plainRepo` copying a constructor parameter, `= Repo()`).
        const anns = annotationNodes(member);
        let qualifier = pointQualifier(anns, propName, isInjectMarked(anns));
        if (lang === "kotlin") {
          const fact = kotlinPropertyFact(member, primary);
          if (fact) {
            // A class constructed through its package keeps the path: the file need not import it.
            if (!prop.type && fact.type) prop.type = (fact.constructed && fact.written) || fact.type;
            qualifier ??= fact.qualifier;
          }
        }
        if (qualifier) prop.qualifier = qualifier;
        // A field initialized by an anonymous class is that class (emitted by `collectAnonymousClasses`), or its base
        // when the body declares no method.
        if (lang === "java" && member.type === "field_declaration") {
          const value = this.findChildByType(member, "variable_declarator")?.childForFieldName("value");
          if (value && isAnonymousClassCreation(value) && anonymousRefinesDeclared(typeNode?.text, value)) {
            const declares = value.children.find((ch) => ch.type === "class_body")?.children.some((m) => m.type === "method_declaration");
            const anon = declares ? anonymousClassName(value) : anonymousBaseOf(value);
            if (anon) prop.type = anon;
          }
        }
        properties.push(prop);
      } else if (member.type === "annotation_type_element_declaration") {
        // `@interface Since { String value(); }`: each element is a method answering `since.value()`.
        const name = member.childForFieldName("name")?.text;
        if (name) {
          methods.push({
            name,
            params: [],
            returnType: member.childForFieldName("type")?.text ?? null,
            isAsync: false,
            isExported: true,
            visibility: "public",
            decorators: [],
            calls: [],
            line: member.startPosition.row + 1,
            endLine: member.endPosition.row + 1,
          });
        }
      } else if (member.type === "companion_object" || member.type === "object_declaration") {
        // Flatten companion / nested object members onto the class so their
        // calls and data access still attribute to a trace symbol.
        const inner = this.findChildByType(member, "class_body");
        const before = methods.length;
        const fieldsBefore = properties.length;
        if (inner) this.collectMembers(inner, lang, methods, properties, null, interfaceMembers);
        // A companion's functions are called on the class (`Logger.create()`), never on an instance, and see no type parameter of it.
        if (member.type === "companion_object") {
          for (let i = before; i < methods.length; i++) {
            methods[i]!.classLevel = true;
            methods[i]!.seesOuterTypeParameters = false;
          }
          for (let i = fieldsBefore; i < properties.length; i++) properties[i]!.seesOuterTypeParameters = false;
        }
      }
    }
  }

  /**
   * A Kotlin primary constructor as a `constructor` method carrying ALL its
   * parameters — `val`/`var` ones (also properties) and plain ones
   * (`plainRepo: Repo`, visible to property initializers and `init` blocks) —
   * with their declared types and DI keys. Null when it declares none.
   * Annotations on it (`@Inject constructor(…)`) are its decorators, and make
   * every parameter an explicit injection point.
   */
  private parsePrimaryConstructor(node: Node): FunctionInfo | null {
    const ctor = this.findChildByType(node, "primary_constructor");
    if (!ctor) {
      // `class Derived : Base()` writes no primary constructor, but it runs `Base`'s.
      const bare = kotlinSuperConstruction(node);
      if (!bare) return null;
      return {
        name: "constructor", params: [], returnType: null, isAsync: false, isExported: true, decorators: [], synthetic: true,
        calls: [bare], line: node.startPosition.row + 1, endLine: node.startPosition.row + 1,
      };
    }
    const ctorAnns = annotationNodes(ctor);
    const explicit = isInjectMarked(ctorAnns);
    const params: ParamInfo[] = [];
    // What a default value calls (`private val stadium: Stadium = Stadiums.open()`) runs with the constructor.
    const defaultCalls: CallInfo[] = [];
    for (const p of ctor.children) {
      if (p.type !== "class_parameter") continue;
      const name = this.findChildByType(p, "simple_identifier")?.text ?? "unknown";
      const eq = p.children.findIndex((c) => c.type === "=");
      const param: ParamInfo = {
        name,
        type: kotlinTypeChild(p)?.text ?? null,
        defaultValue: eq >= 0 ? p.children[eq + 1]?.text ?? null : null,
      };
      if (eq >= 0) defaultCalls.push(...withCallNarrowing(undefined, () => extractCalls(p.children[eq + 1] ?? null, "kotlin")));
      const qualifier = pointQualifier(annotationNodes(p), name, explicit);
      if (qualifier) param.qualifier = qualifier;
      params.push(param);
    }
    // `class Derived : Base()` declares no parameters, yet its primary constructor runs `Base`'s.
    const superCall = kotlinSuperConstruction(node);
    if (params.length === 0 && !superCall) return null;
    // `private constructor(…)` — read the constructor's own modifiers, not its
    // text (which carries every `private val` parameter).
    const isPrivate = ctor.children
      .find((c) => c.type === "modifiers")
      ?.children.some((m) => m.type === "visibility_modifier" && m.text === "private") ?? false;
    return {
      name: "constructor",
      params,
      returnType: null,
      isAsync: false,
      isExported: !isPrivate,
      decorators: this.extractAnnotations(ctor).map((a) => a.replace(/\s+/g, " ")),
      calls: superCall ? [...defaultCalls, superCall] : defaultCalls,
      line: ctor.startPosition.row + 1,
      endLine: ctor.endPosition.row + 1,
    };
  }

  /**
   * Header-declared fields: Kotlin primary-constructor `val`/`var` parameters
   * and Java record components. A Kotlin parameter without `val`/`var` is a
   * constructor argument only and is skipped (the `constructor` method carries
   * it). `isRequired` marks a Kotlin non-nullable parameter with no default —
   * the one a caller must send.
   */
  private collectHeaderProperties(node: Node, lang: JkLang, properties: PropertyInfo[], primary: FunctionInfo | null): void {
    if (node.type === "record_declaration") {
      const params = node.childForFieldName("parameters") ?? this.findChildByType(node, "formal_parameters");
      for (const p of params?.children ?? []) {
        if (p.type !== "formal_parameter") continue;
        const prop: PropertyInfo = {
          name: p.childForFieldName("name")?.text ?? "unknown",
          type: p.childForFieldName("type")?.text ?? null,
          visibility: "public",
          isStatic: false,
          isReadonly: true,
        };
        const attrs = this.extractAnnotations(p).map((a) => a.replace(/\s+/g, " "));
        if (attrs.length > 0) prop.decorators = attrs;
        properties.push(prop);
      }
      return;
    }
    if (lang !== "kotlin") return;
    const ctor = this.findChildByType(node, "primary_constructor");
    if (!ctor) return;
    for (const p of ctor.children) {
      if (p.type !== "class_parameter") continue;
      const kind = this.findChildByType(p, "binding_pattern_kind")?.text;
      if (kind !== "val" && kind !== "var") continue;
      const name = this.findChildByType(p, "simple_identifier")?.text ?? "unknown";
      const typeNode = kotlinTypeChild(p);
      const hasDefault = p.children.some((c) => c.type === "=");
      const prop: PropertyInfo = {
        name,
        type: typeNode?.text ?? null,
        visibility: this.getVisibility(p) ?? "public",
        isStatic: false,
        isReadonly: kind === "val",
      };
      const attrs = this.extractAnnotations(p).map((a) => a.replace(/\s+/g, " "));
      if (attrs.length > 0) prop.decorators = attrs;
      if (!hasDefault && typeNode && typeNode.type !== "nullable_type") prop.isRequired = true;
      const qualifier = primary?.params.find((q) => q.name === name)?.qualifier;
      if (qualifier) prop.qualifier = qualifier;
      properties.push(prop);
    }
  }

  private parseMethod(node: Node, language: JkLang, interfaceMember = false): FunctionInfo {
    const name =
      this.getJkName(node) !== "anonymous"
        ? this.getJkName(node)
        : (node.type === "constructor_declaration" || node.type === "secondary_constructor"
            ? "constructor"
            : "anonymous");

    const paramsNode =
      node.childForFieldName("parameters") ??
      node.childForFieldName("value_parameters") ??
      this.findChildByType(node, "function_value_parameters") ??
      this.findChildByType(node, "formal_parameters");
    const params: ParamInfo[] = [];
    // `@Inject` / `@Autowired` on the method or constructor makes every
    // parameter an explicit injection point (custom qualifier annotations count).
    const explicit = isInjectMarked(annotationNodes(node));
    // A parameter list the grammar could not read in full: how many arguments it takes is unknown.
    let unreadParams = false;

    if (paramsNode) {
      for (const p of paramsNode.children) {
        if (p.type === "ERROR") {
          // `String @Nullable ... items` (an annotated varargs type, which tree-sitter-java does not parse).
          const m = /^([\w.<>[\],?\s]+?)\s+(?:@[\w.]+(?:\([^)]*\))?\s*)+\.\.\.\s*([A-Za-z_$][\w$]*)$/.exec(p.text.trim());
          if (m) params.push({ name: m[2]!, type: m[1]!.trim(), defaultValue: null, variadic: true });
          else unreadParams = true;
          continue;
        }
        if (
          p.type === "formal_parameter" ||
          p.type === "parameter" ||
          p.type === "spread_parameter"
        ) {
          const pName =
            p.childForFieldName("name")?.text ??
            // `String... parts`: the name sits in the spread's declarator.
            (p.type === "spread_parameter" ? this.findChildByType(p, "variable_declarator")?.childForFieldName("name")?.text : undefined) ??
            this.findChildByType(p, "simple_identifier")?.text ??
            this.findChildByType(p, "identifier")?.text ??
            p.text;
          // Kotlin names no fields: the type is the child after `:` — a
          // `user_type`, or a `nullable_type` for `r: Repo?` (which the
          // `user_type`-only lookup used to drop).
          const pType =
            p.childForFieldName("type")?.text ??
            (language === "kotlin" ? kotlinTypeChild(p)?.text : this.findChildByType(p, "user_type")?.text) ??
            // `Object... args`: the grammar's spread parameter holds its element type as a bare child; the parameter is that array.
            (p.type === "spread_parameter" ? javaSpreadArrayType(p) : null) ??
            null;
          const param: ParamInfo = {
            name: pName,
            // `int counts[]`: the brackets after the name belong to the type.
            type: pType && p.type === "formal_parameter" ? `${pType}${declaratorDimensions(p)}` : pType,
            // Kotlin writes `= value` as siblings after the `parameter` node, not inside it.
            defaultValue: p.childForFieldName("value")?.text ?? (p.type === "parameter" && p.nextSibling?.type === "=" ? p.nextSibling.nextSibling?.text ?? null : null),
          };
          const qualifier = pointQualifier(annotationNodes(p), pName, explicit);
          if (qualifier) param.qualifier = qualifier;
          // `String... parts` / Kotlin `vararg parts: String`: any number of trailing arguments.
          if (p.type === "spread_parameter" || p.previousSibling?.text.includes("vararg")) param.variadic = true;
          params.push(param);
        }
      }
    }

    // A parameter written as a bounded type parameter (`<U extends Boat>`, `class G<T : Car>`) is its bound.
    const typeBounds = typeParameterBounds(node);
    boundParameters(params, typeBounds);

    // Kotlin extension function (`fun Band.addRow()`): the receiver is the
    // method's implicit first parameter — it is called as `band.addRow()` on
    // that type although no class of it declares `addRow`.
    if (language === "kotlin" && node.type === "function_declaration") {
      const receiver = kotlinReceiverType(node);
      if (receiver) params.unshift({ name: "this", type: boundedType(receiver, typeBounds) ?? receiver, defaultValue: null, isReceiver: true });
    }

    // Java: the `type` field. Kotlin names no field: the return type is the
    // type node after the `:` that follows the parameter list.
    const returnType =
      node.childForFieldName("type")?.text ??
      node.childForFieldName("return_type")?.text ??
      (language === "kotlin" ? kotlinReturnType(node) : null);

    const text = node.text;
    const isAsync =
      text.includes("suspend ") ||
      text.includes("CompletableFuture") ||
      text.includes("Mono<") ||
      text.includes("@Async");

    const decorators = this.extractAnnotations(node);
    // Java: `body` field (block). Kotlin: a `function_body` CHILD (covers both the
    // `{ ... }` block and the `= expression` form). Without this fallback Kotlin
    // method bodies were never walked, so no calls / data access were extracted.
    const body =
      node.childForFieldName("body") ??
      this.findChildByType(node, "function_body") ??
      this.findChildByType(node, "constructor_body") ??
      // A Kotlin secondary constructor's statements follow its delegation call directly.
      (node.type === "secondary_constructor" ? this.findChildByType(node, "statements") : null);

    // Check visibility: Java defaults to package-private, Kotlin defaults to public
    const vis = sharedGetVisibility(node);
    const isExported = language === "kotlin"
      ? vis !== "private"
      : vis === "public" || (node.type === "constructor_declaration");
    // Store the language default when the source writes none (Java package-private → `"package"`;
    // interface and annotation members are implicitly public).
    const visibility: FunctionInfo["visibility"] =
      vis === "public" || vis === "private" || vis === "protected" ? vis
      : language === "kotlin" || interfaceMember ? "public"
      : "package";

    const localTypes = extractLocalTypes(body, language);
    if (typeBounds.size > 0) for (const l of localTypes) if (l.type) l.type = boundedType(l.type, typeBounds) ?? l.type;
    // Parameters whose name an inner block declares anew: outside that block a call on it is the parameter's.
    const hidden = new Map(params.filter((p) => !p.isReceiver && localTypes.some((l) => l.name === p.name)).map((p) => [p.name, p.type]));
    // What a loop, a callback, a narrowing, a `catch` or an element access states (see element-types.ts); a name the
    // body already typed some other way keeps that type.
    const elements = body ? jvmElementFacts(node, body, language, params) : null;
    if (elements) {
      for (const l of elements.locals) {
        const same = localTypes.filter((t) => t.name === l.name);
        // A stated type replaces the initializer calls a name was waiting on; an element read never joins them.
        if (same.length > 0 && (!same.every((t) => !t.type) || l.element)) continue;
        for (const t of same) localTypes.splice(localTypes.indexOf(t), 1);
        localTypes.push(l);
      }
    }
    // The container calls a provider method (`@Bean`, `@Provides`,
    // `@Produces`) and an `@Inject`/`@Autowired` method with its parameters
    // resolved: container registrations decide them. Any other method's
    // parameters are whatever its caller passes.
    if (decorators.some((d) => /^(?:[\w.]+\.)?(?:Bean|Provides|Produces|Inject|Autowired)\b/.test(d))) {
      for (const p of params) if (!p.isReceiver) p.injected = true;
    }
    // A Javalin `Context` / Spark `Request` handler method: what its body reads off the request.
    const reqParam = params.find((p) => !p.isReceiver && /^(?:io\.javalin\.http\.)?Context$|^(?:spark\.)?Request$/.test(p.type ?? ""));
    const requestAccess = reqParam && body ? javalinSparkAccess(body.text, reqParam.name, /Context$/.test(reqParam.type!) ? "javalin" : "spark") : [];
    const calls = withCallNarrowing(elements?.narrowedOf, () => extractCalls(body, language));
    // Kotlin `constructor(…) : this(…)` sits beside the body, not in it.
    const delegation = node.type === "secondary_constructor" ? kotlinDelegationCall(node) : null;
    const delegationNode = delegation ? node.children.find((c) => c.type === "constructor_delegation_call") : undefined;
    if (delegation) {
      // `: this(compute(x))` — the calls its arguments make precede the construction.
      const argCalls = extractCalls(delegationNode ?? null, language);
      calls.unshift(...argCalls, delegation);
    }
    if (elements?.handedOf) stateHanded(calls, elements.handedOf);
    const argumentOf = elements?.argumentOf;
    const variables = variableArguments(params, body, language, elements, typeBounds);
    const passed = (kind: string, call: CallInfo): unknown => {
      if (!kind.startsWith("@")) return null;
      const name = kind.slice(1);
      return [argumentOf?.(name, call) ?? null, variables.nearer(name, call) ?? null];
    };
    splitRepeatedCalls(calls, (call) => JSON.stringify(call.argKinds?.map((k) => passed(k, call))));
    for (const call of calls) {
      const literals = chainClassLiterals(call.name);
      if (literals) call.chainArgTypes = literals;
    }
    if (elements) {
      for (const call of calls) {
        const type = elements.receiverOf(call);
        // The head a nearer lambda or loop binds without a type of its own: what that one is handed.
        const nearer = !type && call.receiverUntyped && !call.receiverType && !call.receiverFrom ? elements.headOf(call) : null;
        if (type) call.receiverType = type;
        else if (nearer) stateNearerReceiver(call, nearer);
        else {
          const from = elements.receiverFromOf?.(call);
          const head = !from && !call.receiverUntyped && hidden.size > 0 ? receiverHead(call.name) : null;
          if (from) call.receiverFrom = from;
          else if (head && hidden.has(head) && !call.receiverType) stateNearerReceiver(call, statedType(hidden.get(head)));
        }
      }
    }
    localTypes.push(...outerFieldLocals(node, language, params, localTypes, calls));
    if (language === "kotlin") calls.push(...kotlinInvokeCalls(node, params, localTypes, calls));
    variables.type(calls);
    const valueFlow = methodValueFlow(language, params, body, calls, this.classFlow, returnType, this.library, delegationNode && delegation ? { node: delegationNode, call: delegation } : null);
    const effects = jvmMemberEffects(node, body, language, params, localTypes.filter((l) => l.type).map((l) => l.name));
    const typeParams = typeParameterNamesField(node);
    const method: FunctionInfo = {
      name,
      params,
      returnType,
      ...(effects ?? {}),
      ...(valueFlow.length > 0 ? { valueFlow } : {}),
      isAsync,
      isExported,
      visibility,
      decorators,
      ...(requestAccess.length > 0 ? { requestAccess } : {}),
      calls,
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      ...typeParams,
      ...classLiteralSignature(params, typeParams.typeParameterNames),
      ...(localTypes.length > 0 ? { localTypes } : {}),
      // `abstract void send(…);` — a class method without a body (an interface's stays unmarked).
      ...(!body && isAbstract(node) ? { abstract: true as const } : {}),
      ...(unreadParams ? { variadic: true } : {}),
    };
    if (language === "java" && node.children.some((c) => c.type === "modifiers" && /(?:^|\s)static(?:\s|$)/.test(c.text.replace(/@\w+(?:\([^)]*\))?/g, "")))) staticMethods.add(method);
    return method;
  }

  private getJkName(node: Node): string {
    return getNameFromNode(node) ?? "anonymous";
  }

  private extractAnnotations(node: Node): string[] {
    return sharedExtractAnnotations(node);
  }

  private getVisibility(
    node: Node,
  ): "public" | "private" | "protected" | null {
    // The declaration's own modifiers, never its primary constructor's (`class Club private constructor()` is a public class).
    const mods = node.children.find((c) => c?.type === "modifiers");
    if (mods) {
      for (const m of mods.children) {
        const word = m?.text;
        if (word === "public" || word === "private" || word === "protected") return word;
      }
      return null;
    }
    return node.children.some((c) => c?.type === "primary_constructor") ? null : sharedGetVisibility(node);
  }
}

/**
 * A declaration written `abstract` (Java, Kotlin) or `sealed` (Kotlin — a class only its own subclasses
 * instantiate): its `modifiers` say so.
 */
export function isAbstract(node: Node): boolean {
  const mods = node.children.find((c) => c.type === "modifiers");
  if (!mods) return false;
  for (const m of mods.children) {
    if (m.type === "abstract" || m.text === "abstract" || m.text === "sealed") return true;
  }
  return false;
}

/** The header fields of a class: Kotlin `val`/`var` constructor parameters and Java record components, with their types. */
function headerFieldsOf(node: Node, lang: JkLang): Array<{ name: string; type: string | null }> {
  const out: Array<{ name: string; type: string | null }> = [];
  if (node.type === "record_declaration") {
    const params = node.childForFieldName("parameters") ?? node.children.find((c) => c.type === "formal_parameters");
    for (const p of params?.children ?? []) {
      if (p.type === "formal_parameter") out.push({ name: p.childForFieldName("name")?.text ?? "", type: p.childForFieldName("type")?.text ?? null });
    }
  } else if (lang === "kotlin") {
    const ctor = node.children.find((c) => c.type === "primary_constructor");
    for (const p of ctor?.children ?? []) {
      if (p.type !== "class_parameter") continue;
      const kind = p.children.find((c) => c.type === "binding_pattern_kind")?.text;
      if (kind !== "val" && kind !== "var") continue;
      out.push({ name: p.children.find((c) => c.type === "simple_identifier")?.text ?? "", type: kotlinTypeChild(p)?.text ?? null });
    }
  }
  return out.filter((f) => f.name);
}

/** Kotlin parses to a `source_file` root; Java to a `program` root. */
function detectLang(root: Node): JkLang {
  return root.type === "source_file" ? "kotlin" : "java";
}

/**
 * Kotlin name + declared type of a declaration-shaped node. tree-sitter-kotlin
 * exposes few fields, so this is the ONE place that knows where they live:
 * `property_declaration` carries them under its `variable_declaration` child;
 * `class_parameter` / `parameter` carry them directly. Either half may be null.
 */
export function kotlinNameAndType(node: Node): { name: string | null; type: string | null } {
  const holder = node.children.find((c) => c.type === "variable_declaration") ?? node;
  const name = holder.children.find((c) => c.type === "simple_identifier")?.text ?? null;
  const type =
    holder.children.find((c) => c.type === "user_type" || c.type === "nullable_type")?.text ?? null;
  return { name, type };
}

/** The declared-type child of a Kotlin `parameter` / `class_parameter` (after its `:`). */
export function kotlinTypeChild(p: Node): Node | null {
  return p.children.find((c) => KOTLIN_TYPE_NODES.has(c.type)) ?? null;
}

const KOTLIN_TYPE_NODES: ReadonlySet<string> = new Set(["user_type", "nullable_type", "function_type", "parenthesized_type"]);

/** Kotlin `fun f(…): T` → `T` (the type node after the `:` that follows the parameter list). */
function kotlinReturnType(fn: Node): string | null {
  const kids = fn.children;
  const params = kids.findIndex((c) => c.type === "function_value_parameters");
  if (params < 0) return null;
  for (let i = params + 1; i < kids.length; i++) {
    const k = kids[i]!;
    if (k.type === "function_body" || k.type === "type_constraints") return null;
    if (k.type === ":") {
      const t = kids[i + 1];
      return t && KOTLIN_TYPE_NODES.has(t.type) ? t.text : null;
    }
  }
  return null;
}

/** Kotlin `fun Band.f()` / `fun <T> List<T>.f()` / `fun Foo?.f()` → the receiver type as written. */
function kotlinReceiverType(fn: Node): string | null {
  const kids = fn.children;
  const name = kids.findIndex((c) => c.type === "simple_identifier");
  if (name < 2 || kids[name - 1]!.type !== ".") return null;
  const t = kids[name - 2]!;
  return KOTLIN_TYPE_NODES.has(t.type) ? t.text : null;
}

/**
 * Supertypes of a Java/Kotlin class-like declaration, one entry per type.
 *
 * A class's `extends` is a NAME (type arguments stripped — consumers look
 * classes up by it); `implements` keeps each type as written
 * (`Repository<Order>`), core strips what it needs. An interface has no
 * runtime base: its first super-interface is `extends` (so inherited-method
 * lookups walk to it), as written like `implements` — a Spring Data
 * repository's `JpaRepository<Match, Long>` names its entity — and the rest
 * ride along in `implements`: the TypeScript plugin's convention.
 *
 * Java: `superclass` / `interfaces` (`super_interfaces > type_list`) fields;
 * an interface's `extends_interfaces > type_list`. Kotlin: one
 * `delegation_specifier` per supertype (`: Base(), I, J by impl`) — a
 * constructor call marks the superclass, a bare type an interface.
 */
export function jvmSupertypes(node: Node): { extendsName: string | null; implementsList: string[] } {
  let extendsName: string | null = null;
  const implementsList: string[] = [];
  const typeListEntries = (holder: Node | null | undefined): string[] => {
    const list = holder?.children.find((c) => c.type === "type_list");
    return (list?.namedChildren ?? []).map((t) => t.text.replace(/\s+/g, " ").trim()).filter(Boolean);
  };

  // The `superclass` node carries the keyword (`extends Base<T>`); consumers
  // resolve the NAME, so keep the type only — with the keyword in, a DTO's
  // base class never joined its request schema.
  const superclass = node.childForFieldName("superclass");
  if (superclass) {
    const t = superclass.namedChildren[superclass.namedChildren.length - 1];
    extendsName = stripTypeArgs(t ? t.text : superclass.text.replace(/^extends\s+/, ""));
  }
  implementsList.push(...typeListEntries(node.childForFieldName("interfaces")));
  if (node.type === "interface_declaration") {
    implementsList.push(...typeListEntries(node.children.find((c) => c.type === "extends_interfaces")));
  }

  for (const child of node.children) {
    if (child.type !== "delegation_specifier") continue;
    const ctorCall = child.children.find((c) => c.type === "constructor_invocation");
    const typeNode =
      ctorCall?.children.find((c) => c.type === "user_type") ??
      child.children.find((c) => c.type === "user_type") ??
      child.children.find((c) => c.type === "explicit_delegation")?.children.find((c) => c.type === "user_type");
    const specText = stripTypeArgs(typeNode?.text ?? child.text.replace(/[<(].*$/s, ""));
    if (!specText) continue;
    if (ctorCall && !extendsName) extendsName = specText;
    else implementsList.push(specText);
  }

  const isInterface = node.type === "interface_declaration" || node.children.some((c) => c.type === "interface");
  if (isInterface && !extendsName && implementsList.length > 0) {
    extendsName = implementsList.shift()!;
  }
  return { extendsName, implementsList };
}

/** `Base<T>` → `Base`; `com.x.Base<T>` → `com.x.Base` (whitespace removed). */
function stripTypeArgs(text: string): string {
  return text.replace(/<[\s\S]*$/, "").replace(/\s+/g, "").trim();
}

/**
 * Class-level copies of an injected constructor parameter (Java
 * `this.encoder = encoder;`): the field is the injection point core reads, so
 * it takes the parameter's DI key (`@Qualifier("xmlEncoder") Encoder encoder`)
 * when it declares none itself.
 */
function propagateCtorQualifiers(methods: FunctionInfo[], properties: PropertyInfo[], body: Node | null, className: string): void {
  if (!body) return;
  const ctors = methods.filter((m) => m.name === className && m.params.some((p) => p.qualifier));
  if (ctors.length === 0) return;
  for (const member of body.children) {
    if (member.type !== "constructor_declaration") continue;
    const params = member.childForFieldName("parameters");
    const qualifiers = new Map<string, string>();
    for (const p of params?.namedChildren ?? []) {
      if (p.type !== "formal_parameter") continue;
      const name = p.childForFieldName("name")?.text;
      if (!name) continue;
      const q = pointQualifier(annotationNodes(p), name, isInjectMarked(annotationNodes(member)));
      if (q) qualifiers.set(name, q);
    }
    if (qualifiers.size === 0) continue;
    const ctorBody = member.childForFieldName("body");
    for (const stmt of ctorBody?.namedChildren ?? []) {
      if (stmt.type !== "expression_statement") continue;
      const assign = stmt.namedChildren[0];
      if (assign?.type !== "assignment_expression") continue;
      const left = assign.childForFieldName("left");
      const right = assign.childForFieldName("right");
      if (!left || right?.type !== "identifier") continue;
      const field =
        left.type === "field_access" && left.childForFieldName("object")?.type === "this" ? left.childForFieldName("field")?.text
        : left.type === "identifier" ? left.text
        : undefined;
      const q = qualifiers.get(right.text);
      if (!field || !q) continue;
      const prop = properties.find((pr) => pr.name === field);
      if (prop && !prop.qualifier) prop.qualifier = q;
    }
  }
}

/**
 * What an untyped Kotlin property's delegate or initializer states:
 *   `by inject<Repo>()` / `by inject(named("x"))` / `by viewModel<Vm>()` (Koin),
 *   `by lazy { Repo() }`, `= plainRepo` (a primary-constructor parameter — its
 *   type and DI key), `= Repo()` / `= get<Repo>()` / `= ctx.getBean(…)`.
 * For a typed property only the key part matters (`val r: Repo by inject(named("x"))`).
 */
function kotlinPropertyFact(member: Node, primary: FunctionInfo | null): ExprFact | null {
  const delegate = member.children.find((c) => c.type === "property_delegate");
  if (delegate) {
    const call = delegate.namedChildren[0];
    if (call?.type !== "call_expression") return null;
    const callee = call.children[0];
    const suffix = call.children.find((c) => c.type === "call_suffix");
    if (!callee || !suffix) return null;
    const name = callee.type === "simple_identifier" ? callee.text : null;
    if (name === "lazy") {
      const lambda = suffix.children.find((c) => c.type === "annotated_lambda")?.namedChildren.find((c) => c.type === "lambda_literal");
      return lastExpressionFact(lambda);
    }
    if (!name || !DELEGATE_LOOKUPS.has(name)) return null;
    const fact: ExprFact = {};
    const typeArg = suffix.children.find((c) => c.type === "type_arguments")?.namedChildren[0]?.namedChildren[0];
    if (typeArg) {
      const t = simpleTypeName(typeArg.text);
      if (t) fact.type = t;
    }
    const args = suffix.children.find((c) => c.type === "value_arguments");
    for (const v of args?.namedChildren ?? []) {
      const q = koinQualifier(v.namedChildren[v.namedChildren.length - 1] ?? v);
      if (q) fact.qualifier = q;
    }
    return fact.type || fact.qualifier ? fact : null;
  }
  const eq = member.children.findIndex((c) => c.type === "=");
  const init = eq >= 0 ? member.children[eq + 1] : undefined;
  if (!init) return null;
  if (init.type === "simple_identifier") {
    const param = primary?.params.find((p) => p.name === init.text);
    if (!param?.type) return null;
    return param.qualifier ? { type: param.type, qualifier: param.qualifier } : { type: param.type };
  }
  return expressionFact(init);
}

/** Delegates that look the property's type up in a container (Koin `inject`, Android/Koin view-model delegates). */
const DELEGATE_LOOKUPS: ReadonlySet<string> = new Set([
  "inject", "injectOrNull", "viewModel", "viewModels", "activityViewModels", "sharedViewModel", "activityViewModel", "koinViewModel",
]);

/** The fact for the last statement of a Kotlin lambda (`lazy { Repo() }`, a Koin definition body). */
export function lastExpressionFact(lambda: Node | null | undefined): ExprFact | null {
  const stmts = lambda?.children.find((c) => c.type === "statements");
  const last = stmts?.namedChildren[stmts.namedChildren.length - 1];
  return expressionFact(last);
}

/**
 * Locals of a method body whose type the body states → `FunctionInfo.localTypes`
 * (`Account existing = repo.find(id)` → {existing, Account}), the same channel
 * PHP populates for `$x = new Foo()`. The symbol linker uses these both to
 * RESOLVE calls through a typed local (Strategy 2) and to VETO unique-name
 * guesses whose receiver's declared type contradicts the target (Strategy 7).
 *
 * Java: `local_variable_declaration` + enhanced-for; a `var` local takes the
 * type its initializer states. Kotlin: `val x: Type` locals, and untyped ones
 * whose initializer states it. Initializers that state a type: a
 * construction (`new Foo()`, Kotlin `Foo()`), a container lookup
 * (`getBean(Foo.class)`, `getBean("n", Foo.class)`, `injector.getInstance(
 * Key.get(Foo.class, Names.named("n")))`, Koin `get<Foo>(named("n"))`), a cast
 * (`(Foo) ctx.getBean("n")`, `… as Foo`). A lookup's key rides along as the
 * local's `qualifier` — also on an explicitly typed local (`val r: Repo =
 * get(named("n"))`).
 *
 * Only PascalCase class-like simple types are kept (primitives and `String`
 * say nothing about the receiver's own members). Nested lambdas/anonymous
 * classes are walked too — a shadowed name keeps the FIRST sighting, matching
 * top-down reading order.
 */
export function extractLocalTypes(body: Node | null, language: JkLang): LocalType[] {
  if (!body) return [];
  let out: LocalType[] = [];
  const seen = new Set<string>();
  // Initializer calls wait: a type the body states anywhere beats them. Each
  // distinct call is kept (locals of one name in sibling blocks); the linker
  // types the local only when their return types agree.
  // The value is the `choice` the call is an arm of (a conditional initializer), undefined for a plain initializer.
  // A destructuring position (`fromIndex`) is part of the key: `val (a, b) = load()` binds two names to two elements.
  type FromCall = { from: string; index?: number; choice: number | undefined; member?: true; argTypes?: Array<string | null>; line?: number; endLine?: number };
  const fromCalls = new Map<string, Map<string, FromCall>>();
  const noteFrom = (name: string, from: string, choice?: number, index?: number, member?: true, argTypes?: Array<string | null>): void => {
    const calls = fromCalls.get(name) ?? new Map<string, FromCall>();
    // The same call under another initializer (or none) is no single choice.
    const key = index === undefined ? from : `${index}:${from}`;
    const held = calls.get(key);
    // Java: the block of the declaration, stated when the name is also declared under a type in a sibling block.
    const at = language === "java" && scopeEnd !== undefined ? { line: declLine, endLine: scopeEnd } : {};
    calls.set(key, { from, ...(index !== undefined ? { index } : {}), choice: held && held.choice !== choice ? undefined : choice, ...(member ? { member } : {}), ...(argTypes ? { argTypes } : {}), ...at });
    fromCalls.set(name, calls);
  };
  const push = (name: string | null | undefined, rawType: string | null | undefined, init?: Node | null) =>
    pushFact(name, rawType, init ? expressionFact(init) : null, init);
  // Java: a name declared again in a sibling block under another type is one entry per declaration, each stating the
  // block it is visible in (`line`/`endLine`); `scopeEnd` is the last line of the block of the declaration being read.
  let scopeEnd: number | undefined;
  let declLine = 0;
  const pushFact = (name: string | null | undefined, rawType: string | null | undefined, fact: ExprFact | null, init?: Node | null) => {
    if (!name || (seen.has(name) && language !== "java")) return;
    let declared = rawType && rawType !== "var" ? rawType : null;
    if (!declared && fact?.type) declared = fact.type;
    if (!declared && !fact?.qualifier) {
      // `var dao = DaoFactory.getDAO()` / `val case = repo.find(id)` — typed
      // by what the call is declared to return; the linker reads that.
      // Kotlin `val c = repo.all()[1]`: stated as written, an index step the linker reads through the manifest's `valueOut`.
      const receiver = init && language === "kotlin" && init.type === "indexing_expression" ? init.child(0) : null;
      const indexed = receiver ? callChainText(receiver, language) : null;
      const suffix = receiver ? init!.text.slice(receiver.endIndex - init!.startIndex).trim() : "";
      const from = indexed && suffix.startsWith("[") && suffix.endsWith("]") ? `${indexed}${suffix}` : callChainText(init, language);
      // `val s = lazy.value` / `var m = club.manager`: a plain member read, typed by the linker through the member's
      // declared type (or out of the wrapper the manifest's `valueOut` names).
      const read = from || !init ? null : plainMemberRead(init, language);
      if (from) noteFrom(name, from, undefined, undefined, undefined, classLiteralArgTypes(init));
      else if (read) noteFrom(name, read, undefined, undefined, true);
      else {
        // `var api = x ? clubs() : players()` / `val api = if (x) clubs() else players()`: each arm's call, one choice.
        const arms = conditionalArms(init, language);
        const calls = arms?.map((arm) => callChainText(arm, language));
        if (init && calls && calls.every((c) => c)) for (const c of calls) noteFrom(name, c!, init.startIndex);
      }
      return;
    }
    let simple = simpleTypeName(declared);
    if (!simple || !/^[A-Z]/.test(simple) || simple === "String") return;
    // A generated RPC stub is a class nested in its service (`ClubService.Client`, `.Iface`): the leaf
    // alone (`Client`) names no service, so the enclosing class stays.
    const nested = declared && /(?:^|[\s.])([A-Z]\w*)\.(?:Client|AsyncClient|Iface|AsyncIface)\b/.exec(declared.split("<")[0]!);
    if (nested) simple = `${nested[1]}.${simple}`;
    else {
      // `Right.Builder b` / `new Right.Builder()`: the type keeps its owner path, which the linker resolves through
      // Right's nested classes (`ownerPathTypes`); the leaf alone names every nested `Builder`.
      const written = rawType && rawType !== "var" ? rawType
        : init?.type === "object_creation_expression" ? init.childForFieldName("type")?.text
        : init?.type === "call_expression" && fact?.constructed ? init.children[0]?.text : undefined;
      if (written) {
        const base = written.split("<")[0]!.replace(/\?/g, "").replace(/\s+/g, "");
        const path = ownerTypePath(base);
        const own = path?.endsWith(`.${simple}`) ? path : simple;
        // `com.example.league.Scout s` / `new com.example.league.Right.Builder()`: the package stays on the local, as it does
        // on a parameter or a field, so the linker binds the class of that package and never a namesake's.
        simple = base.endsWith(`.${own}`) && /^(?:[a-z_]\w*\.)+$/.test(base.slice(0, base.length - own.length)) ? base : own;
      }
    }
    const entry: LocalType = { name, type: simple };
    if (fact?.qualifier) entry.qualifier = fact.qualifier;
    // A name declared again is one entry per declaration; the same type everywhere is read back to one (below).
    seen.add(name);
    if (scopeEnd !== undefined) {
      entry.line = declLine;
      entry.endLine = scopeEnd;
      scoped.push(entry);
    }
    out.push(entry);
  };
  const scoped: LocalType[] = [];
  const visit = (n: Node): void => {
    if (language === "java" && n.type === "catch_formal_parameter") {
      scopeEnd = n.parent?.type === "catch_clause" ? endLineOf(n.parent) : undefined;
      declLine = n.startPosition.row + 1;
      const types = n.namedChildren.find((c) => c.type === "catch_type")?.namedChildren ?? [];
      if (types.length === 1) push(n.childForFieldName("name")?.text, types[0]!.text);
    }
    if (n.type === "local_variable_declaration" || n.type === "enhanced_for_statement") {
      scopeEnd = language === "java" ? endLineOf(n.type === "enhanced_for_statement" ? n : enclosingScope(n)) : undefined;
      declLine = n.startPosition.row + 1;
      const type = n.childForFieldName("type")?.text;
      if (n.type === "enhanced_for_statement") {
        push(n.childForFieldName("name")?.text, type);
      } else {
        for (const c of n.children) {
          if (c.type !== "variable_declarator") continue;
          const value = c.childForFieldName("value");
          const local = c.childForFieldName("name")?.text;
          // Initialized by an anonymous class: the local is that class (see `collectAnonymousClasses`).
          // One declaring no method is never emitted (`new Base() {}`): the local is then the base itself.
          const anonymous = value && local && isAnonymousClassCreation(value) && anonymousRefinesDeclared(type, value)
            ? (value.children.find((ch) => ch.type === "class_body")?.children.some((m) => m.type === "method_declaration")
              ? anonymousClassName(value)
              : anonymousBaseOf(value))
            : null;
          if (anonymous && !seen.has(local!)) {
            seen.add(local!);
            out.push({ name: local!, type: anonymous });
          } else push(local, type && !type.endsWith("]") ? `${type}${declaratorDimensions(c)}` : type, value);
        }
      }
    } else if (language === "kotlin" && n.type === "property_declaration") {
      // Kotlin `val x: Type = …` / `val x = …` local (class-level properties
      // never reach here — this walks a function body only).
      const { name, type } = kotlinNameAndType(n);
      const eq = n.children.findIndex((c) => c.type === "=");
      const pattern = n.children.find((c) => c.type === "multi_variable_declaration");
      if (pattern && eq >= 0) {
        // `val (club, player) = load()`: each name at its position is a local of the call's result at that index
        // (`fromIndex`), typed by the linker through the declared `Pair`/`Triple` or the data class's properties.
        const from = callChainText(n.children[eq + 1], language);
        let index = -1;
        for (const v of pattern.namedChildren) {
          if (v.type !== "variable_declaration") continue;
          index++;
          const local = v.children.find((x) => x.type === "simple_identifier")?.text;
          if (!local || local === "_") continue;
          const written = v.children.find((x) => x.type === "user_type" || x.type === "nullable_type")?.text;
          if (written) push(local, written);
          else if (from) noteFrom(local, from, undefined, index);
        }
      } else if (eq >= 0) push(name, type, n.children[eq + 1]);
      else {
        // A local delegated property: `val repo by inject<Repo>()`, `by lazy { Repo() }`.
        const fact = n.children.some((c) => c.type === "property_delegate") ? kotlinPropertyFact(n, null) : null;
        pushFact(name, type, fact);
      }
    }
    for (const child of n.children) visit(child);
  };
  visit(body);
  // Entries state their block only where the name is declared under several types; declared under one type
  // throughout, a name keeps the one method-wide entry it always had.
  const byName = new Map<string, LocalType[]>();
  for (const e of scoped) (byName.get(e.name) ?? byName.set(e.name, []).get(e.name)!).push(e);
  const isScoped = new Set(scoped);
  const unscopedNames = new Set(out.filter((o) => !isScoped.has(o)).map((o) => o.name));
  const merged = new Set<LocalType>();
  for (const [name, entries] of byName) {
    if (entries.some((e) => e.type !== entries[0]!.type || e.qualifier !== entries[0]!.qualifier) || unscopedNames.has(name)) continue;
    for (const e of entries.slice(1)) merged.add(e);
    delete entries[0]!.line, delete entries[0]!.endLine;
  }
  if (merged.size > 0) out = out.filter((e) => !merged.has(e));
  // Java: a name typed only in sibling blocks still takes its initializer call at the method level, visible from its declaration on.
  for (const [name, froms] of fromCalls) if (!seen.has(name) || (language === "java" && !unscopedNames.has(name))) for (const { from, index, choice, member, argTypes, line, endLine } of froms.values()) out.push({ name, type: "", from, ...(seen.has(name) && line !== undefined ? { line, endLine } : {}), ...(index !== undefined ? { fromIndex: index } : {}), ...(choice !== undefined ? { choice } : {}), ...(member ? { member } : {}), ...(argTypes ? { argTypes } : {}) });
  return out;
}

/** The block a Java local declaration is visible in: its nearest enclosing block, `for` statement or `switch` group; null where none is found. */
function enclosingScope(n: Node): Node | null {
  for (let p = n.parent; p; p = p.parent) if (SCOPE_NODES.has(p.type)) return p;
  return null;
}

const SCOPE_NODES: ReadonlySet<string> = new Set(["block", "constructor_body", "for_statement", "enhanced_for_statement", "switch_block_statement_group", "switch_rule", "catch_clause", "try_with_resources_statement"]);

/** The 1-based last line of `n`; undefined for none. */
const endLineOf = (n: Node | null): number | undefined => (n ? n.endPosition.row + 1 : undefined);

/**
 * `FunctionInfo.generic` of a method declaring type parameters: a `Class<T>` / `KClass<T>` parameter is written `T`
 * (a class literal handed there is what `T` stands for), every other parameter is unread. Nothing for a method with no
 * such parameter, or with a receiver parameter (the call's arguments would not line up).
 */
function classLiteralSignature(params: readonly ParamInfo[], typeParams: readonly string[] | undefined): { generic?: { typeParams: string[]; params: Array<string | null> } } {
  if (!typeParams || params.some((p) => p.isReceiver)) return {};
  const entries = params.map((p) => {
    const m = p.type ? /^(?:Class|KClass)<\s*(?:out\s+)?([A-Za-z_]\w*)\s*>$/.exec(p.type.trim()) : null;
    return m && typeParams.includes(m[1]!) ? m[1]! : null;
  });
  return entries.some((e) => e) ? { generic: { typeParams: [...typeParams], params: entries } } : {};
}

/**
 * An initializer that reads a member off plain names (`lazy.value`, `this.club.manager`), as `localTypes[].from`
 * spells it; null for a call or an indexer in the path and for a safe-call (`?.`) read.
 */
function plainMemberRead(init: Node, language: JkLang): string | null {
  const parts: string[] = [];
  let cur: Node | null = init;
  if (language === "java") {
    if (cur.type !== "field_access") return null;
    while (cur?.type === "field_access") {
      const field = cur.childForFieldName("field");
      if (field?.type !== "identifier") return null;
      parts.unshift(field.text);
      cur = cur.childForFieldName("object");
    }
    if (cur?.type === "identifier" || cur?.type === "this") parts.unshift(cur.text);
    else return null;
  } else {
    if (cur.type !== "navigation_expression") return null;
    while (cur?.type === "navigation_expression") {
      const suffix: Node | undefined = cur.namedChildren[cur.namedChildCount - 1];
      const name = suffix?.type === "navigation_suffix" ? suffix.namedChildren.find((c) => c.type === "simple_identifier") : undefined;
      if (!suffix || !name || suffix.children.some((c) => c.type === "?.")) return null;
      parts.unshift(name.text);
      cur = cur.child(0);
    }
    if (cur?.type === "simple_identifier") parts.unshift(cur.text);
    else if (cur?.type === "this_expression") parts.unshift("this");
    else return null;
  }
  return parts.length >= 2 ? parts.join(".") : null;
}

/**
 * The arms of a conditional initializer (Java `c ? a() : b()`, Kotlin `if (c) a() else b()` or a `when` with an `else`, a bare expression in each
 * branch), nested conditionals flattened; null for anything else, so every arm is a plain expression the caller reads.
 */
function conditionalArms(init: Node | null | undefined, language: JkLang): Node[] | null {
  let node = init;
  while (node?.type === "parenthesized_expression") node = node.namedChild(0);
  if (!node) return null;
  let arms: Array<Node | null>;
  if (language === "java" && node.type === "ternary_expression") {
    arms = [node.childForFieldName("consequence"), node.childForFieldName("alternative")];
  } else if (language === "kotlin" && node.type === "if_expression" && node.children.some((c) => c.type === "else")) {
    const bodies = node.namedChildren.filter((c) => c.type === "control_structure_body");
    // A branch that is one expression; a block (several statements) says nothing about what the local holds.
    arms = bodies.length === 2 ? bodies.map((b) => (b.namedChildCount === 1 ? b.namedChild(0) : null)) : [];
  } else if (language === "kotlin" && node.type === "when_expression") {
    // `when (k) { A -> a() ; B -> b() ; else -> c() }`: an `else` entry is required (an exhaustive `when` over an
    // enum or sealed type is not told apart), every entry one expression.
    const entries = node.namedChildren.filter((c) => c.type === "when_entry");
    if (entries.length < 2 || !entries[entries.length - 1]!.children.some((c) => c.type === "else")) return null;
    arms = entries.map((e) => {
      const body = e.namedChildren.find((c) => c.type === "control_structure_body");
      return body && body.namedChildCount === 1 ? body.namedChild(0) : null;
    });
  } else return null;
  const out: Node[] = [];
  for (const arm of arms) {
    if (!arm) return null;
    const nested = conditionalArms(arm, language);
    if (nested) out.push(...nested);
    else out.push(arm);
  }
  return out.length >= 2 ? out : null;
}

/**
 * Kotlin `typealias Users = UserRepository`: the alias answers every member of
 * the class it names, which is exactly what a member-less class extending it
 * says — so `users.save()` on a `Users` resolves to `UserRepository.save`.
 * Marked by its `typealias` decorator. A function-type alias names no class.
 */
function typeAliasClass(node: Node): ClassInfo | null {
  const name = node.children.find((c) => c.type === "type_identifier")?.text;
  const target = node.children.find((c) => c.type === "user_type");
  if (!name || !target) return null;
  const vis = node.descendantsOfType("visibility_modifier")[0]?.text;
  return {
    name,
    kind: "class",
    extends: target.text.replace(/\s+/g, ""),
    implements: [],
    decorators: [],
    markers: ["typealias"],
    methods: [],
    properties: [],
    isExported: vis !== "private",
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
  };
}

/** A Kotlin file's top-level `const val PLAYERS_ROOT = "/api/players"` → `FileAnalysis.moduleValues`. */
export function kotlinModuleValues(tree: { rootNode: Node }): Record<string, string> {
  return stringConstants(tree.rootNode) ?? {};
}

/**
 * The string constants a Java class body declares — `static final String GROUP = "league.example.com";`,
 * an enum's after its constants too, an interface's implicitly — so another file's `Constant.GROUP`
 * can be read.
 */
function stringConstants(body: Node): Record<string, string> | null {
  const out: Record<string, string> = {};
  const literal = (n: Node | null | undefined): string | null => constantString(n);
  const visit = (container: Node): void => {
    for (const member of container.namedChildren) {
      if (member.type === "enum_body_declarations") visit(member);
      // Kotlin: `const val CLUBS = "/api/v2/clubs"` in an object or a companion object.
      else if (member.type === "companion_object") {
        const inner = member.namedChildren.find((c) => c.type === "class_body");
        if (inner) visit(inner);
      } else if (member.type === "property_declaration") {
        const mods = member.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
        if (!/\bconst\b/.test(mods)) continue;
        const { name } = kotlinNameAndType(member);
        const eq = member.children.findIndex((c) => c.type === "=");
        const value = eq >= 0 ? literal(member.children[eq + 1]) : null;
        if (name && value !== null) out[name] = value;
      }
      else if (member.type === "field_declaration" || member.type === "constant_declaration") {
        const mods = member.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
        if (member.type === "field_declaration" && !(/\bstatic\b/.test(mods) && /\bfinal\b/.test(mods))) continue;
        for (const d of member.namedChildren) {
          if (d.type !== "variable_declarator") continue;
          const name = d.childForFieldName("name")?.text;
          const value = literal(d.childForFieldName("value"));
          if (name && value !== null) out[name] = value;
        }
      }
    }
  };
  visit(body);
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * A Kotlin file's top-level `val ticket: SeasonTicket = …` / `val ticket = SeasonTicket()` →
 * `FileAnalysis.moduleBindings`: a function of the file reads the name as a typed variable. The type is the one
 * declared, else the class a plain constructor call initializes it with; a value of no stated type is no binding.
 */
export function kotlinModuleBindings(tree: { rootNode: Node }): ModuleBindingInfo[] {
  const out: ModuleBindingInfo[] = [];
  for (const member of tree.rootNode.namedChildren) {
    if (member.type !== "property_declaration") continue;
    const { name, type } = kotlinNameAndType(member);
    if (!name) continue;
    let written = type;
    if (!written) {
      // `val ticket = SeasonTicket()`: a capitalized plain callee constructs an instance of that class.
      const eq = member.children.findIndex((c) => c.type === "=");
      const init = eq >= 0 ? member.children[eq + 1] : undefined;
      const callee = init?.type === "call_expression" ? init.children[0] : undefined;
      if (callee?.type === "simple_identifier" && /^[A-Z]/.test(callee.text)) written = callee.text;
    }
    if (!written) continue;
    const mods = member.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
    out.push({ name, type: written, line: member.startPosition.row + 1, exported: !/\bprivate\b/.test(mods) });
  }
  return out;
}

/** A Java spread parameter's type as the array it is inside the method (`String... names` → `String[]`); null where no type child is readable. */
function javaSpreadArrayType(spread: Node): string | null {
  const element = spread.namedChildren.find((c) => c.type !== "modifiers" && c.type !== "variable_declarator" && !c.type.endsWith("annotation") && c.type !== "line_comment" && c.type !== "block_comment");
  return element ? `${element.text}[]` : null;
}
