import type { TSNode } from "../../../parsers/parser-manager.js";
import type { ParsedFunctionSpan } from "../../../types/language-plugin.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { unquoteTitle } from "../shared/test-title.js";

/**
 * ScalaTest's registrations. A test is a block handed to a registration written as an infix call (`"a club" should "sign" in { … }`,
 * `"signs" in { … }`, `"a club" - { … }`) or a call (`test("signs") { … }`, `it("signs") { … }`), inside the body of a class extending
 * one of the styles — no `def` holds it, so without this its calls belong to no function. Each case and hook becomes a function span
 * named by its title path with the calls of its own block; a suite (`describe`, `when`, `-`) only adds to the path.
 */

/** `AnyFlatSpec`, `AsyncWordSpec`, `FunSuite`, `AnyFreeSpecLike`…: the styles' class and trait names. */
const STYLE = /^(?:Any|Async)?(?:Flat|Word|Fun|Free|Feature|Prop)(?:Spec|Suite)(?:Like)?$/;

const CASE_CALLS: ReadonlySet<string> = new Set(["test", "it", "they", "ignore", "property", "scenario"]);
const SUITE_CALLS: ReadonlySet<string> = new Set(["describe", "feature"]);
const HOOK_CALLS: ReadonlySet<string> = new Set(["before", "after", "beforeEach", "afterEach", "beforeAll", "afterAll"]);
/** `"a club" should "sign" in { … }`: what ends the head of a case, `ignore` being the disabled twin. */
const CASE_OPS: ReadonlySet<string> = new Set(["in", "ignore", "is"]);
/** `"a club" when { … }`, `"a club" - { … }`: what opens a suite. */
const SUITE_OPS: ReadonlySet<string> = new Set(["when", "should", "must", "can", "which", "that", "-"]);
const VERBS: ReadonlySet<string> = new Set(["should", "must", "can"]);

export interface ScalaTestBlock {
  kind: "suite" | "case" | "hook";
  /** The registration's own title (a hook: its name); a suite's is also what the path of those below it holds. */
  title: string;
  block: TSNode;
  /** The subject a following `it should "…"` continues: set by `"a club" should "…" in` and `"a club" should { … }`. */
  subject?: string;
}

const isBlock = (n: TSNode | null | undefined): n is TSNode => n?.type === "block";

/** A plain string literal's text without its quotes; null for an interpolated one or any other node. */
function stringOf(node: TSNode | null | undefined): string | null {
  if (node?.type !== "string") return null;
  return unquoteTitle(node.text);
}

/** The title and subject of a case's head: `"a club" should "sign"`, `it should "sign"`, `"signs"`, any of them `taggedAs Slow`. */
function caseHead(head: TSNode, subject: string | undefined): { title: string; subject?: string } | null {
  let at: TSNode | null = head;
  while (at?.type === "infix_expression" && at.namedChild(1)?.text === "taggedAs") at = at.namedChild(0);
  const plain = stringOf(at);
  if (plain) return { title: plain };
  if (at?.type !== "infix_expression") return null;
  const [left, op, right] = [at.namedChild(0), at.namedChild(1)?.text ?? "", at.namedChild(2)];
  const what = stringOf(right);
  if (!what || !VERBS.has(op)) return null;
  const own = stringOf(left);
  // A subject-less `it` (a FlatSpec opening with `it should …`) is named by the word itself.
  const who = own ?? (left?.type === "identifier" && (left.text === "it" || left.text === "they") ? subject ?? left.text : null);
  return who ? { title: `${who} ${op} ${what}`, subject: who } : null;
}

/** The registration a statement is, or null: the block it runs, what it is and its title. */
export function scalaTestBlock(node: TSNode, subject?: string): ScalaTestBlock | null {
  if (node.type === "infix_expression") {
    const [left, opNode, right] = [node.namedChild(0), node.namedChild(1), node.namedChild(2)];
    const op = opNode?.text ?? "";
    if (!left || !isBlock(right)) return null;
    if (CASE_OPS.has(op)) {
      const head = caseHead(left, subject);
      return head ? { kind: "case", block: right, ...head } : null;
    }
    const who = stringOf(left);
    if (who && SUITE_OPS.has(op)) return { kind: "suite", block: right, title: op === "-" ? who : `${who} ${op}`, ...(VERBS.has(op) ? { subject: who } : {}) };
    return null;
  }
  if (node.type !== "call_expression" || node.namedChildCount !== 2) return null;
  const [callee, block] = [node.namedChild(0)!, node.namedChild(1)];
  if (!isBlock(block)) return null;
  // `before { … }`: a hook is named for its kind.
  if (callee.type === "identifier") return HOOK_CALLS.has(callee.text) ? { kind: "hook", title: callee.text, block } : null;
  if (callee.type !== "call_expression" || callee.namedChild(0)?.type !== "identifier") return null;
  const name = callee.namedChild(0)!.text;
  const kind = CASE_CALLS.has(name) ? "case" : SUITE_CALLS.has(name) ? "suite" : null;
  const title = kind ? stringOf(callee.namedChild(1)?.namedChild(0)) : null;
  return kind && title ? { kind, block, title } : null;
}

/** Whether a class header (`extends AnyFlatSpec with Matchers`) names one of ScalaTest's styles. */
export function extendsScalaTestStyle(cls: TSNode): boolean {
  const clause = cls.namedChildren.find((c) => c.type === "extends_clause");
  return !!clause && clause.namedChildren.some((c) => {
    const type = c.type === "generic_type" ? c.childForFieldName("type") : c;
    return !!type && STYLE.test(type.text.slice(type.text.lastIndexOf(".") + 1));
  });
}

/** One registration as a function span, with the calls of its own block. */
export interface ScalaTestSpan {
  span: Omit<ParsedFunctionSpan, "calls">;
  calls: PatternCallName[];
}

/**
 * The function spans of a spec class's registrations, at any nesting, each with the calls of its own block (`read` collects them,
 * leaving out the registrations below — `isRegistration` — which are spans of their own). Each span's `testCase` names the suite path from the class.
 */
export function scalaTestSpans(
  cls: TSNode,
  className: string,
  read: (block: TSNode, skip: (n: TSNode) => boolean) => PatternCallName[],
): ScalaTestSpan[] {
  const body = cls.namedChildren.find((c) => c.type === "template_body");
  if (!body) return [];
  const out: ScalaTestSpan[] = [];
  const isRegistration = (n: TSNode): boolean => scalaTestBlock(n, "it") !== null;
  const visit = (parent: TSNode, titles: string[]): void => {
    let subject: string | undefined;
    for (const node of parent.namedChildren) {
      // `behavior of "a club"` names the subject the `it should …` cases below it continue.
      if (node.type === "infix_expression" && node.namedChild(0)?.text === "behavior" && node.namedChild(1)?.text === "of") subject = stringOf(node.namedChild(2)) ?? subject;
      const found = scalaTestBlock(node, subject);
      // A statement that registers nothing may still hold registrations (`locally { … }`): none are read there.
      if (!found) continue;
      if (found.subject) subject = found.subject;
      if (found.kind === "suite") {
        visit(found.block, [...titles, found.title]);
        continue;
      }
      out.push({
        span: {
          name: [...titles, found.title].join(" › ").replace(/::/g, ":"),
          line: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          owner: className,
          testCase: { title: found.title, path: [className, ...titles], kind: found.kind },
        },
        calls: read(found.block, isRegistration),
      });
    }
  };
  visit(body, []);
  return out;
}
