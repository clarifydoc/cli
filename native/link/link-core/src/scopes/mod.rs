//! Which function a line stands in, and what is declared inside a function.

pub(crate) mod block_locals;
mod callable_nesting;
mod handed;
mod handler_in_file;
mod member_names;
mod nested;

pub(crate) use callable_nesting::{span_holds, NestedScopes, ScopeNode};
pub(crate) use handed::HandedReach;

use crate::groups::Groups;
use crate::{Cx, Site};
pub(crate) use handed::leaf_of_name;
use handed::Handed;
use link_api::{Cached, PerFile, Text};
use model::{Confidence, FileId, FunctionInfo, FunctionInfoLocalTypes, Id, Num};
use nested::Owned;
use std::rc::Rc;

/// The function inside a function that a bare call means.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Nested {
    pub function: Id<FunctionInfo>,
    /// The class of a member of an anonymous instance, which is a method for the plugin (`ScopeNode::class`).
    pub class: Option<Text>,
    /// `Inferred` for the one of the name that the caller is handed.
    pub confidence: Confidence,
    /// The plugin read the scopes itself.
    pub stated: bool,
}

#[derive(Default)]
pub(crate) struct Cache {
    functions_by_name: PerFile<Groups<Id<FunctionInfo>>>,
    /// By class and name, the first method of a name.
    class_methods: PerFile<Box<[Method]>>,
    /// `memos.nestedScopes`, and the nesting of the files that have no nested scope: who asks for the classes that a function
    /// declares reads it too.
    nesting: PerFile<NestedScopes>,
    /// `scopesOf` of the route handlers.
    of_handlers: PerFile<handler_in_file::FileScopes>,
    /// `memos.classOwners`.
    class_owners: Cached<(FileId, Text), Rc<[Owned]>>,
    /// `memos.namesakesByPosition`: the functions of a name by where they begin, each with the last line that one of those up
    /// to it reaches.
    namesakes: Cached<(FileId, Text), Rc<[Begun]>>,
    /// `memos.scopedSpans`.
    pub(crate) scoped_spans: Cached<Id<FunctionInfo>, bool>,
    /// `argFactsOf` and `memberCopiesOf`.
    handed: Cached<Id<FunctionInfo>, Rc<Handed>>,
    /// `NestedScopes.handsDownReach`, by the helper: its name is that of the call.
    handed_down: Cached<Id<FunctionInfo>, Rc<HandedReach>>,
}

/// A function, and the last line that it or one that begins before it reaches.
type Begun = (Id<FunctionInfo>, u32);

/// A line, and the column where one is known.
type Place = (u32, Option<u32>);

/// The class, the name and the function.
type Method = (Text, Text, Id<FunctionInfo>);

