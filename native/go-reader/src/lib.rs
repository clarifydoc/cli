//! Go's functions, calls, passed method values and function-value flow, read with tree-sitter-go inside one
//! WebAssembly module (`src/extractors/plugins/go/tree-sitter.ts` loads it). It reads what the ANTLR reader
//! (`src/extractors/plugins/go/antlr.ts`, `value-flow.ts`) reads, decision for decision: a callee is rebuilt as the
//! ANTLR grammar's flat `primaryExpr` — a base, then `.Name`, `[…]`, `(…)` steps — from tree-sitter's nested nodes,
//! and every rule of the TypeScript reader runs on that chain. Where the two grammars read a form differently, the
//! chain takes the ANTLR grammar's reading:
//! - `m[k]`, `x.f[k]` read as type arguments wherever the brackets hold something type-shaped (`[k]`, `[pkg.T]`,
//!   `[*T]`), as the grammar's `operandName typeArgs?` and `DOT IDENTIFIER typeArgs?` do;
//! - `T[A](x)`, which tree-sitter reads as a conversion of a generic type, is a call of `T`;
//! - the argument list after a name spelled `make` or `new` holds a type first (the lexer's `MakeParen`/`NewParen`);
//! - columns count code points, as ANTLR's char stream does.
//!
//! The JavaScript side normalizes the source (`normalizeSource`) before it is written into the module, names the
//! calls with the shared recorder (`recordPatternCalls`) and appends the passed method values. A file with an
//! `ERROR` or `MISSING` node is reported as having syntax errors and nothing else.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fmt::Write;
use std::sync::OnceLock;
use tree_sitter::{Language, Node, Parser, TreeCursor};

/// Bumped with every change to what the reader emits; `tree-sitter.ts` refuses a module of another version.
pub const READER_VERSION: u32 = 1;

thread_local! {
    static PARSER: RefCell<Option<Parser>> = const { RefCell::new(None) };
    static RESULT: RefCell<String> = const { RefCell::new(String::new()) };
}

