//! How the functions of one file stand in one another, read from their spans alone (`src/core/callable-nesting.ts`).

use super::handed::CallSite;
use crate::groups::Groups;
use crate::shape::SETUP;
use link_api::{Run, Text};
use model::{DeclarationSpan, FileAnalysis, FunctionInfo, Id, Model, Num};
use std::cell::OnceCell;
use std::cmp::Ordering;

/// A function in the tree of the functions of its file. Who stands beside it is a number: its place among the nodes.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ScopeNode {
    pub function: Id<FunctionInfo>,
    /// The class of a method. The TypeScript spells the name of its node `Garage.park`.
    pub class: Option<Text>,
    pub parent: Option<u32>,
    pub depth: u32,
}

impl ScopeNode {
    /// The name of the function: that of a method has its class before it.
    pub fn symbol(&self, run: &Run) -> Text {
        let name = self.function.of(run.model()).name;
        self.class.map_or(name.into(), |class| run.texts.member(class, name))
    }
}

/// The tree of a file (`NestedScopes`), its nodes in the order of the file: the functions, then the methods class by class.
pub(crate) struct NestedScopes {
    pub nodes: Box<[ScopeNode]>,
    /// The functions, without the methods.
    pub by_name: Groups<u32>,
    /// Whether anything is inside something else. Of a file where nothing is, a rule about the nesting has no answer.
    pub(super) nests: bool,
    pub(super) children: OnceCell<Children>,
    /// `byLeaf`
    pub(super) by_leaf: OnceCell<Groups<u32>>,
    /// `callsByLeaf`
    pub(super) calls_by_leaf: OnceCell<Groups<CallSite>>,
}

/// For each node, and first for the file itself, what stands right in it (`NestedScopes.index`).
pub(super) struct Children {
    /// The nodes by who holds them, those of one holder by line.
    pub sorted: Box<[u32]>,
    /// The furthest end from the first child of the holder up to this one.
    pub max_end: Box<[u32]>,
    /// Where the children of a node begin: row 0 is the file, row n + 1 is node n, and one row more ends the last.
    pub from: Box<[u32]>,
}

/// Which functions of a name there are and what holds each. The parent of a function is the nearest one before it, by start,
/// whose span holds it. Where two share a line their columns decide, and one that is not known holds.
// port: src/core/callable-nesting.ts#callableNesting@112a4407e8e2
// port: src/core/callable-nesting.ts#freeFunctionsByName@c373ca5c5b0e
pub(super) fn callable_nesting(run: &Run, analysis: &FileAnalysis) -> NestedScopes {
    let model = run.model();
    let setup = run.texts.find(SETUP);
    let placed = |function: Id<FunctionInfo>| {
        let of = function.of(model);
        Some(Text::from(of.name)) != setup && of.end_line >= of.line
    };
    let node = |function, class| ScopeNode { function, class, parent: None, depth: 0 };
    let mut nodes: Vec<ScopeNode> = analysis.functions.ids().filter(|id| placed(*id)).map(|id| node(id, None)).collect();
    let by_name = Groups::new((0..).zip(&nodes).map(|(at, node)| (node.function.of(model).name.into(), at)).collect());
    for class in analysis.classes.of(model) {
        nodes.extend(class.methods.ids().filter(|id| placed(*id)).map(|id| node(id, Some(run.class_name(class)))));
    }
    let spans: Vec<Span> = nodes.iter().map(|node| Span::of(model, node.function)).collect();
    let mut order: Vec<u32> = (0..nodes.len() as u32).collect();
    order.sort_by_key(|at| spans[*at as usize].start_order());
    let mut open: Vec<u32> = Vec::new();
    for at in order {
        while open.pop_if(|top| !spans[*top as usize].holds(&spans[at as usize])).is_some() {}
        if let Some(parent) = open.last() {
            nodes[at as usize].parent = Some(*parent);
            nodes[at as usize].depth = nodes[*parent as usize].depth + 1;
        }
        open.push(at);
    }
    let apart = |node: &ScopeNode| {
        let function = node.function.of(model);
        node.parent.is_some() || function.iife_local(model).is_some() || function.local_to(model).is_some()
    };
    NestedScopes {
        nests: nodes.iter().any(apart),
        nodes: nodes.into(),
        by_name,
        children: OnceCell::new(),
        by_leaf: OnceCell::new(),
        calls_by_leaf: OnceCell::new(),
    }
}

struct Span {
    line: u32,
    end_line: u32,
    column: Option<u32>,
    end_column: Option<u32>,
}

impl Span {
    fn of(model: &Model, function: Id<FunctionInfo>) -> Self {
        let of = function.of(model);
        Span { line: of.line, end_line: of.end_line, column: of.column(model).map(Num::get), end_column: of.end_column(model).map(Num::get) }
    }

    /// The outer one first where two start together.
    fn start_order(&self) -> impl Ord {
        use std::cmp::Reverse;
        (self.line, self.column.unwrap_or(0), Reverse(self.end_line), Reverse(self.end_column.unwrap_or(0)))
    }

    fn holds(&self, inner: &Span) -> bool {
        let up_to = |a: Option<u32>, b: Option<u32>| a.zip(b).is_none_or(|(a, b)| a <= b);
        (self.line < inner.line || (self.line == inner.line && up_to(self.column, inner.column)))
            && (inner.end_line < self.end_line || (inner.end_line == self.end_line && up_to(inner.end_column, self.end_column)))
    }
}

/// Whether a place is in a span: by its column on the first and the last line, by its line alone where it states none.
// port: src/core/callable-nesting.ts#spanHolds@d6971a48f223
pub(crate) fn span_holds(span: &DeclarationSpan, line: u32, column: Option<u32>) -> bool {
    if line < span.line || line > span.end_line {
        return false;
    }
    let Some(column) = column else { return true };
    !(line == span.line && column < span.column) && !(line == span.end_line && column >= span.end_column)
}

/// Of two functions of one name with one holder, whose scopes both hold a call: which is the nearer, `Greater` being `b`. It
/// is that of the anonymous function that starts later, then that of the later block.
// port: src/core/callable-nesting.ts#nearerScope@8db0cee21952
pub(super) fn nearer_scope(model: &Model, a: &ScopeNode, b: &ScopeNode) -> Ordering {
    let place = |node: &ScopeNode| {
        let function = node.function.of(model);
        let around = function.local_to(model).map_or((0, 0), |span| (span.of(model).line, span.of(model).column));
        (around, function.block_scope(model).map_or(0, |block| block.of(model).line))
    };
    place(b).cmp(&place(a))
}

/// Of two functions of one name whose scopes both hold a call, the one of the inner scope. Of one scope it is `b`, the later.
// port: src/core/callable-nesting.ts#innermost@b9066eab742e
pub(super) fn innermost(model: &Model, a: ScopeNode, b: ScopeNode) -> ScopeNode {
    if b.depth.cmp(&a.depth).then_with(|| nearer_scope(model, &a, &b)).is_lt() {
        a
    } else {
        b
    }
}
