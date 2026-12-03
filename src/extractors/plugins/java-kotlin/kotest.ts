import type { Node } from "web-tree-sitter";
import type { ClassInfo } from "../../../types/analysis.js";
import { unquoteTitle } from "../shared/test-title.js";

/**
 * Kotest specs: a test is a lambda handed to a registration call inside the spec class's constructor argument
 * (`class ClubSpec : FunSpec({ test("signs") { … } })`) or its `init { }` block, so no function declaration holds it. This reads
 * the registrations; `JavaKotlinExtractor` turns each lambda into a method of the spec named by its title path.
 */

/** Spec styles whose registrations are read. Any other supertype named `…Spec` counts only in a file importing `io.kotest`. */
const SPEC_STYLES: ReadonlySet<string> = new Set(["FunSpec", "StringSpec", "DescribeSpec", "BehaviorSpec", "ShouldSpec", "FreeSpec", "WordSpec", "ExpectSpec", "FeatureSpec"]);

/** Disabled (`x…`) and focused (`f…`) forms keep the registration what it is. */
const withPrefixes = (names: readonly string[]): string[] => names.flatMap((n) => [n, `x${n}`, `f${n}`, `x${n[0]!.toUpperCase()}${n.slice(1)}`]);
const CASES: ReadonlySet<string> = new Set(withPrefixes(["test", "it", "should", "then", "expect", "scenario", "Then"]).map((n) => n.toLowerCase()));
const SUITES: ReadonlySet<string> = new Set(withPrefixes(["context", "describe", "given", "when", "and", "feature"]).map((n) => n.toLowerCase()));
const HOOKS: ReadonlySet<string> = new Set(["beforespec", "afterspec", "beforetest", "aftertest", "beforeeach", "aftereach", "beforecontainer", "aftercontainer", "beforeany", "afterany"]);

export interface KotestRegistration {
  /** The whole registration (`test("x") { … }`): what a body read leaves out, as it is a function of its own. */
  node: Node;
  lambda: Node;
  kind: "suite" | "case" | "hook";
  title: string;
}

const bare = (name: string): string => name.replace(/`/g, "");

function lambdaOf(suffix: Node | undefined): Node | null {
  if (suffix?.type !== "call_suffix") return null;
  return suffix.children.find((c) => c.type === "annotated_lambda")?.children.find((c) => c.type === "lambda_literal") ?? null;
}

/** A title as written: a string without its quotes; null when the first argument is no string. */
function titleOf(arg: Node | undefined): string | null {
  const str = arg?.type === "value_argument" ? arg.namedChildren.find((c) => c.type === "string_literal") : arg;
  if (str?.type !== "string_literal") return null;
  return unquoteTitle(str.text);
}

/** The registration a node is: `test("x") { }`, `"x" { }` (StringSpec), `beforeTest { }`; null for any other node. */
export function kotestRegistration(node: Node): KotestRegistration | null {
  if (node.type !== "call_expression") return null;
  const [head, suffix] = [node.children[0], node.children[1]];
  const lambda = lambdaOf(suffix);
  if (!head || !lambda) return null;
  if (head.type === "string_literal") {
    const title = titleOf(head);
    return title ? { node, lambda, kind: "case", title } : null;
  }
  if (head.type === "simple_identifier") {
    // `beforeTest { }`: a hook is named for its kind.
    const name = bare(head.text);
    return HOOKS.has(name.toLowerCase()) ? { node, lambda, kind: "hook", title: name } : null;
  }
  if (head.type !== "call_expression" || head.children.length !== 2) return null;
  const callee = head.children[0];
  const args = head.children[1]?.type === "call_suffix" ? head.children[1].children.find((c) => c.type === "value_arguments") : null;
  if (callee?.type !== "simple_identifier" || !args) return null;
  const name = bare(callee.text).toLowerCase();
  const kind = CASES.has(name) ? "case" : SUITES.has(name) ? "suite" : null;
  const title = kind ? titleOf(args.namedChildren[0]) : null;
  return kind && title ? { node, lambda, kind, title } : null;
}

/** The lambdas and blocks that hold a spec's registrations: the style's constructor argument and every `init { }`; null for a class that is no spec. */
export function kotestSpecBodies(cls: Node, fileText: () => string): Node[] | null {
  if (cls.type !== "class_declaration") return null;
  const bodies: Node[] = [];
  let spec = false;
  for (const delegation of cls.children) {
    if (delegation.type !== "delegation_specifier") continue;
    const ctor = delegation.children.find((c) => c.type === "constructor_invocation");
    const name = ctor?.children.find((c) => c.type === "user_type")?.text.split("<")[0]?.trim();
    if (!ctor || !name) continue;
    if (!SPEC_STYLES.has(name) && !(name.endsWith("Spec") && fileText().includes("io.kotest"))) continue;
    spec = true;
    const lambda = ctor.children.find((c) => c.type === "value_arguments")?.namedChildren.find((a) => a.type === "value_argument")?.namedChildren.find((c) => c.type === "lambda_literal");
    if (lambda) bodies.push(lambda);
  }
  if (!spec) return null;
  for (const m of cls.children.find((c) => c.type === "class_body")?.children ?? []) if (m.type === "anonymous_initializer") bodies.push(m);
  return bodies;
}

/** Every registration under a body, at any nesting, with the suites around it: a registration's own lambda is entered, never read as part of its parent. */
export function kotestRegistrations(body: Node): Array<KotestRegistration & { suites: KotestRegistration[] }> {
  const out: Array<KotestRegistration & { suites: KotestRegistration[] }> = [];
  const visit = (node: Node, suites: KotestRegistration[]): void => {
    for (const child of node.namedChildren) {
      const reg = kotestRegistration(child);
      if (!reg) {
        visit(child, suites);
        continue;
      }
      out.push({ ...reg, suites });
      visit(reg.lambda, reg.kind === "suite" ? [...suites, reg] : suites);
    }
  };
  visit(body, []);
  return out;
}

/**
 * In a test file, the classes beside a Kotest spec (a fake the cases drive, a helper the suites call) stand for it: a marked file
 * credits only its marked cases and hooks, so their methods are hooks of the first spec, which its cases run through.
 */
export function kotestSupportHooks(classes: readonly ClassInfo[]): void {
  const specs = classes.filter((c) => c.methods.some((m) => m.name === "constructor" && m.testCase?.kind === "hook"));
  if (!specs.length) return;
  for (const cls of classes) {
    if (specs.includes(cls) || cls.methods.some((m) => m.testCase)) continue;
    for (const m of cls.methods) if (!m.synthetic) m.testCase = { title: m.name, path: [specs[0]!.name], kind: "hook" };
  }
}