impl<'r, 'm> Cx<'r, 'm> {
    /// The functions of a name in the order of the file.
    // port: src/core/symbol-linker.ts#functionsNamed@fb1b48f7c2ca
    pub(crate) fn functions_named(self, file: FileId, name: Text) -> impl DoubleEndedIterator<Item = Id<FunctionInfo>> + ExactSizeIterator + 'r {
        let rows = || {
            let functions = self.run.analysis(file).functions;
            functions.ids().map(|id| (id.of(self.run.model()).name.into(), id)).collect()
        };
        self.caches.scopes.functions_by_name.of(self.run, file, || Groups::new(rows())).of(name)
    }

    /// The first method of the name that a class of the name writes. A later class of the name adds only names the earlier
    /// ones lack.
    // port: src/core/symbol-linker.ts#classMethodsNamed@db794c7e995d
    pub(crate) fn class_method_named(self, file: FileId, class: Text, name: Text) -> Option<Id<FunctionInfo>> {
        let model = self.run.model();
        let methods = self.caches.scopes.class_methods.of(self.run, file, || {
            let classes = self.run.analysis(file).classes.of(model);
            let of_class = |class: &'m model::ClassInfo| class.methods.ids().map(|id| (self.run.class_name(class), id.of(model).name.into(), id));
            let mut methods: Vec<Method> = classes.iter().flat_map(of_class).collect();
            methods.sort_by_key(key_of);
            methods.dedup_by_key(|method| key_of(method));
            methods.into()
        });
        let at = methods.binary_search_by_key(&(class.index(), name.index()), key_of).ok()?;
        Some(methods[at].2)
    }

    /// The function or method that a line stands in below its first one: the shortest of them, the first where two are as
    /// short. A route that is written on a method is not inside it.
    // port: src/core/symbol-linker.ts#callableAtLine@9473ee7f068f
    pub(crate) fn callable_at_line(self, file: FileId, line: u32) -> Option<Text> {
        self.shortest_callable(file, |function| function.line < line && line <= function.end_line)
    }

    /// The shortest of the functions and methods that hold a line, the first where two are as short. `holds` says whether the
    /// first line of a function is inside it.
    pub(crate) fn shortest_callable(self, file: FileId, holds: impl Fn(&FunctionInfo) -> bool) -> Option<Text> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        let functions = analysis.functions.of(model).iter().map(|function| (None, function));
        let methods = analysis.classes.of(model).iter().flat_map(|class| class.methods.of(model).iter().map(move |method| (Some(class), method)));
        let around = functions.chain(methods).filter(|(_, function)| holds(function));
        let (class, function) = around.min_by_key(|(_, function)| function.end_line - function.line)?;
        Some(class.map_or(function.name.into(), |class| run.texts.member(run.class_name(class), function.name)))
    }

    /// The line of the call that is asked for, for who asks about the caller itself (`ctx.callAt?.symbol === symbol`). `None`
    /// for another function, of which every line counts. It is the row of [`Calls::call_at`](crate::Calls::call_at): whoever
    /// types what a function gives has set the row of that function there.
    pub(crate) fn line_of_call_in(self, symbol: Text) -> Option<u32> {
        self.caches.calls.call_at.get().filter(|at| at.symbol == symbol).map(|at| at.line)
    }

    /// The same for who has the call: where no row is set, it is that of the call.
    pub(crate) fn line_within(self, site: Site<'m>, symbol: Text) -> Option<u32> {
        match self.caches.calls.call_at.get() {
            Some(_) => self.line_of_call_in(symbol),
            None => site.line_in(symbol),
        }
    }

    /// Where the call that is asked for stands, for who asks about the caller itself: [`Cx::line_of_call_in`] with its column.
    fn place_of_call_in(self, symbol: Text) -> Option<Place> {
        self.caches.calls.call_at.get().filter(|at| at.symbol == symbol).map(|at| (at.line, at.column))
    }

    /// The function of the caller. Of several that bear its name it is the one whose span holds the call, whose parameters and
    /// locals alone type it; the first where none does.
    // port: src/core/symbol-linker.ts#overloadHolding@272c44596bc2
    fn overload_holding(self, file: FileId, symbol: Text, at: Option<Place>) -> Option<Id<FunctionInfo>> {
        let mut named = self.functions_named(file, symbol);
        if let Some(first) = named.next() {
            let holding = at.filter(|_| named.len() > 0).and_then(|at| self.namesake_holding(file, symbol, at));
            return Some(holding.unwrap_or(first));
        }
        let method = self.cut_at_first_dot(symbol).and_then(|(class, name)| self.class_method_named(file, class, name));
        let (Some(first), Some((line, _))) = (method, at) else { return method };
        let holds = |method: &Id<FunctionInfo>| {
            let method = method.of(self.run.model());
            method.line <= line && line <= method.end_line
        };
        if holds(&first) {
            return method;
        }
        self.method_overloads(file).of(symbol).find(holds).or(method)
    }

    /// Of several functions of the name the innermost whose span holds the place: by the column on a line that they share.
    // port: src/core/symbol-linker.ts#namesakeHolding@6d53643e31c7
    fn namesake_holding(self, file: FileId, name: Text, (line, column): Place) -> Option<Id<FunctionInfo>> {
        let model = self.run.model();
        let namesakes = self.namesakes_by_position(file, name);
        let begun = namesakes.partition_point(|(function, _)| function.of(model).line <= line);
        let holds = |function: &FunctionInfo| {
            let after_begin = function.line < line || !matches!((column, function.column(model).map(Num::get)), (Some(at), Some(begin)) if at < begin);
            let before_end = line < function.end_line || !matches!((column, function.end_column(model).map(Num::get)), (Some(at), Some(end)) if at >= end);
            after_begin && before_end && line <= function.end_line
        };
        // Nothing before one that all of them end before can hold the place.
        let reaching = namesakes[..begun].iter().rev().take_while(|(_, last)| *last >= line);
        reaching.map(|(function, _)| *function).find(|function| holds(function.of(model)))
    }

    // port: src/core/symbol-linker.ts#namesakesByPosition@b9430916ee96
    fn namesakes_by_position(self, file: FileId, name: Text) -> Rc<[(Id<FunctionInfo>, u32)]> {
        self.caches.scopes.namesakes.get_or((file, name), || {
            let model = self.run.model();
            let mut sorted: Vec<_> = self.functions_named(file, name).map(|function| (function, 0)).collect();
            sorted.sort_by_key(|(function, _)| (function.of(model).line, function.of(model).column(model).map_or(0, Num::get)));
            let mut last = 0;
            for (function, reached) in &mut sorted {
                last = last.max(function.of(model).end_line);
                *reached = last;
            }
            sorted.into()
        })
    }

    /// The function of the caller. Where [`Cx::has_block_locals`] is true of it, only the locals count that its line sees:
    /// [`Cx::caller_locals`].
    // port: src/core/symbol-linker.ts#findEnclosingCallable@ee6da67822ab
    pub(crate) fn find_enclosing_callable(self, site: Site<'m>, symbol: Text) -> Option<Id<FunctionInfo>> {
        let at = match self.caches.calls.call_at.get() {
            Some(_) => self.place_of_call_in(symbol),
            None => site.line_in(symbol).map(|line| (line, site.column())),
        };
        self.overload_holding(site.file, symbol, at)
    }

    /// The same for who has no call at hand. Only the locals of [`Cx::locals_in_sight`] count.
    pub(crate) fn enclosing_callable(self, file: FileId, symbol: Text) -> Option<Id<FunctionInfo>> {
        self.overload_holding(file, symbol, self.place_of_call_in(symbol))
    }

    /// The same for who knows the line of the call and no more of it, with the locals that the line sees. Of two functions of
    /// the name on one line it is the inner one, as nothing says the column.
    pub(crate) fn enclosing_callable_at(self, file: FileId, symbol: Text, line: u32) -> Option<(Id<FunctionInfo>, Vec<&'m FunctionInfoLocalTypes>)> {
        let at = match self.caches.calls.call_at.get() {
            Some(_) => self.place_of_call_in(symbol),
            None => Some((line, None)),
        };
        let found = self.overload_holding(file, symbol, at);
        found.map(|function| (function, self.locals_visible_at(function, at.map(|(line, _)| line)).collect()))
    }

    /// The locals of the caller that its line sees: what `findEnclosingCallable` gives in place of all of them.
    pub(crate) fn caller_locals(self, site: Site<'m>, caller: Id<FunctionInfo>) -> impl Iterator<Item = &'m FunctionInfoLocalTypes> {
        self.locals_visible_at(caller, self.line_within(site, site.symbol))
    }

    /// The same of the function that [`Cx::enclosing_callable`] found for `symbol`.
    pub(crate) fn locals_in_sight(self, symbol: Text, function: Id<FunctionInfo>) -> impl Iterator<Item = &'m FunctionInfoLocalTypes> {
        self.locals_visible_at(function, self.line_of_call_in(symbol))
    }

    /// Whether the line of the call sees every local of that function. Where it does not, the TypeScript holds a copy of the
    /// function with fewer locals, which is no function of the file and in no index of them.
    pub(crate) fn sees_all_locals(self, symbol: Text, function: Id<FunctionInfo>) -> bool {
        let all = function.of(self.run.model()).local_types.map_or(0, |locals| locals.len());
        self.locals_in_sight(symbol, function).count() == all
    }

    /// The function the call stands in: of several that bear the caller's name the one whose span holds the call.
    // port: src/core/symbol-linker.ts#callableHolding@743dc8f4fbd9
    pub(crate) fn callable_holding(self, site: Site<'m>) -> Option<Id<FunctionInfo>> {
        if self.functions_named(site.file, site.symbol).len() > 1 {
            if let Some(own) = self.namesake_holding(site.file, site.symbol, (site.line, site.column())) {
                return Some(own);
            }
        }
        self.find_enclosing_callable(site, site.symbol)
    }

    /// The locals of the function that a line of it sees, in their order; without a line all of them.
    // port: src/core/symbol-linker.ts#localsVisibleAt@b99c1ff3eb43
    pub(crate) fn locals_visible_at(self, function: Id<FunctionInfo>, line: Option<u32>) -> impl Iterator<Item = &'m FunctionInfoLocalTypes> {
        block_locals::visible_locals(self.run.model(), function, line.filter(|_| self.has_block_locals(function)))
    }

    /// Whether a local of the function states the block it is declared in. Where it does, only the locals that a line sees
    /// count (`localsVisibleAt`).
    // port: src/core/symbol-linker.ts#hasBlockLocals@d2b8c789b66b
    pub(crate) fn has_block_locals(self, function: Id<FunctionInfo>) -> bool {
        let of = function.of(self.run.model());
        if of.local_types.is_none() {
            return false;
        }
        self.caches.scopes.scoped_spans.get_or(function, || block_locals::states_blocks(self.run.model(), of))
    }
}

fn key_of((class, name, _): &Method) -> (usize, usize) {
    (class.index(), name.index())
}

#[cfg(test)]
mod tests;
