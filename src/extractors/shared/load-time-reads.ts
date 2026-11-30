import type { Node } from "web-tree-sitter";

/** What a language says about its syntax tree so the shared walk can find the names read while a module loads. */
export interface LoadTimeSpec {
  /**
   * The children of `node` that are evaluated when the code around it runs. `undefined` means every named child;
   * `[]` means none (a function body, an import statement, a type). A function lists what runs when it is DEFINED
   * (decorators, Python default values), never its body.
   */
  children(node: Node): readonly Node[] | undefined;
  /** The functions and classes one top-level statement declares: their bodies run when the name is used at load time. */
  declarations(top: Node): ReadonlyArray<{ name: string; node: Node }>;
  /** Whether a node is a name that stands for a binding (`identifier`, `shorthand_property_identifier`). */
  isName(node: Node): boolean;
}

/**
 * The names a module READS while it loads: every name written outside the bodies of its functions, plus — to a fixpoint —
 * the whole body of each top-level function or class whose name is itself read there (`init()` at the top level runs
 * `init`'s body; `new Striker()` runs the class's methods). A name the module only mentions inside a function that
 * nothing runs at load is not in the set, so an import binding only such names cannot fail while the importer loads.
 * Shadowing is ignored, which errs toward reading more: the set may name a binding a local variable hides.
 */
export function loadTimeNames(root: Node, spec: LoadTimeSpec): Set<string> {
  const reads = new Set<string>();
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (spec.isName(node)) {
      reads.add(node.text);
      continue;
    }
    const kids = spec.children(node) ?? node.namedChildren;
    for (const k of kids) stack.push(k);
  }
  const pending = new Map<string, Node[]>();
  for (const top of root.namedChildren) {
    for (const d of spec.declarations(top)) {
      const list = pending.get(d.name);
      if (list) list.push(d.node);
      else pending.set(d.name, [d.node]);
    }
  }
  let changed = true;
  while (changed && pending.size > 0) {
    changed = false;
    for (const [name, nodes] of pending) {
      if (!reads.has(name)) continue;
      pending.delete(name);
      changed = true;
      const walk: Node[] = [...nodes];
      while (walk.length > 0) {
        const node = walk.pop()!;
        if (spec.isName(node)) reads.add(node.text);
        else for (const k of node.namedChildren) walk.push(k);
      }
    }
  }
  return reads;
}
