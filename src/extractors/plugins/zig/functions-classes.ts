/**
 * Zig functions and types. `pub fn f(x: T) !R { … }` at file level is a function; `const Order = struct { … };` (or
 * `enum`/`union`/`opaque`) is a type whose fields are properties and whose `fn`s are methods, nested types included. A
 * file is itself a struct: one that declares fields at the top (`Order.zig` with `id: u64,`) is a type named after the
 * file and its functions are its methods. `self` is the receiver, not a parameter. A declaration carries `pub` (or
 * `export`, the C ABI) as an anonymous token (`syntax.ts`). A local initialised by a struct literal (`var c = Car{ .id = 1
 * }`, `const c = &Car{ .id = 1 }`) or declared with a type (`var c: Car = .{…}`, `var c: *Car = undefined`) is typed in
 * `FunctionInfo.localTypes`, so `c.park()` links to `Car.park` and not a namesake method on another type.
 */
import type { Node } from "web-tree-sitter";
import { FunctionClassExtractor } from "../../functions-classes/base.js";
import type { FunctionInfo, ClassInfo, Language, PropertyInfo } from "../../functions-classes/base.js";
import { extractCalls } from "../../shared/call-graph.js";
import { CONTAINER_TYPES, declValue, isPub } from "./syntax.js";
import { ANY_MEMBER, GivenMembers } from "../shared/assigned-members.js";

type LocalType = NonNullable<FunctionInfo["localTypes"]>[number];

/**
 * Zig functions and types. `pub fn f(x: T) !R { … }` at file level is a
 * function; a `const Order = struct { … };` (or `enum`/`union`/`opaque`) is a
 * type whose fields are properties and whose `fn`s are methods, nested types
 * included. A file is itself a struct: one that declares fields at the top
 * (`Order.zig` with `id: u64,`) is a type named after the file, and its
 * functions are its methods. `self` is the receiver, not a parameter.
 *
 * A local initialised by a struct literal (`var c = Car{ .id = 1 }`,
 * `const c = &Car{ .id = 1 }`) or declared with a type (`var c: Car = .{…}`,
 * `var c: *Car = undefined`) is typed in `FunctionInfo.localTypes`, so
 * `c.park()` links to `Car.park` and not a namesake method on another type.
 */
export class ZigExtractor extends FunctionClassExtractor {
  readonly languages: Language[] = ["zig"];

  protected collectFunctions(node: Node, functions: FunctionInfo[]): void {
    const struct = fileIsStruct(node);
    for (const child of node.namedChildren) {
      if (child.type === "function_declaration" && !struct) functions.push(fn(child));
      // `test "ranks clubs" { … }` and `test rank { … }`: tests the source file declares itself.
      else if (child.type === "test_declaration") functions.push(testBlock(child));
    }
    // A test named after a function (`test "kick"` beside `fn kick`) is a function of its own, never that one.
    const declared = new Set(functions.filter((f) => !f.testCase).map((f) => f.name));
    for (const f of functions) if (f.testCase && f.testCase.title === f.name && declared.has(f.name)) f.name = `test "${f.name}"`;
  }

  protected collectClasses(node: Node, classes: ClassInfo[]): void {
    if (fileIsStruct(node)) classes.push(container(FILE_STRUCT, node, node, true));
    const given = new GivenMembers();
    const visit = (scope: Node, owner?: string) => {
      for (const child of scope.namedChildren) {
        // `pub usingnamespace Kit;` takes over every declaration of `Kit`; `pub const draw = Kit.draw;` one.
        if (owner && child.type === "using_namespace_declaration") given.add(owner, ANY_MEMBER);
        if (child.type !== "variable_declaration") continue;
        const value = declValue(child);
        const name = child.namedChildren[0]?.type === "identifier" ? child.namedChildren[0].text : null;
        if (owner && name) given.add(owner, name);
        if (!value || !name || !CONTAINER_TYPES.has(value.type)) continue;
        classes.push(container(name, value, child, isPub(child)));
        visit(value, name);
      }
    };
    visit(node);
    given.state(classes);
  }
}

/**
 * The name the file's own struct is extracted under; the plugin's
 * `postExtract` renames it to the file's stem (`Order.zig` → `Order`), which
 * the extractor cannot see.
 */
export const FILE_STRUCT = "@This()";

/** The file declares fields at its top level — it is a struct type itself. */
function fileIsStruct(root: Node): boolean {
  return root.type === "source_file" && root.namedChildren.some((c) => c.type === "container_field");
}

