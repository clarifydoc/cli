import { describe, expect, it } from "vitest";
import "../registry.js"; // side effect: registers the grammars
import { parseSource } from "../../parsers/parser-manager.js";
import { SKIP, walkNamedNodes, walkNodes, walkNodesWith } from "./tree-walk.js";

const rootOf = async (text: string) => (await parseSource(text, "typescript", "club.ts")).rootNode;

describe("a walk over a tree", () => {
  it("visits a node before what stands below it, in the order of the text", async () => {
    const seen: string[] = [];
    walkNamedNodes(await rootOf("kick(ball, goal); pass();"), (node) => void seen.push(node.type));
    expect(seen).toEqual(["program", "expression_statement", "call_expression", "identifier", "arguments", "identifier", "identifier", "expression_statement", "call_expression", "identifier", "arguments"]);
  });

  it("visits the signs as well, where they are asked for", async () => {
    const seen: string[] = [];
    walkNodes(await rootOf("kick(ball)"), (node) => void (node.childCount || seen.push(node.text)));
    expect(seen).toEqual(["kick", "(", "ball", ")"]);
  });

  it("leaves out what stands below a node that is skipped, and goes on behind it", async () => {
    const seen: string[] = [];
    walkNamedNodes(await rootOf("kick(ball); pass;"), (node) => {
      if (node.type === "call_expression") return SKIP;
      if (node.type === "identifier") seen.push(node.text);
    });
    expect(seen).toEqual(["pass"]);
  });

  it("hands down what the visitor answers for the node above", async () => {
    const seen: string[] = [];
    walkNodesWith(await rootOf("{ kick; { pass; } } goal;"), 0, (node, depth) => {
      if (node.type === "identifier") seen.push(`${node.text} ${depth}`);
      return node.type === "statement_block" ? depth + 1 : depth;
    }, true);
    expect(seen).toEqual(["kick 1", "pass 2", "goal 0"]);
  });

  it("has an end at 50,000 levels", async () => {
    let levels = 0;
    walkNodes(await rootOf(`${"(".repeat(50_000)}1${")".repeat(50_000)}`), (node) => void (node.type === "parenthesized_expression" && levels++));
    expect(levels).toBe(50_000);
  });
});
