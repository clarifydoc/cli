//! What a component provides to all components below it, and what those call of it: `provide("transferPlayer", onTransfer)` in the page,
//! `const transfer = inject("transferPlayer")` far below.

use crate::components::project_of;
use crate::dispatch::tags::modules::module_of;
use crate::dispatch::tags::scripts::{Scripts, TEMPLATE};
use crate::dispatch::targets::{clean_handler, Span};
use link_api::{NotAnswered, NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{function_named, functions_of, DispatchCx, DispatchLink, Spot};
use model::{said, CallInfoPassed, Confidence, ContextValue, ContextValueKind, FileAnalysis, FileId, Str};

/// How many components up a provider is looked for.
const MAX_ABOVE: usize = 6;

/// How many providers of the same level a value can come from.
const MAX_PROVIDERS: usize = 4;

/// The function that a file provides.
#[derive(Clone, Copy)]
struct Provider {
    file: FileId,
    function: Spot,
}

/// The links of `provide-inject`: of each function that calls the value it was given, or of the markup if only that does. One provider
/// of a key in the sub-project is the one. Of several it is the nearest whose markup leads down to the component.
// port: src/extractors/plugins/javascript/dispatch.ts#JsProvideInjectResolver.resolve@c390df4d55b9
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let model = cx.run.model();
    let values = |file: &FileAnalysis, kind: ContextValueKind| {
        let values = file.context_values(model).unwrap_or_default().of(model);
        values.iter().filter(move |value| value.kind == kind)
    };
    let mut links = Vec::new();
    if !cx.files().any(|file| values(file, ContextValueKind::Inject).next().is_some()) {
        return Ok(links);
    }
    let scripts = Scripts::of(cx)?;
    let mut providers: NumberMap<(Text, Str), Vec<Provider>> = NumberMap::default();
    for file in cx.files() {
        for value in values(file, ContextValueKind::Provide) {
            if let Some(function) = provided(&scripts, file, value)? {
                providers.entry((project_of(file.project_id), value.key)).or_default().push(Provider { file: file.file_path, function });
            }
        }
    }
    if providers.is_empty() {
        return Ok(links);
    }
    let users = Users::of(&scripts)?;
    for file in cx.files() {
        for value in values(file, ContextValueKind::Inject) {
            let of_key = providers.get(&(project_of(file.project_id), value.key)).map_or(&[][..], Vec::as_slice);
            let mut found: Vec<Provider> = of_key.iter().filter(|provider| provider.file != file.file_path).copied().collect();
            if found.len() != 1 {
                found = users.nearest_above(file.file_path, &found);
                found.truncate(MAX_PROVIDERS);
            }
            if found.is_empty() {
                continue;
            }
            for caller in callers(&scripts, file, value.name) {
                links.extend(found.iter().map(|provider| DispatchLink::between(caller, value.name.into(), provider.function, Confidence::Inferred)));
            }
        }
    }
    Ok(links)
}

/// The function that a file hands on under a key: its own, or one that it took from what a factory returns.
fn provided<'m>(scripts: &Scripts<'_, '_, 'm>, file: &'m FileAnalysis, value: &ContextValue) -> Result<Option<Spot>, NotAnswered> {
    if let Some(own) = scripts.read(file.file_path).function_named(scripts.cx.run.text(value.name)) {
        return Ok(Some(own.at(file.file_path)));
    }
    match (said(value.from), said(value.member)) {
        (Some(factory), Some(member)) => of_factory(scripts, file, factory, member),
        _ => Ok(None),
    }
}

/// The function that a factory returns as a member (`return { transfer: doTransfer }` in `useSquadActions`): the one inside the
/// factory, or else the first of that name in the module.
// port: src/extractors/plugins/javascript/dispatch.ts#factoryReturned@24daa8b460f1
fn of_factory<'m>(scripts: &Scripts<'_, '_, 'm>, file: &'m FileAnalysis, factory: Str, member: Str) -> Result<Option<Spot>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let factory = Text::from(factory);
    let module = if function_named(run, file, factory).is_some() { Some(file.file_path) } else { module_of(scripts, file.file_path, factory)? };
    let returned = || {
        let module = module?;
        let factory = function_named(run, run.analysis(module), factory)?;
        let returned =
            factory.calls.of(model).iter().find(|call| {
                call.passed(model) == Some(CallInfoPassed::Return) && call.returned_as(model) == Some(member) && !run.text(call.name).contains('.')
            })?;
        let named = || scripts.read(module).spans.iter().filter(|span| returned.name == span.symbol);
        let span: &Span = named().find(|span| span.line > factory.line && span.end_line <= factory.end_line).or_else(|| named().next())?;
        Some(span.at(module))
    };
    Ok(returned())
}

/// The first call of a name in each function, unless the name is one of the function's own there. Where none calls it, the first
/// element of the markup that does.
fn callers<'m>(scripts: &Scripts<'_, '_, 'm>, file: &'m FileAnalysis, name: Str) -> Vec<Spot> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let functions = functions_of(run, file).zip(scripts.read(file.file_path).spans.iter());
    let mut callers: Vec<Spot> = functions
        .filter_map(|((_, function), span)| {
            let call = function.calls.of(model).iter().find(|call| call.name == name && call.bound_locally(model).is_none())?;
            Some(span.at(file.file_path).at(call.line))
        })
        .collect();
    if callers.is_empty() {
        let mut elements = file.interactive_elements.of(model).iter();
        let calls = elements.find(|element| element.handler.and_then(|handler| clean_handler(run.text(handler))) == Some(run.text(name)));
        callers.extend(calls.map(|element| Spot { file: file.file_path, symbol: run.texts.keep(TEMPLATE), line: element.line }));
    }
    callers
}

/// The files whose markup has the tag of a component, by the file of the component.
struct Users(NumberMap<FileId, Vec<FileId>>);

impl Users {
    fn of(scripts: &Scripts) -> Result<Self, NotAnswered> {
        let mut users: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
        for user in scripts.cx.files() {
            for tag in scripts.children.components(user) {
                let Some(child) = scripts.children.child(user, tag)?.filter(|child| *child != user.file_path) else { continue };
                let users = users.entry(child).or_default();
                if users.last() != Some(&user.file_path) {
                    users.push(user.file_path);
                }
            }
        }
        Ok(Users(users))
    }

    /// Of some providers those that stand on the first level above a file on which any stands.
    fn nearest_above(&self, file: FileId, providers: &[Provider]) -> Vec<Provider> {
        let mut seen = NumberSet::from_iter([file]);
        let mut level = vec![file];
        for _ in 0..MAX_ABOVE {
            let users = level.iter().filter_map(|below| self.0.get(below)).flatten();
            level = users.copied().filter(|user| seen.insert(*user)).collect();
            let found: Vec<Provider> = providers.iter().filter(|provider| level.contains(&provider.file)).copied().collect();
            if !found.is_empty() {
                return found;
            }
        }
        Vec::new()
    }
}