function container(name: string, body: Node, span: Node, exported: boolean): ClassInfo {
  const cls: ClassInfo = {
    name,
    extends: null,
    implements: [],
    decorators: [],
    methods: body.namedChildren.filter((c) => c.type === "function_declaration").map(fn),
    properties: body.namedChildren.filter((c) => c.type === "container_field").map(field).filter((p): p is PropertyInfo => p !== null),
    isExported: exported,
    line: span.startPosition.row + 1,
    endLine: span.endPosition.row + 1,
  };
  if (body.type === "enum_declaration") cls.kind = "enum";
  return cls;
}

function field(node: Node): PropertyInfo | null {
  const name = node.childForFieldName("name")?.text;
  if (!name) return null;
  return { name, type: node.childForFieldName("type")?.text ?? null, visibility: "public", isStatic: false, isReadonly: false };
}

function fn(node: Node): FunctionInfo {
  const params = (node.namedChildren.find((c) => c.type === "parameters")?.namedChildren ?? [])
    .filter((p) => p.type === "parameter")
    .map((p) => ({ name: p.childForFieldName("name")?.text ?? "", type: p.childForFieldName("type")?.text ?? null, defaultValue: null }))
    .filter((p) => p.name && p.name !== "self" && p.name !== "_");
  const body = node.childForFieldName("body");
  const localTypes = extractLocalTypes(body);
  return {
    name: node.childForFieldName("name")?.text ?? "",
    params,
    returnType: node.childForFieldName("type")?.text ?? null,
    isAsync: false,
    isExported: isPub(node),
    decorators: [],
    calls: extractCalls(body, "zig"),
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    ...(localTypes.length > 0 ? { localTypes } : {}),
  };
}

/**
 * A `test` block as a function: a named test by its string (`test "ranks clubs"` → `ranks clubs`),
 * a doctest by the declaration it tests (`test rank` → `test rank`, never the function's own name),
 * an anonymous one by its line. It is test code although the file is a source file.
 */
function testBlock(node: Node): FunctionInfo {
  const label = node.namedChildren.find((c) => c.type === "string" || c.type === "identifier");
  const title = label?.type === "string" ? label.text.slice(1, -1) : label ? `test ${label.text}` : `test at line ${node.startPosition.row + 1}`;
  const body = node.namedChildren.find((c) => c.type === "block") ?? null;
  const calls = extractCalls(body, "zig");
  // A doctest (`test rank { … }`) is the declaration's own test whatever its body calls: it reaches `rank`.
  if (label?.type === "identifier" && !calls.some((c) => c.name === label.text)) {
    calls.push({ name: label.text, kind: "internal", target: null, line: label.startPosition.row + 1, column: label.startPosition.column + 1 });
  }
  const localTypes = extractLocalTypes(body);
  return {
    name: title,
    params: [],
    returnType: null,
    isAsync: false,
    isExported: false,
    decorators: [],
    calls,
    line: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    testCase: { title: label?.type === "string" ? title : label?.text ?? title, path: [], kind: "case" },
    ...(localTypes.length > 0 ? { localTypes } : {}),
  };
}

/**
 * Locals whose type the body states: a struct literal (`Car{ .id = 1 }`,
 * `&Car{…}`) or a written type on the declaration (`var c: Car = …`).
 * First sighting wins; `_` and lowercase / builtin names are skipped.
 */
function extractLocalTypes(body: Node | null): LocalType[] {
  if (!body) return [];
  const out: LocalType[] = [];
  const seen = new Set<string>();
  for (const decl of body.descendantsOfType("variable_declaration")) {
    const name = decl.namedChildren.find((c) => c.type === "identifier")?.text;
    if (!name || name === "_" || seen.has(name)) continue;
    const type = localTypeOf(decl);
    if (!type) continue;
    seen.add(name);
    out.push({ name, type });
  }
  return out;
}

/** The project type a `var`/`const` declaration states, or null when it does not. */
function localTypeOf(decl: Node): string | null {
  const annotated = typeNameOf(decl.childForFieldName("type"));
  if (annotated) return annotated;
  const value = declValue(decl);
  if (!value) return null;
  if (value.type === "struct_initializer") return typeNameOf(value.namedChildren.find((c) => c.type === "identifier"));
  if (value.type === "unary_expression") {
    const lit = value.namedChildren.find((c) => c.type === "struct_initializer");
    return lit ? typeNameOf(lit.namedChildren.find((c) => c.type === "identifier")) : null;
  }
  return null;
}

/** A PascalCase type identifier (optionally behind `*` / `[]`), never a builtin. */
function typeNameOf(node: Node | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "identifier") {
    const name = node.text;
    return /^[A-Z]\w*$/.test(name) ? name : null;
  }
  if (node.type === "pointer_type" || node.type === "optional_type" || node.type === "array_type") {
    return typeNameOf(node.namedChildren.find((c) => c.type === "identifier" || c.type === "pointer_type" || c.type === "optional_type"));
  }
  return null;
}
