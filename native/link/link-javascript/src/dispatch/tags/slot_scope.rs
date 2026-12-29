//! What a component hands to the content of its slot. The page that fills the slot takes functions of the component by name
//! (`<template #default="{ save }">`) and calls them in its own markup.

use crate::dispatch::tags::markup::members_read;
use crate::dispatch::tags::scripts::Scripts;
use crate::dispatch::targets::Span;
use link_api::{Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot, SETUP};
use model::{Confidence, FileId, InteractiveElementInfo, InteractiveElementInfoScopeSlot, Str};

/// The prop of a slot whose content takes all of them under one name (`#default="club"`).
const ALL: &str = "*";

/// The links of `slot-scope`: from the markup of the page to the function of the component.
// port: src/extractors/plugins/javascript/dispatch.ts#JsSlotScopeResolver.resolve@d91a6967b9bb
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    if !cx.files().any(|file| file.slot_functions(model).is_some_and(|functions| !functions.of(model).is_empty())) {
        return Ok(links);
    }
    let scripts = Scripts::of(cx)?;
    for parent in cx.files() {
        let taken = parent.interactive_elements.of(model).iter().flat_map(|element| {
            let scope = element.scope.unwrap_or_default().of(model);
            scope.iter().filter_map(move |variable| Some((element, variable.name, variable.slot?.of(model))))
        });
        let mut taken = taken.peekable();
        if taken.peek().is_none() {
            continue;
        }
        let tags = scripts.children.tags_of(parent);
        for (element, variable, slot) in taken {
            let Some(child) = tags.child(run.text(slot.component))?.filter(|child| cx.sees(*child)) else { continue };
            for (call_name, prop) in calls(cx, element, variable, slot) {
                let Some(offered) = offered(&scripts, child, slot.name, prop) else { continue };
                let source = Spot { file: parent.file_path, symbol: run.texts.keep(SETUP), line: element.line };
                links.push(DispatchLink::between(source, call_name, offered.at(child), Confidence::Inferred));
            }
        }
    }
    Ok(links)
}

/// What an element calls of a slot, with the prop that it is: the variable itself, or each member of it once where the variable holds
/// all props.
fn calls(cx: &DispatchCx, element: &InteractiveElementInfo, variable: Str, slot: &InteractiveElementInfoScopeSlot) -> Vec<(Text, Text)> {
    let run = cx.run;
    if run.text(slot.prop) != ALL {
        return vec![(variable.into(), slot.prop.into())];
    }
    let mut calls = Vec::new();
    for prop in members_read(element.handler.map_or("", |handler| run.text(handler)), run.text(variable)) {
        let call = (run.texts.keep(&[run.text(variable), ".", prop].concat()), run.texts.keep(prop));
        if !calls.contains(&call) {
            calls.push(call);
        }
    }
    calls
}

/// The function that a component offers as a prop of a slot. Two places of one slot that offer different ones offer none.
fn offered(scripts: &Scripts, component: FileId, slot: Str, prop: Text) -> Option<Span> {
    let run = scripts.cx.run;
    let functions = run.analysis(component).slot_functions(run.model()).unwrap_or_default().of(run.model());
    let mut handlers = functions.iter().filter(|function| function.slot == slot && function.prop == prop).map(|function| function.handler);
    let handler = handlers.next()?;
    handlers.all(|other| other == handler).then(|| scripts.read(component).function_named(run.text(handler)))?
}
