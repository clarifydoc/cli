//! What a function sees of the functions that it is written in.

use std::cell::OnceCell;
use std::rc::Rc;

use file_tree::Node;
use lookup::{LookupMap, LookupSet};
use model::is_word;

use crate::angularjs::injected_types;
use crate::destructured_params::param_name_set;
use crate::functions_classes::bodies::scan_body;
use crate::functions_classes::reader::extract_js_params;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::records::{Function, Local, Text};
use crate::shared::node_helpers::{is_function, parameter_list};
use crate::syntax::{fields, kinds, Steps};

/// What a function binds, its parameters and the variables of its body: each name with its type, or without where nothing says it,
/// and how many with one a function written in it sees.
#[derive(Default)]
pub struct Bound<'t> {
    names: LookupMap<Text<'t>, usize>,
    rows: Vec<(Text<'t>, Option<Local<'t>>)>,
    seen: OnceCell<usize>,
}

impl<'t> Bound<'t> {
    /// The first binding of a name counts.
    fn add(&mut self, name: Text<'t>, local: Option<Local<'t>>) {
        if !self.names.contains_key(&name) {
            self.names.insert(name.clone(), self.rows.len());
            self.rows.push((name, local));
        }
    }
}

/// More names than these around a function written in place are not all its own to carry: the answer for a component that opens some
/// thousand dialogs would hold each name once per dialog.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#MANY_AROUND@592fd68048ef
const MANY_AROUND: usize = 1_000;
/// How many initializers in a row are followed from a name.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#AROUND_STEPS@64dc4ddf3a1e
const AROUND_STEPS: usize = 4;

/// What each function binds. Every function in the wrapper of a bundle asks for that of the wrapper.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#ENCLOSING_TYPES@e8c2d4d2bc18
pub type EnclosingTypes<'t> = PerNode<Bound<'t>>;

/// A function that is written in others sees what they bind, so `warn(club: Club) { … subscribe(() => club.save()) }` says what `club` is
/// in the inner one.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.closeOver@81c8270d89c5
pub(super) fn close_over<'t>(index: &Index<'t>, function: &mut Function<'t>, node: Node<'t>) {
    let own = function.params.iter().map(|param| &param.name).chain(function.local_types.iter().map(|local| &local.name)).cloned().collect();
    let captured = captured_types(index, node, own);
    if captured.is_empty() {
        return;
    }
    if function.local_types.is_empty() {
        function.order.push(("localTypes", "blockScope"));
    }
    function.local_types.extend(captured);
}

/// The names with a type that the functions around a function bind, the nearest first, but for those that something nearer binds.
/// Where very many names are bound around it, it has only those it names.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.capturedTypes@159f05790af7
fn captured_types<'t>(index: &Index<'t>, node: Node<'t>, mut own: LookupSet<Text<'t>>) -> Vec<Local<'t>> {
    let k = kinds();
    let outside = node.around().take_while(|node| !node.is_one_of(&[k.class_body, k.program])).filter(|node| is_function(*node));
    let around: Vec<_> = outside.map(|function| index.enclosing_types().of(function, || enclosing_types(index, function))).collect();
    if around.first().is_some_and(|nearest| *nearest.seen.get_or_init(|| typed_names(&around)) > MANY_AROUND) {
        return named_around(node.text(), own, &around);
    }
    let rows = around.iter().flat_map(|bound| &bound.rows);
    rows.filter(|(name, _)| own.insert(name.clone())).filter_map(|(_, local)| local.clone()).collect()
}

/// How many names the functions around, the nearest first, bind with a type, each by its nearest binding.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#typedNames@e36fb413c907
fn typed_names(around: &[Rc<Bound>]) -> usize {
    let mut names = LookupSet::new();
    let rows = around.iter().flat_map(|bound| &bound.rows);
    rows.filter(|(name, local)| names.insert(name) && local.is_some()).count()
}

/// The words of a text, where a letter that is no ASCII is one of a word.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#wordsOf@5565a96ba09e
fn words_of(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| c.is_ascii() && !is_word(c) && c != '$').filter(|word| !word.is_empty())
}

/// The names with a type of the functions around, the nearest first, that a text names, and those that say what these are.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#namedAround@fd5caa1f7f57
fn named_around<'t>(text: &'t str, mut own: LookupSet<Text<'t>>, around: &[Rc<Bound<'t>>]) -> Vec<Local<'t>> {
    let mut named: Vec<Local<'t>> = Vec::new();
    let mut names: Vec<Text<'t>> = words_of(text).map(Text::from).collect();
    for _ in 0..=AROUND_STEPS {
        let mut further = Vec::new();
        for name in names {
            if !own.insert(name.clone()) {
                continue;
            }
            let bound = around.iter().find_map(|bound| bound.names.get(&name).map(|at| &bound.rows[*at].1));
            let Some(local) = bound.and_then(Option::as_ref) else { continue };
            let said = [&local.from, &local.alias_of, &local.qualifier, &local.key].into_iter().flatten();
            further.extend(said.flat_map(|said| words_of(said)).map(|word| Text::from(word.to_string())));
            named.push(local.clone());
        }
        names = further;
    }
    named
}

// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.enclosingTypes@b0c80ecfced2
fn enclosing_types<'t>(index: &Index<'t>, function: Node<'t>) -> Bound<'t> {
    let f = fields();
    let params = extract_js_params(index, parameter_list(function), None);
    let body = function.child_of(f.body, kinds().statement_block);
    let locals = if body.is_some() { scan_body(index, body, &param_name_set(&params), &params, None).local_types } else { Vec::new() };
    let names: Vec<Text> = params.iter().map(|param| param.name.clone()).collect();
    let injected = injected_types(index, function, &names);
    let mut bound = Bound::default();
    for param in params {
        let of = param.of.or_else(|| injected.as_ref()?.get(&param.name).cloned());
        // A pattern has no name of its own.
        let is_name = param.name.starts_with(|first: char| first.is_ascii_alphabetic() || matches!(first, '_' | '$'));
        let local = of.filter(|of| is_name && !of.is_empty()).map(|of| Local { name: param.name.clone(), of, ..Local::default() });
        bound.add(param.name, local);
    }
    for local in locals {
        bound.add(local.name.clone(), Some(local));
    }
    bound
}
