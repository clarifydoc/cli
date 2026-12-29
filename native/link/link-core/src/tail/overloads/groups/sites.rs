//! The calls that a link stands for.

use super::super::site::SeenLocal;
use super::super::{CallSite, Choice, LinkId, OverloadId, Picking, Sites};
use crate::groups::add_once;
use crate::name_set::NameSet;
use crate::scopes::block_locals::{states_blocks, visible_locals};
use crate::Res;
use link_api::{NumberMap, NumberSet, NumberTable, Run, Text};
use model::{CallInfo, CallInfoArgFrom, ClassInfo, FileId, FunctionInfo, Id, List, Num, Str};
use std::rc::Rc;

/// What the calls of the files say that were read so far, whichever file they are in.
#[derive(Default)]
pub(super) struct Reading<'m> {
    /// Every row of a function or a method (`callRows`).
    rows: NumberSet<Id<CallInfo>>,
    /// The site of each counted row. Calls of one function that pass alike share one (`siteOfCall`).
    site_of_call: NumberMap<Id<CallInfo>, Rc<CallSite<'m>>>,
}

/// The calls of a file, by line and name.
#[derive(Default)]
pub(super) struct FileCalls<'m> {
    /// The counted ones, those that pass something else each once (`sitesOf`).
    sites: NumberMap<(u32, Text), Sites<'m>>,
    /// The references of which it is known what runs them (`referencesOf`).
    references: NumberMap<(u32, Text), Sites<'m>>,
    /// Where a call states no count (`uncountedOf`).
    uncounted: NumberSet<(u32, Text)>,
    /// A call for the scope that all of the name write there. None where they write different ones (`writtenScopesOf`).
    scopes: NumberMap<(u32, Text), Option<Id<CallInfo>>>,
}

/// The columns of the calls of a file by line and name.
pub(super) type Columns = NumberTable<(u32, Text), Vec<u32>>;

/// The locals of a caller, all of them as an overload is chosen by them.
struct Caller<'m> {
    reading: u32,
    locals: Rc<[SeenLocal<'m>]>,
    in_blocks: bool,
}

/// Reads the calls of one file (`record`, symbol-linker.ts:2831).
struct Reader<'p, 'a, 'r, 'm> {
    picking: &'p Picking<'a, 'r, 'm>,
    file: FileId,
    /// The sites of the file by line and name, as places in `made`.
    sites: NumberTable<(u32, Text), Vec<usize>>,
    references: NumberTable<(u32, Text), Vec<Rc<CallSite<'m>>>>,
    out: FileCalls<'m>,
    made: Vec<CallSite<'m>>,
    of_call: Vec<(Id<CallInfo>, usize)>,
}

