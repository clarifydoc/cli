import type { Node, Tree } from "web-tree-sitter";
import type { SecurityIssue } from "../../../types/analysis.js";
import { boundIdentifiers, handlerTaint, type TaintFacts, type TaintSpec } from "../shared/handler-taint.js";
import { codeText } from "../../shared/node-helpers.js";
import { jsBoundTemplateAt } from "./template-tags.js";

/** The first parameter of an Express/Fastify/Koa handler, as it is usually named. */
const REQUEST_PARAM = /^(?:req|request|ctx)$/;

/** The variable whose value a function or an object is (`const wash = (kit) => …`, `const service = { … } as const`). */
function variableOf(value: Node): Node | null {
  let holder = value.parent;
  while (holder && /^(?:as|satisfies)_expression$/.test(holder.type)) holder = holder.parent;
  return holder?.type === "variable_declarator" && holder.childForFieldName("name")?.type === "identifier" ? holder : null;
}

/** What a function is called through: the variable that holds it, whatever name it has itself, or the property of an object. A method stands for itself, and only one of an object with a name has a holder: any call of a member may be of another. */
function holderOf(fn: Node): Node | null {
  if (fn.type === "method_definition") return fn.parent?.type === "object" && variableOf(fn.parent) ? fn : null;
  return fn.parent?.type === "pair" && fn.parent.childForFieldName("key")?.type === "property_identifier" ? fn.parent : variableOf(fn);
}

/** The name of a holder: a variable's, else the property's. */
function holderName(holder: Node): string {
  return (holder.childForFieldName("name") ?? holder.childForFieldName("key"))!.text;
}

/** The object that `this` is in `fn`: an arrow has that of the function around it. */
function objectOfThis(fn: Node): Node | null {
  let own: Node | null = fn;
  while (own && (own.type === "arrow_function" || !FUNCTION_TYPES.has(own.type))) own = own.parent;
  const object = own?.parent?.type === "pair" ? own.parent.parent : own?.parent;
  return object?.type === "object" ? object : null;
}

const isIn = (node: Node, outer: Node): boolean => outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

const FUNCTION_TYPES: ReadonlySet<string> = new Set(["function_declaration", "function_expression", "arrow_function", "method_definition", "function"]);

/** The part of a node that names what it declares: a variable, a parameter, a function or a class, what a loop or a `catch` binds. */
const BINDING_FIELDS: ReadonlyMap<string, string> = new Map([
  ["variable_declarator", "name"],
  ["function_declaration", "name"],
  ["generator_function_declaration", "name"],
  ["function_expression", "name"],
  ["class_declaration", "name"],
  ["catch_clause", "parameter"],
  ["for_in_statement", "left"],
  ["arrow_function", "parameter"],
]);

/** Whether `node` or a part of it declares `name`, other than `variable` does. The default of a parameter counts as declared too: a helper is rather not followed than the wrong one. */
function declares(node: Node, name: string, variable: Node): boolean {
  const field = node.id === variable.id ? undefined : BINDING_FIELDS.get(node.type);
  const bound = node.type === "formal_parameters" ? node : field ? node.childForFieldName(field) : null;
  if (bound?.type === "type_identifier" ? bound.text === name : boundIdentifiers(bound).includes(name)) return true;
  return node.namedChildren.some((part) => declares(part, name, variable));
}

/** Whether a call of `callee` in `fn` is one of the function that `holder` holds: the variable is the module's or one of a function around `fn`, and nothing else there has its name. */
function callsHeld(fn: Node, callee: string, holder: Node): boolean {
  const object = holder.type === "variable_declarator" ? null : holder.parent!;
  if (object && callee === `this.${holderName(holder)}`) return objectOfThis(fn)?.id === object.id;
  const variable = object ? variableOf(object) : holder;
  if (!variable) return false;
  const name = holderName(variable);
  if (callee !== (object ? `${name}.${holderName(holder)}` : name)) return false;
  let outermost = fn;
  for (let node = fn.parent; node; node = node.parent) {
    if (node.type === "statement_block" || node.childForFieldName("parameters") || node.childForFieldName("parameter")) outermost = node;
  }
  const around = variable.parent?.parent;
  const isOfModule = around?.type === "program" || (around?.type === "export_statement" && around.parent?.type === "program");
  return (isOfModule || isIn(variable, outermost)) && !declares(outermost, name, variable);
}

/** One entry per argument, a pattern (`{ kit }`) as written, so that the ones behind it keep their place. TypeScript's `this` takes no argument. */
function helperParams(fn: Node): string[] {
  const single = fn.childForFieldName("parameter");
  if (single) return [single.text];
  return (fn.childForFieldName("parameters")?.namedChildren ?? [])
    .filter((p) => p.type !== "comment")
    .map((p) => {
      const typed = p.childForFieldName("pattern") ?? p;
      const plain = typed.type === "assignment_pattern" ? typed.childForFieldName("left") ?? typed : typed;
      return (plain.type === "rest_pattern" ? plain.firstNamedChild ?? plain : plain).text;
    })
    .filter((name) => name !== "this");
}

