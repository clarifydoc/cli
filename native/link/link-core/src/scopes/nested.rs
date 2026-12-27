//! What a bare name means where functions and classes are declared inside functions.

use super::callable_nesting::{callable_nesting, innermost, span_holds, Children, NestedScopes, ScopeNode};
use super::Nested;
use crate::shape::behind;
use crate::{Cx, Res, Site};
use link_api::Text;
use model::{CallInfoKind, ClassInfo, DeclarationSpan, FileId, Id, Model, Num};

impl NestedScopes {
    fn children(&self, model: &Model) -> &Children {
        self.children.get_or_init(|| {
            let holder = |at: u32| self.nodes[at as usize].parent.map_or(0, |parent| parent as usize + 1);
            let mut sorted: Vec<u32> = (0..self.nodes.len() as u32).collect();
            sorted.sort_by_key(|at| (holder(*at), self.nodes[*at as usize].function.of(model).line));
            let mut from = vec![0; self.nodes.len() + 2];
            sorted.iter().for_each(|at| from[holder(*at) + 1] += 1);
            for row in 1..from.len() {
                from[row] += from[row - 1];
            }
            let mut max_end = Vec::with_capacity(sorted.len());
            for (place, at) in sorted.iter().enumerate() {
                let end = self.nodes[*at as usize].function.of(model).end_line;
                let first = from[holder(*at)] as usize == place;
                max_end.push(if first { end } else { end.max(max_end[place - 1]) });
            }
            Children { sorted: sorted.into(), max_end: max_end.into(), from: from.into() }
        })
    }

    /// The nodes whose span holds the line, in the order of the nodes. A span holds those of its children, so they are found
    /// from the outside in, and among the children of one only as far back as some end can still reach the line.
    // port: src/core/symbol-linker.ts#spanningNodes@f2d5cdd2a6d1
    pub(super) fn spanning_nodes(&self, model: &Model, line: u32) -> Vec<u32> {
        let children = self.children(model);
        let mut found: Vec<u32> = Vec::new();
        let mut holders = vec![0];
        while let Some(holder) = holders.pop() {
            let first = children.from[holder] as usize;
            let row = &children.sorted[first..children.from[holder + 1] as usize];
            let started = row.partition_point(|at| self.nodes[*at as usize].function.of(model).line <= line);
            for place in (0..started).rev().take_while(|place| children.max_end[first + place] >= line) {
                let at = row[place];
                if self.nodes[at as usize].function.of(model).end_line >= line {
                    found.push(at);
                    holders.push(at as usize + 1);
                }
            }
        }
        found.sort_unstable();
        found
    }