impl<'m> Reader<'_, '_, '_, 'm> {
    fn read(&mut self, function: Id<FunctionInfo>, class: Option<&'m ClassInfo>) -> Res<()> {
        let cx = self.picking.cx;
        let (run, model) = (cx.run, cx.run.model());
        let declared = function.of(model);
        let mut caller: Option<Caller<'m>> = None;
        for id in declared.calls.ids() {
            let call = id.of(model);
            let key = (call.line, Text::from(call.name));
            self.picking.groups.reading.borrow_mut().rows.insert(id);
            if call.read.is_none() {
                let same = |known: &CallInfo| {
                    known.receiver_type == call.receiver_type
                        && known.global_scope(model) == call.global_scope(model)
                        && known.namespace_qualified(model) == call.namespace_qualified(model)
                };
                let scope = self.out.scopes.entry(key).or_insert(Some(id));
                *scope = scope.filter(|known| same(known.of(model)));
            }
            if call.handed(model).is_some() {
                let all = declared.local_types.map_or(0, |locals| locals.of(model).len());
                let locals: Rc<[SeenLocal]> = visible_locals(model, function, Some(call.line)).map(|local| SeenLocal { local, called: None }).collect();
                let reading = if locals.len() == all { 0 } else { self.picking.new_number() };
                let site = Rc::new(self.site(id, function, class, reading, locals));
                self.references.get_or_set(key, Vec::new).push(site);
            }
            if call.arg_count.is_none() {
                // The read of a member that runs a getter passes nothing to count.
                if call.read.is_none() {
                    self.out.uncounted.insert(key);
                }
                continue;
            }
            if caller.is_none() {
                caller = Some(self.caller(function, class)?);
            }
            let Some(caller) = &caller else { continue };
            let had = self.sites.get_or_set(key, Vec::new);
            let twin = had.iter().copied().find(|site| passes_alike(run, self.made[*site].call.of(model), call));
            if let Some(twin) = twin.filter(|twin| self.made[*twin].function == function) {
                self.made[twin].columns.push(call.column.map(Num::get));
                self.of_call.push((id, twin));
                continue;
            }
            let at = self.made.len();
            if twin.is_none() {
                had.push(at);
            }
            let seen = if caller.in_blocks { seen_at(run, function, call.line, &caller.locals) } else { None };
            let site = match seen {
                Some(seen) => CallSite { whole: Some(caller.locals.clone()), ..self.site(id, function, class, self.picking.new_number(), seen) },
                None => self.site(id, function, class, caller.reading, caller.locals.clone()),
            };
            self.made.push(site);
            self.of_call.push((id, at));
        }
        Ok(())
    }

    fn caller(&self, function: Id<FunctionInfo>, class: Option<&'m ClassInfo>) -> Res<Caller<'m>> {
        let (cx, model) = (self.picking.cx, self.picking.cx.run.model());
        let declared = function.of(model);
        let symbol = class.map_or(declared.name.into(), |class| cx.run.texts.member(cx.run.class_name(class), declared.name));
        let made = cx.called_template_view(self.file, symbol, declared)?;
        let called = |at: usize| made.as_ref().and_then(|made| made[at]);
        let locals = declared.local_types.map_or(&[][..], |locals| locals.of(model));
        Ok(Caller {
            reading: if made.is_some() { self.picking.new_number() } else { 0 },
            locals: locals.iter().enumerate().map(|(at, local)| SeenLocal { local, called: called(at) }).collect(),
            in_blocks: states_blocks(model, declared),
        })
    }

    fn site(&self, call: Id<CallInfo>, function: Id<FunctionInfo>, class: Option<&'m ClassInfo>, reading: u32, locals: Rc<[SeenLocal<'m>]>) -> CallSite<'m> {
        CallSite {
            number: self.picking.new_number(),
            call,
            columns: vec![call.of(self.picking.cx.run.model()).column.map(Num::get)],
            function,
            reading,
            locals,
            whole: None,
            class,
            file: self.file,
            typing: None,
            route_names: None,
            handed: None,
        }
    }

    fn finish(mut self) -> FileCalls<'m> {
        let made: Vec<Rc<CallSite<'m>>> = self.made.into_iter().map(Rc::new).collect();
        for (key, sites) in self.sites.rows() {
            self.out.sites.insert(*key, sites.iter().map(|site| made[*site].clone()).collect());
        }
        for (key, sites) in self.references.rows() {
            self.out.references.insert(*key, sites.iter().cloned().collect());
        }
        let mut reading = self.picking.groups.reading.borrow_mut();
        for (call, site) in self.of_call {
            reading.site_of_call.insert(call, made[site].clone());
        }
        self.out
    }
}

/// The locals of the caller that the line sees. None where it sees all of them.
fn seen_at<'m>(run: &Run<'m>, function: Id<FunctionInfo>, line: u32, all: &[SeenLocal<'m>]) -> Option<Rc<[SeenLocal<'m>]>> {
    let mut rest = all.iter();
    let visible = visible_locals(run.model(), function, Some(line));
    // Both are in the order of the function.
    let seen: Rc<[SeenLocal]> = visible.filter_map(|local| rest.find(|known| std::ptr::eq(known.local, local)).copied()).collect();
    (seen.len() < all.len()).then_some(seen)
}

