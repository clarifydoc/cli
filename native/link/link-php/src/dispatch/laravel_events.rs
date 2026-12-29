//! The events and jobs of Laravel, which its dispatcher hands on: `event(new MatchPlayed($match))` runs each class whose `handle`
//! takes a `MatchPlayed`, and `SettleFee::dispatch($fee)` runs the `handle` of the job itself. A type that nothing hands on,
//! or that nothing takes, links nothing.

use crate::names::{namespace_of, without_root};
use link_api::{NumberMap, Res, Run, Text};
use link_shared::dispatch::{functions_of, DispatchCx, DispatchLink, Spot, Ways};
use link_shared::only;
use link_shared::written::{first_part, is_capitalized, is_class_like, is_one_word, is_word, trim_start};
use model::{said, trim, ClassInfo, Confidence, FileAnalysis, FunctionInfo};

/// A class with a `handle`, which runs when the job is handed on.
struct Job {
    handle: Spot,
    /// The name of the class behind that of its namespace, in small letters: PHP does not tell them apart.
    full_name: String,
}

/// The links of `laravel-events`.
// port: src/extractors/plugins/php/laravel-events.ts#LaravelEventResolver.resolve@92c7f1fe4b10
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let mut listeners: NumberMap<Text, Vec<Spot>> = NumberMap::default();
    for file in cx.files() {
        for (class, method) in functions_of(run, file).filter(|(class, method)| class.is_some() && matches!(run.text(method.name), "handle" | "__invoke")) {
            let first = method.params.of(run.model()).first().and_then(|param| said(param.r#type));
            for taken in first.into_iter().flat_map(|written| run.text(written).split('|')).map(bare_type).filter(|taken| is_capitalized(taken)) {
                let listener = Spot::of_method(run, file.file_path, class, method);
                listeners.entry(run.texts.keep(taken)).or_default().push(listener);
            }
        }
    }
    let jobs = jobs_of(cx);
    let mut out = Links { run, ways: Ways::default() };
    if listeners.is_empty() && jobs.is_empty() {
        return Ok(Vec::new());
    }
    let listening = |name: &str| run.texts.find(name).and_then(|name| listeners.get(&name)).map(Vec::as_slice);
    let job_of = |file: &FileAnalysis, written: &str, name: &str| job_for(run, file, written, jobs.get(&run.texts.find(name)?)?).map(|job| job.handle);
    for file in cx.files() {
        for from in functions_of(run, file) {
            let calls = from.1.calls.of(run.model());
            let (mut dispatcher, mut job_dispatcher) = (None, None);
            for call in calls {
                let name = run.text(call.name);
                if let Some(class) = dispatches_itself(name) {
                    out.add(file, from, call.line, || call.name.into(), listening(class).unwrap_or_default());
                    out.add(file, from, call.line, || call.name.into(), job_of(file, class, class).as_slice());
                }
                if takes_event(name) {
                    dispatcher.get_or_insert(name);
                }
                if takes_job(name) {
                    job_dispatcher.get_or_insert(name);
                }
            }
            // What a function makes is what it hands on.
            let made = || calls.iter().filter_map(|call| Some((call.line, made_class(run.text(call.name))?)));
            if let Some(dispatcher) = job_dispatcher {
                for (line, class) in made() {
                    let name = bare_type(class);
                    out.add(file, from, line, || run.texts.keep(&format!("{dispatcher}({name})")), job_of(file, class, name).as_slice());
                }
            }
            if let Some(dispatcher) = dispatcher {
                for (line, class) in made() {
                    let name = bare_type(without_root(class));
                    out.add(file, from, line, || run.texts.keep(&format!("{dispatcher}({name})")), listening(name).unwrap_or_default());
                }
            }
        }
    }
    Ok(out.ways.into_links())
}

/// The links so far. A function links to another one time, however many ways lead there.
struct Links<'r, 'm> {
    run: &'r Run<'m>,
    ways: Ways,
}

impl Links<'_, '_> {
    fn add(&mut self, file: &FileAnalysis, (class, function): (Option<&ClassInfo>, &FunctionInfo), line: u32, call_name: impl Fn() -> Text, targets: &[Spot]) {
        if targets.is_empty() {
            return;
        }
        let source = Spot::of_method(self.run, file.file_path, class, function).at(line);
        let call_name = call_name();
        for target in targets {
            if (target.file, target.symbol) != (source.file, source.symbol) {
                self.ways.add(DispatchLink::between(source, call_name, *target, Confidence::Inferred).by_text());
            }
        }
    }
}

/// The call that hands on an event which it is given: `event(…)`, `broadcast(…)`, `Event::dispatch(…)`.
fn takes_event(call: &str) -> bool {
    matches!(call, "event" | "broadcast" | "Event.dispatch" | "Event.until" | "this.events.dispatch" | "this.dispatcher.dispatch")
}

/// The call that hands on a job which it is given: `dispatch(…)`, `Bus::chain(…)`.
fn takes_job(call: &str) -> bool {
    matches!(call, "dispatch" | "dispatch_sync" | "dispatch_now" | "Bus.dispatch" | "Bus.dispatchSync" | "Bus.dispatchNow" | "Bus.chain" | "Bus.batch")
}

/// The class of `MatchPlayed::dispatch(…)`, which hands itself on.
fn dispatches_itself(call: &str) -> Option<&str> {
    let (class, method) = call.split_once('.')?;
    (is_class_like(class) && matches!(method, "dispatch" | "dispatchIf" | "dispatchUnless" | "broadcast")).then_some(class)
}

/// The class of `new \League\Events\MatchPlayed`, as it is written.
fn made_class(call: &str) -> Option<&str> {
    let behind = call.strip_prefix("new")?;
    let class = trim_start(behind);
    let end = class.find(|c| !is_word(c) && c != '\\').unwrap_or(class.len());
    (class.len() < behind.len() && end > 0).then_some(&class[..end])
}

/// A type without its namespace and the mark that it may be null.
// port: src/extractors/plugins/php/laravel-events.ts#bareType@e10836e0a80d
fn bare_type(written: &str) -> &str {
    let mut rest = without_root(written.strip_prefix('?').unwrap_or(written));
    while let Some((_, inner)) = rest.split_once('\\').filter(|(space, _)| is_one_word(space)) {
        rest = inner;
    }
    trim(rest)
}

/// The classes with a `handle`, by their name. One without a name is no job.
// port: src/extractors/plugins/php/laravel-events.ts#jobHandlers@fb60891cf0ff
fn jobs_of(cx: &DispatchCx) -> NumberMap<Text, Vec<Job>> {
    let run = cx.run;
    let model = run.model();
    let mut jobs: NumberMap<Text, Vec<Job>> = NumberMap::default();
    for file in cx.files() {
        for class in file.classes.of(model).iter().filter(|class| !run.texts.get(run.class_name(class)).is_empty()) {
            let Some(method) = class.methods.of(model).iter().find(|method| run.text(method.name) == "handle") else { continue };
            let name = run.class_name(class);
            let handle = Spot::of_method(run, file.file_path, Some(class), method);
            jobs.entry(name).or_default().push(Job { handle, full_name: full_name(namespace_of(run, file), run.texts.get(name)).to_lowercase() });
        }
    }
    jobs
}

fn full_name(namespace: &str, name: &str) -> String {
    if namespace.is_empty() {
        name.to_owned()
    } else {
        format!("{namespace}\\{name}")
    }
}

/// The job that a name of a file stands for: the class that its import or its own namespace says, never the last part of
/// the name alone where two classes share it. Where nothing places the name it is the one class that bears it, if the file
/// neither imports the name nor has a namespace.
// port: src/extractors/plugins/php/laravel-events.ts#jobFor@4ef656111282
fn job_for<'j>(run: &Run, file: &FileAnalysis, written: &str, jobs: &'j [Job]) -> Option<&'j Job> {
    let model = run.model();
    let namespace = namespace_of(run, file);
    let name = without_root(written);
    let (head, inner) = name.split_at(first_part(name, '\\').len());
    let head = run.texts.find(head);
    let import = file.imports.of(model).iter().find(|import| import.executes(model).is_none() && head.is_some_and(|head| run.specifiers(import).has(head)));
    let full = match import {
        _ if written.starts_with('\\') => name.to_owned(),
        Some(import) => format!("{}{}", without_root(run.text(import.source)), inner),
        None => full_name(namespace, name),
    };
    let full = full.to_lowercase();
    let mut exact = jobs.iter().filter(|job| job.full_name == full).peekable();
    if exact.peek().is_some() {
        return only(exact);
    }
    let is_unplaced = import.is_none() && namespace.is_empty() && !written.contains('\\');
    only(jobs).filter(|_| is_unplaced)
}
