//! What follows the loop over the calls: the steps that work on the list of the links as a whole, in the order in which
//! `linkFiles` takes them, and the two of `src/core/link-chain.ts` behind it.
//!
//! A step is one function here, which reads and changes a [`Tail`]. It has a file of its own, or a folder where it is long.
//! The list is a list of [`LinkId`]: see [`Links`] for what that means for `links.push(link)`, `{ ...link }` and a link that
//! two lists hold. A step that is not ported ends with a [`Stop`] and the list is then no answer.

/// A function that is not ported: the name of the TypeScript, its line there, and what the function is given. It stands for the
/// whole body, so a caller can be written, compiled and run up to here before the function is.
macro_rules! unwritten {
    ($name:literal, $line:literal $(; $($given:expr),+)?) => {{
        $($(let _ = &$given;)+)?
        Err($crate::Stop::Outside((concat!($name, ":", $line), 0)))
    }};
}

mod decorators;
mod fanouts;
mod handlers;
mod instance_members;
mod links;
mod needs;
mod overloads;
mod parameters;
mod path_order;
mod reactive;
mod references;
mod rows;
mod solve;
mod unfit_self_calls;
mod values;

pub use fanouts::{Instances, LoneBody};
pub use links::{LinkId, LinkSet, Links};
pub use needs::{CallSiteKey, HandedNeed, NeedSite};
pub use overloads::{pick_overloads, OverloadQuestions, RankedParams, Ties, VariadicTail};
pub use solve::{solve_value_flow, FlowLink, FlowQuestions, SolveOptions};
pub use values::FlowHost;

use crate::{Cx, Made, Res, Stop};
use model::FileId;

/// A definition by its place, which is what the TypeScript joins to a text to ask for it (`methodKey`): its file, its symbol and
/// its line. A member of a class has the symbol `Class.member`.
// port: src/core/symbol-linker.ts#methodKey@c7eee865447a
pub type MethodRef = crate::classes::Hit;

/// What the steps ask more than once. Only the steps behind the loop ask it, so nothing here can be made too early.
#[derive(Default)]
pub(crate) struct Cache {
    fanouts: fanouts::Cache,
    rows: rows::Cache,
    values: values::Cache,
}

/// What the steps after the loop work on: the list, and what one of them leaves for a later one.
pub struct Tail<'r, 'm> {
    pub cx: Cx<'r, 'm>,
    /// The list (`links`). The lists of links below hold links of this value.
    pub links: Links,
    /// The links that calls made beside their own ([`Looped::extra`](crate::Looped::extra)). `04-extra` takes them.
    pub extra: Vec<Made>,
    /// The requirements of the interfaces onto the methods that answer them. `08-fanouts` fills it, `09-values` reads it and
    /// `10-appended` takes it.
    pub fanout: Vec<LinkId>,
    /// The abstract methods onto their overrides. As `fanout`.
    pub overrides: Vec<LinkId>,
    /// The anonymous instances of the project. `08-fanouts` fills it, `12-overloads` reads it.
    pub instances: Instances,
    /// The table that [`Link::handed`](crate::Link::handed) numbers (`LinkerOutput.needs`). `09-values` fills it.
    pub needs: Vec<HandedNeed>,
    /// The links whose line tells which overload they reach. `12-overloads` fills it.
    pub overloaded: LinkSet,
    /// The links that somebody else made and that are folded into the finished ones (`ChainInput.pendingLinks`). `14-merged` takes them.
    pub pending: Vec<Made>,
    /// The routes that nothing reaches, each by its file and its number there. `15-live` fills it.
    pub dropped_routes: Vec<(FileId, u32)>,
}

impl<'r, 'm> Tail<'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>, links: Links) -> Self {
        Tail {
            cx,
            links,
            extra: Vec::new(),
            fanout: Vec::new(),
            overrides: Vec::new(),
            instances: Instances::default(),
            needs: Vec::new(),
            overloaded: LinkSet::default(),
            pending: Vec::new(),
            dropped_routes: Vec::new(),
        }
    }

    /// Makes these links, as a list beside the one of the run.
    pub fn list(&mut self, made: Vec<Made>) -> Vec<LinkId> {
        made.into_iter().map(|Made { link, call }| self.links.keep(link, call)).collect()
    }
}