/// Whether two calls of one name on a line pass the same: what they pass chooses one overload for both.
// `passesAlike`, symbol-linker.ts:2782.
fn passes_alike(run: &Run, x: &CallInfo, y: &CallInfo) -> bool {
    let model = run.model();
    let numbers = |a: Option<List<u32>>, b: Option<List<u32>>| a.map(|a| a.of(model)) == b.map(|b| b.of(model));
    x.arg_count == y.arg_count
        && x.arg_lists(model) == y.arg_lists(model)
        && x.passes_context(model) == y.passes_context(model)
        && joined_alike(run, x.arg_kinds(model), y.arg_kinds(model))
        && x.arg_values(model) == y.arg_values(model)
        && x.object_value(model) == y.object_value(model)
        && are_from_alike(run, x.arg_from(model), y.arg_from(model))
        && numbers(x.rebound_args(model), y.rebound_args(model))
        && joined_alike(run, x.template_args(model), y.template_args(model))
        && joined_alike(run, x.arg_labels(model), y.arg_labels(model))
        && x.trailing_closure(model) == y.trailing_closure(model)
        && joined_alike(run, x.trailing_labels(model), y.trailing_labels(model))
}

/// Whether the texts are the same once they are joined with commas (`a?.join() === b?.join()`): a kind may hold a comma.
fn joined_alike(run: &Run, a: Option<List<Str>>, b: Option<List<Str>>) -> bool {
    let (Some(a), Some(b)) = (a.map(|a| a.of(run.model())), b.map(|b| b.of(run.model()))) else { return a.is_none() && b.is_none() };
    if a == b {
        return true;
    }
    let joined = |list: &[Str]| list.iter().map(|text| run.text(*text)).collect::<Vec<_>>().join(",");
    let length = |list: &[Str]| list.iter().map(|text| run.text(*text).len() + 1).sum::<usize>().max(1);
    length(a) == length(b) && joined(a) == joined(b)
}

/// Whether the arguments come from the same (`JSON.stringify(x.argFrom)`).
fn are_from_alike(run: &Run, a: Option<List<CallInfoArgFrom>>, b: Option<List<CallInfoArgFrom>>) -> bool {
    let model = run.model();
    let (Some(a), Some(b)) = (a.map(|a| a.of(model)), b.map(|b| b.of(model))) else { return a.is_none() && b.is_none() };
    let types = |from: &CallInfoArgFrom| from.arg_types.map(|types| types.of(model));
    let same = |a: &CallInfoArgFrom, b: &CallInfoArgFrom| {
        a.at == b.at && a.r#type == b.r#type && a.from == b.from && a.element == b.element && a.nth == b.nth && types(a) == types(b)
    };
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
}

impl<'m> Picking<'_, '_, 'm> {
    /// The row of the call that the link was made for (`ownCall`).
    pub(in crate::tail::overloads) fn own_call(&self, link: LinkId) -> Option<Id<CallInfo>> {
        self.links.borrow().call_made_for(self.cx, link)
    }

    /// Whether the row of the link is another reading of a call that its function lists too: a route's body, the callback of a
    /// hook. It may state less than the function's own row, so its site is found by the column it begins at, else by what it
    /// passes (`secondReading`, symbol-linker.ts:2791).
    fn is_second_reading(&self, link: LinkId, call: Id<CallInfo>) -> bool {
        self.cx.run.texts.get(self.link(link).source_symbol).starts_with("route:") || !self.groups.reading.borrow().rows.contains(&call)
    }

    /// Whether the language of the file says that a call whose arguments could not be counted may mean any overload.
    fn uncounted_calls_tie(&self, file: FileId) -> bool {
        self.cx.run.call_facts(self.cx.run.language_of(file)).is_some_and(|calls| calls.uncounted_calls_tie == Some(true))
    }

