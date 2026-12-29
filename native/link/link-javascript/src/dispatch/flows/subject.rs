//! `subject`: a `.next(…)` on a subject that a service holds (`this.leagueService.changes$.next(club)`) runs what other classes
//! subscribed to that subject of the same service. The service is the type that each side states for its member, through its
//! imports: a subject of the same name in another service runs nothing.

use super::typed_values::own_name;
use super::Code;
use crate::prop_values::own_value;
use link_api::{NotAnswered, NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::is_test_or_story;
use model::{said, Confidence, FileAnalysis, FileId, Str, SubjectFlows, SubjectFlowsSubjects};

/// How many members that only show another one are followed to the subject.
const MAX_HOPS: u32 = 6;

/// A service: the file of its class, and the name there.
type Service = (FileId, Text);

/// What is subscribed to a subject.
struct Listener {
    at: Spot,
    class: Str,
    is_test: bool,
}

/// The links of `subject`.
// port: src/extractors/plugins/javascript/subject-flows.ts#JsSubjectResolver.resolve@f56aeb5a504e
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut links = Vec::new();
    if !cx.files().any(|file| facts_of(cx, file).is_some_and(|facts| !facts.listens.unwrap_or_default().is_empty())) {
        return Ok(links);
    }
    let is_test = |file: &FileAnalysis| is_test_or_story(run.path(file.file_path), file.language, run);
    let mut listeners: NumberMap<(Service, Str), Vec<Listener>> = NumberMap::default();
    for file in cx.files() {
        for listens in facts_of(cx, file).and_then(|facts| facts.listens).unwrap_or_default().of(model) {
            let Some(service) = service_of(cx, file, listens.class.into(), listens.via)? else { continue };
            let Some(subject) = subject_of(cx, service, listens.field)? else { continue };
            let symbol = listens.function.into();
            let Some(code) = Code::named(run, file, symbol) else { continue };
            let known = listeners.entry(subject).or_default();
            if !known.iter().any(|listener| (listener.at.file, listener.at.symbol) == (file.file_path, symbol)) {
                let at = Spot { file: file.file_path, symbol, line: code.function.line };
                known.push(Listener { at, class: listens.class, is_test: is_test(file) });
            }
        }
    }
    if listeners.is_empty() {
        return Ok(links);
    }
    let mut seen: NumberSet<(FileId, Str, FileId, Text)> = NumberSet::default();
    for file in cx.files() {
        let Some(facts) = facts_of(cx, file) else { continue };
        let of_test = is_test(file);
        for next in facts.nexts.unwrap_or_default().of(model) {
            let via = said(next.via);
            let service = match via {
                Some(via) => service_of(cx, file, next.class.into(), via)?,
                None => Some((file.file_path, next.class.into())),
            };
            let Some(service) = service else { continue };
            let Some(subject) = subject_of(cx, service, next.field)? else { continue };
            for listener in listeners.get(&subject).into_iter().flatten().filter(|listener| of_test || !listener.is_test) {
                let is_own = next.function == listener.at.symbol || (via.is_none() && listener.class == next.class);
                if listener.at.file == file.file_path && is_own {
                    continue;
                }
                if seen.insert((file.file_path, next.function, listener.at.file, listener.at.symbol)) {
                    let source = Spot { file: file.file_path, symbol: next.function.into(), line: next.line };
                    let call_name = run.texts.keep(&[run.text(next.field), ".next"].concat());
                    links.push(DispatchLink::between(source, call_name, listener.at, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

fn facts_of(cx: &DispatchCx, file: &FileAnalysis) -> Option<SubjectFlows> {
    let model = cx.run.model();
    file.subject_flows(model).map(|facts| *facts.of(model))
}

/// The service that a member of a class holds, by the type the class states for it. A type that no import brings is one of
/// the file, and counts only where it has subjects.
fn service_of(cx: &DispatchCx, file: &FileAnalysis, class: Text, member: Str) -> Result<Option<Service>, NotAnswered> {
    let (run, model) = (cx.run, cx.run.model());
    let Some(facts) = facts_of(cx, file) else { return Ok(None) };
    let types = own_value(run, facts.types, run.texts.get(class));
    let Some(written) = said(own_value(run, types, run.text(member))) else { return Ok(None) };
    let name = Text::from(written);
    let import = file.imports.of(model).iter().find(|import| run.specifiers(import).has(name) && !import.is_type);
    let Some(import) = import else {
        let is_here = facts.subjects.unwrap_or_default().of(model).iter().any(|subject| subject.class == written);
        return Ok(is_here.then_some((file.file_path, name)));
    };
    let module = cx.resolve_target(run.text(import.source), file.file_path)?;
    Ok(module.filter(|module| cx.sees(*module)).map(|module| (module, own_name(run, import, name))))
}

/// The subject that a member of a service is: its own, or the one behind a member that only shows it (`readonly clubs$ =
/// this.clubs.asObservable()`), also where another service holds that one.
fn subject_of(cx: &DispatchCx, service: Service, field: Str) -> Result<Option<(Service, Str)>, NotAnswered> {
    let model = cx.run.model();
    let (mut service, mut field) = (service, field);
    for _ in 0..=MAX_HOPS {
        let (path, class) = service;
        let file = cx.run.analysis(path);
        let is_meant = |subject: &&SubjectFlowsSubjects| {
            let shows_itself = subject.via.is_none() && subject.observes == Some(field);
            subject.class == class && subject.field == field && !shows_itself
        };
        let subjects = facts_of(cx, file).and_then(|facts| facts.subjects).unwrap_or_default();
        let Some(subject) = subjects.of(model).iter().find(is_meant) else { return Ok(None) };
        let Some(observed) = subject.observes else { return Ok(Some((service, subject.field))) };
        if let Some(via) = subject.via {
            let Some(held) = service_of(cx, file, class, via)? else { return Ok(None) };
            service = held;
        }
        field = observed;
    }
    Ok(None)
}
