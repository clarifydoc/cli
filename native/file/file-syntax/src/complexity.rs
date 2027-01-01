//! How many ways lead through a function, and how deep they lie in each other.

use file_tree::{Names, Node, Tree};
use js_regex::js_regex;

/// What a grammar calls the places where a way divides. The names are those of its kinds.
pub struct Decisions {
    pub branches: &'static [&'static str],
    /// The texts of the operators that take the one way or the other.
    pub operators: &'static [&'static str],
    /// The kinds that hold such operators as children of their own, besides those with an `operator`.
    pub chains: &'static [&'static str],
    /// A function in a function, and what else runs on its own.
    pub nested: &'static [&'static str],
    /// The lists of parameters. A function that is written in one, as a default, is none of the function that it belongs to.
    pub parameters: &'static [&'static str],
}

/// The same by the numbers of the kinds.
pub struct Complexity {
    kinds: Vec<u8>,
    operator: Option<u16>,
    operators: &'static [&'static str],
}

const BRANCH: u8 = 1;
const ELSE: u8 = 1 << 1;
const NESTED: u8 = 1 << 2;
const CHAIN: u8 = 1 << 3;
/// It has a field `operator`.
const BINARY: u8 = 1 << 4;
/// A sign the grammar quotes, which is an operator.
const OPERATOR: u8 = 1 << 5;
const PARAMETERS: u8 = 1 << 6;

/// What is measured of a function.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Measured {
    pub branches: i64,
    pub cognitive: i64,
    pub depth: i64,
}

impl Complexity {
    // port: src/core/complexity-analyzer.ts#ELSE_LIKE@b1020e120d09
    pub fn new(names: &Names, decisions: &Decisions) -> Self {
        let mut kinds = Vec::new();
        for (kind, name, is_named) in names.kinds() {
            let flag = |is: bool, flag: u8| if is { flag } else { 0 };
            let flags = flag(decisions.branches.contains(&name), BRANCH)
                | flag(js_regex!(r"^else|^elif|else_if|elseif").test(name), ELSE)
                | flag(decisions.nested.contains(&name), NESTED)
                | flag(decisions.chains.contains(&name), CHAIN)
                | flag(matches!(name, "binary_expression" | "boolean_operator"), BINARY)
                | flag(!is_named && decisions.operators.contains(&name), OPERATOR)
                | flag(decisions.parameters.contains(&name), PARAMETERS);
            kinds.resize(kinds.len().max(kind as usize + 1), 0);
            kinds[kind as usize] = flags;
        }
        Complexity { kinds, operator: names.field("operator"), operators: decisions.operators }
    }

    /// An error is of no kind of the grammar.
    fn flags(&self, node: Node) -> u8 {
        self.kinds.get(node.kind() as usize).copied().unwrap_or(0)
    }

    /// The measures of what stands in these lines, from 1.
    // port: src/core/complexity-analyzer.ts#measureBody@dd155a6fc325
    // port: src/core/complexity-analyzer.ts#rowFor@e7c0da727c15
    pub fn of(&self, tree: &Tree, line: u32, end_line: u32) -> Measured {
        let mut measured = Measured::default();
        let Some(body) = body(tree, line, end_line) else { return measured };
        // The function has a node of its own among those that lie deeper, and that is not deeper than itself.
        let mut is_own_known = false;
        // The nodes below which it is deeper: where each ends, and the depth there.
        let mut deeper: Vec<(usize, i64)> = Vec::new();
        // Where the list of parameters ends that is looked at.
        let mut parameters = 0;
        let mut nodes = body.and_below();
        while let Some(node) = nodes.next() {
            while deeper.pop_if(|(end, _)| *end <= node.index()).is_some() {}
            let flags = self.flags(node);
            if flags == 0 {
                continue;
            }
            if flags & NESTED != 0 && node.index() < parameters {
                nodes.pass(node);
                continue;
            }
            if flags & PARAMETERS != 0 {
                parameters = parameters.max(node.end_index());
            }
            let depth = deeper.last().map_or(0, |(_, depth)| *depth);
            let mut below = depth;
            if flags & BRANCH != 0 {
                measured.branches += 1;
                let parent = || node.parent().filter(|_| node.index() != body.index());
                if flags & ELSE != 0 || parent().is_some_and(|parent| self.flags(parent) & ELSE != 0) {
                    measured.cognitive += 1;
                } else {
                    measured.cognitive += 1 + depth;
                    below = depth + 1;
                    measured.depth = measured.depth.max(below);
                }
            } else if flags & NESTED != 0 {
                if !is_own_known && node.row() as u32 + 1 == line {
                    is_own_known = true;
                } else {
                    below = depth + 1;
                }
            }
            let operators = self.operators(node, flags);
            measured.branches += operators;
            measured.cognitive += operators;
            if below != depth {
                deeper.push((node.end_index(), below));
            }
        }
        measured
    }

    /// How many operators a node has of its own.
    // port: src/core/complexity-analyzer.ts#logicalOperatorsAt@0712625b753c
    fn operators(&self, node: Node, flags: u8) -> i64 {
        if flags & BINARY != 0 {
            if let Some(operator) = self.operator.and_then(|field| node.child(field)) {
                return self.operators.contains(&operator.text()).into();
            }
        }
        if flags & CHAIN == 0 {
            return 0;
        }
        let is_one = |child: &Node| {
            if child.is_named() {
                child.children().next().is_none() && self.operators.contains(&child.text())
            } else {
                self.flags(*child) & OPERATOR != 0
            }
        };
        node.children().filter(is_one).count() as i64
    }
}

/// The node with the most lines among those that lie in these, the first where several have as many.
// port: src/core/complexity-analyzer.ts#findBodyNode@fe5409b23fae
fn body<'t>(tree: &'t Tree, line: u32, end_line: u32) -> Option<Node<'t>> {
    let (row, end_row) = (line as usize - 1, end_line as usize - 1);
    let mut widest: Option<(Node, usize)> = None;
    let mut nodes = tree.nodes_from(row);
    while let Some(node) = nodes.next().filter(|node| node.row() <= end_row) {
        if node.end_row() > end_row {
            continue;
        }
        let lines = node.end_row() - node.row();
        if widest.is_none_or(|(_, most)| lines > most) {
            widest = Some((node, lines));
            if lines == end_row - row {
                break;
            }
        }
        // What is below it has no more lines.
        nodes.pass(node);
    }
    widest.map(|(node, _)| node)
}
