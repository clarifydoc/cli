//! Values that run code when they change: the cells of a component, who gives them a value, and what runs then.
//!
//! A cell is named by the scope that declares it and its name (`12:filters.league`): the component, the class, the script.

mod component;
pub mod options;
pub mod parts;
mod props;
mod store_reads;
pub mod subject_listens;
mod vuex_state_reads;

use std::collections::BTreeSet;
use std::rc::Rc;

use file_tree::Node;
use lookup::{LookupMap, LookupSet};
use model::compare;

pub use self::component::pattern_names;
use self::options::{own_members, watch_of};
use self::parts::{groups, is_truthy_only, Callback, WritesMeeting};
pub use self::store_reads::{getter_key, VUEX};
pub use self::vuex_state_reads::state_param_reads;
use crate::index::Index;
use crate::node_utils::{innermost, NamedLines};
use crate::records::{CellTrigger, CellWrite, ReactiveCells, StoreRead, Text, SETUP};
use crate::syntax::kinds;
use crate::template_targets::{decode_targets, TemplateTarget};

/// What is watched, and what runs.
pub struct Watch<'t> {
    pub member: Node<'t>,
    pub path: Text<'t>,
    pub deep: bool,
    pub immediate: bool,
    pub callbacks: Vec<WatchCallback<'t>>,
}
#[derive(Clone)]
pub struct WatchCallback<'t> {
    pub name: Option<Text<'t>>,
    pub node: Option<Node<'t>>,
    /// The method that runs, where the watcher only names it.
    pub callee: Option<&'t str>,
}

/// The cells that something reads. One that is read with all below it ends with `*`.
pub type Cells = BTreeSet<Rc<str>>;

/// A value given to a cell.
pub struct Write<'t> {
    pub cell: Rc<str>,
    /// The statement, nothing for one of the template.
    pub node: Option<Node<'t>>,
    pub line: u32,
    pub spelling: Text<'t>,
    /// It only switches off.
    pub falsy: bool,
}

/// Something that runs when a cell changes.
pub struct Trigger<'t> {
    pub cells: Cells,
    pub hook: &'t str,
    pub runs: Callback<'t>,
    pub at: Node<'t>,
    pub immediate: bool,
}

/// A watcher of a property of the component, which who uses the component changes.
pub struct PropTrigger<'t> {
    pub props: Vec<&'t str>,
    pub hook: &'t str,
    pub runs: Callback<'t>,
    pub at: Node<'t>,
    /// Its callback is a function of its own only because it reads a property.
    pub held_here: bool,
}

/// A callback on a member of a service that a class holds.
pub struct SubjectListener<'t> {
    pub callback: Node<'t>,
    pub hook: &'static str,
    pub via: &'t str,
    pub field: &'t str,
    pub at: Node<'t>,
    pub class: Node<'t>,
    /// The member of the class it stands in, where only the template in another file says whether that is listened to.
    pub pending_member: Option<&'t str>,
}

/// A watcher of what a store holds.
pub struct StoreTrigger<'t> {
    pub reads: Vec<StoreRead<'t>>,
    pub runs: Callback<'t>,
    pub at: Node<'t>,
    pub immediate: bool,
    pub truthy_only: bool,
}

/// A value that a component gives to what a store holds. The path is empty for all of it.
pub struct StoreValue<'t> {
    pub factory: &'t str,
    pub path: String,
    /// The statement, nothing for one of the template.
    pub node: Option<Node<'t>>,
    pub line: u32,
    pub falsy: bool,
}

/// All that a tree says of its cells.
#[derive(Default)]
pub struct CellFacts<'t> {
    pub writes: Vec<Write<'t>>,
    pub triggers: Vec<Trigger<'t>>,
    /// The functions that are named by what runs them, by the numbers of their nodes.
    pub held: LookupMap<usize, Text<'t>>,
    pub option_names: LookupMap<usize, Text<'t>>,
    pub prop_triggers: Vec<PropTrigger<'t>>,
    pub subject_listens: Vec<SubjectListener<'t>>,
    pub store_triggers: Vec<StoreTrigger<'t>>,
    pub store_writes: Vec<StoreValue<'t>>,
    counts: Counts,
}

impl<'t> CellFacts<'t> {
    /// Names a function by its line and what runs it, if it has no such name yet.
    ///
    // port: src/extractors/plugins/javascript/reactive-cells.ts#holdCallbacks@2ae28eacb886
    fn hold(&mut self, hook: &str, callback: Node<'t>) {
        if self.held.contains_key(&callback.index()) {
            return;
        }
        let name = self.counts.numbered(held_name(hook, callback));
        self.held.insert(callback.index(), name.into());
    }

    /// The name of the function that a callback is.
    pub fn name_of(&self, runs: &Callback<'t>) -> Option<Text<'t>> {
        match runs.node {
            Some(node) => self.held.get(&node.index()).or_else(|| self.option_names.get(&node.index())).cloned(),
            None => runs.callee.map(Into::into),
        }
    }
}

fn held_name(hook: &str, callback: Node) -> String {
    format!("<{hook}@{}>", callback.row() + 1)
}

/// How many functions there are of each name.
#[derive(Default)]
struct Counts(LookupMap<String, u32>);

impl Counts {
    /// The name of one more of these: the second one of a line is `<watch@12#2>`.
    fn numbered(&mut self, name: String) -> String {
        let count = self.0.entry(name.clone()).or_insert(0);
        *count += 1;
        match name.strip_suffix('>') {
            Some(start) if *count > 1 => format!("{start}#{count}>"),
            _ => name,
        }
    }
}

/// The function that gives a value in a line. A statement of the template, which has no node, is the component's own.
pub fn writer_of<'t>(functions: &[NamedLines<'t>], node: Option<Node<'t>>, line: u32) -> Option<Text<'t>> {
    match node {
        None => Some(Text::Borrowed(SETUP)),
        Some(_) => innermost(functions, line).map(|function| function.name.clone()).filter(|name| !name.is_empty()),
    }
}

