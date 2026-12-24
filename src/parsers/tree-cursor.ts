import type { Tree, TreeCursor } from "web-tree-sitter";

/**
 * The cursor `flattenTree` walks a tree with: the runtime's own exported functions, called without web-tree-sitter's
 * `TreeCursor` around them.
 *
 * The runtime keeps a cursor's state in one fixed transfer buffer. `TreeCursor` writes its four handles there before
 * each call and reads them back after each move, so that several cursors can take turns: more than half of a copy's
 * time. One walk with nothing else in between leaves the state where it is.
 */
export interface CursorCalls<C> {
  /** A cursor on the tree's root; no other tree or node may be asked before `close`. */
  open(tree: Tree): C;
  typeId(cursor: C): number;
  fieldId(cursor: C): number;
  start(cursor: C): number;
  end(cursor: C): number;
  /** 1 or true when it is so, as is every answer below. */
  isNamed(cursor: C): number | boolean;
  isMissing(cursor: C): number | boolean;
  firstChild(cursor: C): number | boolean;
  nextSibling(cursor: C): number | boolean;
  parent(cursor: C): number | boolean;
  close(cursor: C): void;
}

/** The same walk over web-tree-sitter's own cursor, for a runtime that does not export what `rawCalls` needs. */
export const publicCalls: CursorCalls<TreeCursor> = {
  open: (tree) => tree.walk(),
  typeId: (c) => c.nodeTypeId,
  fieldId: (c) => c.currentFieldId,
  start: (c) => c.startIndex,
  end: (c) => c.endIndex,
  isNamed: (c) => c.nodeIsNamed,
  isMissing: (c) => c.nodeIsMissing,
  firstChild: (c) => c.gotoFirstChild(),
  nextSibling: (c) => c.gotoNextSibling(),
  parent: (c) => c.gotoParent(),
  close: (c) => c.delete(),
};

/** The calls over the runtime's exports, each taking the tree's address; null when one of them is not there. */
export function rawCalls(exports: WebAssembly.Exports): CursorCalls<number> | null {
  let complete = true;
  const call = (name: string): ((tree: number) => number) => {
    const found = exports[name];
    if (typeof found !== "function") complete = false;
    return found as (tree: number) => number;
  };
  // Writes the root node to the transfer buffer, where the new cursor reads its start.
  const rootNode = call("ts_tree_root_node_wasm");
  const newCursor = call("ts_tree_cursor_new_wasm");
  const calls: CursorCalls<number> = {
    open: (tree) => {
      const address = (tree as unknown as { 0: number })[0];
      rootNode(address);
      newCursor(address);
      return address;
    },
    typeId: call("ts_tree_cursor_current_node_type_id_wasm"),
    fieldId: call("ts_tree_cursor_current_field_id_wasm"),
    start: call("ts_tree_cursor_start_index_wasm"),
    end: call("ts_tree_cursor_end_index_wasm"),
    isNamed: call("ts_tree_cursor_current_node_is_named_wasm"),
    isMissing: call("ts_tree_cursor_current_node_is_missing_wasm"),
    firstChild: call("ts_tree_cursor_goto_first_child_wasm"),
    nextSibling: call("ts_tree_cursor_goto_next_sibling_wasm"),
    parent: call("ts_tree_cursor_goto_parent_wasm"),
    close: call("ts_tree_cursor_delete_wasm"),
  };
  return complete ? calls : null;
}

let current: CursorCalls<unknown> = publicCalls;

/** The calls of the runtime that is loaded. */
export function cursorCalls(): CursorCalls<unknown> {
  return current;
}

/** Called with each instance of the runtime, before a tree is parsed with it. */
export function useRuntime(exports: WebAssembly.Exports): void {
  current = rawCalls(exports) ?? publicCalls;
}
