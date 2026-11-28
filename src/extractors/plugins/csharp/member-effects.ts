import type { Node } from "web-tree-sitter";
import type { ParamInfo } from "../../../types/analysis.js";
import { dottedTarget, EffectsCollector, typedNames, visitOwnScope, type AccessShape, type Effects } from "../shared/member-effects-kit.js";

/** Names the method declares itself (parameters, locals, `out var`, pattern variables, catch and loop variables, lambda parameters). */
function declaredNames(body: Node): Set<string> {
  const out = new Set<string>();
  for (const n of body.descendantsOfType(["variable_declarator", "parameter", "single_variable_designation", "catch_declaration", "foreach_statement", "declaration_pattern"])) {
    // A catch or pattern variable follows its type (`catch (Exception e)`, `is Club c`): the last identifier, never the type.
    const id = n.type === "foreach_statement"
      ? n.childForFieldName("left")
      : n.childForFieldName("name") ?? (n.type === "catch_declaration" || n.type === "declaration_pattern"
        ? n.namedChildren.filter((c) => c.type === "identifier").pop()
        : n.namedChildren.find((c) => c.type === "identifier"));
    if (id?.type === "identifier") out.add(id.text);
  }
  for (const n of body.descendantsOfType("lambda_expression")) {
    // `x => x.Id`: the one parameter is an `implicit_parameter` (an `identifier` in older grammars).
    const p = n.childForFieldName("parameters") ?? n.namedChildren.find((c) => c.type === "identifier" || c.type === "implicit_parameter");
    if (p?.type === "identifier" || p?.type === "implicit_parameter") out.add(p.text);
  }
  return out;
}

const ACCESS: AccessShape = { access: "member_access_expression", member: "name", object: "expression", thisTypes: new Set(["this_expression", "this"]) };
const NESTED_TYPES: ReadonlySet<string> = new Set(["class_declaration", "record_declaration", "struct_declaration"]);

/** Nodes whose identifiers name types, never values (`List<Club>`, `Club?`, `Club[]`, `League.Club`, an attribute). */
const TYPE_PARENTS: ReadonlySet<string> = new Set([
  "type_argument_list", "generic_name", "qualified_name", "alias_qualified_name", "nullable_type", "array_type", "pointer_type",
  "ref_type", "scoped_type", "tuple_element", "base_list", "type_parameter_constraint", "type_constraint", "attribute",
  "name_colon", "declaration_pattern", "type_pattern", "catch_declaration",
]);

/**
 * An identifier that is a value a bare-field read can name: not a type (`new Club()`, `Club x`, `typeof(Club)`,
 * `(Club)o`, `List<Club>`, `is Club c`), not a declaration's name and not a named argument's name (`Foo(name: 1)`).
 * A property named like its type (`public Club Club`) is then read only where the code reads it.
 */
function valueIdentifier(n: Node): boolean {
  const parent = n.parent;
  if (!parent || TYPE_PARENTS.has(parent.type)) return false;
  if (parent.type === "variable_declarator" || parent.type === "parameter" || parent.type === "declaration_expression") return false;
  if (parent.type === "argument" && parent.children[parent.children.findIndex((c) => c.id === n.id) + 1]?.type === ":") return false;
  return parent.childForFieldName("type")?.id !== n.id && parent.childForFieldName("name")?.id !== n.id;
}

/** The type a `new T(…)` names, as written without type arguments; `null` for anything else. */
function thrownType(n: Node | null | undefined): string | null {
  if (!n || (n.type !== "object_creation_expression" && n.type !== "implicit_object_creation_expression")) return null;
  const type = n.childForFieldName("type");
  if (!type) return null;
  const head = type.type === "generic_name" ? type.namedChildren[0] : type;
  const text = head?.text.replace(/\s+/g, "").replace(/^global::/, "");
  return text && /^[\w.]+$/.test(text) ? text : null;
}

/**
 * What a C# method writes to fields/properties and throws (`FunctionInfo.fieldWrites` / `throws`): assignments,
 * compound assignments and `++`/`--` on `this.x`, a bare member `x` the method does not declare, `this.field.x` and a
 * typed parameter or local's `p.x`; `throw new T(…)` (statement or expression). `throw;` and a thrown variable state
 * nothing. A property read (`fieldReads`) is `this.x`, `this.field.x` or a typed name's `p.x` that is no callee and no plain `=` target. A constructor states no writes — it initializes. Local functions and lambdas keep `this` and are walked.
 *
 * Core's `member-effects` pass resolves types to project classes by declared types only and only within the
 * language family; C# types found only
 * in the writer's directory (`typesSpanFiles` without `typesBeyondDirectory`) are looked up as written; a
 * qualified name binds by its last segment only through a qualifier the project backs (a namespace the class is
 * declared in — `ClassInfo.namespace` — or a name the writing file imports, `using Err = …`).
 */
export function csharpMemberEffects(
  node: Node,
  body: Node | null,
  params: readonly ParamInfo[],
  localNames: Iterable<string>,
): Effects | null {
  if (!body) return null;
  const typed = typedNames(params, localNames);
  // Only a bare-identifier target asks for the declared names, so a method with none never walks for them.
  let declared: Set<string> | null = null;
  const locals = (): Set<string> => {
    if (!declared) {
      declared = declaredNames(body);
      for (const p of params) declared.add(p.name);
    }
    return declared;
  };
  const initializer = node.type === "constructor_declaration";
  const out = new EffectsCollector();
  const addWrite = (left: Node | null | undefined, at: Node): void => {
    if (initializer) return;
    const t = dottedTarget(left, ACCESS, typed, locals);
    if (t) out.addWrite(t.receiver, t.member, at.startPosition.row + 1);
  };
  /** A read: `this.x`, bare field `x` the method does not declare, `this.field.x` or a typed name's `p.x` — no callee and no plain `=` target. */
  const addRead = (n: Node): void => {
    const parent = n.parent;
    if (parent?.type === "assignment_expression" && parent.childForFieldName("left")?.id === n.id && parent.childForFieldName("operator")?.text === "=") return;
    if (parent?.type === "invocation_expression" && parent.childForFieldName("function")?.id === n.id) return;
    if (parent?.type === "member_access_expression" && parent.childForFieldName("name")?.id === n.id) return;
    const t = dottedTarget(n, ACCESS, typed, locals);
    if (t) out.addRead(t.receiver, t.member, n.startPosition.row + 1);
  };
  visitOwnScope(body, (n) => NESTED_TYPES.has(n.type), (n) => {
    switch (n.type) {
      case "member_access_expression":
        addRead(n);
        break;
      case "identifier":
        // Bare field: a value position only (`valueIdentifier`); a member access's name is read with its access above.
        if (valueIdentifier(n)) addRead(n);
        break;
      case "assignment_expression":
        addWrite(n.childForFieldName("left"), n);
        break;
      case "postfix_unary_expression":
      case "prefix_unary_expression":
        if (n.children.some((c) => c.type === "++" || c.type === "--")) addWrite(n.namedChildren[0], n);
        break;
      case "throw_statement":
      case "throw_expression": {
        const type = thrownType(n.namedChildren.find((c) => c.type !== "comment"));
        if (type) out.addThrow(type, n.startPosition.row + 1);
        break;
      }
    }
  });
  return out.result();
}
