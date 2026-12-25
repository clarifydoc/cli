//! A tree-sitter tree as a reader walks it: kinds by name, children without comments, fields, text and positions.

use crate::grammar::grammar;
use crate::lookup::LookupMap;
use std::cell::RefCell;
use tree_sitter::{Node, TreeCursor};

pub trait Kind {
    /// The node's kind, as `Node::kind` names it.
    fn k(&self) -> &'static str;
}

impl Kind for Node<'_> {
    #[inline]
    fn k(&self) -> &'static str {
        grammar().kinds[self.kind_id() as usize]
    }
}

thread_local! {
    /// One cursor for every child listing: `Node::walk` allocates its stack on each call. It is reset to the node
    /// listed before each use, so the tree it pointed into last is never read.
    static CURSOR: RefCell<Option<TreeCursor<'static>>> = const { RefCell::new(None) };
}

/// `f` over a cursor reset to `n`; `f` must not list children itself.
fn with_cursor<'t, R>(n: Node<'t>, f: impl FnOnce(&mut TreeCursor<'t>) -> R) -> R {
    CURSOR.with(|slot| {
        let mut slot = slot.borrow_mut();
        // SAFETY: the types differ only in lifetime, and the cursor is reset to `n` before it is read.
        let cursor: &mut TreeCursor<'static> = slot.get_or_insert_with(|| unsafe { std::mem::transmute::<TreeCursor<'t>, TreeCursor<'static>>(n.walk()) });
        let cursor: &mut TreeCursor<'t> = unsafe { std::mem::transmute::<&mut TreeCursor<'static>, &mut TreeCursor<'t>>(cursor) };
        cursor.reset(n);
        f(cursor)
    })
}

/// A multiply-and-rotate hasher for node ids (pointers): the walks look children up far more often than SipHash pays for.
#[derive(Default)]
struct IdHasher(u64);

impl std::hash::Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.write_u64(u64::from(*b));
        }
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64);
    }
}

type IdMap<V> = LookupMap<usize, V, std::hash::BuildHasherDefault<IdHasher>>;

/// Every child list read in the file being read: node id → its range in `nodes`. The walks list each node's children
/// many times over, and a cursor steps through hidden nodes on every listing.
#[derive(Default)]
struct ChildCache {
    ranges: IdMap<(u32, u32)>,
    nodes: Vec<Node<'static>>,
}

thread_local! {
    static CHILDREN: RefCell<ChildCache> = RefCell::new(ChildCache::default());
}

/// Forgets the child lists of the last file: its node ids may be reused by the next tree.
pub(crate) fn clear_children() {
    CHILDREN.with(|c| {
        let mut c = c.borrow_mut();
        c.ranges.clear();
        c.nodes.clear();
    });
}

/// The children of `n` that are not comments, named only when `named`.
fn children_of<'t>(n: Node<'t>, named: bool) -> Vec<Node<'t>> {
    CHILDREN.with(|cache| {
        let mut cache = cache.borrow_mut();
        let (start, end) = match cache.ranges.get(&n.id()) {
            Some(r) => *r,
            None => {
                let comments = &grammar().comments;
                let start = cache.nodes.len() as u32;
                with_cursor(n, |c| {
                    if c.goto_first_child() {
                        loop {
                            let k = c.node();
                            if !comments.contains(&k.kind_id()) {
                                // SAFETY: the cache is cleared before the next tree is read, so no entry outlives its tree.
                                cache.nodes.push(unsafe { std::mem::transmute::<Node<'t>, Node<'static>>(k) });
                            }
                            if !c.goto_next_sibling() {
                                break;
                            }
                        }
                    }
                });
                let end = cache.nodes.len() as u32;
                cache.ranges.insert(n.id(), (start, end));
                (start, end)
            }
        };
        let slice = &cache.nodes[start as usize..end as usize];
        // SAFETY: the entries were made from nodes of `n`'s tree, which outlives `'t`.
        let slice = unsafe { std::mem::transmute::<&[Node<'static>], &[Node<'t>]>(slice) };
        if named {
            slice.iter().filter(|k| k.is_named()).copied().collect()
        } else {
            slice.to_vec()
        }
    })
}

/// Named children that are not comments.
pub fn kids<'t>(n: Node<'t>) -> Vec<Node<'t>> {
    children_of(n, true)
}

/// Every child, comments left out.
pub fn all_kids<'t>(n: Node<'t>) -> Vec<Node<'t>> {
    children_of(n, false)
}

/// The field id of `name`, looked up once per name.
fn field_id(name: &'static str) -> u16 {
    thread_local! {
        static IDS: RefCell<Vec<(&'static str, u16)>> = const { RefCell::new(Vec::new()) };
    }
    IDS.with(|ids| {
        if let Some((_, id)) = ids.borrow().iter().find(|(n, _)| *n == name) {
            return *id;
        }
        let id = grammar().language.field_id_for_name(name).map_or(0, |id| id.get());
        ids.borrow_mut().push((name, id));
        id
    })
}

pub fn field<'t>(n: Node<'t>, name: &'static str) -> Option<Node<'t>> {
    match field_id(name) {
        0 => None,
        id => n.child_by_field_id(id),
    }
}

/// The nodes a multi-valued field holds, comments and separators left out.
pub fn fields<'t>(n: Node<'t>, name: &'static str) -> Vec<Node<'t>> {
    let id = field_id(name);
    let comments = &grammar().comments;
    with_cursor(n, |c| {
        let mut out = Vec::new();
        if id != 0 && c.goto_first_child() {
            loop {
                if c.field_id().is_some_and(|f| f.get() == id) {
                    let k = c.node();
                    if k.is_named() && !comments.contains(&k.kind_id()) {
                        out.push(k);
                    }
                }
                if !c.goto_next_sibling() {
                    break;
                }
            }
        }
        out
    })
}

pub fn same(a: Node, b: Option<Node>) -> bool {
    b.is_some_and(|b| b.id() == a.id())
}

/// The text of a node.
pub fn text<'a>(src: &'a [u8], n: Node) -> &'a str {
    std::str::from_utf8(&src[n.start_byte()..n.end_byte()]).unwrap_or("")
}

/// 1-based line, and the column in code points (ANTLR's char stream).
pub fn position(src: &[u8], n: Node) -> (u32, u32) {
    let p = n.start_position();
    let start = n.start_byte();
    let line_start = start - p.column;
    let col = src[line_start..start].iter().filter(|b| (**b & 0xC0) != 0x80).count();
    (p.row as u32 + 1, col as u32)
}
