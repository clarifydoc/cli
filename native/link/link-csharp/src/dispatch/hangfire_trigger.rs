//! Recurring jobs of Hangfire that are run by their id. `RecurringJob.TriggerJob(Jobs.WashKitsId)` names no method; what it
//! starts is the lambda of the `AddOrUpdate` with the same id. The link goes from the function that triggers a job to the
//! method that its registration runs.

use super::callables::{each_callable, Callable};
use js_regex::{js_regex, JsRegex};
use link_api::{NumberMap, Res, Run, Text};
use link_shared::dispatch::{each_class, ClassAt, Classes, DispatchCx, DispatchLink, Spot, Ways};
use link_shared::only;
use link_shared::services::bases_of;
use link_shared::written::{after_last, before_angles};
use model::{trim, CallInfo, ClassInfo, ClassInfoKind, Confidence, FileId, FunctionInfo, Str};

/// `recurringJob` or `RecurringJob`, which each of the calls has in its name.
const RECURRING: &str = "ecurringJob";

/// How the names of those calls end. That rules out most calls before anything else is read of them.
const ENDINGS: [&str; 4] = ["Trigger", "TriggerJob", "AddOrUpdate", ">"];

/// The links of `hangfire-trigger`.
// port: src/extractors/plugins/csharp/hangfire-triggers.ts#CSharpHangfireTriggerResolver.resolve@5cea87686d5c
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, trigger) = (cx.run, js_regex!(r"(?:^|\.)(?:RecurringJob|\w*[rR]ecurringJob\w*)\.(?:TriggerJob|Trigger)$"));
    let triggers =
        || each_callable(cx).flat_map(move |callable| job_calls(run, callable.function, trigger).map(move |(call, arguments)| (callable, call, arguments)));
    if triggers().next().is_none() {
        return Ok(Vec::new());
    }
    let classes = Classes::of(cx);
    let jobs = registered_jobs(cx, &classes);
    let mut ways = Ways::default();
    for (callable, call, arguments) in triggers() {
        let Some(id) = value_of(cx, &classes, run.text(arguments[0]), callable.class) else { continue };
        let Some(job) = jobs.get(&id).filter(|job| !job.is_open) else { continue };
        let source = callable.spot(run).at(if call.line == 0 { callable.function.line } else { call.line });
        let call_name = run.texts.keep(&format!("TriggerJob({})", run.texts.get(id)));
        for target in &job.targets {
            if (target.file, target.symbol) != (source.file, source.symbol) {
                ways.add(DispatchLink::between(source, call_name, *target, Confidence::Inferred));
            }
        }
    }
    Ok(ways.into_links())
}

/// The calls of a function that the pattern takes, with the arguments that the extraction states of them.
fn job_calls<'r, 'm>(run: &'r Run<'m>, function: &'m FunctionInfo, pattern: &'static JsRegex) -> impl Iterator<Item = (&'m CallInfo, &'m [Str])> + use<'r, 'm> {
    let model = run.model();
    function.calls.of(model).iter().filter_map(move |call| {
        let name = run.text(call.name);
        if !ENDINGS.iter().any(|ending| name.ends_with(ending)) {
            return None;
        }
        let arguments = call.args(model)?.of(model);
        (!arguments.is_empty() && name.contains(RECURRING) && pattern.test(name)).then_some((call, arguments))
    })
}

/// What an id is registered for.
struct Job {
    targets: Vec<Spot>,
    /// Two registrations give it different methods.
    is_open: bool,
}

/// The jobs by their id.
fn registered_jobs(cx: &DispatchCx, classes: &Classes) -> NumberMap<Text, Job> {
    let run = cx.run;
    let register = js_regex!(r"(?:^|\.)(?:RecurringJob|\w*[rR]ecurringJob\w*)\.AddOrUpdate(?:<[^>]*>)?$");
    let mut jobs: NumberMap<Text, Job> = NumberMap::default();
    for callable in each_callable(cx) {
        for (_, arguments) in job_calls(run, callable.function, register) {
            let [id, class, method, ..] = arguments else { continue };
            let Some(id) = value_of(cx, classes, run.text(*id), callable.class) else { continue };
            let targets = methods_run(cx, classes, &callable, run.text(*class), (*method).into());
            if targets.is_empty() {
                continue;
            }
            let job = jobs.entry(id).or_insert_with(|| Job { targets: Vec::new(), is_open: false });
            if job.targets.is_empty() || are_alike(&job.targets, &targets) {
                job.targets = targets;
            } else {
                job.is_open = true;
            }
        }
    }
    jobs
}

