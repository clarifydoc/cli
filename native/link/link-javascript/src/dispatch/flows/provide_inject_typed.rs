//! `provide-inject-typed`: what a component provides under a key (`provide(LeagueKey, useLeague())`) is what one below it injects
//! (`const league = inject(LeagueKey)`), so `league.relegate()` runs the member of that value. Providers of one key that
//! disagree about the value give no type.

use super::inferred;
use super::typed_values::{Stated, TypedValue};
use crate::dispatch::modules::first_import;
use link_api::{NotAnswered, NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{functions_of, DispatchCx, DispatchLink, Spot};
use link_shared::is_identifier;
use link_shared::written::{after_word, is_word, trim_start};
use model::{said, trim, ContextValue, ContextValueKind, FileAnalysis, FileId, Str};

/// The project, and the text of a key or what declares it: two modules can each have a `Key`.
type Key = (Str, Option<FileId>, Text);

/// The links of `provide-inject-typed`.
// port: src/extractors/plugins/javascript/prop-flows.ts#JsContextTypeResolver.resolve@4003982749d2
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let model = cx.run.model();
    let mut links = Vec::new();
    let of_kind = |file: &FileAnalysis, kind| file.context_values(model).unwrap_or_default().of(model).iter().filter(move |value| value.kind == kind);
    if !cx.files().any(|file| of_kind(file, ContextValueKind::InjectTyped).next().is_some()) {
        return Ok(links);
    }
    let mut providers: NumberMap<Key, Vec<(FileId, Option<TypedValue>)>> = NumberMap::default();
    for file in cx.files() {
        for value in of_kind(file, ContextValueKind::ProvideTyped) {
            let Some(key) = key_of(cx, file, value)? else { continue };
            let stated = match value.factory {
                Some(_) => Stated::State { r#type: None, factory: Some(value.name) },
                None => Stated::Local { name: value.name, within: None },
            };
            providers.entry(key).or_default().push((file.file_path, TypedValue::of(cx, file, stated)?));
        }
    }
    if providers.is_empty() {
        return Ok(links);
    }
    for file in cx.files() {
        for injected in of_kind(file, ContextValueKind::InjectTyped) {
            let Some(provided) = key_of(cx, file, injected)?.and_then(|key| providers.get(&key)) else { continue };
            let of_others = provided.iter().filter(|(provider, _)| *provider != file.file_path).map(|(_, value)| Ok::<_, NotAnswered>(*value));
            let Some(value) = TypedValue::agreed(of_others)? else { continue };
            links.extend(calls_through(cx, file, cx.run.text(injected.name), value));
        }
    }
    Ok(links)
}

/// What a key stands for. None where the module that it is imported from is no file.
// port: src/extractors/plugins/javascript/prop-flows.ts#declarationOf@fedc82ffeb62
fn key_of<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, value: &ContextValue) -> Result<Option<Key>, NotAnswered> {
    let name = value.key.into();
    if value.key_ref.is_none() {
        return Ok(Some((file.project_id, None, name)));
    }
    let Some((import, exported)) = first_import(cx.run, file.file_path, name) else { return Ok(Some((file.project_id, Some(file.file_path), name))) };
    let module = cx.resolve_target(cx.run.text(import.source), file.file_path)?;
    Ok(module.map(|module| (file.project_id, Some(module), exported)))
}

/// The calls through a local that holds the value. Those of the markup (`@click="league.relegate()"`) count only where no code
/// calls through it.
fn calls_through<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, local: &str, value: TypedValue<'m>) -> Vec<DispatchLink> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    let mut done: NumberSet<(Spot, Text)> = NumberSet::default();
    let mut link = |source: Spot, call_name: Text, member: &str| {
        if let Some(target) = value.member(cx, member).filter(|_| done.insert((source, call_name))) {
            links.push(inferred(source, call_name, target));
        }
    };
    let member_of = |call: &'m str| call.strip_prefix(local)?.strip_prefix('.');
    let mut is_called = false;
    for (class, function) in functions_of(run, file) {
        for call in function.calls.of(model) {
            let member = member_of(run.text(call.name)).filter(|member| is_identifier(member) && call.bound_locally(model).is_none());
            let Some(member) = member else { continue };
            is_called = true;
            link(Spot::of_method(run, file.file_path, class, function).at(call.line), call.name.into(), member);
        }
    }
    if is_called {
        return links;
    }
    for element in file.interactive_elements.of(model) {
        let Some(handler) = said(element.handler).map(|handler| trim(run.text(handler))) else { continue };
        let call = after_word(handler, "void").or_else(|| after_word(handler, "await")).unwrap_or(handler);
        let Some(rest) = member_of(call) else { continue };
        let member = &rest[..rest.find(|c| !is_word(c) && c != '$').unwrap_or(rest.len())];
        if is_identifier(member) && trim_start(&rest[member.len()..]).starts_with('(') {
            let source = Spot { file: file.file_path, symbol: run.texts.keep("<template>"), line: element.line };
            link(source, run.texts.keep(&[local, ".", member].concat()), member);
        }
    }
    links
}
