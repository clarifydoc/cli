import type { Node } from "web-tree-sitter";

/** How a language binds names inside a function, for `nearerBinder`; `N` is the parser's node, a tree-sitter one unless said. */
export interface BinderRules<B, N = Node> {
  /** A node's type and the node around it, for a parser whose nodes state them another way than tree-sitter's. */
  tree?: { typeOf(node: N): string; parentOf(node: N): N | null };
  /** The nodes with a parameter list of their own that a symbol can be; the outermost one around a site ends the search. */
  functions: ReadonlySet<string>;
  /** What `scope` binds `name` to for code inside its child `from`; null where it does not bind it. */
  bindingAt(scope: N, from: N, name: string): B | null;
  /** Scopes whose binding also counts as the nearer one over a member of the class around them, for a language whose bodies read members by the bare name. */
  hidesMembers?: ReadonlySet<string>;
  /** Whether `scope` is a class that declares the member `name`. */
  declaresMember?(scope: N, name: string): boolean;
  /**
   * Whether the function `scope` binds `name` in more than one place, one a block the site is not in included: for a language
   * whose locals are read by name for the whole function, where the block's own would answer after it closed.
   */
  bindsAgain?(scope: N, name: string): boolean;
}

const TREE_SITTER = { typeOf: (node: Node): string => node.type, parentOf: (node: Node): Node | null => node.parent };

/**
 * The binding of `name` nearest to `site`, where another one of the same function stands further out (a lambda's parameter
 * over the function's own): null where the site reads the only binding, or none. Read from the site upward, so a scope
 * already closed is never the nearest (`BinderRules.bindsAgain`).
 */
export function nearerBinder<B, N = Node>(site: N, name: string, rules: BinderRules<B, N>): B | null {
  const { typeOf, parentOf } = rules.tree ?? (TREE_SITTER as unknown as NonNullable<BinderRules<B, N>["tree"]>);
  let nearest: B | null = null;
  let nearestScope = "";
  let seen = 0;
  /** The bindings met up to and including the last function: those of a class around it are not the function's. */
  let inFunction = 0;
  for (let from = site, scope = parentOf(site); scope; from = scope, scope = parentOf(scope)) {
    const binding = rules.bindingAt(scope, from, name);
    if (binding !== null) {
      if (seen++ === 0) {
        nearest = binding;
        nearestScope = typeOf(scope);
      }
    } else if (seen < 2 && rules.declaresMember?.(scope, name)) {
      // A member of a class the function builds (`new Ledger { val club = …; def close() = club.rest() }`) is the nearest itself.
      if (seen === 0) return null;
      if (rules.hidesMembers?.has(nearestScope)) return nearest;
    }
    if (rules.functions.has(typeOf(scope))) {
      inFunction = seen;
      if (seen === 1 && rules.bindsAgain?.(scope, name)) return nearest;
    }
    if (inFunction > 1) return nearest;
  }
  return null;
}

/**
 * Whether the name `from` starts with (`club` of `club.squad`) reads at `site` what the function's own binding of it holds: `self`,
 * the language's word for the instance, always does, a name some nearer scope binds does not. Only then is `from` a source the linker types.
 */
export function headIsFree<B>(site: Node, from: string, self: string, rules: BinderRules<B>): boolean {
  const head = /^\w+/.exec(from)?.[0];
  return !!head && (head === self || nearerBinder(site, head, rules) === null);
}

/** The name a dotted call's receiver starts with (`club` of `club?.coach.rest`); null where it is no plain name. */
export function receiverHead(callName: string): string | null {
  let end = callName.indexOf(".");
  while (end > 0 && "?!".includes(callName[end - 1]!)) end--;
  const head = callName.slice(0, end);
  return /^[A-Za-z_$][\w$]*$/.test(head) && head !== "this" && head !== "super" ? head : null;
}

/** One declaration a block holds: from where on it binds, and its node. */
interface Declared {
  from: number;
  node: Node;
}
const counts = new WeakMap<object, Map<number, Map<string, number>>>();

/** Whether the nodes inside `fn` bind `name` more than once, `names` saying what each one binds; `fn` is read once per tree. */
export function bindsTwice(fn: Node, name: string, names: (node: Node) => Iterable<string>): boolean {
  let ofTree = counts.get(fn.tree);
  if (!ofTree) counts.set(fn.tree, (ofTree = new Map()));
  let held = ofTree.get(fn.id);
  if (!held) {
    ofTree.set(fn.id, (held = new Map()));
    const stack = [fn];
    while (stack.length > 0) {
      const node = stack.pop()!;
      for (const n of names(node)) held.set(n, (held.get(n) ?? 0) + 1);
      stack.push(...node.namedChildren);
    }
  }
  return (held.get(name) ?? 0) > 1;
}

const blocks = new WeakMap<object, Map<number, Map<string, Declared[]>>>();

/**
 * The last declaration of `name` among the children of `block` that stand before `from` (all of them without one); null for none. `names` says what
 * a child declares; a block's children are read once per tree, so a long block costs its length once.
 */
export function declaredBefore(block: Node, from: Node | null, name: string, names: (child: Node) => Iterable<string>): Node | null {
  let ofTree = blocks.get(block.tree);
  if (!ofTree) blocks.set(block.tree, (ofTree = new Map()));
  let held = ofTree.get(block.id);
  if (!held) {
    ofTree.set(block.id, (held = new Map()));
    for (const child of block.namedChildren) for (const n of names(child)) {
      const list = held.get(n) ?? [];
      if (list.length === 0) held.set(n, list);
      list.push({ from: child.endIndex, node: child });
    }
  }
  const list = held.get(name);
  if (!list) return null;
  for (let i = list.length - 1; i >= 0; i--) if (!from || list[i]!.from <= from.startIndex) return list[i]!.node;
  return null;
}
