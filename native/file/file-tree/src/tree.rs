//! A tree as one list of its nodes in the order of the text, a parent before its children (`src/parsers/flat-tree.ts`).
//!
//! A step in the runtime's own tree sums up lengths on its way; here it reads a number. Kinds and fields are the numbers the
//! grammar gives them: a name is no more than what a language calls its constant.

use tree_sitter::TreeCursor;

use crate::offsets::Offsets;

const NONE: u32 = u32::MAX;
const NAMED: u16 = 1;
const MISSING: u16 = 2;
const ERROR: u16 = 4;
const HAS_ERROR: u16 = 8;

struct Entry {
    start: u32,
    end: u32,
    row: u32,
    end_row: u32,
    parent: u32,
    /// The entry behind the last one below this.
    next: u32,
    kind: u16,
    field: u16,
    flags: u16,
}

/// The tree of a text. The positions are bytes of the text.
pub struct Tree<'t> {
    text: &'t str,
    entries: Vec<Entry>,
}

impl<'t> Tree<'t> {
    pub(crate) fn copy(tree: &tree_sitter::Tree, text: &'t str, offsets: &Offsets) -> Self {
        let mut entries = Vec::with_capacity(tree.root_node().descendant_count());
        let mut cursor = tree.walk();
        let mut parent = NONE;
        loop {
            let at = entries.len() as u32;
            entries.push(entry(&cursor, parent, offsets));
            if cursor.goto_first_child() {
                parent = at;
                continue;
            }
            entries[at as usize].next = at + 1;
            while !cursor.goto_next_sibling() {
                if !cursor.goto_parent() {
                    return Tree { text, entries };
                }
                let end = entries.len() as u32;
                let done = &mut entries[parent as usize];
                done.next = end;
                parent = done.parent;
            }
        }
    }

    pub fn root(&self) -> Node<'_> {
        Node { tree: self, index: 0 }
    }

    /// Whether the text is not all as the grammar has it.
    pub fn has_error(&self) -> bool {
        self.root().has_error()
    }

    /// The nodes in the order of the text.
    pub fn nodes(&self) -> impl Iterator<Item = Node<'_>> {
        self.root().and_below()
    }
}

fn entry(cursor: &TreeCursor, parent: u32, offsets: &Offsets) -> Entry {
    let node = cursor.node();
    let flag = |is: bool, flag: u16| if is { flag } else { 0 };
    Entry {
        start: offsets.of(node.start_byte()),
        end: offsets.of(node.end_byte()),
        row: node.start_position().row as u32,
        end_row: node.end_position().row as u32,
        parent,
        next: NONE,
        kind: node.kind_id(),
        field: cursor.field_id().map_or(0, u16::from),
        flags: flag(node.is_named(), NAMED) | flag(node.is_missing(), MISSING) | flag(node.is_error(), ERROR) | flag(node.has_error(), HAS_ERROR),
    }
}

/// A node of a tree.
#[derive(Clone, Copy)]
pub struct Node<'t> {
    tree: &'t Tree<'t>,
    index: u32,
}

impl PartialEq for Node<'_> {
    /// Whether both are the same node of one tree.
    fn eq(&self, other: &Self) -> bool {
        self.index == other.index && std::ptr::eq(self.tree, other.tree)
    }
}

impl<'t> Node<'t> {
    fn entry(self) -> &'t Entry {
        &self.tree.entries[self.index as usize]
    }

    fn at(self, index: u32) -> Self {
        Node { tree: self.tree, index }
    }

    pub fn kind(self) -> u16 {
        self.entry().kind
    }

    /// What it is to its parent, 0 for nothing the grammar has a word for.
    pub fn field(self) -> u16 {
        self.entry().field
    }

    pub fn start(self) -> usize {
        self.entry().start as usize
    }

    pub fn end(self) -> usize {
        self.entry().end as usize
    }

    /// The line it begins in, from 0.
    pub fn row(self) -> usize {
        self.entry().row as usize
    }

    /// The line it ends in, from 0.
    pub fn end_row(self) -> usize {
        self.entry().end_row as usize
    }

    pub fn text(self) -> &'t str {
        &self.tree.text[self.start()..self.end()]
    }

    /// Whether it is a node of a rule, and no sign or word the grammar only quotes.
    pub fn is_named(self) -> bool {
        self.entry().flags & NAMED != 0
    }

    /// Whether the text lacks it, and the parser put it there.
    pub fn is_missing(self) -> bool {
        self.entry().flags & MISSING != 0
    }

    /// Whether it holds what the grammar has no rule for.
    pub fn is_error(self) -> bool {
        self.entry().flags & ERROR != 0
    }

    /// Whether it or a node below it is an error or missing.
    pub fn has_error(self) -> bool {
        self.entry().flags & HAS_ERROR != 0
    }

    pub fn parent(self) -> Option<Node<'t>> {
        let parent = self.entry().parent;
        (parent != NONE).then(|| self.at(parent))
    }

    pub fn children(self) -> Children<'t> {
        Children { next: self.at(self.index + 1), end: self.entry().next }
    }

    pub fn named_children(self) -> impl Iterator<Item = Node<'t>> {
        self.children().filter(|child| child.is_named())
    }

    /// The first child of this field. An error has none, as in the runtime.
    pub fn child(self, field: u16) -> Option<Node<'t>> {
        if self.is_error() {
            return None;
        }
        self.children().find(|child| child.field() == field)
    }

    /// The node and all below it, in the order of the text.
    pub fn and_below(self) -> impl Iterator<Item = Node<'t>> {
        (self.index..self.entry().next).map(move |index| self.at(index))
    }
}

/// The children of a node, one after the other.
pub struct Children<'t> {
    next: Node<'t>,
    end: u32,
}

impl<'t> Iterator for Children<'t> {
    type Item = Node<'t>;

    fn next(&mut self) -> Option<Node<'t>> {
        if self.next.index == self.end {
            return None;
        }
        let child = self.next;
        self.next = child.at(child.entry().next);
        Some(child)
    }
}
