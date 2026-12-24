import type { CallExtractionHooks } from "../../../types/language-plugin.js";
import { genericResolveCallName } from "../../shared/call-graph.js";
import { codeText } from "../../shared/node-helpers.js";
import { phpLocatorType } from "./di.js";
import { phpArgOriginsOf } from "./arg-origins.js";
import { phpNearerReceiver } from "./nearer-binding.js";

/** Strip PHP's `$` sigil and convert `->` chain separators to `.` so qualified
 *  names look like `this.repo.find` instead of `$this->repo->find`. */
function normalizePhpReceiver(text: string): string {
  return text.replace(/\$/g, "").replace(/\??->/g, ".");
}

/** The Pest functions that take a closure to run later (a case, a suite, a hook, a dataset). */
const PEST_REGISTRATION = new Set(["it", "test", "describe", "beforeEach", "afterEach", "beforeAll", "afterAll", "dataset"]);

export const phpCallHooks: CallExtractionHooks = {
  callNodeTypes: new Set([
    "function_call_expression",
    "member_call_expression",
    "nullsafe_member_call_expression",
    "scoped_call_expression",
    "object_creation_expression",
  ]),
  nestedScopeTypes: [
    "method_declaration", "function_definition", "class_declaration",
    "interface_declaration", "trait_declaration",
    // tree-sitter-php ≥0.23 names closures `anonymous_function`; the long
    // form is the pre-rename name, kept for older grammars.
    "anonymous_function", "anonymous_function_creation_expression", "arrow_function",
  ],
  // A closure passed along (`->map(fn ($u) => $this->repo->find($u))`, a
  // container factory) runs on behalf of the method that wires it: its calls
  // are attributed there, as JS does for inline callbacks.
  anonymousScopeTypes: ["anonymous_function", "anonymous_function_creation_expression", "arrow_function"],
  // `array_map(function ($x) { return referee(); }, $xs)` at module level: a closure handed to a plain function runs as the
  // module loads. One handed to a method or a static call (`Route::get('/x', fn () => …)`) is registered, not run.
  runsAtTopLevel(node) {
    if (node.type !== "anonymous_function" && node.type !== "anonymous_function_creation_expression" && node.type !== "arrow_function") return false;
    const args = node.parent?.type === "argument" ? node.parent.parent : null;
    const call = args?.type === "arguments" && args.parent?.type === "function_call_expression" ? args.parent : null;
    // A Pest case or hook (`it('…', function () {…})`) is registered for the runner, and its own test case.
    return !!call && !PEST_REGISTRATION.has(call.childForFieldName("function")?.text ?? "");
  },
  // Module code runs top to bottom: `referee()` on line 3 and again on line 9 are two `<setup>` rows.
  topLevelRowPerLine: true,

  // PHP call shapes. We normalize `$this->prop->method` chains into the
  // dotted form `this.prop.method` so the symbol-linker's injection/property
  // tracking (which keys on `this.<name>`) can match it.
  resolveCallName: (node) => genericResolveCallName(node, {
    extraCallee(callee, n) {
      // An unqualified `helper()` is a bare `name` node — not an identifier.
      if (n.type === "function_call_expression" && callee.type === "name") return callee.text;
      // `new Report()` names its class in an unlabelled child.
      if (n.type === "object_creation_expression") {
        const cls = n.namedChildren.find((c) => c.type === "name" || c.type === "qualified_name");
        return cls ? `new ${cls.text}` : null;
      }
      if (n.type === "member_call_expression" || n.type === "nullsafe_member_call_expression") {
        const obj = n.childForFieldName("object");
        const name = n.childForFieldName("name");
        if (name) {
          return obj ? `${normalizePhpReceiver(codeText(obj))}.${name.text}` : name.text;
        }
      }
      if (n.type === "scoped_call_expression") {
        const scope = n.childForFieldName("scope");
        const name = n.childForFieldName("name");
        if (name) {
          return scope ? `${codeText(scope)}.${name.text}` : name.text;
        }
      }
      return null;
    },
  }),

  // `$this->load->view('clubs/edit', $data)` (CodeIgniter 3, also through a
  // library's `$this->CI->load`) and CI4's `view('clubs/edit')` render a view
  // by name: `CodeIgniterViewResolver` joins the key to that template.
  keyOf(node) {
    let name: string | undefined;
    if (node.type === "member_call_expression") {
      if (node.childForFieldName("name")?.text !== "view" || !/->\s*load$/.test(node.childForFieldName("object")?.text ?? "")) return null;
      name = "view";
    } else if (node.type === "function_call_expression") {
      if (node.childForFieldName("function")?.text !== "view") return null;
      name = "view";
    }
    if (!name) return null;
    const arg = node.childForFieldName("arguments")?.namedChildren.find((c) => c.type === "argument")?.namedChildren[0];
    if (!arg || (arg.type !== "string" && arg.type !== "encapsed_string")) return null;
    const view = arg.text.replace(/^['"]|['"]$/g, "").replace(/\.php$/, "");
    if (/^[\w/-]+$/.test(view)) return `ci-view:${view}`;
    // Laravel's `view('livewire.squad-list')` names a Blade template in dot notation
    // (a Livewire component's `render()` names its own view that way).
    return node.type === "function_call_expression" && /^[\w-]+(?:\.[\w-]+)+$/.test(view) ? `laravel-view:${view}` : null;
  },

  // `app(Mailer::class)->send()`, `$container->get(Mailer::class)->send()`,
  // `(new Mailer)->send()`: the receiver expression names its own type.
  // Where each argument comes from (a parameter, a request read), for `paramColumns`.
  argOriginsOf: phpArgOriginsOf,

  receiverTypeOf(node) {
    if (node.type !== "member_call_expression" && node.type !== "nullsafe_member_call_expression") return null;
    const obj = node.childForFieldName("object");
    if (
      !obj ||
      (obj.type !== "function_call_expression" &&
        obj.type !== "member_call_expression" &&
        obj.type !== "scoped_call_expression" &&
        obj.type !== "parenthesized_expression")
    ) {
      return null;
    }
    const looked = phpLocatorType(obj);
    if (!looked) return null;
    return looked.qualifier ? { type: looked.type, qualifier: looked.qualifier } : { type: looked.type };
  },

  // The nearest binding of a receiver's variable types it, never one further out (nearer-binding.ts).
  nearerReceiver: phpNearerReceiver,

  // `...$xs` unpacks any number; `f(...)` makes a closure of `f`, calling nothing.
  argCountOf(node) {
    const args = node.childForFieldName("arguments") ?? node.namedChildren.find((c) => c.type === "arguments");
    if (!args) return node.type === "object_creation_expression" ? 0 : null;
    let n = 0;
    for (const a of args.namedChildren) {
      if (a.type === "comment") continue;
      if (a.type !== "argument") return null;
      if (a.text.startsWith("...")) return null;
      n++;
    }
    return n;
  },
  noOverloads: true,
};
