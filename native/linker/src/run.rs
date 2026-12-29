//! The run: the tables, the loop over the calls, the steps behind it, then the resolvers of the languages.

use crate::input::{Facts, Input};
use crate::pending::link_of;
use crate::{Done, Output};
use link_api::{Run, RunFacts, Stop};
use link_core::{link_dispatch, link_tail, Building, Made, Tail, LAST};

/// What the linker leaves for the passes behind it: the facts with its patches, its tables, and the links in their order.
pub type Session = &'static Tail<'static, 'static>;

/// Links the input as `linkChain` does. The first step that has no answer ends it.
// port: src/core/link-chain.ts#linkSteps@f7c72a750049
pub fn link(input: Input) -> Done<(Session, Output)> {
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
    link_tail(&mut tail).map_err(|(step, stop)| why(step.part, stop))?;
    for step in &LAST {
        (step.run)(&mut tail).map_err(|stop| why(step.part, stop))?;
    }
    let dispatch_links = link_dispatch(&mut tail, link_plugins::RESOLVERS).map_err(|(resolver, stop)| why(resolver, stop))?;
    let session: Session = Box::leak(Box::new(tail));
    Ok((session, Output::of(session, dispatch_links)))
}

/// What a step says that has no answer.
pub(crate) fn why(step: &str, stop: Stop) -> String {
    match stop {
        Stop::Outside((form, 0)) => format!("{step}: {form} has a form that is not known"),
        Stop::Outside((file, line)) => format!("{step}: line {line} of {file}.ts is not ported"),
        Stop::NotAnswered(question) => format!("{step}: {} of {:?} is not ported", question.hook, question.language),
    }
}
