import type { Node } from "web-tree-sitter";
import { stripQuotes } from "../../shared/node-helpers.js";

/**
 * A JS/TS expression rendered as a URL string with `${…}` holes for what is
 * not literal — the notation api-call targets already use:
 *
 *     environment.apiUrl + 'league-plus-audit/'   → ${environment.apiUrl}league-plus-audit/
 *     `${this.baseUrl}${this.resourceName}/`       → ${this.baseUrl}${this.resourceName}/
 *     import.meta.env.VITE_API ?? '/api'          → /api
 *
 * Holes keep their source text so a project pass can still resolve them (a
 * field, an imported constant). Null for anything that is not string-shaped:
 * a call, an object, arithmetic.
 *
 * A template literal nested inside a `${}` hole is spliced into the outer URL (see `rebuiltTemplate` in
 * data-sources.ts), so the outer holes stay readable for the route join.
 */
export function renderUrlExpr(node: Node | null): string | null {
  // A sum of many parts is as deep as it is long, so what is left to read waits in a list.
  const steps: Step[] = [{ read: node }];
  const parts: Part[] = [];
  while (steps.length > 0) {
    const step = steps.pop()!;
    if ("read" in step) {
      const part = readPart(step.read, steps);
      if (part) parts.push(part);
    } else if ("text" in step) parts.push({ text: step.text, literal: false });
    else if (step.join === "wrapped") parts.push({ text: parts.pop()!.text, literal: false });
    else if (step.join === "sum") {
      const right = parts.pop()!;
      parts.push(sum(parts.pop()!, right));
    } else {
      const pieces = parts.splice(parts.length - step.join);
      parts.push({ text: pieces.some((p) => p.text === null) ? null : pieces.map((p) => p.text).join(""), literal: true });
    }
  }
  return parts[0]!.text;
}

/** What an expression gives: its text, and whether a string stands in the sum itself. */
interface Part {
  text: string | null;
  literal: boolean;
}

/** An expression to read, a text, or how to join the parts before: what stands in parentheses, a sum, so many pieces of a template. */
type Step = { read: Node | null } | { text: string } | { join: "wrapped" | "sum" | number };

const NO_PART: Part = { text: null, literal: false };

/** The part an expression is; null when it is put together from the steps added. */
function readPart(node: Node | null, steps: Step[]): Part | null {
  if (!node) return NO_PART;
  switch (node.type) {
    case "parenthesized_expression":
    case "as_expression":
    case "satisfies_expression":
    case "non_null_expression":
      steps.push({ join: "wrapped" }, { read: node.namedChild(0) });
      return null;
    case "string":
      return { text: stripQuotes(node.text), literal: true };
    case "template_string": {
      const pieces: Step[] = [];
      for (const part of node.children) {
        if (part.type === "`") continue;
        if (part.type !== "template_substitution") {
          pieces.push({ text: part.text });
          continue;
        }
        // A nested template (or string) in the hole is spliced in place so outer
        // holes stay readable: `` `/api/${`clubs/${id}`}` `` → `/api/clubs/${id}`.
        const inner = part.namedChild(0);
        pieces.push(inner?.type === "template_string" || inner?.type === "string" ? { read: inner } : { text: `\${${inner?.text ?? ""}}` });
      }
      steps.push({ join: pieces.length });
      for (const piece of pieces.reverse()) steps.push(piece);
      return null;
    }
    case "identifier":
    case "member_expression":
      return { text: `\${${node.text.replace(/\s+/g, "")}}`, literal: false };
    case "binary_expression": {
      const op = node.childForFieldName("operator")?.text;
      const right = node.childForFieldName("right");
      // The env-default idiom: `import.meta.env.X ?? '/path'` is `/path` in source.
      if (op === "??" || op === "||") return right?.type === "string" ? { text: stripQuotes(right.text), literal: true } : NO_PART;
      if (op !== "+") return NO_PART;
      steps.push({ join: "sum" }, { read: right }, { read: node.childForFieldName("left") });
      return null;
    }
    default:
      return NO_PART;
  }
}

/** `a + b` is a URL only when some piece is literal text. */
function sum(left: Part, right: Part): Part {
  const literal = left.literal || right.literal;
  const [l, r] = [left.text, right.text];
  if (l === null || r === null) return { text: null, literal };
  return { text: !literal && /\$\{[^}]*\}$/.test(l) && /^\$\{[^}]*\}/.test(r) ? null : l + r, literal };
}
