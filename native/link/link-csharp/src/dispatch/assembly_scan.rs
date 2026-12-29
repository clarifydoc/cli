//! Handlers that a library finds by going through a whole assembly, which is one C# project: `AddMediatR(…)`,
//! `AddConsumers(…)` of MassTransit, `new EndpointConfiguration(…)` of NServiceBus. The link goes from the function that
//! registers them to each method that the library calls.

use super::classes::{ClassAt, Classes};
use crate::facts::{AssemblyScan, ASSEMBLY_SCAN};
use js_regex::{js_regex, JsRegex};
use link_api::{NumberSet, Res, Run, Text};
use link_shared::dispatch::{facts_of, DispatchCx, DispatchLink, Spot};
use link_shared::services::bases_of;
use model::{ClassInfo, ClassInfoKind, Confidence, FileAnalysis, FunctionInfo, Str};

/// What a library takes for a handler.
struct Family {
    id: &'static str,
    interface: fn() -> &'static JsRegex,
    methods: &'static [&'static str],
}

const FAMILIES: [Family; 3] = [
    Family { id: "mediatr", interface: || js_regex!(r"\bI(?:Request|Notification|StreamRequest)Handler\s*<"), methods: &["Handle", "HandleAsync"] },
    Family { id: "masstransit", interface: || js_regex!(r"\bIConsumer\s*<"), methods: &["Consume"] },
    Family { id: "nservicebus", interface: || js_regex!(r"\bIHandleMessages\s*<"), methods: &["Handle"] },
];

/// The files that a call has the library go through.
struct Scanned<'m> {
    project: Str,
    /// The namespace that they are in or below, where the call says one.
    namespace: Option<&'m str>,
}

/// The links of `assembly-scan`.
// port: src/extractors/plugins/csharp/assembly-scan.ts#CSharpAssemblyScanResolver.resolve@47c4e2689c3e
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model, classes) = (cx.run, cx.run.model(), Classes::of(cx)?);
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    for registering in cx.files() {
        for fact in facts_of(run, registering, ASSEMBLY_SCAN) {
            let scan = AssemblyScan::read(run, fact)?;
            let family = FAMILIES.iter().find(|family| scan.family.is_some_and(|id| run.texts.get(id) == family.id));
            let (Some(family), Some(symbol)) = (family, enclosing(run, registering, fact.line)) else { continue };
            let source = Spot { file: registering.file_path, symbol, line: fact.line };
            let call_name = run.texts.keep(&format!("scan({})", family.id));
            let scanned = scanned_by(cx, &classes, &scan, registering);
            for file in cx.files() {
                let package = file.package_name(model).map_or("", |package| run.text(package));
                let is_in = |namespace: &str| package.strip_prefix(namespace).is_some_and(|below| below.is_empty() || below.starts_with('.'));
                if !scanned.iter().any(|scanned| scanned.project == file.project_id && scanned.namespace.is_none_or(is_in)) {
                    continue;
                }
                for class in file.classes.of(model) {
                    for method in handler_methods(run, class, family) {
                        let target = Spot { file: file.file_path, symbol: run.texts.member(run.class_name(class), method.name), line: method.line };
                        if seen.insert((source.file, source.symbol, target)) {
                            links.push(DispatchLink::between(source, call_name, target, Confidence::Inferred));
                        }
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The function that has the line in it, the shortest of several; outside of all of them what the file does itself.
// port: src/extractors/plugins/csharp/assembly-scan.ts#enclosing@407d657fbc83
fn enclosing(run: &Run, file: &FileAnalysis, line: u32) -> Option<Text> {
    let model = run.model();
    let is_setup = |function: &FunctionInfo| run.text(function.name) == "<setup>";
    let length = |function: &FunctionInfo| {
        let is_around = (function.line..=function.end_line).contains(&line) && !is_setup(function);
        is_around.then(|| function.end_line - function.line)
    };
    let functions = file.functions.of(model);
    let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model).iter().map(move |method| (Some(class), method)));
    let named = |(class, function): (Option<&ClassInfo>, &FunctionInfo)| match class {
        Some(class) => run.texts.member(run.class_name(class), function.name),
        None => function.name.into(),
    };
    let around = functions.iter().map(|function| (None, function)).chain(methods).filter_map(|(class, function)| Some((length(function)?, (class, function))));
    let shortest = around.min_by_key(|(length, _)| *length).map(|(_, found)| named(found));
    shortest.or_else(|| functions.iter().find(|function| is_setup(function)).map(|function| function.name.into()))
}

/// The projects that a call names by their types: the one of the call without a type, and for the `Program` that no file
/// declares since its statements stand by themselves. A type that several projects have names the one of the call, or none.
fn scanned_by<'m>(cx: &DispatchCx<'_, 'm>, classes: &Classes, scan: &AssemblyScan, registering: &FileAnalysis) -> Vec<Scanned<'m>> {
    let run = cx.run;
    let own_project = Scanned { project: registering.project_id, namespace: None };
    if scan.markers.is_empty() {
        return vec![own_project];
    }
    let project = |at: &ClassAt| run.analysis(at.file).project_id;
    let of_marker = |marker: &Text| {
        let named = classes.named(*marker);
        let first = named.iter().find(|at| project(at) == registering.project_id).or_else(|| {
            let first = named.first()?;
            named.iter().all(|at| project(at) == project(first)).then_some(first)
        });
        let Some(first) = first else {
            return (named.is_empty() && run.texts.get(*marker) == "Program").then_some(Scanned { ..own_project });
        };
        let namespace = run.analysis(first.file).package_name(run.model()).filter(|_| scan.namespace_only).map(|package| run.text(package));
        Some(Scanned { project: project(first), namespace: namespace.filter(|namespace| !namespace.is_empty()) })
    };
    scan.markers.iter().filter_map(of_marker).collect()
}

/// The methods of a class that a library calls, one for each message that it handles.
// port: src/extractors/plugins/csharp/assembly-scan.ts#handlerMethods@6a7128da008f
fn handler_methods<'m>(run: &Run<'m>, class: &ClassInfo, family: &Family) -> Vec<&'m FunctionInfo> {
    let is_made = class.kind != Some(ClassInfoKind::Interface) && class.r#abstract(run.model()).is_none();
    if !is_made || !bases_of(class, run).any(|base| (family.interface)().test(base)) {
        return Vec::new();
    }
    class.methods.of(run.model()).iter().filter(|method| family.methods.contains(&run.text(method.name))).collect()
}
