//! Where the values of a request go in the tree of a file: `src/extractors/plugins/shared/handler-taint.ts`, the same walk for
//! each language that has one.
//!
//! A handler is followed statement after statement ([`walk`]). A name that is given a value of the request has it until it is
//! given another one or a condition checks it ([`guards`]). What the handler hands to a function of the file is followed there.
//! What the grammar of a language calls its parts, and which calls clean a value or must not have one, is its [`TaintSpec`].

mod guards;
mod names;
mod part;
mod spec;
mod trail;
mod walk;

use std::borrow::Cow;

use file_core::Tainted;
use file_program::{Sink, Taint, TaintedFunction};
use js_regex::js_regex;
use lookup::LookupMap;

pub use names::{bound_names, names_where};
pub use part::Part;
pub use spec::{Assignment, Call, Danger, Pattern, TaintSpec, Worth};
use walk::{Facts, File, Way, Ways};

/// Follows the values of requests through the functions of a tree.
///
// port: src/extractors/plugins/shared/handler-taint.ts#handlerTaint@be6b2f3d6d9d
pub fn followed(root: Part, spec: &dyn TaintSpec) -> Taint<'static> {
    let mut functions = Vec::new();
    let mut by_name: LookupMap<&str, Vec<Part>> = LookupMap::new();
    for part in root.all_named() {
        if spec.functions().contains(&part.kind()) {
            functions.push(part);
            if let Some(name) = spec.function_name(part).filter(|name| !name.is_empty()) {
                by_name.entry(name).or_default().push(part);
            }
        }
    }
    let mut file = File::new(spec, by_name);
    let mut findings = Vec::new();
    let mut seen = Vec::new();
    let mut others = Vec::new();
    for function in functions {
        let Some(given) = spec.handler(function) else {
            others.push(function);
            continue;
        };
        let given = given.into_iter().map(|name| {
            let way = Way::of_parameter(function, &name);
            (name, way)
        });
        for reached in file.reached(function, given.collect(), 0) {
            let place = (reached.line, reached.category);
            if !seen.contains(&place) {
                seen.push(place);
                findings.push(reached.finding());
            }
        }
    }
    let Facts { cleared, calls } = std::mem::take(&mut file.facts);
    let functions = others.into_iter().filter_map(|function| summary(&mut file, function)).collect();
    Taint { tainted: Tainted { findings, cleared }, functions, calls }
}

/// Which parameters of a function that is no handler reach a dangerous call, for those who call it in other files. None: none
/// does.
///
// port: src/extractors/plugins/shared/handler-taint.ts#summarize@41cbc57f8a43
fn summary<'a>(file: &mut File<'a>, function: Part<'a>) -> Option<TaintedFunction<'static>> {
    let name = file.spec.function_name(function).filter(|name| !name.is_empty())?;
    let all = file.spec.parameters(function);
    let given = all.iter().filter(|name| !js_regex!(r"^(?:self|cls|this)$").test(**name));
    let given: Ways = given.map(|name| (name.to_string(), Way::from(function.line(), format!("parameter {name}")))).collect();
    if given.is_empty() {
        return None;
    }
    // What a method is called on is no argument.
    let has_receiver = all.first().is_some_and(|first| js_regex!(r"^(?:self|cls)$").test(*first));
    let mut sinks = Vec::new();
    for reached in file.reached(function, given, 1) {
        let [(line, first), steps @ ..] = &reached.flow[..] else { continue };
        let last = steps.last().map_or(first, |(_, last)| last);
        // What stands on the line of the function itself is told in the note of the parameter.
        let Some(start) = js_regex!(r"^parameter ([^\s;]+)(?:; ([\s\S]+))?").exec(first.as_str(), 0) else { continue };
        let (parameter, on_its_line) = (start.get(1).unwrap_or_default(), start.get(2));
        let Some(param) = all.iter().position(|name| *name == parameter).and_then(|at| at.checked_sub(usize::from(has_receiver))) else { continue };
        // Both are taken from the note: a name of the file that stands before it on the line can be the word `reaches`.
        let what = js_regex!(r"reaches (.+?) of ").first_group(last.as_str()).unwrap_or("a sink").to_string();
        let callee = js_regex!(r"of (\S+)\(\)").first_group(last.as_str()).unwrap_or_default().to_string();
        sinks.push(Sink {
            param: param as u32,
            line: reached.line,
            category: reached.category,
            cwe: reached.cwe,
            what: Cow::Owned(what),
            callee: Cow::Owned(callee),
            path: on_its_line.map(|note| (*line, note.to_string())).into_iter().chain(steps.iter().cloned()).collect(),
        });
    }
    (!sinks.is_empty()).then(|| {
        let holder = file.spec.holder(function);
        let line = holder.unwrap_or(function).line();
        TaintedFunction { name: Cow::Owned(name.to_string()), line, is_held: holder.is_some(), sinks }
    })
}
