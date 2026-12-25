import type { ParsedStructure } from "../../../types/language-plugin.js";
import { getGrammarParser, readableTree, type TSNode } from "../../../parsers/parser-manager.js";
import { normalizeSource } from "../../../parsers/normalize-source.js";
import { parseText } from "../../../parsers/parse-text.js";

/**
 * A regex language's tree-sitter front end (`meta.treeSitter`): the registered grammar's parser, loaded once,
 * reading normalized source (so rows are the lines `splitLines` counts) and freeing each tree after `read`.
 * `respell` writes a file the grammar refuses with the valid spellings it cannot read written another way, names staying
 * on their line and column (null: nothing to rewrite); that text is read instead only when it parses without an error.
 */
export async function treeSitterReader(
  grammar: string,
  read: (root: TSNode, text: string) => ParsedStructure,
  respell?: (text: string) => string | null,
): Promise<(source: string) => ParsedStructure> {
  const parser = await getGrammarParser(grammar);
  return (source) => {
    let text = normalizeSource(source);
    let parsed = parseText(parser, text);
    if (!parsed) throw new Error(`tree-sitter-${grammar} returned no tree`);
    const respelled = parsed.rootNode.hasError ? respell?.(text) : null;
    if (respelled) {
      const second = parseText(parser, respelled);
      if (second && !second.rootNode.hasError) {
        parsed.delete();
        parsed = second;
        text = respelled;
      } else second?.delete();
    }
    const tree = readableTree(parsed, text, grammar);
    try {
      return read(tree.rootNode, text);
    } finally {
      tree.delete();
    }
  };
}

/** The ERROR and MISSING nodes of a tree; at least 1 when the root says it has an error. */
export function countSyntaxErrors(root: TSNode): number {
  if (!root.hasError) return 0;
  let count = 0;
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.isError || node.isMissing) {
      count++;
      continue;
    }
    if (!node.hasError) continue;
    for (let i = 0; i < node.childCount; i++) stack.push(node.child(i)!);
  }
  // A node can carry the flag with no error node under it; the file still did not parse cleanly.
  return Math.max(count, 1);
}