    /// The nodes that hold a node, from the inside out.
    fn holders(&self, node: &ScopeNode) -> impl Iterator<Item = u32> + '_ {
        std::iter::successors(node.parent, |at| self.nodes[*at as usize].parent)
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The tree of the functions of a file, whether one holds another or not.
    pub(super) fn nesting(self, file: FileId) -> &'r NestedScopes {
        self.caches.scopes.nesting.of(file, || callable_nesting(self.run, self.run.analysis(file)))
    }

    /// `None` for most files: no function of theirs holds another.
    // port: src/core/symbol-linker.ts#nestedScopesOf@a8ae22da5c48
    pub(crate) fn nested_scopes_of(self, file: FileId) -> Option<&'r NestedScopes> {
        Some(self.nesting(file)).filter(|nesting| nesting.nests)
    }

    /// The function that the declaration a name is bound to gives the name: the first one written in its span.
    // port: src/core/symbol-linker.ts#declaredFunction@bebd14902cf2
    fn declared_function(self, file: FileId, name: Text, span: &DeclarationSpan) -> Res<&'r ScopeNode> {
        let model = self.run.model();
        let Some(scopes) = self.nested_scopes_of(file) else { outside!(9365) };
        let place = |node: &ScopeNode| {
            let function = node.function.of(model);
            (function.line, function.column(model).map(Num::get))
        };
        let written = scopes.by_name.of(name).map(|at| &scopes.nodes[at as usize]).filter(|node| {
            let (line, column) = place(node);
            span_holds(span, line, column)
        });
        let first = written.min_by_key(|node| {
            let (line, column) = place(node);
            (line, column.unwrap_or(0))
        });
        let Some(first) = first else { outside!(9371) };
        let holder = match (first.parent, first.function.of(model).local_to(model)) {
            (Some(parent), _) => Some(place(&scopes.nodes[parent as usize])),
            (None, around) => around.map(|around| (around.of(model).line, Some(around.of(model).column))),
        };
        never!(holder.is_some_and(|(line, column)| span_holds(span, line, column)), 9373);
        Ok(first)
    }

    /// The function a bare call names where functions stand inside functions: one declared in the caller, else the one of the
    /// innermost scope around the caller. An inner function comes before an import of its name, and the inner function of
    /// another one is out of reach. `None`: the nesting says nothing about the name. That all of them are out of reach, the
    /// `null` of the TypeScript, is a stop.
    // port: src/core/symbol-linker.ts#nestedDefinition@633a0508a486
    pub(crate) fn nested_definition(self, site: Site<'m>) -> Res<Option<Nested>> {
        let (model, call) = (self.run.model(), site.call);
        let (line, column) = (call.line, site.column());
        if let Some(span) = call.declared_at(model) {
            let stated = self.declared_function(site.file, site.name, span.of(model))?;
            return Ok(Some(Nested { function: stated.function, stated: true }));
        }
        let found = |node: ScopeNode| Ok(Some(Nested { function: node.function, stated: false }));
        let Some(scopes) = self.nested_scopes_of(site.file) else { return Ok(None) };
        let named = scopes.by_name.of(site.name);
        if named.len() == 0 {
            return Ok(None);
        }
        let of_name = named.len();
        let nodes = &scopes.nodes;
        // A function that another one holds by its span is placed by that. An identical one that is listed before it holds nothing.
        let held = |node: &ScopeNode| {
            node.parent.is_some_and(|parent| {
                let (parent, own) = (nodes[parent as usize].function.of(model), node.function.of(model));
                !(parent.line == own.line && parent.end_line == own.end_line)
            })
        };
        // One declared in an anonymous function is a name of that function alone.
        let placed = |node: &ScopeNode| node.function.of(model).local_to(model).is_none_or(|span| span_holds(span.of(model), line, column));
        let in_block = |node: &ScopeNode| {
            node.function.of(model).block_scope(model).is_none_or(|block| {
                let block = block.of(model);
                block.line <= line && line <= block.end_line
            })
        };
        let candidates: Vec<ScopeNode> = named.map(|at| nodes[at as usize]).filter(|node| in_block(node) && (held(node) || placed(node))).collect();
        // The rest of this test asks whether they are all of anonymous functions. If not, 9427 ends the question the same way.
        never!(candidates.is_empty(), 9419);
        let imported = call.kind == CallInfoKind::CrossFile;
        let bound = call.bound_locally(model).is_some();
        if !candidates.iter().any(|node| node.parent.is_some()) {
            let near = candidates.iter().filter(|node| !imported && !bound && node.function.of(model).local_to(model).is_some());
            if let Some(near) = near.copied().reduce(|a, b| innermost(model, a, b)) {
                return found(near);
            }
            never!(candidates.len() < of_name, 9427);
            return Ok(None);
        }
        // On a line that several share, one holds the call only between its columns.
        let holds = |node: &ScopeNode| {
            let function = node.function.of(model);
            column.is_none_or(|column| {
                (function.line < line || function.column(model).is_none_or(|from| from.get() <= column))
                    && (line < function.end_line || function.end_column(model).is_none_or(|to| column < to.get()))
            })
        };
        let (mut caller, mut around): (Option<u32>, Option<u32>) = (None, None);
        for at in scopes.spanning_nodes(model, line) {
            let node = &nodes[at as usize];
            never!(!holds(node), 9440);
            let deeper = |than: Option<u32>| than.is_none_or(|than| node.depth > nodes[than as usize].depth);
            if deeper(caller) && self.bears(node, site.symbol) {
                caller = Some(at);
            }
            if deeper(around) {
                around = Some(at);
            }
        }
        // No function holds the call: nothing is inside its caller, and nothing around it.
        let caller = caller.or(around);
        let within = |node: &ScopeNode| caller.is_some_and(|caller| scopes.holders(node).any(|at| at == caller));
        let mut inside = candidates.iter().filter(|node| within(node) && placed(node));
        if let Some(first) = inside.next() {
            never!(inside.next().is_some(), 9454);
            return found(*first);
        }
        let around_caller = |at: u32| caller.is_some_and(|caller| scopes.holders(&nodes[caller as usize]).any(|holder| holder == at));
        let in_sight = |node: &ScopeNode| match node.parent {
            Some(parent) => around_caller(parent),
            None => !imported && !bound,
        };
        let mut visible = candidates.iter().filter(|node| placed(node) && in_sight(node));
        let Some(nearest) = visible.next() else { outside!(9471) };
        never!(visible.next().is_some(), 9461);
        found(*nearest)
    }

    /// `node.name === symbol`.
    fn bears(self, node: &ScopeNode, symbol: Text) -> bool {
        let name = node.function.of(self.run.model()).name;
        let Some(class) = node.class else { return name == symbol };
        behind(self.run.texts.get(symbol), self.run.texts.get(class)) == Some(self.run.text(name))
    }

    /// The class of the name that a function declares. None has one that a call reaches so far, so it is "none", or a stop.
    // port: src/core/symbol-linker.ts#localClassDefinition@57814f7c1922
    pub(crate) fn local_class_definition(self, site: Site<'m>) -> Res<()> {
        never!(self.classes_with_owners(site.file, site.name), 9583);
        Ok(())
    }

    /// Whether a function declares a class of the name in its body. A method of the class itself does not.
    // port: src/core/symbol-linker.ts#classesWithOwners@53126aa8d982
    fn classes_with_owners(self, file: FileId, name: Text) -> bool {
        let model = self.run.model();
        let classes = self.run.analysis(file).classes;
        let owned = || classes.ids().any(|class| self.run.class_name(class.of(model)) == name && self.in_function(file, class));
        self.caches.scopes.class_owners.get_or((file, name), owned)
    }

    /// Whether a function holds the class in its body. A method of the class itself does not.
    pub(crate) fn in_function(self, file: FileId, class: Id<ClassInfo>) -> bool {
        let (model, declared) = (self.run.model(), class.of(self.run.model()));
        self.nesting(file).nodes.iter().any(|node| {
            let function = node.function.of(model);
            let apart = function.line > declared.line || declared.end_line > function.end_line;
            let same = function.line == declared.line && function.end_line == declared.end_line;
            !apart && !same && !declared.methods.ids().any(|method| method == node.function)
        })
    }
}
