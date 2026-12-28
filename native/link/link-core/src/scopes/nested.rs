//! What a bare name means where functions and classes are declared inside functions.

use super::callable_nesting::{callable_nesting, innermost, nearer_scope, span_holds, Children, NestedScopes, ScopeNode};
use super::Nested;
use crate::shape::{behind, SETUP};
use crate::{Cx, Res, Site, Told};
use link_api::Text;
use link_shared::written::is_word;
use model::{CallInfoKind, ClassInfo, Confidence, DeclarationSpan, FileId, FunctionInfo, Id, Model, Num};
use std::rc::Rc;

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
    pub(crate) fn spanning_nodes(&self, model: &Model, line: u32) -> Vec<u32> {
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

    /// Whether a function holds this one by its span. An identical one that is listed before it holds nothing.
    fn is_held(&self, model: &Model, node: &ScopeNode) -> bool {
        node.parent.is_some_and(|parent| {
            let (parent, own) = (self.nodes[parent as usize].function.of(model), node.function.of(model));
            !(parent.line == own.line && parent.end_line == own.end_line)
        })
    }

    /// The nodes that hold a node, from the inside out.
    pub(super) fn holders(&self, node: &ScopeNode) -> impl Iterator<Item = u32> + '_ {
        std::iter::successors(node.parent, |at| self.nodes[*at as usize].parent)
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The tree of the functions of a file, whether one holds another or not.
    pub(super) fn nesting(self, file: FileId) -> &'r NestedScopes {
        self.caches.scopes.nesting.of(self.run, file, || callable_nesting(self.run, self.run.analysis(file)))
    }

    /// `None` for most files: no function of theirs holds another.
    // port: src/core/symbol-linker.ts#nestedScopesOf@a8ae22da5c48
    pub(crate) fn nested_scopes_of(self, file: FileId) -> Option<&'r NestedScopes> {
        Some(self.nesting(file)).filter(|nesting| nesting.nests)
    }

    /// The function that the declaration a name is bound to gives the name: the first one written in its span, unless a function
    /// in the declaration holds it. None where the name has a value, or a function that is not listed.
    // port: src/core/symbol-linker.ts#declaredFunction@bebd14902cf2
    fn declared_function(self, file: FileId, name: Text, span: &DeclarationSpan) -> Option<&'r ScopeNode> {
        let (model, scopes) = (self.run.model(), self.nesting(file));
        let place = |node: &ScopeNode| {
            let function = node.function.of(model);
            (function.line, function.column(model).map(Num::get))
        };
        let is_written = |node: &&ScopeNode| {
            let (line, column) = place(node);
            span_holds(span, line, column)
        };
        let written = scopes.by_name.of(name).map(|at| &scopes.nodes[at as usize]).filter(is_written);
        let first = written.min_by_key(|node| {
            let (line, column) = place(node);
            (line, column.unwrap_or(0))
        });
        // A member of an anonymous instance that is handed on where it is written.
        let of_instance = |node: &&ScopeNode| {
            let function = node.function.of(model);
            Text::from(function.name) == name && function.local_to(model).is_some()
        };
        let first = first.or_else(|| scopes.nodes.iter().filter(of_instance).find(is_written))?;
        let holder = match (first.parent, first.function.of(model).local_to(model)) {
            (Some(parent), _) => Some(place(&scopes.nodes[parent as usize])),
            (None, around) => around.map(|around| (around.of(model).line, Some(around.of(model).column))),
        };
        (!holder.is_some_and(|(line, column)| span_holds(span, line, column))).then_some(first)
    }

    /// The function a bare call names where functions stand inside functions: one declared in the caller, else the one of the
    /// innermost scope around the caller. An inner function comes before an import of its name, and the inner function of
    /// another one is out of reach, unless there is one alone and the caller is handed it. The nesting says nothing where no
    /// function of the name stands in one, and that there is none where all of them are out of reach.
    // port: src/core/symbol-linker.ts#nestedDefinition@633a0508a486
    pub(crate) fn nested_definition(self, site: Site<'m>) -> Res<Told<Nested>> {
        let (model, call) = (self.run.model(), site.call);
        if let Some(stated) = call.declared_at(model).and_then(|span| self.declared_function(site.file, site.name, span.of(model))) {
            return Ok(Told::Is(Nested { function: stated.function, class: stated.class, confidence: Confidence::Extracted, stated: true }));
        }
        let found = |node: ScopeNode| Ok(Told::Is(Nested { function: node.function, class: node.class, confidence: Confidence::Extracted, stated: false }));
        let Some(scopes) = self.nested_scopes_of(site.file) else { return Ok(Told::Unsaid) };
        let named = || scopes.by_name.of(site.name).map(|at| &scopes.nodes[at as usize]);
        let of_name = named().len();
        if of_name == 0 {
            return Ok(Told::Unsaid);
        }
        let in_reach = |node: &ScopeNode| scopes.is_held(model, node) || placed(model, node, site);
        let in_block = |node: &ScopeNode| {
            node.function.of(model).block_scope(model).is_none_or(|block| {
                let block = block.of(model);
                block.line <= site.line && site.line <= block.end_line
            })
        };
        let candidates: Vec<ScopeNode> = named().filter(|node| in_block(node) && in_reach(node)).copied().collect();
        // Those that are out of reach are names of the bodies of anonymous functions: no function of the file is meant.
        if candidates.is_empty() && !named().any(in_reach) {
            let is_class = self.run.analysis(site.file).classes.of(model).iter().any(|class| self.run.class_name(class) == site.name);
            return Ok(if is_class { Told::Unsaid } else { Told::Nothing });
        }
        let free = site.kind != CallInfoKind::CrossFile && call.bound_locally(model).is_none();
        if !candidates.iter().any(|node| node.parent.is_some()) {
            let innermost_of = |nodes: &mut dyn Iterator<Item = &ScopeNode>| nodes.copied().reduce(|a, b| innermost(model, a, b));
            let near = innermost_of(&mut candidates.iter().filter(|node| node.function.of(model).local_to(model).is_some()));
            // Where another one is a block's, the function at the top is what is left.
            let left = || if candidates.len() < of_name { innermost_of(&mut candidates.iter()) } else { None };
            return if free { near.or_else(left).map_or(Ok(Told::Unsaid), found) } else { Ok(Told::Unsaid) };
        }
        let caller = self.caller_node(site, scopes);
        let holders: Vec<u32> = caller.map_or_else(Vec::new, |caller| scopes.holders(&scopes.nodes[caller as usize]).collect());
        let within = |node: &ScopeNode| caller.is_some_and(|caller| scopes.holders(node).any(|at| at == caller));
        let inside = candidates.iter().copied().filter(|node| within(node) && placed(model, node, site));
        if let Some(inside) = inside.reduce(|a, b| if a.depth.cmp(&b.depth).then_with(|| nearer_scope(model, &a, &b)).is_gt() { b } else { a }) {
            return found(inside);
        }
        let in_sight = |node: &ScopeNode| node.parent.map_or(free, |parent| holders.contains(&parent));
        let visible: Vec<ScopeNode> = candidates.iter().copied().filter(|node| placed(model, node, site) && in_sight(node)).collect();
        if let Some(nearest) = visible.iter().copied().reduce(|a, b| innermost(model, a, b)) {
            // A call inside one of several is that one's own name. A callback in it that declares the name again is nearer.
            let own = visible.iter().filter(|node| visible.len() > 1 && spans(model, node, site.line) && holds(model, node, site));
            let own = own.copied().reduce(|a, b| if b.depth >= a.depth { b } else { a });
            let is_nearer = |own: &ScopeNode| nearest.function.of(model).local_to(model).is_some() && nearest.depth > own.depth;
            return found(own.filter(|own| !is_nearer(own)).unwrap_or(nearest));
        }
        if site.kind == CallInfoKind::CrossFile {
            return Ok(Told::Unsaid);
        }
        let lines = |node: &ScopeNode| (node.function.of(model).line, node.function.of(model).end_line);
        let helper = candidates[0];
        // A script that is listed twice, for the component and its set-up, is one.
        if candidates.iter().any(|node| lines(node) != lines(&helper)) {
            return Ok(Told::Nothing);
        }
        let is_given = match caller {
            Some(caller) => self.is_given_helper(site, scopes, helper, [&[caller][..], &holders].concat())?,
            None => false,
        };
        let is_given = is_given || is_from_template(self.run.texts.get(site.symbol), call.from_template(model).is_some(), !holders.is_empty());
        Ok(if is_given {
            Told::Is(Nested { function: helper.function, class: helper.class, confidence: Confidence::Inferred, stated: false })
        } else {
            Told::Nothing
        })
    }

    /// The function of the caller's name that holds the call, or where it has none (`useEffect(() => …)`) any that does, the
    /// innermost of them.
    fn caller_node(self, site: Site<'m>, scopes: &NestedScopes) -> Option<u32> {
        let (mut caller, mut around): (Option<u32>, Option<u32>) = (None, None);
        for at in scopes.spanning_nodes(self.run.model(), site.line) {
            let node = &scopes.nodes[at as usize];
            if !holds(self.run.model(), node, site) {
                continue;
            }
            let deeper = |than: Option<u32>| than.is_none_or(|than| node.depth > scopes.nodes[than as usize].depth);
            if deeper(caller) && self.bears(node, site.symbol) {
                caller = Some(at);
            }
            if deeper(around) {
                around = Some(at);
            }
        }
        caller.or(around)
    }

    /// Whether the caller has the one inner function of the name although no scope says so: as the value of a variable of its
    /// own, which a callback beside it hands on, from the function that declares it and that the caller calls, or in a
    /// parameter of its name. `scopes_around` are the caller and what holds it.
    fn is_given_helper(self, site: Site<'m>, scopes: &NestedScopes, helper: ScopeNode, scopes_around: Vec<u32>) -> Res<bool> {
        let model = self.run.model();
        let function = |at: u32| scopes.nodes[at as usize].function.of(model);
        let own = helper.function.of(model);
        if site.call.bound_locally(model).is_some() {
            let (caller, holders) = (scopes_around[0], &scopes_around[1..]);
            let is_shared = scopes.holders(&helper).any(|at| at == caller) || helper.parent.is_some_and(|parent| holders.contains(&parent));
            let hands_on = |of: &FunctionInfo| of.calls.of(model).iter().any(|call| Text::from(call.name) == site.name && call.passed(model).is_some());
            if is_shared && !placed(model, &helper, site) && (helper.parent.is_some_and(|at| hands_on(function(at))) || hands_on(own)) {
                return Ok(true);
            }
        }
        // The outermost function around it, by the whole name: a method is called as `Car.start`.
        let factory = scopes.holders(&helper).last().map_or(helper, |at| scopes.nodes[at as usize]);
        if scopes_around.iter().any(|at| function(*at).calls.of(model).iter().any(|call| self.bears(&factory, call.name.into()))) {
            return Ok(true);
        }
        // A function that its declarer only calls is handed to nobody: a parameter of its name has another value.
        let name = self.run.texts.get(site.name);
        let is_handed =
            |at: &u32| function(*at).params.of(model).iter().any(|param| Text::from(param.name) == site.name || writes_name(self.run.text(param.name), name));
        if own.only_called(model).is_some() {
            return Ok(false);
        }
        let takers = scopes_around.iter().filter(|at| is_handed(at)).map(|at| scopes.nodes[*at as usize].function);
        self.is_handed_down(scopes, helper, site.name, takers)
    }

    /// `node.name === symbol`.
    fn bears(self, node: &ScopeNode, symbol: Text) -> bool {
        let name = node.function.of(self.run.model()).name;
        let Some(class) = node.class else { return name == symbol };
        behind(self.run.texts.get(symbol), self.run.texts.get(class)) == Some(self.run.text(name))
    }

    /// The class that a bare call names where a class can be declared in a function: the one of the innermost function around
    /// the call, else, for a name that no import binds, the last one at the top of the file. Nothing is said where no function
    /// declares a class of the name, and there is none where each one is another function's.
    // port: src/core/symbol-linker.ts#localClassDefinition@57814f7c1922
    pub(crate) fn local_class_definition(self, site: Site<'m>) -> Res<Told<Id<ClassInfo>>> {
        let (model, owned) = (self.run.model(), self.classes_with_owners(site.file, site.name));
        if !owned.iter().any(|(_, owner)| owner.is_some()) {
            return Ok(Told::Unsaid);
        }
        let around = |(class, owner): &Owned| {
            let owner = owner.filter(|owner| spans(model, owner, site.line))?;
            Some((owner.depth, class.of(model).line, *class))
        };
        // Of two of one function on one line it is the first.
        let holding = owned.iter().filter_map(around).reduce(|a, b| if (b.0, b.1) > (a.0, a.1) { b } else { a });
        if let Some((.., class)) = holding {
            return Ok(Told::Is(class));
        }
        if site.kind == CallInfoKind::CrossFile {
            return Ok(Told::Unsaid);
        }
        if let Some((class, _)) = owned.iter().rfind(|(_, owner)| owner.is_none()) {
            return Ok(Told::Is(*class));
        }
        // A function of the name at the top still answers.
        let at_top = self.symbol_in(site.file, site.name)?.is_some_and(|def| !owned.iter().any(|(class, _)| class.of(model).line == def.line));
        Ok(if at_top { Told::Unsaid } else { Told::Nothing })
    }

    /// The classes of the file by the name, each with the innermost function that declares it in its body. A method of the
    /// class itself does not.
    // port: src/core/symbol-linker.ts#classesWithOwners@53126aa8d982
    fn classes_with_owners(self, file: FileId, name: Text) -> Rc<[Owned]> {
        self.caches.scopes.class_owners.get_or((file, name), || {
            let named = self.run.analysis(file).classes.ids().filter(|class| self.run.class_name(class.of(self.run.model())) == name);
            let innermost = |a: ScopeNode, b: ScopeNode| if b.depth > a.depth { b } else { a };
            named.map(|class| (class, self.functions_around(file, class).copied().reduce(innermost))).collect()
        })
    }

    /// The functions that hold the class in their body.
    fn functions_around(self, file: FileId, class: Id<ClassInfo>) -> impl Iterator<Item = &'r ScopeNode> {
        let (model, declared) = (self.run.model(), class.of(self.run.model()));
        self.nesting(file).nodes.iter().filter(move |node| {
            let function = node.function.of(model);
            let apart = function.line > declared.line || declared.end_line > function.end_line;
            let same = function.line == declared.line && function.end_line == declared.end_line;
            !apart && !same && !declared.methods.ids().any(|method| method == node.function)
        })
    }

    /// Whether a function holds the class in its body.
    pub(crate) fn in_function(self, file: FileId, class: Id<ClassInfo>) -> bool {
        self.functions_around(file, class).next().is_some()
    }
}

