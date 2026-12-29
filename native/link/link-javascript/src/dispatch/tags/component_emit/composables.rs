//! A composable that emits for the component that calls it: `const dialog = useDialog("match", (club) => emit("save", club))`. The composable
//! calls its parameter, and that emits.

use super::bindings::Bindings;
use super::{places_of, Links};
use crate::components::tag_key;
use crate::dispatch::tags::scripts::Scripts;
use crate::dispatch::targets::distinct_targets;
use js_regex::js_regex;
use link_api::NotAnswered;
use link_shared::dispatch::{DispatchLink, Spot};
use link_shared::only;
use link_shared::written::{after_last, first_part};
use model::{said, CallInfo, CallInfoKind, Confidence, FileAnalysis, FunctionInfo, Str};

/// How many lines behind the call of the composable the event may be emitted.
const MAX_LINES: u32 = 8;

/// The links stand at the calls that the component makes on what it got from the composable (`dialog.confirm()`): the functions of the
/// composable itself are those of every user of it.
pub fn add_links<'m>(scripts: &Scripts<'_, '_, 'm>, bindings: &Bindings<'m>, links: &mut Links) -> Result<(), NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    for file in scripts.cx.files() {
        for event in file.events.of(model) {
            let Some(key) = run.texts.find(&tag_key(run.text(event.name))) else { continue };
            if bindings.bound(file.file_path, key).is_none() {
                continue;
            }
            for line in places_of(model, event) {
                let Some((leaf, callers)) = callers(scripts, file, *line)? else { continue };
                let targets = distinct_targets(super::targets::targets_of(scripts, bindings, (file.file_path, key), &|_| true)?);
                let locals = locals_from(scripts, file, leaf);
                for (caller, user, call) in callers.iter().flat_map(|caller| calls_of(scripts, file).map(move |(user, call)| (caller, user, call))) {
                    let (head, member) = run.text(call.name).split_once('.').unwrap_or((run.text(call.name), ""));
                    if member != after_last(run.text(caller.name), ".") || !locals.contains(&head) {
                        continue;
                    }
                    let source = Spot { file: file.file_path, symbol: user.name.into(), line: call.line };
                    for target in &targets {
                        let link = DispatchLink::between(source, call.name.into(), target.at, Confidence::Inferred);
                        links.add_known_by(event.name.into(), Some(call.line), DispatchLink { via_usage: target.usage.clone(), ..link });
                    }
                }
            }
        }
    }
    Ok(())
}

/// The composable that gets the function around a line, and what inside of it calls that function. None where no call hands one over, and
/// where the project has no such composable.
fn callers<'m>(scripts: &Scripts<'_, '_, 'm>, file: &'m FileAnalysis, line: u32) -> Result<Option<(&'m str, Vec<&'m FunctionInfo>)>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let emits = |arg: &Str| js_regex!(r"^=>(?:[\w$]+\.)?\$?emit$").test(run.text(*arg));
    let hands_over = calls_of(scripts, file).filter_map(|(_, call)| {
        let is_near = call.kind == CallInfoKind::CrossFile && call.line <= line && line - call.line <= MAX_LINES;
        let source = said(call.target).filter(|_| is_near)?;
        Some((call, source, call.args(model)?.of(model).iter().position(emits)?))
    });
    // The nearest call above, and of those of one line the first.
    let Some((call, source, place)) = hands_over.min_by_key(|(call, ..)| line - call.line) else { return Ok(None) };
    let Some(module) = scripts.module(run.text(source), file.file_path)? else { return Ok(None) };
    let functions = run.analysis(module).functions.of(model);
    let leaf = after_last(run.text(call.name), ".");
    let Some(own) = only(functions.iter().filter(|function| run.text(function.name) == leaf)) else { return Ok(None) };
    let Some(param) = own.params.of(model).get(place).and_then(|param| said(Some(param.name))) else { return Ok(None) };
    let calls_it = |call: &CallInfo| call.name == param && call.kind == CallInfoKind::Internal;
    let is_caller = |function: &&FunctionInfo| {
        let is_inside = function.line >= own.line && function.end_line <= own.end_line;
        is_inside && run.text(function.name) != "<setup>" && function.calls.of(model).iter().any(calls_it)
    };
    Ok(Some((leaf, functions.iter().filter(is_caller).collect())))
}

fn calls_of<'m>(scripts: &Scripts<'_, '_, 'm>, file: &FileAnalysis) -> impl Iterator<Item = (&'m FunctionInfo, &'m CallInfo)> {
    let model = scripts.cx.run.model();
    file.functions.of(model).iter().flat_map(move |function| function.calls.of(model).iter().map(move |call| (function, call)))
}

/// The locals of a file that hold what a function returned and that have no type of their own.
fn locals_from<'m>(scripts: &Scripts<'_, '_, 'm>, file: &FileAnalysis, function: &str) -> Vec<&'m str> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let locals = file.functions.of(model).iter().flat_map(|function| function.local_types.unwrap_or_default().of(model));
    let is_from = |from: Str| first_part(run.text(from), '(') == function;
    locals.filter(|local| local.r#type == Str::EMPTY && local.from.is_some_and(is_from)).map(|local| run.text(local.name)).collect()
}
