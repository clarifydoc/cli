//! What a function sees of the functions that it is written in.

use file_tree::Node;
use lookup::{LookupMap, LookupSet};

use crate::angularjs::injected_types;
use crate::destructured_params::param_name_set;
use crate::functions_classes::bodies::scan_body;
use crate::functions_classes::reader::extract_js_params;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::records::{Function, Local, Param, Text};
use crate::syntax::{fields, kinds, Steps};

/// The names that a function binds, with their types: its parameters, the variables of its body, and what a container hands to it.
#[derive(Default)]
pub struct Bound<'t> {
    params: Vec<Param<'t>>,
    locals: Vec<Local<'t>>,
    /// AngularJS hands a parameter what is registered under its name.
    injected: Option<LookupMap<Text<'t>, Text<'t>>>,
}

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
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.capturedTypes@ab6cdc124938
fn captured_types<'t>(index: &Index<'t>, node: Node<'t>, mut own: LookupSet<Text<'t>>) -> Vec<Local<'t>> {
    let k = kinds();
    let mut captured = Vec::new();
    for around in node.around().take_while(|node| !node.is_one_of(&[k.class_body, k.program])) {
        let is_function = around.is_one_of(&[
            k.method_definition,
            k.function_declaration,
            k.generator_function_declaration,
            k.arrow_function,
            k.function_expression,
            k.generator_function,
        ]);
        if !is_function {
            continue;
        }
        let bound = index.enclosing_types().of(around, || enclosing_types(index, around));
        for param in &bound.params {
            if !own.insert(param.name.clone()) {
                continue;
            }
            let of = param.of.clone().or_else(|| bound.injected.as_ref()?.get(&param.name).cloned());
            // A pattern has no name of its own.
            let is_name = param.name.starts_with(|first: char| first.is_ascii_alphabetic() || matches!(first, '_' | '$'));
            if let Some(of) = of.filter(|of| is_name && !of.is_empty()) {
                captured.push(Local { name: param.name.clone(), of, ..Local::default() });
            }
        }
        captured.extend(bound.locals.iter().filter(|local| own.insert(local.name.clone())).cloned());
    }
    captured
}

// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.enclosingTypes@31e77bf9cf8f
fn enclosing_types<'t>(index: &Index<'t>, function: Node<'t>) -> Bound<'t> {
    let f = fields();
    let params = extract_js_params(index, function.child(f.parameters).or_else(|| function.child(f.parameter)), None);
    let body = function.child_of(f.body, kinds().statement_block);
    let locals = if body.is_some() { scan_body(index, body, &param_name_set(&params), &params, None).local_types } else { Vec::new() };
    let names: Vec<Text> = params.iter().map(|param| param.name.clone()).collect();
    Bound { injected: injected_types(index, function, &names), params, locals }
}
