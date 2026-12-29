//! The events that a file subscribes to in code: `modal.componentInstance.confirmed.subscribe(() => …)` of a dialog that it opened with
//! that component. The function that subscribes is the handler.

use super::{places_of, Links};
use crate::dispatch::tags::modules::module_of;
use crate::dispatch::tags::scripts::Scripts;
use link_api::{NotAnswered, Text};
use link_shared::dispatch::{DispatchLink, Spot, Usage};
use link_shared::written::first_part;
use model::{trim, CallInfoPassed, ClassInfo, ComponentSubscription, ComponentSubscriptionResult, Confidence, FileAnalysis, FileId, Str};

/// How many classes a dialog has, itself and those that it extends, in which its events and what closes it are looked for.
const MAX_CLASSES: u32 = 3;

pub fn add_links(scripts: &Scripts, links: &mut Links) -> Result<(), NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    for parent in scripts.cx.files() {
        let file = parent.file_path;
        for subscription in parent.component_subscriptions(model).unwrap_or_default().of(model) {
            let opened = if run.text(subscription.component).starts_with("this.") {
                field_components(scripts, parent, subscription)?
            } else {
                vec![(Text::from(subscription.component), file)]
            };
            for (component, named_in) in opened {
                let Some(dialog) = module_of(scripts, named_in, component)? else { continue };
                let Some(handler) = scripts.read(file).innermost_at(subscription.line) else { continue };
                let sources = match subscription.result {
                    // How the dialog ends: each method that closes it.
                    Some(result) => closers(scripts, (dialog, component), result, subscription.takes_result == Some(true))?,
                    None => emitters(scripts, (dialog, component), subscription.event)?,
                };
                // A dialog that two pages open ends in its own opener: the subscription is the place where it is used.
                let usage = Usage { file, line: subscription.line, through: Vec::new() };
                for (source, call_name) in sources {
                    let link = DispatchLink::between(source, call_name, handler.at(file), Confidence::Inferred);
                    links.add(DispatchLink { via_usage: Some(vec![usage.clone()]), ..link });
                }
            }
        }
    }
    Ok(())
}

/// The places that emit the event, in the dialog or in the first class that it extends and that has the event.
fn emitters(scripts: &Scripts, (dialog, component): (FileId, Text), event: Str) -> Result<Vec<(Spot, Text)>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let mut emitter = dialog;
    for depth in 0..MAX_CLASSES {
        let analysis = run.analysis(emitter);
        if analysis.events.of(model).iter().any(|known| known.name == event) {
            break;
        }
        // Behind the dialog the first class of a file is asked, whatever its name.
        let class = analysis.classes.of(model).iter().find(|class| depth > 0 || run.class_name(class) == component);
        let Some(base) = class.and_then(|class| base_of(scripts, class)) else { return Ok(Vec::new()) };
        let Some(module) = module_of(scripts, emitter, base)? else { return Ok(Vec::new()) };
        emitter = module;
    }
    let events = run.analysis(emitter).events.of(model).iter().filter(|known| known.name == event);
    let call_name = run.texts.keep(&["emit:", run.text(event)].concat());
    let source = |line: &u32| (Spot { file: emitter, symbol: scripts.symbol_at(emitter, *line), line: *line }, call_name);
    Ok(events.flat_map(|known| places_of(model, known)).map(source).collect())
}

/// The components that a field of the subscribing class holds (`open(this.editDialog)`), each with the file that names it: what the class
/// itself or one that extends it assigns to the field.
// port: src/extractors/plugins/javascript/dispatch.ts#fieldComponents@7df1792a56f8
fn field_components(scripts: &Scripts, parent: &FileAnalysis, subscription: &ComponentSubscription) -> Result<Vec<(Text, FileId)>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let around = parent.classes.of(model).iter().filter(|class| (class.line..=class.end_line).contains(&subscription.line));
    let Some(class) = around.min_by_key(|class| class.end_line - class.line) else { return Ok(Vec::new()) };
    let mut components: Vec<(Text, FileId)> = Vec::new();
    let mut assigned = |file: FileId, class: &ClassInfo| {
        for call in class.methods.of(model).iter().flat_map(|method| method.calls.of(model)) {
            let component = (Text::from(call.name), file);
            if call.passed(model) == Some(CallInfoPassed::Property)
                && call.returned_as(model) == Some(subscription.component)
                && !components.contains(&component)
            {
                components.push(component);
            }
        }
    };
    assigned(parent.file_path, class);
    let name = run.class_name(class);
    for file in scripts.cx.files() {
        for extending in file.classes.of(model).iter().filter(|extending| base_of(scripts, extending) == Some(name)) {
            if file.file_path == parent.file_path || module_of(scripts, file.file_path, name)? == Some(parent.file_path) {
                assigned(file.file_path, extending);
            }
        }
    }
    Ok(components)
}

/// The method that ends an open dialog, by the type of the reference that the dialog holds to itself (`this.modal.close(club)`):
/// ng-bootstrap's modal and offcanvas, and the dialog of Angular Material, which only closes.
fn verb_of(reference: &str, result: ComponentSubscriptionResult) -> Option<&'static str> {
    match (reference, result) {
        ("NgbActiveModal" | "NgbActiveOffcanvas" | "MatDialogRef", ComponentSubscriptionResult::Close) => Some("close"),
        ("NgbActiveModal" | "NgbActiveOffcanvas", ComponentSubscriptionResult::Dismiss) => Some("dismiss"),
        _ => None,
    }
}

/// The methods that end a dialog, in its class or in the first one that it extends and that has any. A callback that reads the result gets
/// none from a `close()` without an argument: that is a button to cancel.
// port: src/extractors/plugins/javascript/dispatch.ts#dialogClosers@a2f3e55825f7
fn closers(
    scripts: &Scripts,
    (mut file, mut name): (FileId, Text),
    result: ComponentSubscriptionResult,
    takes_result: bool,
) -> Result<Vec<(Spot, Text)>, NotAnswered> {
    let (run, model) = (scripts.cx.run, scripts.cx.run.model());
    let needs_argument = takes_result && result == ComponentSubscriptionResult::Close;
    for _ in 0..MAX_CLASSES {
        let Some(class) = run.analysis(file).classes.of(model).iter().find(|class| run.class_name(class) == name) else { break };
        let ends = |property: &model::PropertyInfo| {
            let verb = verb_of(trim(first_part(run.text(property.r#type?), '<')), result)?;
            run.texts.find(&["this.", run.text(property.name), ".", verb].concat())
        };
        let ends: Vec<Text> = class.properties.of(model).iter().filter_map(ends).collect();
        let closer = |method: &model::FunctionInfo| {
            let mut calls = method.calls.of(model).iter();
            let call = calls.find(|call| ends.contains(&call.name.into()) && !(needs_argument && call.arg_count.is_some_and(|count| count.get() == 0)))?;
            Some((Spot { file, symbol: run.texts.member(run.class_name(class), method.name), line: call.line }, Text::from(call.name)))
        };
        let closers: Vec<_> = class.methods.of(model).iter().filter_map(closer).collect();
        if !closers.is_empty() {
            return Ok(closers);
        }
        let Some(base) = base_of(scripts, class) else { break };
        let Some(module) = module_of(scripts, file, base)? else { break };
        (file, name) = (module, base);
    }
    Ok(Vec::new())
}

/// The class that a class extends, without its type arguments.
fn base_of(scripts: &Scripts, class: &ClassInfo) -> Option<Text> {
    let run = scripts.cx.run;
    let base = trim(first_part(run.text(class.extends?), '<'));
    (!base.is_empty()).then(|| run.texts.keep(base))
}