const spec: TaintSpec = {
  functionTypes: FUNCTION_TYPES,
  lambdaTypes: new Set(["generator_function", "generator_function_declaration"]),
  handler(fn) {
    const params = fn.childForFieldName("parameters")?.namedChildren ?? (fn.childForFieldName("parameter") ? [fn.childForFieldName("parameter")!] : []);
    const first = params[0];
    const name = first ? boundIdentifiers(first.type === "required_parameter" || first.type === "optional_parameter" ? first.childForFieldName("pattern") : first)[0] : undefined;
    // `(req, res)`, `(request, reply)`, `(ctx)`: the request object is the source regex's.
    if (!name || !REQUEST_PARAM.test(name)) return null;
    if (name === "ctx" && params.length > 2) return null;
    return { taintedParams: [] };
  },
  functionName(fn) {
    const holder = holderOf(fn);
    return holder ? holderName(holder) : fn.childForFieldName("name")?.text ?? null;
  },
  held: { holder: holderOf, isCalled: callsHeld },
  paramNames: helperParams,
  source: /\b(?:req|request)\.(?:query|body|params|headers|cookies)\b|\bctx\.(?:query|params|request\.(?:body|query))\b/,
  assignment(node) {
    if (node.type === "variable_declarator") {
      const value = node.childForFieldName("value");
      return value ? { names: boundIdentifiers(node.childForFieldName("name")), value } : null;
    }
    if (node.type === "assignment_expression" || node.type === "augmented_assignment_expression") {
      const value = node.childForFieldName("right");
      return value ? { names: boundIdentifiers(node.childForFieldName("left")), value } : null;
    }
    return null;
  },
  call(node) {
    if (node.type !== "call_expression" && node.type !== "new_expression") return null;
    const fn = node.childForFieldName("function") ?? node.childForFieldName("constructor");
    const callee = fn ? codeText(fn) : "";
    if (!callee) return null;
    const args = (node.childForFieldName("arguments")?.namedChildren ?? []).filter((a) => a.type !== "comment");
    return { callee: callee.replace(/\s+/g, "").replace(/\?\./g, "."), args };
  },
  sanitizer: /^\s*(?:parseInt|parseFloat|Number|Boolean|encodeURIComponent|escape|escapeHtml|validator\.\w+|DOMPurify\.sanitize|sanitize\w*|Math\.\w+)\s*\(/,
  fileNameSanitizers: [{ call: /^\s*(?:path\.basename|basename)\s*\(/ }],
  propagator: /^(?:path\.(?:join|resolve|normalize)|String|URL|new URL|decodeURIComponent|.+\.(?:concat|replace|replaceAll|trim|toLowerCase|toUpperCase|join|toString|slice|substring|split))$/,
  ifTypes: new Set(["if_statement"]),
  sinks: [
    { callee: /\.(?:query|execute|raw|\$queryRawUnsafe|\$executeRawUnsafe)$|^(?:sequelize|knex)\.raw$/, category: "sql-injection", cwe: "CWE-89", what: "the SQL text" },
    { callee: /^(?:exec|execSync|child_process\.(?:exec|execSync)|cp\.(?:exec|execSync)|shell\.exec)$/, category: "command-injection", cwe: "CWE-78", what: "the command" },
    { callee: /^(?:fs\.(?:promises\.)?(?:readFile|readFileSync|createReadStream|writeFile|writeFileSync|unlink|unlinkSync|rm|rmSync)|res\.sendFile|res\.download)$/, category: "path-traversal", cwe: "CWE-22", what: "the file path" },
    { callee: /^(?:fetch|axios(?:\.(?:get|post|put|patch|delete|request))?|got|needle|superagent\.(?:get|post)|https?\.(?:get|request))$/, category: "ssrf", cwe: "CWE-918", what: "the URL" },
    { callee: /^(?:res|reply|ctx|response)\.redirect$/, category: "open-redirect", cwe: "CWE-601", what: "the redirect target" },
    { callee: /^(?:eval|Function)$/, category: "eval-exec", cwe: "CWE-95", what: "the code" },
  ],
};

/** A tag that makes a query: `sql`, `SQL`, `getSql()`, `prisma.$queryRaw`. */
const SQL_TAG = /sql|\$(?:query|execute)Raw/i;

/** Request input reaching a sink inside an Express/Fastify/Koa handler (see `handlerTaint`). */
export function javascriptTaint(tree: Tree, sourceText: string, filePath: string, facts?: TaintFacts): SecurityIssue[] {
  let inBoundTemplate: ((offset: number) => boolean) | undefined;
  const bound = (node: Node): boolean => {
    if (node.type !== "call_expression") return false;
    const template = node.childForFieldName("arguments");
    if (template?.type !== "template_string" || !SQL_TAG.test(node.childForFieldName("function")?.text ?? "")) return false;
    // An offset in the template's text; a tree over other text than the source's says nothing.
    if (sourceText[template.startIndex] !== "`") return false;
    return (inBoundTemplate ??= jsBoundTemplateAt(sourceText))(template.startIndex + 1);
  };
  return handlerTaint(tree, { ...spec, bound }, filePath, facts);
}