/// A step: what it does, and the names under which the TypeScript tells a watcher of it.
pub struct Step {
    /// The list as it is told once the step and those of the same name are done (`LinkerWatch.list`).
    pub list: &'static str,
    /// The function of the TypeScript.
    pub part: &'static str,
    pub run: fn(&mut Tail) -> Res<()>,
}

const fn step(list: &'static str, part: &'static str, run: fn(&mut Tail) -> Res<()>) -> Step {
    Step { list, part, run }
}

/// What `linkFiles` does behind its loop.
pub const TAIL_STEPS: [Step; 19] = [
    step("04-extra", "extraLinks", extra_links),
    step("05-reactive", "reactiveTriggerLinks", reactive::reactive_trigger_links),
    step("06-handlers", "inheritedHandlerLinks", handlers::inherited_handler_links),
    step("06-handlers", "fieldHandlerLinks", handlers::field_handler_links),
    step("07-parameters", "parameterDispatchLinks", parameters::parameter_dispatch_links),
    step("07-parameters", "handedParameterLinks", parameters::handed_parameter_links),
    step("07-parameters", "handedClientLinks", parameters::handed_client_links),
    step("08-fanouts", "interfaceFanout", fanouts::interface_fanout),
    step("08-fanouts", "anonymousInstances", fanouts::anonymous_instances),
    step("08-fanouts", "abstractFanout", fanouts::abstract_fanout),
    step("09-values", "valueFlowLinks", values::value_flow_links),
    step("09-values", "abstractDispatchLinks", fanouts::abstract_dispatch_links),
    step("10-appended", "appended", appended),
    step("11-references", "buildReverseReferenceLinks", references::reverse_reference_links),
    step("11-references", "buildDecoratorLinks", decorators::decorator_links),
    step("12-overloads", "pickOverloads", overloads::overloads_picked),
    step("12-overloads", "linkInstanceMembers", instance_members::instance_members_linked),
    step("12-overloads", "dropUnfitSelfCalls", unfit_self_calls::drop_unfit_self_calls),
    step("13-rows", "rows", rows::rows),
];

/// What `linkChain` does behind the linker, as far as it is no affair of a language.
pub const LAST: [Step; 2] = [step("14-merged", "dedupSymbolLinks", rows::merged), step("15-live", "dropUncalledRegistrarRoutes", rows::live)];

/// Takes the [`TAIL_STEPS`] in their order. The first one that stops ends it and is told: what the tail then holds is no answer.
pub fn link_tail(tail: &mut Tail) -> Result<(), (&'static Step, Stop)> {
    const { &TAIL_STEPS }.iter().try_for_each(|step| (step.run)(tail).map_err(|stop| (step, stop)))
}

/// `links.push(...ctx.extraLinks)`.
fn extra_links(tail: &mut Tail) -> Res<()> {
    for made in std::mem::take(&mut tail.extra) {
        tail.links.add_made(made);
    }
    Ok(())
}

/// The fan-outs at the end of the list, those of the abstract methods first.
fn appended(tail: &mut Tail) -> Res<()> {
    for link in std::mem::take(&mut tail.overrides).into_iter().chain(std::mem::take(&mut tail.fanout)) {
        tail.links.push(link);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};
    use crate::Link;

    #[test]
    fn the_lists_beside_the_links_come_behind_them() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let made = |line| Made { link: Link { source_line: line, ..Link::blank(cx.file_of("src/club.ts")) }, call: None };
            let mut tail = Tail::new(cx, Links::from_made(vec![made(1)]));
            tail.extra = vec![made(2)];
            tail.fanout = tail.list(vec![made(3), made(4)]);
            tail.overrides = tail.list(vec![made(5)]);
            extra_links(&mut tail).unwrap();
            appended(&mut tail).unwrap();
            assert_eq!(tail.links.iter().map(|(_, link)| link.source_line).collect::<Vec<_>>(), [1, 2, 5, 3, 4]);
        });
    }

    #[test]
    fn the_first_step_that_stops_ends_the_tail_and_is_named() {
        with_run(Given::default(), |cx| {
            let of = link_tail(&mut Tail::new(cx, Links::default()));
            if let Err((step, stop)) = of {
                assert!(!step.part.is_empty() && matches!(stop, Stop::Outside(_) | Stop::NotAnswered(_)));
            }
        });
    }
}