/// A class, and the innermost function that declares it.
pub(crate) type Owned = (Id<ClassInfo>, Option<ScopeNode>);

fn spans(model: &Model, node: &ScopeNode, line: u32) -> bool {
    let function = node.function.of(model);
    function.line <= line && line <= function.end_line
}

/// Whether the function holds the call: on a line that several share, only between its columns.
fn holds(model: &Model, node: &ScopeNode, site: Site) -> bool {
    let (function, line) = (node.function.of(model), site.line);
    site.column().is_none_or(|column| {
        (function.line < line || function.column(model).is_none_or(|from| from.get() <= column))
            && (line < function.end_line || function.end_column(model).is_none_or(|to| column < to.get()))
    })
}

/// Whether the call can see it: one that is declared in an anonymous function is a name of that function alone.
fn placed(model: &Model, node: &ScopeNode, site: Site) -> bool {
    node.function.of(model).local_to(model).is_none_or(|span| span_holds(span.of(model), site.line, site.column()))
}

/// Whether one of the names in the text, which can be a pattern, is this one: `/[A-Za-z_$][\w$]*/g`.
fn writes_name(text: &str, name: &str) -> bool {
    let names = text.split(|c: char| !is_word(c) && c != '$').map(|word| word.trim_start_matches(|c: char| c.is_ascii_digit()));
    names.into_iter().any(|word| !word.is_empty() && word == name)
}

/// Whether a template writes the call: it stands in a handler of one (`<Comp@open@660>`), or in the set-up code, where the
/// plugin marks it. `is_inside` says that another function holds the caller.
// port: src/core/symbol-linker.ts#callsFromTemplate@e9d89ec01d2c
fn is_from_template(symbol: &str, marked: bool, is_inside: bool) -> bool {
    symbol.starts_with('<') && !is_inside && (symbol.contains('@') || (symbol == SETUP && marked))
}