#[no_mangle]
pub extern "C" fn reader_version() -> u32 {
    READER_VERSION
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` and `len` must come from one `alloc` call.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

/// Reads the UTF-8 source at `ptr`; the JSON result is at `result_ptr()`. 0 when read, -1 when no tree came back.
#[no_mangle]
pub extern "C" fn read_go(ptr: *const u8, len: usize) -> i32 {
    let src = unsafe { std::slice::from_raw_parts(ptr, len) };
    match read(src) {
        Some(out) => {
            RESULT.with(|r| *r.borrow_mut() = out);
            0
        }
        None => -1,
    }
}

/// The JSON reading of `src` (normalized source, UTF-8).
pub fn read(src: &[u8]) -> Option<String> {
    PARSER.with(|p| {
        let mut p = p.borrow_mut();
        if p.is_none() {
            let mut parser = Parser::new();
            parser.set_language(&tree_sitter_go::LANGUAGE.into()).ok()?;
            *p = Some(parser);
        }
        let tree = p.as_mut()?.parse(src, None)?;
        clear_children();
        let root = tree.root_node();
        if root.has_error() {
            return Some("{\"e\":1}".to_string());
        }
        let out = Reader { src }.file(root);
        clear_children();
        Some(out)
    })
}

// ─── Tree helpers ────────────────────────────────────────────────────────────────────────────────────────────

/// Node kind names by kind id: `Node::kind` measures and validates the C string on every call.
fn kind_names() -> &'static [&'static str] {
    static KINDS: OnceLock<Vec<&'static str>> = OnceLock::new();
    KINDS.get_or_init(|| {
        let language: Language = tree_sitter_go::LANGUAGE.into();
        (0..language.node_kind_count() as u16).map(|id| language.node_kind_for_id(id).unwrap_or("")).collect()
    })
}

fn comment_id() -> u16 {
    static ID: OnceLock<u16> = OnceLock::new();
    *ID.get_or_init(|| {
        let language: Language = tree_sitter_go::LANGUAGE.into();
        language.id_for_node_kind("comment", true)
    })
}

trait Kind {
    /// The node's kind, as `Node::kind` names it.
    fn k(&self) -> &'static str;
}

impl Kind for Node<'_> {
    #[inline]
    fn k(&self) -> &'static str {
        kind_names()[self.kind_id() as usize]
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

type IdMap<V> = HashMap<usize, V, std::hash::BuildHasherDefault<IdHasher>>;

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
fn clear_children() {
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
                let comment = comment_id();
                let start = cache.nodes.len() as u32;
                with_cursor(n, |c| {
                    if c.goto_first_child() {
                        loop {
                            let k = c.node();
                            if k.kind_id() != comment {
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
fn kids<'t>(n: Node<'t>) -> Vec<Node<'t>> {
    children_of(n, true)
}

/// Every child, comments left out.
fn all_kids<'t>(n: Node<'t>) -> Vec<Node<'t>> {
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
        let language: Language = tree_sitter_go::LANGUAGE.into();
        let id = language.field_id_for_name(name).map_or(0, |id| id.get());
        ids.borrow_mut().push((name, id));
        id
    })
}

fn field<'t>(n: Node<'t>, name: &'static str) -> Option<Node<'t>> {
    match field_id(name) {
        0 => None,
        id => n.child_by_field_id(id),
    }
}

/// The nodes a multi-valued field holds, comments and separators left out.
fn fields<'t>(n: Node<'t>, name: &'static str) -> Vec<Node<'t>> {
    let id = field_id(name);
    let comment = comment_id();
    with_cursor(n, |c| {
        let mut out = Vec::new();
        if id != 0 && c.goto_first_child() {
            loop {
                if c.field_id().is_some_and(|f| f.get() == id) {
                    let k = c.node();
                    if k.is_named() && k.kind_id() != comment {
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

fn same(a: Node, b: Option<Node>) -> bool {
    b.is_some_and(|b| b.id() == a.id())
}

/// The `:=` or `=` a range clause, receive statement or short declaration is written with.
fn assign_token(n: Node) -> &'static str {
    for k in all_kids(n) {
        match k.k() {
            ":=" => return ":=",
            "=" => return "=",
            _ => {}
        }
    }
    ""
}

const NAME_KINDS: [&str; 6] = ["identifier", "true", "false", "iota", "type_identifier", "package_identifier"];
const LITERAL_KINDS: [&str; 9] = [
    "nil", "int_literal", "float_literal", "imaginary_literal", "rune_literal", "interpreted_string_literal",
    "raw_string_literal", "composite_literal", "func_literal",
];

fn is_name(k: &str) -> bool {
    NAME_KINDS.contains(&k)
}

/// Whether a node is the grammar's `primaryExpr` (or the start of one).
fn is_primary_kind(k: &str) -> bool {
    is_name(k)
        || LITERAL_KINDS.contains(&k)
        || matches!(
            k,
            "parenthesized_expression" | "selector_expression" | "index_expression" | "slice_expression"
                | "type_assertion_expression" | "call_expression" | "type_conversion_expression"
                | "type_instantiation_expression"
        )
}

/// Whether `child` continues the chain `parent` builds (the callee of a call, the operand of a selector, index, slice
/// or type assertion): then it is no `primaryExpr` of its own.
fn continues(parent: Node, child: Node) -> bool {
    match parent.k() {
        "call_expression" => same(child, field(parent, "function")),
        "selector_expression" | "index_expression" | "slice_expression" | "type_assertion_expression" => {
            same(child, field(parent, "operand"))
        }
        _ => false,
    }
}

/// Whether a type also reads as an expression (`T`, `pkg.T`, `T[A]`, `*T`): in `(…)(x)` the grammar then reads an
/// operand in parentheses, and a conversion otherwise.
fn expression_like(t: Node) -> bool {
    match t.k() {
        "type_identifier" | "qualified_type" | "generic_type" => true,
        "pointer_type" | "parenthesized_type" => kids(t).first().is_some_and(|i| expression_like(*i)),
        _ => false,
    }
}

fn is_type_kind(k: &str) -> bool {
    k.ends_with("_type") || matches!(k, "type_identifier" | "qualified_type" | "generic_type" | "type_elem")
}

/// Whether an expression reads as a type (the grammar's `type_`): what makes `[…]` after a name its type arguments
/// and the first argument after `new(` a type. `nil` counts only as a type argument (`typeList` allows it).
fn type_shaped(e: Node, src: &[u8], nil_ok: bool) -> bool {
    match e.k() {
        "identifier" | "true" | "false" | "iota" => true,
        "nil" => nil_ok,
        "selector_expression" => field(e, "operand").is_some_and(|o| matches!(o.k(), "identifier" | "true" | "false" | "iota")),
        "unary_expression" => {
            field(e, "operator").is_some_and(|o| o.utf8_text(src).ok() == Some("*"))
                && field(e, "operand").is_some_and(|o| type_shaped(o, src, false))
        }
        "parenthesized_expression" => kids(e).first().is_some_and(|i| type_shaped(*i, src, false)),
        "index_expression" => {
            field(e, "operand").is_some_and(|o| {
                matches!(o.k(), "identifier" | "true" | "false" | "iota")
                    || (o.k() == "selector_expression" && type_shaped(o, src, false))
            }) && field(e, "index").is_some_and(|i| type_shaped(i, src, true))
        }
        "type_instantiation_expression" => true,
        k => is_type_kind(k),
    }
}

// ─── The grammar's primaryExpr, rebuilt ──────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
struct TArgs {
    count: usize,
}

#[derive(Clone, Copy, PartialEq)]
enum MakeNew {
    No,
    Make,
    New,
}

enum Base<'t> {
    /// `operandName typeArgs?`
    Name(Node<'t>, Option<TArgs>),
    /// `( expression )`; the inner node (a type for `(T)(x)`).
    Paren(Option<Node<'t>>),
    Literal(Node<'t>),
    /// `conversion`, with its operand.
    Conversion(Option<Node<'t>>),
    Other,
}

enum Suf<'t> {
    /// `. IDENTIFIER typeArgs?`
    Dot(Node<'t>, Option<TArgs>),
    Index(Option<Node<'t>>),
    /// `arguments`: the expressions its `expressionList` holds.
    Args(Vec<Node<'t>>),
    /// A slice or a type assertion.
    Other,
}

struct Prim<'t> {
    base: Base<'t>,
    #[allow(dead_code)]
    sufs: Vec<Suf<'t>>,
    start: Node<'t>,
}

impl<'t> Prim<'t> {
    fn new(base: Base<'t>, start: Node<'t>) -> Self {
        Prim { base, sufs: Vec::new(), start }
    }

    /// The name type arguments may follow: the operand's name with none yet, or a last `.Name` with none.
    fn name_free(&self) -> bool {
        match self.sufs.last() {
            None => matches!(self.base, Base::Name(_, None)),
            Some(Suf::Dot(_, None)) => true,
            _ => false,
        }
    }

    fn set_targs(&mut self, t: TArgs) {
        match self.sufs.last_mut() {
            None => {
                if let Base::Name(_, ta) = &mut self.base {
                    *ta = Some(t);
                }
            }
            Some(Suf::Dot(_, ta)) => *ta = Some(t),
            _ => {}
        }
    }

    /// The name spelled right before an argument list: `make` and `new` retype the `(` after them.
    fn make_new(&self, src: &[u8]) -> MakeNew {
        let n = match self.sufs.last() {
            None => match self.base {
                Base::Name(n, None) => n,
                _ => return MakeNew::No,
            },
            Some(Suf::Dot(n, None)) => *n,
            _ => return MakeNew::No,
        };
        match n.utf8_text(src).unwrap_or("") {
            "make" => MakeNew::Make,
            "new" => MakeNew::New,
            _ => MakeNew::No,
        }
    }
}

/// A type node standing for a name: `T`, `pkg.T`.
fn type_as_prim<'t>(t: Node<'t>, start: Node<'t>) -> Prim<'t> {
    match t.k() {
        "type_identifier" => Prim::new(Base::Name(t, None), start),
        "qualified_type" => {
            let mut p = Prim::new(field(t, "package").map_or(Base::Other, |n| Base::Name(n, None)), start);
            if let Some(name) = field(t, "name") {
                p.sufs.push(Suf::Dot(name, None));
            }
            p
        }
        _ => Prim::new(Base::Other, start),
    }
}

/// Type arguments after a name (`f[A, B]`), or an index where no name takes them or a union is no type list.
fn attach_targs<'t>(p: &mut Prim<'t>, types: &[Node<'t>]) {
    let union = types.iter().any(|t| t.k() == "type_elem" && kids(*t).len() > 1);
    if !union && p.name_free() {
        p.set_targs(TArgs { count: types.len() });
    } else {
        p.sufs.push(Suf::Index(None));
    }
}

impl<'a> Reader<'a> {
    /// The argument expressions of a list, as the grammar's `arguments` holds them.
    fn arg_exprs<'t>(&self, list: Option<Node<'t>>, mn: MakeNew) -> Vec<Node<'t>> {
        let Some(list) = list else { return Vec::new() };
        let mut out: Vec<Node<'t>> = kids(list)
            .into_iter()
            .map(|k| if k.k() == "variadic_argument" { kids(k).first().copied().unwrap_or(k) } else { k })
            .collect();
        let drop_first = match mn {
            MakeNew::Make => true,
            MakeNew::New => out.first().is_some_and(|f| type_shaped(*f, self.src, false)),
            MakeNew::No => false,
        };
        if drop_first && !out.is_empty() {
            out.remove(0);
        }
        out
    }

    /// The `primaryExpr` a primary node is the outermost node of.
    fn flatten<'t>(&self, n: Node<'t>) -> Prim<'t> {
        let k = n.k();
        if is_name(k) {
            return Prim::new(Base::Name(n, None), n);
        }
        if LITERAL_KINDS.contains(&k) {
            return Prim::new(Base::Literal(n), n);
        }
        match k {
            "parenthesized_expression" => Prim::new(Base::Paren(kids(n).first().copied()), n),
            "selector_expression" => {
                let mut p = self.operand(n);
                if let Some(f) = field(n, "field") {
                    p.sufs.push(Suf::Dot(f, None));
                }
                p
            }
            "index_expression" => {
                let mut p = self.operand(n);
                let index = field(n, "index");
                if p.name_free() && index.is_some_and(|i| type_shaped(i, self.src, true)) {
                    p.set_targs(TArgs { count: 1 });
                } else {
                    p.sufs.push(Suf::Index(index));
                }
                p
            }
            "slice_expression" | "type_assertion_expression" => {
                let mut p = self.operand(n);
                p.sufs.push(Suf::Other);
                p
            }
            "call_expression" => {
                let mut p = field(n, "function").map_or(Prim::new(Base::Other, n), |f| self.flatten(f));
                p.start = n;
                if let Some(ta) = field(n, "type_arguments") {
                    attach_targs(&mut p, &kids(ta));
                }
                let mn = p.make_new(self.src);
                let args = self.arg_exprs(field(n, "arguments"), mn);
                p.sufs.push(Suf::Args(args));
                p
            }
            "type_conversion_expression" => {
                let operand = field(n, "operand");
                let Some(t) = field(n, "type") else { return Prim::new(Base::Other, n) };
                match t.k() {
                    "generic_type" | "type_identifier" | "qualified_type" => self.conversion_call(t, operand, n),
                    "pointer_type" => {
                        // `*f[T](x)` dereferences a call; tree-sitter reads a conversion to `*f[T]`.
                        match kids(t).first().copied() {
                            Some(inner) if matches!(inner.k(), "generic_type" | "type_identifier" | "qualified_type") => {
                                self.conversion_call(inner, operand, n)
                            }
                            _ => Prim::new(Base::Conversion(operand), n),
                        }
                    }
                    "parenthesized_type" => {
                        // `(*T)(x)` is an operand in parentheses called, as its content reads as an expression;
                        // `([]T)(x)` and `(*[N]T)(x)` are conversions.
                        let inner = kids(t).first().copied();
                        if inner.is_some_and(expression_like) {
                            let mut p = Prim::new(Base::Paren(inner), n);
                            p.sufs.push(Suf::Args(operand.into_iter().collect()));
                            p
                        } else {
                            Prim::new(Base::Conversion(operand), n)
                        }
                    }
                    _ => Prim::new(Base::Conversion(operand), n),
                }
            }
            "type_instantiation_expression" => {
                let t = field(n, "type");
                let mut p = t.map_or(Prim::new(Base::Other, n), |t| type_as_prim(t, n));
                let types: Vec<Node> = kids(n).into_iter().filter(|c| !same(*c, t)).collect();
                attach_targs(&mut p, &types);
                p
            }
            _ => Prim::new(Base::Other, n),
        }
    }

    /// `T(x)`, `pkg.T(x)`, `T[A](x)` read as a type conversion: the grammar reads a call of the name.
    fn conversion_call<'t>(&self, t: Node<'t>, operand: Option<Node<'t>>, n: Node<'t>) -> Prim<'t> {
        let mut p = if t.k() == "generic_type" {
            let mut p = field(t, "type").map_or(Prim::new(Base::Other, n), |tt| type_as_prim(tt, n));
            let types = field(t, "type_arguments").map(kids).unwrap_or_default();
            attach_targs(&mut p, &types);
            p
        } else {
            type_as_prim(t, n)
        };
        let mn = p.make_new(self.src);
        let mut args: Vec<Node> = operand.into_iter().collect();
        if mn == MakeNew::Make || (mn == MakeNew::New && args.first().is_some_and(|f| type_shaped(*f, self.src, false))) {
            args.clear();
        }
        p.sufs.push(Suf::Args(args));
        p
    }

    fn operand<'t>(&self, n: Node<'t>) -> Prim<'t> {
        let mut p = field(n, "operand").map_or(Prim::new(Base::Other, n), |o| self.flatten(o));
        p.start = n;
        p
    }
}

// ─── Call names (shared/antlr-calls.ts `patternCallName`) ────────────────────────────────────────────────────

#[derive(Clone)]
struct Id {
    name: String,
    line: u32,
    col: u32,
}

#[derive(Clone)]
enum Seg {
    Id(Id),
    Call,
    Other,
}

#[derive(Clone)]
struct Named {
    name: String,
    leaf: String,
    line: u32,
    col: u32,
    cut: bool,
    fallback: Option<String>,
}

const CHAIN_DEPTH: usize = 3;

fn ids_of(segs: &[Seg]) -> Option<Vec<&Id>> {
    segs.iter().map(|s| if let Seg::Id(i) = s { Some(i) } else { None }).collect()
}

fn pattern_call_name(segs: &[Seg], depth: usize) -> Option<Named> {
    let Some(Seg::Id(last)) = segs.last() else { return None };
    if let Some(ids) = ids_of(segs) {
        let from = if ids.len() >= 2 { ids[ids.len() - 2] } else { last };
        let name = if ids.len() >= 2 { format!("{}.{}", from.name, last.name) } else { last.name.clone() };
        return Some(Named { name, leaf: last.name.clone(), line: from.line, col: from.col, cut: false, fallback: None });
    }
    if depth == 0 {
        return None;
    }
    let head_len = segs.iter().position(|s| !matches!(s, Seg::Id(_))).unwrap_or(segs.len());
    if !(1..=2).contains(&head_len) {
        return None;
    }
    let head: Vec<&Id> = segs[..head_len].iter().filter_map(|s| if let Seg::Id(i) = s { Some(i) } else { None }).collect();
    let steps = &segs[head_len..segs.len() - 1];
    let shaped = steps.len() % 2 == 1
        && steps.iter().enumerate().all(|(k, s)| if k % 2 == 0 { matches!(s, Seg::Call) } else { matches!(s, Seg::Id(_)) });
    let calls = steps.len().div_ceil(2);
    if !shaped || calls > depth {
        return None;
    }
    let mut names = vec![head.iter().map(|h| h.name.as_str()).collect::<Vec<_>>().join(".")];
    for s in steps {
        if let Seg::Id(i) = s {
            names.push(i.name.clone());
        }
    }
    let name = format!("{}.{}", names.iter().map(|n| format!("{n}()")).collect::<Vec<_>>().join("."), last.name);
    Some(Named { name, leaf: last.name.clone(), line: head[0].line, col: head[0].col, cut: false, fallback: None })
}

/// The scan's name, marked `receiverCut` when it keeps the last two names of a longer path of names.
fn cut_name(segs: &[Seg]) -> Option<Named> {
    let mut named = pattern_call_name(segs, CHAIN_DEPTH)?;
    if segs.len() >= 3 && ids_of(segs).is_some() && named.name.split('.').count() == 2 {
        named.cut = true;
    }
    Some(named)
}

/// What a function's calls are named from (antlr.ts `CallScope`).
#[derive(Default)]
struct Scope {
    typed: HashSet<String>,
    receiver: Option<String>,
    locals: HashMap<String, Vec<(u32, u32)>>,
}

/// antlr.ts `pathFromHead`.
fn path_from_head(segs: &[Seg], scope: Option<&Scope>) -> Option<Named> {
    let scope = scope?;
    if segs.len() < 3 {
        return None;
    }
    let ids = ids_of(segs)?;
    let head = ids[0];
    let last = ids[ids.len() - 1];
    let local = scope
        .locals
        .get(&head.name)
        .is_some_and(|v| v.iter().any(|&(l, c)| head.line > l || (head.line == l && head.col >= c)));
    let typed = scope.typed.contains(&head.name);
    if !(typed || local) || (ids.len() == 3 && scope.receiver.as_deref() == Some(head.name.as_str())) {
        return None;
    }
    if ids.iter().any(|s| s.line != head.line) {
        return None;
    }
    let fallback = if !typed { pattern_call_name(segs, CHAIN_DEPTH).map(|n| n.name) } else { None };
    Some(Named {
        name: ids.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join("."),
        leaf: last.name.clone(),
        line: head.line,
        col: head.col,
        cut: false,
        fallback,
    })
}

// ─── Value flow (value-flow.ts) ──────────────────────────────────────────────────────────────────────────────

#[derive(Clone, PartialEq)]
struct Cell {
    name: String,
    member: Option<String>,
    package: bool,
    module: bool,
}

impl Cell {
    fn name(name: &str) -> Self {
        Cell { name: name.to_string(), member: None, package: false, module: false }
    }
    fn member(name: &str, member: &str) -> Self {
        Cell { name: name.to_string(), member: Some(member.to_string()), package: false, module: false }
    }
}

#[derive(Clone)]
enum Src {
    Cell(Cell),
    Seed(String),
    Result(String, u32),
}

#[derive(Clone)]
struct Store {
    member: String,
    srcs: Vec<Src>,
}

#[derive(Clone, Default)]
struct Val {
    srcs: Vec<Src>,
    stores: Vec<Store>,
}

enum Fact {
    Copy(Cell, Cell, u32),
    Seed(Cell, String, u32),
    Result(String, u32, Cell),
    Return(Cell, u32),
    Arg(String, u32, usize, Cell),
    Invoke(Cell, String, u32),
}

/// What the reading needs of the file (value-flow.ts `GoFlowEnv`, without the applications, which the scope names).
struct Env {
    package_vars: HashSet<String>,
    func_fields: HashSet<String>,
    func_types: HashSet<String>,
}

const NOT_FUNCTIONS: [&str; 7] = ["true", "false", "nil", "iota", "_", "err", "ctx"];
const BUILTINS: [&str; 33] = [
    "len", "cap", "make", "new", "delete", "copy", "clear", "close", "min", "max", "print", "println", "panic",
    "complex", "real", "imag", "string", "bool", "byte", "rune", "int", "int8", "int16", "int32", "int64", "uint",
    "uint8", "uint16", "uint32", "uint64", "uintptr", "float32", "float64",
];
const VALUE_PACKAGES: [&str; 5] = ["fmt", "log", "slog", "errors", "strconv"];

fn builtin(name: &str, with_append: bool) -> bool {
    BUILTINS.contains(&name) || (with_append && name == "append")
}

#[derive(Clone)]
enum Step<'t> {
    Dot(String),
    Index(Option<Node<'t>>),
    /// An argument list: its child index in the grammar's `primaryExpr`, and its suffix index.
    Call(usize, usize),
    Other,
}

fn element_members(prefix: Option<&str>, key: Option<&str>) -> Vec<String> {
    let all = match prefix {
        None => "[]".to_string(),
        Some(p) => format!("{p}[]"),
    };
    match key {
        None => vec![all],
        Some(k) => vec![match prefix {
            None => k.to_string(),
            Some(p) => format!("{p}[{k}]"),
        }, all],
    }
}

struct Flow<'a, 'e> {
    r: &'a Reader<'a>,
    env: &'e Env,
    scope: Option<&'e Scope>,
    receiver: Option<String>,
    bound: HashMap<String, Vec<(u32, u32)>>,
    module_level: bool,
    facts: Vec<Fact>,
    module_facts: Vec<Fact>,
    temps: u32,
}

impl<'a, 'e> Flow<'a, 'e> {
    fn out(&mut self) -> &mut Vec<Fact> {
        if self.module_level { &mut self.module_facts } else { &mut self.facts }
    }

    fn is_bound(&self, name: &str, at: &Id) -> bool {
        self.bound.get(name).is_some_and(|v| v.iter().any(|&(l, c)| l < at.line || (l == at.line && c <= at.col)))
    }
    fn known(&self, name: &str, at: &Id) -> bool {
        self.is_bound(name, at) || self.env.package_vars.contains(name)
    }
    fn head(&self, name: &str, at: &Id) -> Option<String> {
        if self.receiver.as_deref() == Some(name) {
            Some("this".to_string())
        } else if self.known(name, at) {
            Some(name.to_string())
        } else {
            None
        }
    }

    /// value-flow.ts `unwrap`: past `*` and `&`, the primary an expression is.
    fn unwrap<'t>(&self, e: Option<Node<'t>>) -> Option<Prim<'t>> {
        let mut cur = e?;
        while cur.k() == "unary_expression" {
            let op = field(cur, "operator").and_then(|o| o.utf8_text(self.r.src).ok()).unwrap_or("");
            if op != "*" && op != "&" {
                return None;
            }
            cur = field(cur, "operand")?;
        }
        if is_primary_kind(cur.k()) { Some(self.r.flatten(cur)) } else { None }
    }

    fn steps_of<'t>(&self, p: &Prim<'t>) -> Vec<Step<'t>> {
        let mut steps = Vec::new();
        if let Base::Name(_, Some(ta)) = p.base {
            steps.push(if ta.count == 1 { Step::Index(None) } else { Step::Other });
        }
        let mut at = 1;
        for (k, s) in p.sufs.iter().enumerate() {
            match s {
                Suf::Dot(n, ta) => {
                    steps.push(Step::Dot(self.r.text(*n).to_string()));
                    if ta.is_some() {
                        steps.push(Step::Other);
                    }
                    at += 2 + usize::from(ta.is_some());
                }
                Suf::Index(e) => {
                    steps.push(Step::Index(*e));
                    at += 1;
                }
                Suf::Args(_) => {
                    steps.push(Step::Call(at, k));
                    at += 1;
                }
                Suf::Other => {
                    steps.push(Step::Other);
                    at += 1;
                }
            }
        }
        steps
    }

    fn head_ident(&self, p: &Prim) -> Option<Id> {
        match p.base {
            Base::Name(n, _) => Some(self.r.id(n)),
            _ => None,
        }
    }

    fn literal_key(&self, e: Option<Node>) -> Option<String> {
        let t = self.r.text(e?);
        let b = t.as_bytes();
        if b.len() >= 2 && b[0] == b'"' && b[b.len() - 1] == b'"' && !t[1..t.len() - 1].contains(['"', '\\']) {
            Some(t[1..t.len() - 1].to_string())
        } else {
            None
        }
    }

    fn cells_of(&self, p: &Prim, shared: bool) -> Vec<Cell> {
        let Some(id) = self.head_ident(p) else { return Vec::new() };
        let steps = self.steps_of(p);
        let sibling = shared
            && !self.module_level
            && self.head(&id.name, &id).is_none()
            && !NOT_FUNCTIONS.contains(&id.name.as_str())
            && !builtin(&id.name, true)
            && (steps.is_empty() || (steps.len() == 1 && matches!(steps[0], Step::Index(_))));
        let base = if sibling { Some(id.name.clone()) } else { self.head(&id.name, &id) };
        if steps.is_empty() {
            return match base {
                Some(b) if b != "this" => vec![Cell { name: b, member: None, package: sibling, module: false }],
                _ => Vec::new(),
            };
        }
        let Some(base) = base else { return Vec::new() };
        match steps.as_slice() {
            [Step::Dot(m)] => vec![Cell::member(&base, m)],
            [Step::Index(e)] => {
                if base == "this" {
                    return Vec::new();
                }
                element_members(None, self.literal_key(*e).as_deref())
                    .into_iter()
                    .map(|m| Cell { name: base.clone(), member: Some(m), package: sibling, module: false })
                    .collect()
            }
            [Step::Dot(f), Step::Index(e)] => element_members(Some(f.as_str()), self.literal_key(*e).as_deref())
                .into_iter()
                .map(|m| Cell::member(&base, &m))
                .collect(),
            _ => Vec::new(),
        }
    }

    fn value_of(&self, e: Option<Node>) -> Val {
        match self.unwrap(e) {
            Some(p) => self.value_of_primary(&p),
            None => Val::default(),
        }
    }

    fn composite_val(&self, c: Node) -> Val {
        let t = field(c, "type");
        let tk = t.map(|t| t.k()).unwrap_or("");
        let is_struct = tk == "struct_type";
        let named = matches!(tk, "type_identifier" | "qualified_type" | "generic_type");
        let mut stores = Vec::new();
        let Some(body) = field(c, "body") else { return Val::default() };
        for el in kids(body) {
            let (key_el, val_el) = match el.k() {
                "keyed_element" => (field(el, "key"), field(el, "value")),
                "literal_element" => (None, Some(el)),
                _ => continue,
            };
            let element = val_el.and_then(|v| kids(v).first().copied()).filter(|x| x.k() != "literal_value");
            let Some(element) = element else { continue };
            let srcs = self.value_of(Some(element)).srcs;
            if srcs.is_empty() {
                continue;
            }
            let key_expr = key_el.and_then(|k| kids(k).first().copied()).filter(|x| x.k() != "literal_value");
            let key = self.literal_key(key_expr);
            let ident = match key_expr {
                Some(k) if key.is_none() => {
                    let t = self.r.text(k);
                    let b = t.as_bytes();
                    if !b.is_empty() && (b[0].is_ascii_alphabetic() || b[0] == b'_') && b.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'_') {
                        Some(t.to_string())
                    } else {
                        None
                    }
                }
                _ => None,
            };
            if is_struct {
                if let Some(i) = ident {
                    stores.push(Store { member: format!(".{i}"), srcs });
                }
            } else {
                if named {
                    if let Some(i) = &ident {
                        stores.push(Store { member: format!(".{i}"), srcs: srcs.clone() });
                    }
                }
                for m in element_members(None, key.as_deref()) {
                    stores.push(Store { member: m, srcs: srcs.clone() });
                }
            }
        }
        Val { srcs: Vec::new(), stores }
    }

    fn args_at<'p, 't>(p: &'p Prim<'t>, k: usize) -> &'p [Node<'t>] {
        match &p.sufs[k] {
            Suf::Args(a) => a,
            _ => &[],
        }
    }

    fn value_of_primary(&self, p: &Prim) -> Val {
        match p.base {
            Base::Conversion(op) => return self.value_of(op),
            Base::Other => return Val::default(),
            _ => {}
        }
        let steps = self.steps_of(p);
        match p.base {
            Base::Literal(n) => {
                return if n.k() == "composite_literal" && steps.is_empty() { self.composite_val(n) } else { Val::default() };
            }
            Base::Paren(inner) => return if steps.is_empty() { self.value_of(inner) } else { Val::default() },
            _ => {}
        }
        let Some(id) = self.head_ident(p) else { return Val::default() };
        if let Some(Step::Call(_, k)) = steps.last() {
            let args = Self::args_at(p, *k);
            if steps.len() == 1 && id.name == "append" && !self.known("append", &id) {
                let rest: Vec<Src> = args.iter().skip(1).flat_map(|a| self.value_of(Some(*a)).srcs).collect();
                let srcs = args.first().map(|a| self.value_of(Some(*a)).srcs).unwrap_or_default();
                let stores = if rest.is_empty() { Vec::new() } else { vec![Store { member: "[]".to_string(), srcs: rest }] };
                return Val { srcs, stores };
            }
            let apps = self.r.applications(p, self.scope);
            let mut srcs = Vec::new();
            if let Some((_, _, Some(named))) = apps.last() {
                srcs.push(Src::Result(named.name.clone(), named.line));
            }
            let callee = if steps.len() == 1 {
                id.name.clone()
            } else if let (2, Step::Dot(n)) = (steps.len(), &steps[0]) {
                n.clone()
            } else {
                String::new()
            };
            if args.len() == 1
                && !callee.is_empty()
                && !self.known(&id.name, &id)
                && (self.env.func_types.contains(&callee) || callee.ends_with("HandlerFunc"))
            {
                srcs.extend(self.value_of(Some(args[0])).srcs);
            }
            return Val { srcs, stores: Vec::new() };
        }
        if steps.iter().any(|s| matches!(s, Step::Call(..) | Step::Other)) {
            return Val::default();
        }
        let base = self.head(&id.name, &id);
        if steps.is_empty() {
            if let Some(b) = &base {
                if b != "this" {
                    return Val { srcs: vec![Src::Cell(Cell::name(b))], stores: Vec::new() };
                }
            }
            if base.is_some() || NOT_FUNCTIONS.contains(&id.name.as_str()) {
                return Val::default();
            }
            return Val { srcs: vec![Src::Seed(id.name.clone())], stores: Vec::new() };
        }
        if let [Step::Dot(member)] = steps.as_slice() {
            if let Some(b) = base {
                let mut srcs = vec![Src::Cell(Cell::member(&b, member))];
                if !self.env.package_vars.contains(&id.name) || self.is_bound(&id.name, &id) {
                    srcs.push(Src::Seed(format!("{}.{}", id.name, member)));
                }
                return Val { srcs, stores: Vec::new() };
            }
            return Val { srcs: vec![Src::Seed(format!("{}.{}", id.name, member))], stores: Vec::new() };
        }
        Val { srcs: self.cells_of(p, true).into_iter().map(Src::Cell).collect(), stores: Vec::new() }
    }

    fn bind_src(&mut self, to: &Cell, src: &Src, line: u32) {
        let f = match src {
            Src::Cell(c) => Fact::Copy(c.clone(), to.clone(), line),
            Src::Seed(f) => Fact::Seed(to.clone(), f.clone(), line),
            Src::Result(call, l) => Fact::Result(call.clone(), *l, to.clone()),
        };
        self.out().push(f);
    }

    fn store_cell(to: &Cell, member: &str) -> Cell {
        let (package, module) = if to.package { (true, false) } else { (false, to.module) };
        match &to.member {
            None => Cell { name: to.name.clone(), member: Some(member.strip_prefix('.').unwrap_or(member).to_string()), package, module },
            Some(m) => Cell { name: to.name.clone(), member: Some(format!("{m}{member}")), package, module },
        }
    }

    fn bind_val(&mut self, to: &Cell, v: &Val, line: u32) {
        for s in &v.srcs {
            self.bind_src(to, s, line);
        }
        for st in &v.stores {
            let cell = Self::store_cell(to, &st.member);
            for s in &st.srcs {
                self.bind_src(&cell, s, line);
            }
        }
        if !v.stores.is_empty() && to.member.is_none() {
            self.out().push(Fact::Copy(to.clone(), to.clone(), line));
        }
    }

    fn cell_for(&mut self, srcs: &[Src], line: u32, column: u32) -> Option<Cell> {
        if srcs.is_empty() {
            return None;
        }
        if let [Src::Cell(c)] = srcs {
            return Some(c.clone());
        }
        let tmp = Cell::name(&format!("$v{line}_{column}_{}", self.temps));
        self.temps += 1;
        for s in srcs {
            self.bind_src(&tmp, s, line);
        }
        Some(tmp)
    }

    fn assign_to(&mut self, lhs: Node, v: &Val, line: u32) {
        let Some(p) = self.unwrap(Some(lhs)) else { return };
        let Some(id) = self.head_ident(&p) else { return };
        if id.name == "_" {
            return;
        }
        let cells = self.cells_of(&p, true);
        if cells.is_empty() {
            return;
        }
        let module_var = !self.module_level
            && !self.is_bound(&id.name, &id)
            && self.receiver.as_deref() != Some(id.name.as_str())
            && self.env.package_vars.contains(&id.name);
        if module_var {
            for cell in cells {
                let mut c = cell;
                c.module = true;
                self.bind_val(&c, v, line);
            }
            self.module_facts.push(Fact::Copy(Cell::name(&id.name), Cell::name(&id.name), line));
            return;
        }
        for cell in cells {
            self.bind_val(&cell, v, line);
        }
    }

    /// value-flow.ts `pairs`, with `each` given the index and the value.
    fn pairs(&mut self, names: usize, values: &[Node], mut each: impl FnMut(&mut Self, usize, &Val)) {
        if values.len() == names {
            for (i, e) in values.iter().enumerate() {
                let v = self.value_of(Some(*e));
                each(self, i, &v);
            }
        } else if values.len() == 1 {
            let v = self.value_of(Some(values[0]));
            for i in 0..names {
                each(self, i, &v);
            }
        }
    }

    fn element_source(&mut self, v: &Val, e: Node, line: u32) -> Option<Vec<Src>> {
        let p = self.unwrap(Some(e))?;
        if !v.stores.is_empty() {
            let tmp = Cell::name(&format!("$v{line}_{}", self.temps));
            self.temps += 1;
            self.bind_val(&tmp, v, line);
            return Some(vec![Src::Cell(Cell::member(&tmp.name, "[]"))]);
        }
        let cells = self.cells_of(&p, true);
        if cells.len() != 1 {
            return None;
        }
        let c = &cells[0];
        let member = match &c.member {
            None => "[]".to_string(),
            Some(m) => format!("{m}[]"),
        };
        Some(vec![Src::Cell(Cell { name: c.name.clone(), member: Some(member), package: c.package, module: !c.package && c.module })])
    }

    fn takes_values_only(&self, p: &Prim, at: usize) -> bool {
        let Base::Name(n, _) = p.base else { return false };
        let name = self.r.text(n);
        if at == 1 {
            return builtin(name, true);
        }
        at == 3 && VALUE_PACKAGES.contains(&name)
    }

    fn call_facts(&mut self, p: &Prim) {
        let steps = self.steps_of(p);
        if !steps.iter().any(|s| matches!(s, Step::Call(..))) {
            return;
        }
        let id = self.head_ident(p);
        let apps = self.r.applications(p, self.scope);
        for (at, k, named) in apps {
            let args = Self::args_at(p, k);
            if let Some(named) = &named {
                if !self.takes_values_only(p, at) {
                    for (index, arg) in args.iter().enumerate() {
                        let v = self.value_of(Some(*arg));
                        let (line, col) = self.r.pos(*arg);
                        if let Some(cell) = self.cell_for(&v.srcs, line, col) {
                            let f = Fact::Arg(named.name.clone(), named.line, index, cell);
                            self.out().push(f);
                        }
                    }
                }
            }
            let end = steps.iter().position(|s| matches!(s, Step::Call(a, _) if *a == at)).unwrap_or(steps.len());
            let callee = &steps[..end];
            if callee.iter().any(|s| matches!(s, Step::Call(..) | Step::Other)) {
                continue;
            }
            let Some(id) = &id else { continue };
            let Some(base) = self.head(&id.name, id) else {
                if callee.is_empty()
                    && !self.module_level
                    && !NOT_FUNCTIONS.contains(&id.name.as_str())
                    && !builtin(&id.name, true)
                    && self.receiver.as_deref() != Some(id.name.as_str())
                {
                    let f = Fact::Invoke(Cell { name: id.name.clone(), member: None, package: true, module: false }, id.name.clone(), id.line);
                    self.out().push(f);
                }
                continue;
            };
            let fact = match callee {
                [] if base != "this" => Some(Fact::Invoke(Cell::name(&base), id.name.clone(), id.line)),
                [] => None,
                [Step::Dot(m)] if self.env.func_fields.contains(m) => Some(Fact::Invoke(
                    Cell::member(&base, m),
                    named.as_ref().map_or_else(|| format!("{}.{}", id.name, m), |n| n.name.clone()),
                    named.as_ref().map_or(id.line, |n| n.line),
                )),
                [Step::Index(e)] if base != "this" => {
                    let member = element_members(None, self.literal_key(*e).as_deref()).remove(0);
                    Some(Fact::Invoke(Cell::member(&base, &member), format!("{}[]", id.name), id.line))
                }
                [Step::Dot(f), Step::Index(e)] if self.env.func_fields.contains(f) => {
                    let member = element_members(Some(f.as_str()), self.literal_key(*e).as_deref()).remove(0);
                    Some(Fact::Invoke(Cell::member(&base, &member), format!("{}.{}[]", id.name, f), id.line))
                }
                _ => None,
            };
            if let Some(f) = fact {
                self.out().push(f);
            }
        }
    }

    fn visit(&mut self, root: Node) {
        let mut stack: Vec<(Node, bool, bool)> = vec![(root, false, false)];
        while let Some((n, lit, continued)) = stack.pop() {
            let line = n.start_position().row as u32 + 1;
            match n.k() {
                "short_var_declaration" => {
                    let names: Vec<String> = field(n, "left").map(kids).unwrap_or_default().iter().map(|k| self.r.text(*k).to_string()).collect();
                    let values = field(n, "right").map(kids).unwrap_or_default();
                    self.pairs(names.len(), &values, |s, i, v| {
                        if names[i] != "_" {
                            s.bind_val(&Cell::name(&names[i]), v, line);
                        }
                    });
                }
                "var_spec" => {
                    let names: Vec<String> = fields(n, "name").iter().map(|k| self.r.text(*k).to_string()).collect();
                    match field(n, "value") {
                        None => {
                            if self.module_level && funcish(field(n, "type"), &self.env.func_types, self.r.src) {
                                for name in names.iter().filter(|n| *n != "_") {
                                    let f = Fact::Copy(Cell::name(name), Cell::name(name), line);
                                    self.out().push(f);
                                }
                            }
                        }
                        Some(list) => {
                            let values = kids(list);
                            self.pairs(names.len(), &values, |s, i, v| {
                                if names[i] != "_" {
                                    s.bind_val(&Cell::name(&names[i]), v, line);
                                }
                            });
                        }
                    }
                }
                "assignment_statement" => {
                    if field(n, "operator").is_some_and(|o| self.r.text(o) == "=") {
                        let lhs = field(n, "left").map(kids).unwrap_or_default();
                        let rhs = field(n, "right").map(kids).unwrap_or_default();
                        self.pairs(lhs.len(), &rhs, |s, i, v| s.assign_to(lhs[i], v, line));
                    }
                }
                "range_clause" => {
                    let op = assign_token(n);
                    let left = field(n, "left").map(kids).unwrap_or_default();
                    let ids: Vec<String> = if op == ":=" { left.iter().map(|k| self.r.text(*k).to_string()).collect() } else { Vec::new() };
                    let assigned: Vec<Node> = if op == "=" { left } else { Vec::new() };
                    let target = if ids.len() == 2 && ids[1] != "_" { Some(Cell::name(&ids[1])) } else { None };
                    let right = field(n, "right");
                    if let Some(right) = right {
                        if let Some(t) = target {
                            let v = self.value_of(Some(right));
                            if let Some(over) = self.element_source(&v, right, line) {
                                for s in &over {
                                    self.bind_src(&t, s, line);
                                }
                            }
                        } else if assigned.len() == 2 {
                            let v = self.value_of(Some(right));
                            if let Some(over) = self.element_source(&v, right, line) {
                                self.assign_to(assigned[1], &Val { srcs: over, stores: Vec::new() }, line);
                            }
                        }
                    }
                }
                "return_statement" if !lit => {
                    let col = self.r.pos(n).1;
                    let exprs = kids(n).first().filter(|k| k.k() == "expression_list").map(|l| kids(*l)).unwrap_or_default();
                    for e in exprs {
                        let v = self.value_of(Some(e));
                        if let Some(cell) = self.cell_for(&v.srcs, line, col) {
                            let f = Fact::Return(cell, line);
                            self.out().push(f);
                        }
                    }
                }
                k if !continued && is_primary_kind(k) => {
                    let p = self.r.flatten(n);
                    self.call_facts(&p);
                }
                _ => {}
            }
            let next_lit = lit || (n.k() == "func_literal" && n.id() != root.id());
            let children = all_kids(n);
            for c in children.into_iter().rev() {
                let cont = continues(n, c);
                stack.push((c, next_lit, cont));
            }
        }
    }
}

/// value-flow.ts `funcish`.
fn funcish(t: Option<Node>, func_types: &HashSet<String>, src: &[u8]) -> bool {
    let Some(t) = t else { return false };
    match t.k() {
        "function_type" => true,
        "slice_type" | "array_type" => funcish(field(t, "element"), func_types, src),
        "map_type" => funcish(field(t, "value"), func_types, src),
        "pointer_type" => funcish(kids(t).first().copied(), func_types, src),
        "type_identifier" => t.utf8_text(src).is_ok_and(|n| func_types.contains(n)),
        "generic_type" => field(t, "type").is_some_and(|n| n.k() == "type_identifier" && n.utf8_text(src).is_ok_and(|n| func_types.contains(n))),
        _ => false,
    }
}

// ─── The reader ──────────────────────────────────────────────────────────────────────────────────────────────

struct Reader<'a> {
    src: &'a [u8],
}

struct Span {
    name: String,
    line: u32,
    end_line: u32,
    found: Vec<Named>,
    passed: Vec<Named>,
    flow: Vec<Fact>,
}

impl<'a> Reader<'a> {
    fn text(&self, n: Node) -> &'a str {
        std::str::from_utf8(&self.src[n.start_byte()..n.end_byte()]).unwrap_or("")
    }

    /// 1-based line, and the column in code points (ANTLR's char stream).
    fn pos(&self, n: Node) -> (u32, u32) {
        let p = n.start_position();
        let start = n.start_byte();
        let line_start = start - p.column;
        let col = self.src[line_start..start].iter().filter(|b| (**b & 0xC0) != 0x80).count();
        (p.row as u32 + 1, col as u32)
    }

    fn id(&self, n: Node) -> Id {
        let (line, col) = self.pos(n);
        Id { name: self.text(n).to_string(), line, col }
    }

    /// The place a declaring statement's scope starts: its last token's line, and its column plus its length in UTF-16
    /// code units (`end.column + end.text.length` in antlr.ts).
    fn end_of(&self, n: Node) -> (u32, u32) {
        let mut cur = n;
        loop {
            if matches!(cur.k(), "interpreted_string_literal" | "raw_string_literal" | "rune_literal") {
                break;
            }
            let children = all_kids(cur);
            match children.last() {
                Some(c) => cur = *c,
                None => break,
            }
        }
        let (line, col) = self.pos(cur);
        (line, col + self.text(cur).encode_utf16().count() as u32)
    }

    /// antlr.ts `applications`: each argument list of a primary with its child index, suffix index and call name.
    fn applications(&self, p: &Prim, scope: Option<&Scope>) -> Vec<(usize, usize, Option<Named>)> {
        let mut found = Vec::new();
        if p.sufs.is_empty() {
            return found;
        }
        let mut segs: Vec<Seg> = vec![match p.base {
            Base::Name(n, _) => Seg::Id(self.id(n)),
            _ => Seg::Other,
        }];
        let mut at = 1;
        for (k, s) in p.sufs.iter().enumerate() {
            match s {
                Suf::Dot(n, ta) => {
                    segs.push(Seg::Id(self.id(*n)));
                    at += 2 + usize::from(ta.is_some());
                }
                Suf::Args(_) => {
                    let named = path_from_head(&segs, scope).or_else(|| cut_name(&segs));
                    found.push((at, k, named));
                    segs.push(Seg::Call);
                    at += 1;
                }
                Suf::Index(_) | Suf::Other => {
                    segs.push(Seg::Other);
                    at += 1;
                }
            }
        }
        found
    }

    /// antlr.ts `collectCalls`.
    fn collect_calls(&self, root: Node, out: &mut Vec<Named>, skip: &HashSet<usize>, scope: Option<&Scope>) {
        let mut stack: Vec<(Node, bool)> = vec![(root, false)];
        while let Some((n, continued)) = stack.pop() {
            if skip.contains(&n.id()) {
                continue;
            }
            if !continued && is_primary_kind(n.k()) {
                let p = self.flatten(n);
                for (_, _, named) in self.applications(&p, scope) {
                    if let Some(named) = named {
                        out.push(named);
                    }
                }
            }
            let children = all_kids(n);
            for c in children.into_iter().rev() {
                let cont = continues(n, c);
                stack.push((c, cont));
            }
        }
    }

    /// Each name an identifier list of `n` itself declares, with the declaring statement when the name's scope
    /// starts at that statement's end (a short declaration, a `var` spec, a `:=` range clause).
    fn identifier_list<'t>(&self, n: Node<'t>) -> (Vec<Node<'t>>, bool) {
        match n.k() {
            "short_var_declaration" => (field(n, "left").map(kids).unwrap_or_default(), true),
            "var_spec" => (fields(n, "name"), true),
            "range_clause" if assign_token(n) == ":=" => (field(n, "left").map(kids).unwrap_or_default(), true),
            "receive_statement" if assign_token(n) == ":=" => (field(n, "left").map(kids).unwrap_or_default(), false),
            "parameter_list" => (parameter_names(n), false),
            "const_spec" | "type_parameter_declaration" | "field_declaration" => (fields(n, "name"), false),
            "type_switch_statement" => (field(n, "alias").map(kids).unwrap_or_default(), false),
            _ => (Vec::new(), false),
        }
    }

    /// antlr.ts `declaredNames`.
    fn declared_names(&self, root: Node, out: &mut HashSet<String>) {
        let mut stack = vec![root];
        while let Some(n) = stack.pop() {
            for id in self.identifier_list(n).0 {
                let t = self.text(id);
                if t != "_" {
                    out.insert(t.to_string());
                }
            }
            for c in all_kids(n).into_iter().rev() {
                stack.push(c);
            }
        }
    }

    /// antlr.ts `boundPositions`.
    fn bound_positions(&self, root: Node, out: &mut HashMap<String, Vec<(u32, u32)>>) {
        let mut stack = vec![root];
        while let Some(n) = stack.pop() {
            if matches!(n.k(), "struct_type" | "interface_type") {
                continue;
            }
            let (ids, ends) = self.identifier_list(n);
            if !ids.is_empty() {
                let at = if ends { self.end_of(n) } else { (0, 0) };
                for id in ids {
                    let t = self.text(id);
                    if t != "_" {
                        out.entry(t.to_string()).or_default().push(at);
                    }
                }
            }
            for c in all_kids(n).into_iter().rev() {
                stack.push(c);
            }
        }
    }

    /// antlr.ts `callScope`, with the positions every name of `roots` is bound at (`boundPositions` over all of them,
    /// which `addValueFlow` reads too).
    fn call_scope(&self, roots: &[Node], receiver: Option<Node>) -> (Scope, HashMap<String, Vec<(u32, u32)>>) {
        let mut typed = HashSet::new();
        for root in roots {
            let mut stack = vec![*root];
            while let Some(n) = stack.pop() {
                if n.k() == "parameter_list" {
                    self.declared_names(n, &mut typed);
                }
                for c in all_kids(n).into_iter().rev() {
                    stack.push(c);
                }
            }
        }
        let mut own = HashSet::new();
        if let Some(r) = receiver {
            self.declared_names(r, &mut own);
        }
        let mut locals: HashMap<String, Vec<(u32, u32)>> = HashMap::new();
        let mut all: HashMap<String, Vec<(u32, u32)>> = HashMap::new();
        for root in roots {
            let mut bound = HashMap::new();
            self.bound_positions(*root, &mut bound);
            for (name, at) in bound {
                let starts: Vec<(u32, u32)> = at.iter().copied().filter(|(l, _)| *l > 0).collect();
                if !starts.is_empty() {
                    locals.entry(name.clone()).or_default().extend(starts);
                }
                all.entry(name).or_default().extend(at);
            }
        }
        let receiver = if own.len() == 1 { own.into_iter().next() } else { None };
        (Scope { typed, receiver, locals }, all)
    }

    /// The function literals of an initializer that are not invoked where they are written (outermost only).
    fn function_literals<'t>(&self, root: Node<'t>) -> Vec<Node<'t>> {
        let mut out = Vec::new();
        let mut stack: Vec<(Node, bool)> = vec![(root, false)];
        while let Some((n, invoked)) = stack.pop() {
            if n.k() == "func_literal" {
                if !invoked {
                    out.push(n);
                }
                continue;
            }
            for c in all_kids(n).into_iter().rev() {
                let inv = n.k() == "call_expression" && same(c, field(n, "function"));
                stack.push((c, inv));
            }
        }
        out
    }

    /// antlr.ts `methodValue`: `h.Health` or `s.handler.Health` on a declared head.
    fn method_value(&self, arg: Node, bound: &HashSet<String>) -> Option<Named> {
        if !is_primary_kind(arg.k()) {
            return None;
        }
        let p = self.flatten(arg);
        let Base::Name(head, None) = p.base else { return None };
        if !bound.contains(self.text(head)) || p.sufs.is_empty() || p.sufs.len() > 2 {
            return None;
        }
        let mut segs = vec![Seg::Id(self.id(head))];
        for s in &p.sufs {
            match s {
                Suf::Dot(n, None) => segs.push(Seg::Id(self.id(*n))),
                _ => return None,
            }
        }
        pattern_call_name(&segs, 0)
    }

    /// antlr.ts `withPassedValues`, up to the filter against the recorded calls (done in JavaScript): every method value
    /// handed to a call, in the order the arguments are written.
    fn passed_values(&self, roots: &[Node]) -> Vec<Named> {
        let mut bound = HashSet::new();
        for r in roots {
            self.declared_names(*r, &mut bound);
        }
        let mut out = Vec::new();
        if bound.is_empty() {
            return out;
        }
        for root in roots {
            let mut stack: Vec<(Node, Option<Node>)> = vec![(*root, None)];
            while let Some((n, parent)) = stack.pop() {
                let owner = match n.k() {
                    "argument_list" => parent.filter(|p| p.k() == "call_expression"),
                    "type_conversion_expression" if field(n, "type").is_some_and(|t| matches!(t.k(), "generic_type" | "type_identifier" | "qualified_type" | "parenthesized_type" | "pointer_type")) => Some(n),
                    _ => None,
                };
                if let Some(owner) = owner {
                    let p = self.flatten(owner);
                    if let Some(Suf::Args(args)) = p.sufs.last() {
                        let at = 1 + p.sufs[..p.sufs.len() - 1]
                            .iter()
                            .map(|s| if let Suf::Dot(_, ta) = s { 2 + usize::from(ta.is_some()) } else { 1 })
                            .sum::<usize>();
                        let head = if let Base::Name(h, _) = p.base { Some(self.text(h)) } else { None };
                        let values_only = head.is_some_and(|h| (at == 1 && builtin(h, false)) || (at == 3 && VALUE_PACKAGES.contains(&h)));
                        if !values_only {
                            for a in args {
                                if let Some(v) = self.method_value(*a, &bound) {
                                    out.push(v);
                                }
                            }
                        }
                    }
                }
                for c in all_kids(n).into_iter().rev() {
                    stack.push((c, Some(n)));
                }
            }
        }
        out
    }

    fn flow_env(&self, root: Node) -> Env {
        let mut package_vars = HashSet::new();
        for child in all_kids(root) {
            if child.k() != "var_declaration" {
                continue;
            }
            for spec in var_specs(child) {
                let names = fields(spec, "name");
                let values = field(spec, "value").map(kids).unwrap_or_default();
                let is_function = names.len() == 1
                    && values.len() == 1
                    && self.text(names[0]) != "_"
                    && !self.function_literals(values[0]).is_empty();
                if !is_function {
                    for id in names {
                        package_vars.insert(self.text(id).to_string());
                    }
                }
            }
        }
        let mut func_types = HashSet::new();
        let mut method_names = HashSet::new();
        let mut structs = Vec::new();
        let mut stack = vec![root];
        while let Some(n) = stack.pop() {
            match n.k() {
                "type_spec" => {
                    if field(n, "type").is_some_and(|t| t.k() == "function_type") {
                        if let Some(name) = field(n, "name") {
                            func_types.insert(self.text(name).to_string());
                        }
                    }
                }
                "struct_type" => structs.push(n),
                "method_declaration" => {
                    if let Some(name) = field(n, "name") {
                        method_names.insert(self.text(name).to_string());
                    }
                }
                _ => {}
            }
            for c in all_kids(n).into_iter().rev() {
                stack.push(c);
            }
        }
        let mut func_fields = HashSet::new();
        for st in structs {
            let Some(list) = kids(st).into_iter().find(|k| k.k() == "field_declaration_list") else { continue };
            for f in kids(list) {
                if f.k() != "field_declaration" || !funcish(field(f, "type"), &func_types, self.src) {
                    continue;
                }
                for id in fields(f, "name") {
                    func_fields.insert(self.text(id).to_string());
                }
            }
        }
        for name in &method_names {
            func_fields.remove(name);
        }
        Env { package_vars, func_fields, func_types }
    }

    /// value-flow.ts `goValueFlow` over `roots`.
    fn value_flow(&self, roots: &[Node], scope: Option<&Scope>, receiver: Option<String>, bound: HashMap<String, Vec<(u32, u32)>>, env: &Env, module_level: bool) -> (Vec<Fact>, Vec<Fact>) {
        let mut flow = Flow { r: self, env, scope, receiver, bound, module_level, facts: Vec::new(), module_facts: Vec::new(), temps: 0 };
        for root in roots {
            flow.visit(*root);
        }
        (flow.facts, flow.module_facts)
    }

    /// antlr.ts `addValueFlow`.
    fn add_value_flow(&self, span: &mut Span, roots: &[Node], scope: &Scope, mut bound: HashMap<String, Vec<(u32, u32)>>, env: &Env, module: &mut Vec<Fact>) {
        if let Some(rc) = &scope.receiver {
            bound.remove(rc);
        }
        let (facts, module_facts) = self.value_flow(roots, Some(scope), scope.receiver.clone(), bound, env, false);
        span.flow = facts;
        module.extend(module_facts);
    }

    fn file(&self, root: Node) -> String {
        let env = self.flow_env(root);
        let mut functions: Vec<Span> = Vec::new();
        let mut top: Vec<Named> = Vec::new();
        let mut module: Vec<Fact> = Vec::new();
        let none = HashSet::new();
        for child in all_kids(root) {
            match child.k() {
                "function_declaration" | "method_declaration" => {
                    let Some(name) = field(child, "name") else { continue };
                    let receiver = if child.k() == "method_declaration" { field(child, "receiver") } else { None };
                    let (scope, bound) = self.call_scope(&[child], receiver);
                    let mut found = Vec::new();
                    self.collect_calls(child, &mut found, &none, Some(&scope));
                    let end_line = self.end_line(child);
                    let mut span = Span {
                        name: self.text(name).to_string(),
                        line: child.start_position().row as u32 + 1,
                        end_line,
                        found,
                        passed: self.passed_values(&[child]),
                        flow: Vec::new(),
                    };
                    self.add_value_flow(&mut span, &[child], &scope, bound, &env, &mut module);
                    functions.push(span);
                }
                "var_declaration" => {
                    for spec in var_specs(child) {
                        if let Some(span) = self.var_function(spec, &mut top, &env, &mut module) {
                            functions.push(span);
                        }
                    }
                }
                _ => self.collect_calls(child, &mut top, &none, None),
            }
        }
        let mut out = String::with_capacity(self.src.len());
        out.push_str("{\"e\":0,\"f\":[");
        for (i, f) in functions.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"n\":");
            json_str(&mut out, &f.name);
            let _ = write!(out, ",\"l\":{},\"el\":{},\"c\":", f.line, f.end_line);
            named_list(&mut out, &f.found);
            out.push_str(",\"p\":");
            named_list(&mut out, &f.passed);
            out.push_str(",\"v\":");
            facts_json(&mut out, &f.flow);
            out.push('}');
        }
        out.push_str("],\"t\":");
        named_list(&mut out, &top);
        out.push_str(",\"m\":");
        facts_json(&mut out, &module);
        out.push('}');
        out
    }

    /// A declaration's last line: the line of its last token (ANTLR's `stop.line`, the line a token starts on).
    fn end_line(&self, n: Node) -> u32 {
        self.end_of(n).0
    }

    /// antlr.ts `varFunction`.
    fn var_function(&self, spec: Node, out: &mut Vec<Named>, env: &Env, module: &mut Vec<Fact>) -> Option<Span> {
        let names = fields(spec, "name");
        let values = field(spec, "value").map(kids).unwrap_or_default();
        let name = if names.len() == 1 && values.len() == 1 { Some(names[0]) } else { None };
        let literals = match name {
            Some(n) if self.text(n) != "_" => self.function_literals(values[0]),
            _ => Vec::new(),
        };
        let none = HashSet::new();
        let Some(name) = name.filter(|_| !literals.is_empty()) else {
            self.collect_calls(spec, out, &none, None);
            let (_, m) = self.value_flow(&[spec], None, None, HashMap::new(), env, true);
            module.extend(m);
            return None;
        };
        let skip: HashSet<usize> = literals.iter().map(|l| l.id()).collect();
        self.collect_calls(spec, out, &skip, None);
        let (scope, bound) = self.call_scope(&literals, None);
        let mut found = Vec::new();
        for l in &literals {
            self.collect_calls(*l, &mut found, &none, Some(&scope));
        }
        let mut span = Span {
            name: self.text(name).to_string(),
            line: self.pos(name).0,
            end_line: self.end_line(spec),
            found,
            passed: self.passed_values(&literals),
            flow: Vec::new(),
        };
        self.add_value_flow(&mut span, &literals, &scope, bound, env, module);
        Some(span)
    }
}

/// The names a parameter list declares. Go names every parameter of a list or none, and tree-sitter-go may read the
/// first names of a long list as types (`func(a, b, …, j string)` as a type-only `a` before a declaration of the rest):
/// where any parameter has a name, a type-only parameter that is one bare name is a name, as the ANTLR grammar reads it.
fn parameter_names<'t>(list: Node<'t>) -> Vec<Node<'t>> {
    let decls = kids(list);
    let named = decls.iter().any(|d| match d.k() {
        "parameter_declaration" => !fields(*d, "name").is_empty(),
        "variadic_parameter_declaration" => field(*d, "name").is_some(),
        _ => false,
    });
    let mut out = Vec::new();
    for d in decls {
        match d.k() {
            "parameter_declaration" => {
                let names = fields(d, "name");
                if names.is_empty() {
                    if let Some(t) = field(d, "type").filter(|t| named && t.k() == "type_identifier") {
                        out.push(t);
                    }
                } else {
                    out.extend(names);
                }
            }
            "variadic_parameter_declaration" => out.extend(field(d, "name")),
            _ => {}
        }
    }
    out
}

fn var_specs(decl: Node) -> Vec<Node> {
    let mut out = Vec::new();
    for k in kids(decl) {
        match k.k() {
            "var_spec" => out.push(k),
            "var_spec_list" => out.extend(kids(k).into_iter().filter(|s| s.k() == "var_spec")),
            _ => {}
        }
    }
    out
}

// ─── JSON ────────────────────────────────────────────────────────────────────────────────────────────────────

fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn named_list(out: &mut String, list: &[Named]) {
    out.push('[');
    for (i, n) in list.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"name\":");
        json_str(out, &n.name);
        out.push_str(",\"leafName\":");
        json_str(out, &n.leaf);
        let _ = write!(out, ",\"line\":{},\"column\":{}", n.line, n.col);
        if let Some(f) = &n.fallback {
            out.push_str(",\"fallbackName\":");
            json_str(out, f);
        }
        if n.cut {
            out.push_str(",\"receiverCut\":true");
        }
        out.push('}');
    }
    out.push(']');
}

fn cell_json(out: &mut String, c: &Cell) {
    out.push_str("{\"name\":");
    json_str(out, &c.name);
    if let Some(m) = &c.member {
        out.push_str(",\"member\":");
        json_str(out, m);
    }
    if c.package {
        out.push_str(",\"package\":true");
    }
    if c.module {
        out.push_str(",\"module\":true");
    }
    out.push('}');
}

fn facts_json(out: &mut String, facts: &[Fact]) {
    out.push('[');
    for (i, f) in facts.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        match f {
            Fact::Copy(from, to, line) => {
                out.push_str("{\"kind\":\"copy\",\"from\":");
                cell_json(out, from);
                out.push_str(",\"to\":");
                cell_json(out, to);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Seed(to, func, line) => {
                out.push_str("{\"kind\":\"seed\",\"to\":");
                cell_json(out, to);
                out.push_str(",\"fn\":");
                json_str(out, func);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Result(call, line, to) => {
                out.push_str("{\"kind\":\"result\",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line},\"to\":");
                cell_json(out, to);
                out.push('}');
            }
            Fact::Return(from, line) => {
                out.push_str("{\"kind\":\"return\",\"from\":");
                cell_json(out, from);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Arg(call, line, index, from) => {
                out.push_str("{\"kind\":\"arg\",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line},\"index\":{index},\"from\":");
                cell_json(out, from);
                out.push('}');
            }
            Fact::Invoke(cell, call, line) => {
                out.push_str("{\"kind\":\"invoke\",\"cell\":");
                cell_json(out, cell);
                out.push_str(",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line}}}");
            }
        }
    }
    out.push(']');
}