    /// The calls of the file, read when one of them is first asked for.
    fn calls_of(&self, file: FileId) -> Res<Rc<FileCalls<'m>>> {
        self.groups.calls.get_or_try(file, || {
            let run = self.cx.run;
            let analysis = run.analysis(file);
            let mut calls = Reader {
                picking: self,
                file,
                sites: NumberTable::default(),
                references: NumberTable::default(),
                out: FileCalls::default(),
                made: Vec::new(),
                of_call: Vec::new(),
            };
            for function in analysis.functions.ids() {
                calls.read(function, None)?;
            }
            for class in analysis.classes.of(run.model()) {
                for method in class.methods.ids() {
                    calls.read(method, Some(class))?;
                }
            }
            Ok(Rc::new(calls.finish()))
        })
    }

    /// The calls that the link stands for: its own where that is known, else each one of its name on its line that passes
    /// something else. None where nothing is counted for it: then see [`Picking::uncounted_tie`].
    pub(in crate::tail::overloads) fn sites_of_link(&self, link: LinkId) -> Res<Sites<'m>> {
        let of = self.link(link);
        let all = self.sites_at(of.source_file, of.source_line, of.call_name)?;
        let Some(id) = (if all.is_empty() { None } else { self.own_call(link) }) else { return Ok(all) };
        let (run, model) = (self.cx.run, self.cx.run.model());
        let call = id.of(model);
        let is_second = self.is_second_reading(link, id);
        let at_column = |site: &&Rc<CallSite<'m>>| call.column.is_some_and(|column| site.columns.contains(&Some(column.get())));
        let one = |site: &Rc<CallSite<'m>>| -> Sites<'m> { [site.clone()].into() };
        if call.arg_count.is_none() {
            if is_second {
                return Ok(all);
            }
            if call.handed(model).is_some() {
                return Ok([].into());
            }
            if let Some(counted) = all.iter().find(at_column) {
                return Ok(one(counted));
            }
            let ties = call.read.is_none() && self.uncounted_calls_tie(of.source_file);
            return Ok(if ties { [].into() } else { all });
        }
        // An approximate row is another function's reading of the call that is counted exactly at its column.
        let exact = |site: &&Rc<CallSite<'m>>| site.call.of(model).arg_count_approximate.is_none();
        if let Some(exact) = all.iter().filter(exact).find(at_column).filter(|_| call.arg_count_approximate.is_some()) {
            return Ok(one(exact));
        }
        if !is_second {
            let own = self.groups.reading.borrow().site_of_call.get(&id).cloned();
            return Ok(own.map_or(all, |own| one(&own)));
        }
        let own = all.iter().find(at_column).or_else(|| all.iter().find(|site| passes_alike(run, site.call.of(model), call)));
        Ok(own.map(one).unwrap_or(all))
    }

    /// Every call of the name on the line that passes something else. It reads the calls of the whole file.
    pub(in crate::tail::overloads) fn sites_at(&self, file: FileId, line: u32, name: Text) -> Res<Sites<'m>> {
        let read = self.calls_of(file)?;
        Ok(read.sites.get(&(line, name)).cloned().unwrap_or_else(|| [].into()))
    }

    /// Where the calls of the name start on the line, each column once.
    pub(in crate::tail::overloads) fn columns_at(&self, file: FileId, line: u32, name: Text) -> Res<Rc<[u32]>> {
        let model = self.cx.run.model();
        let known = self.groups.columns.get_or(file, || {
            let analysis = self.cx.run.analysis(file);
            let methods = analysis.classes.of(model).iter().flat_map(|class| class.methods.of(model));
            let mut columns = Columns::default();
            for call in analysis.functions.of(model).iter().chain(methods).flat_map(|function| function.calls.of(model)) {
                if let Some(column) = call.column {
                    add_once(columns.get_or_set((call.line, call.name.into()), Vec::new), column.get());
                }
            }
            Rc::new(columns)
        });
        Ok(known.get((line, name)).map_or_else(|| [].into(), |columns| columns.as_slice().into()))
    }

    /// The references of the link to a function that is handed on, where it is known what runs it (`CallInfo.handed`).
    pub(in crate::tail::overloads) fn references_at(&self, link: LinkId) -> Res<Sites<'m>> {
        let of = self.link(link);
        let read = self.calls_of(of.source_file)?;
        let Some(all) = read.references.get(&(of.source_line, of.call_name)).cloned() else { return Ok([].into()) };
        let Some(call) = self.own_call(link) else { return Ok(all) };
        if self.is_second_reading(link, call) {
            return Ok(all);
        }
        Ok(all.iter().filter(|site| site.call == call).cloned().collect())
    }

    /// The call whose written scope is that of the link: its own, else one that stands for all of its name on its line. None
    /// too where these write different scopes (`rank(x) + ::rank(x)`).
    // The three lines that `throughWrittenNamespace` and `nearestNamespace` share (`writtenScopesOf`, symbol-linker.ts:4580).
    pub(in crate::tail::overloads) fn call_with_scope(&self, link: LinkId) -> Res<Option<Id<CallInfo>>> {
        let of = self.link(link);
        // The rows of the file are read before one of them is looked for.
        let read = self.calls_of(of.source_file)?;
        let own = self.own_call(link).filter(|own| !self.is_second_reading(link, *own));
        Ok(own.or_else(|| read.scopes.get(&(of.source_line, of.call_name)).copied().flatten()))
    }

    /// The tie of the whole list, for a call whose arguments could not be counted and that no counted call of the name shares,
    /// where the language says that it may then mean any of them (`uncountedTie`, symbol-linker.ts:2907). So too for one whose
    /// count was only read off its text and that no overload takes: the count is wrong, or the overload is not in the list.
    pub(in crate::tail::overloads) fn uncounted_tie(&self, list: &[OverloadId], link: LinkId) -> Res<Option<Choice>> {
        let (of, model) = (self.link(link), self.cx.run.model());
        if !self.uncounted_calls_tie(of.source_file) {
            return Ok(None);
        }
        let sites = self.sites_of_link(link)?;
        let takes = |count: u32| list.iter().map(|overload| self.overload(*overload)).any(|overload| overload.min <= count && count <= overload.max);
        let is_counted = |site: &Rc<CallSite<'m>>| site.call.of(model).arg_count_approximate.is_none() || site.arg_count(model).is_some_and(takes);
        let is_open =
            if sites.is_empty() { self.calls_of(of.source_file)?.uncounted.contains(&(of.source_line, of.call_name)) } else { !sites.iter().any(is_counted) };
        if !is_open {
            return Ok(None);
        }
        let mut lines = Vec::new();
        for overload in list.iter().map(|overload| self.overload(*overload)).filter(|overload| !overload.bodyless) {
            add_once(&mut lines, overload.line);
        }
        Ok((lines.len() > 1).then_some(Choice::Tie { lines, unconfirmed: false, closest: None }))
    }

    /// The site as a route's body types it: a changed copy with a number and a reading of its own, else the site as it is
    /// (`routeSite`, symbol-linker.ts:2921). A call of a route is one that the function around it lists too. Its variables are
    /// typed in that function, with the names first that the route itself binds: the list of the function is flat, so a name
    /// that each case of a handler binds would have the type of the first case in all of them.
    pub(in crate::tail::overloads) fn route_site(&self, site: &Rc<CallSite<'m>>, link: LinkId) -> Res<Rc<CallSite<'m>>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let of = self.link(link);
        if !run.texts.get(of.source_symbol).starts_with("route:") {
            return Ok(site.clone());
        }
        let routes = run.analysis(of.source_file).routes.of(model).iter();
        let before = routes.filter(|route| route.line <= of.source_line && cx.route_symbol_name(route) == of.source_symbol);
        // The one that starts last, and the last of those that start on one line.
        let Some(route) = before.max_by_key(|route| route.line) else { return Ok(site.clone()) };
        let Some(typing) = cx.callable_at_line(of.source_file, route.line) else { return Ok(site.clone()) };
        let own = route.local_types(model).unwrap_or_default().of(model);
        let names: NameSet = own.iter().map(|local| Text::from(local.name)).collect();
        let bound = |locals: &[SeenLocal<'m>]| -> Rc<[SeenLocal<'m>]> {
            let own = own.iter().map(|local| SeenLocal { local, called: None });
            own.chain(locals.iter().filter(|seen| !names.contains(seen.local.name.into())).copied()).collect()
        };
        Ok(Rc::new(CallSite {
            number: self.new_number(),
            reading: self.new_number(),
            locals: bound(&site.locals),
            whole: site.whole.as_deref().map(bound),
            typing: Some(typing),
            route_names: Some(Rc::new(names)),
            ..CallSite::clone(site)
        }))
    }
}
