/**
 * Walks over a syntax tree that keep the nodes still to come in a list of their own.
 *
 * A walk that calls itself for each level ends with the stack of its thread at some hundred to some thousand levels, and the
 * file it reads is lost. A chain of calls or a union of names written by a program is as deep as it is long.
 */
import type { Node } from "web-tree-sitter";

/** The answer of a visitor for a node that is not gone into. */
export const SKIP: unique symbol = Symbol("skip");

/** Visits `root` and what stands below it in document order; below a node that `visit` answers `SKIP` for, nothing. */
export function walkNodes(root: Node, visit: (node: Node) => typeof SKIP | void): void {
  const open: Node[] = [root];
  for (let node = open.pop(); node; node = open.pop()) {
    if (visit(node) !== SKIP) pushReversed(open, node.children);
  }
}

/** `walkNodes` over the named nodes alone. */
export function walkNamedNodes(root: Node, visit: (node: Node) => typeof SKIP | void): void {
  const open: Node[] = [root];
  for (let node = open.pop(); node; node = open.pop()) {
    if (visit(node) !== SKIP) pushReversed(open, node.namedChildren);
  }
}

/**
 * `walkNodes` with something handed down: `visit` gets what stands for the node and answers what stands for its children;
 * with `named`, over the named nodes alone.
 */
export function walkNodesWith<T>(root: Node, given: T, visit: (node: Node, given: T) => T | typeof SKIP, named = false): void {
  const open: Node[] = [root];
  const handed: T[] = [given];
  for (let node = open.pop(); node; node = open.pop()) {
    const below = visit(node, handed.pop()!);
    if (below === SKIP) continue;
    const children = named ? node.namedChildren : node.children;
    for (let i = children.length - 1; i >= 0; i--) {
      open.push(children[i]!);
      handed.push(below);
    }
  }
}

/** Puts `nodes` on the list so that the first one is taken next. */
export function pushReversed(open: unknown[], nodes: readonly Node[]): void {
  for (let i = nodes.length - 1; i >= 0; i--) open.push(nodes[i]!);
}