/// Whether two lists have the same methods, each as often, in any order and at any lines.
fn are_alike(one: &[Spot], other: &[Spot]) -> bool {
    let times = |of: &Spot, list: &[Spot]| list.iter().filter(|spot| (spot.file, spot.symbol) == (of.file, of.symbol)).count();
    one.len() == other.len() && one.iter().all(|spot| times(spot, one) == times(spot, other))
}

/// The methods that a registration runs: those of the class that it names, those of the one class that implements the
/// interface that it names, and without a type those of the class that registers it.
fn methods_run(cx: &DispatchCx, classes: &Classes, registering: &Callable, written: &str, method: Text) -> Vec<Spot> {
    let (run, model) = (cx.run, cx.run.model());
    let of_class = |file: FileId, class: &ClassInfo| {
        let named = class.methods.of(model).iter().filter(|own| Text::from(own.name) == method);
        named.map(|own| Spot::of_method(run, file, Some(class), own)).collect::<Vec<_>>()
    };
    if written.is_empty() {
        return registering.class.map_or(Vec::new(), |class| of_class(registering.file, class));
    }
    let (name, is_interface) = (bare(written), |at: &ClassAt| at.class(run).kind == Some(ClassInfoKind::Interface));
    let named = classes.written(run, name);
    let mut targets: Vec<Spot> = named.iter().filter(|at| !is_interface(at)).flat_map(|at| of_class(at.file, at.class(run))).collect();
    if named.iter().any(is_interface) {
        let implements = |(at, class): &(ClassAt, &ClassInfo)| bases_of(class, run).any(|base| bare(base) == name) && !named.contains(at);
        if let Some((at, class)) = only(each_class(cx).filter(implements)) {
            targets.extend(of_class(at.file, class));
        }
    }
    targets
}

/// The id that an expression stands for: a string as it is written, or a constant. A constant is one of the class that the
/// expression names, else of the class that has the call, and outside of a class of all classes. All that declare it must agree.
fn value_of(cx: &DispatchCx, classes: &Classes, expression: &str, own: Option<&ClassInfo>) -> Option<Text> {
    let run = cx.run;
    if let Some(literal) = js_regex!(r#"^@?"([^"\\]*)"$"#).first_group(expression) {
        return Some(run.texts.keep(literal));
    }
    let found = js_regex!(r"^(?:([\w.]*)\.)?([A-Za-z_]\w*)$").exec(trim(expression), 0)?;
    let constant = run.texts.in_model(run.texts.find(found.get(2)?)?)?;
    let value = |class: &ClassInfo| class.field_values(run.model())?.get(run.model(), constant).copied();
    let values: Vec<Str> = match (found.get(1).filter(|holder| !holder.is_empty()), own) {
        (Some(holder), _) => {
            let holders = classes.written(run, after_last(holder, "."));
            if holders.is_empty() {
                each_class(cx).filter_map(|(_, class)| value(class)).collect()
            } else {
                holders.iter().filter_map(|at| value(at.class(run))).collect()
            }
        }
        (None, Some(own)) => value(own).into_iter().collect(),
        (None, None) => each_class(cx).filter_map(|(_, class)| value(class)).collect(),
    };
    let first = *values.first()?;
    values.iter().all(|value| *value == first).then(|| first.into())
}

/// The name of a type, without its namespace and its arguments.
// port: src/extractors/plugins/csharp/hangfire-triggers.ts#bare@fe05e32d4cc5
fn bare(written: &str) -> &str {
    trim(after_last(before_angles(trim(written)), "."))
}
