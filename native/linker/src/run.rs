//! The run: the tables, the loop over the calls, the steps behind it, then the resolvers of the languages.

use crate::input::{Facts, Input};
use crate::pending::link_of;
use crate::{Done, Output};
use link_api::{Run, RunFacts, Stop};
use link_core::{link_dispatch, Building, Made, Tail, LAST, TAIL_STEPS};

/// Links the input as `linkChain` does. The first step that has no answer ends it.
// port: src/core/link-chain.ts#linkSteps@f7c72a750049
pub fn link(input: Input) -> Done<Output> {
    let Facts { model, plugins, input, pending } = input.whole()?;
    let run: &'static Run = Box::leak(Box::new(Run::new(RunFacts::of(model, &input, plugins), link_plugins::PLUGINS)));
    let building: &'static Building = Box::leak(Box::new(Building::make(run, &mut ())));
    if let Some(missed) = building.missed().first() {
        return Err(why(missed.step, missed.stop));
    }

    let cx = building.cx();
    let mut files: Vec<_> = run.files().iter().map(|file| file.file_path).collect();
    if let Some(order) = input.loop_order {
        let at = |at: &u32| files.get(*at as usize).copied().ok_or_else(|| format!("`loopOrder` names the file {at} of {}", files.len()));
        files = order.of(model).iter().map(at).collect::<Done<_>>()?;
    }
    let (mut tail, stopped) = Tail::after_loop(cx, &files);
    if let Some((file, _, stop)) = stopped.first() {
        return Err(why(&format!("a call in {}", run.path(*file)), *stop));
    }

    tail.pending = pending.iter().map(|link| Ok(Made { link: link_of(cx, link)?, call: None })).collect::<Done<_>>()?;
    let mut pending = Vec::new();
    for step in TAIL_STEPS.iter().chain(&LAST) {
        // The step that takes the pending links makes them before any other link.
        let (made, taken) = (tail.links.made_from(0).len(), tail.pending.len());
        (step.run)(&mut tail).map_err(|stop| why(step.part, stop))?;
        if tail.pending.len() < taken {
            pending = tail.links.made_from(made).take(taken).collect();
        }
    }
    link_dispatch(&mut tail, link_plugins::RESOLVERS).map_err(|(resolver, stop)| why(resolver, stop))?;
    Ok(Output::of(Box::leak(Box::new(tail)), pending))
}

/// What a step says that has no answer.
fn why(step: &str, stop: Stop) -> String {
    match stop {
        Stop::Outside((form, 0)) => format!("{step}: {form} has a form that is not known"),
        Stop::Outside((file, line)) => format!("{step}: line {line} of {file}.ts is not ported"),
        Stop::NotAnswered(question) => format!("{step}: {} of {:?} is not ported", question.hook, question.language),
    }
}