/// What a statement of the template gives a value, and its line.
pub struct TemplateStatement<'t> {
    pub line: u32,
    pub targets: Vec<TemplateTarget<'t>>,
}

/// The statements of the template that are written into the text as comments.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#templateWritesOf@30f933a1d3ab
fn template_writes_of<'t>(index: &Index<'t>) -> Vec<TemplateStatement<'t>> {
    let statement = |comment: Node<'t>| {
        let targets = decode_targets(comment.text().strip_prefix("/*tpl-write ")?.strip_suffix("*/")?);
        (!targets.is_empty()).then(|| TemplateStatement { line: index.line(comment), targets })
    };
    index.of(kinds().comment).filter_map(statement).collect()
}

/// Each part adds to what the parts before it have found.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#reactiveCellsOf@eb7bc39422bb
pub fn reactive_cells_of<'t>(index: &Index<'t>) -> CellFacts<'t> {
    let template = template_writes_of(index);
    let mut facts = component::read(index, &template);
    options::add_options_api(index, &mut facts, &template);
    props::add_prop_watchers(index, &mut facts);
    subject_listens::add_listeners(index, &mut facts);
    store_reads::add_store_watchers(index, &mut facts, &template);
    vuex_state_reads::add_vuex_options(index, &mut facts);
    vuex_state_reads::add_vuex_calls(index, &mut facts);
    facts
}

/// The name by which a callback written in place is a function of its own.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#reactiveCallbackName@611465446c56
pub fn reactive_callback_name<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    index.cells().held.get(&node.index()).cloned()
}

/// The watchers of a component's `watch` group, each callback with the name it has as a function.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#optionsWatchers@c9bebe33c83d
pub fn options_watchers<'t>(index: &Index<'t>, options: Node<'t>) -> Vec<Watch<'t>> {
    let Some(group) = groups(options, "watch").last() else { return Vec::new() };
    let taken = own_members(options);
    let mut found: Vec<Watch> = group.named_children().flat_map(|member| watch_of(index, member, &taken)).collect();
    let mut counts = Counts::default();
    for name in found.iter_mut().flat_map(|watch| &mut watch.callbacks).filter_map(|callback| callback.name.as_mut()) {
        *name = counts.numbered(name.to_string()).into();
    }
    found
}

/// The writes that run something and what they run, each by the function it stands in.
///
// port: src/extractors/plugins/javascript/reactive-cells.ts#reactiveCells@93e83e757e03
pub fn reactive_cells<'t>(index: &Index<'t>, functions: &[NamedLines<'t>]) -> Option<ReactiveCells<'t>> {
    let facts = index.cells();
    let declared: LookupSet<&str> = functions.iter().map(|function| &*function.name).collect();
    let mut triggers = Vec::new();
    let mut runs_at_setup = false;
    for trigger in &facts.triggers {
        let Some(function) = facts.name_of(&trigger.runs).filter(|name| declared.contains(&**name)) else { continue };
        runs_at_setup |= trigger.immediate && trigger.runs.node.is_some_and(|node| facts.option_names.contains_key(&node.index()));
        let mut cells: Vec<Text> = trigger.cells.iter().map(|cell| cell.to_string().into()).collect();
        cells.sort_by(|a, b| compare(a, b));
        let (line, truthy_only) = (index.line(trigger.at), is_truthy_only(trigger.hook));
        triggers.push(CellTrigger { cells, function, line, truthy_only, immediate: trigger.immediate });
    }
    let watched: BTreeSet<&str> = triggers.iter().flat_map(|trigger| &trigger.cells).map(|cell| &**cell).collect();
    let meeting = WritesMeeting::new(&facts.writes);
    let mut is_met = vec![false; facts.writes.len()];
    watched.iter().flat_map(|cell| meeting.of(cell)).for_each(|write| is_met[write] = true);
    let mut writes = Vec::new();
    let mut known = LookupSet::new();
    for (write, _) in facts.writes.iter().zip(is_met).filter(|(_, is_met)| *is_met) {
        let Some(function) = writer_of(functions, write.node, write.line) else { continue };
        if known.insert((write.cell.clone(), function.clone(), write.line)) {
            let cell = write.cell.to_string().into();
            writes.push(CellWrite { cell, function, line: write.line, spelling: write.spelling.clone(), falsy: write.falsy });
        }
    }
    let component = runs_at_setup || writes.iter().any(|write| write.function == SETUP);
    let is_any = !writes.is_empty() || triggers.iter().any(|trigger| trigger.immediate);
    is_any.then_some(ReactiveCells { writes, triggers, component })
}

/// What the tests of the parts ask: the answers of the unit for a text and the functions in it.
#[cfg(test)]
mod shown {
    use file_core::pieces::json;

    use super::*;
    use crate::store_watch::store_watch;
    use crate::subject_flows::subject_flows;
    use crate::testkit::with_tree;

    pub fn lines(name: &str, line: u32, end_line: u32) -> NamedLines<'_> {
        NamedLines { name: name.into(), line, end_line }
    }

    pub fn cells(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| reactive_cells(index, functions).map_or_else(String::new, |cells| json(&cells)))
    }

    pub fn stores(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| store_watch(index, functions).map_or_else(String::new, |watch| json(&watch)))
    }

    pub fn subjects(text: &str, functions: &[NamedLines<'static>]) -> String {
        with_tree(text, |index| subject_flows(index, functions).map_or_else(String::new, |flows| json(&flows)))
    }
}
