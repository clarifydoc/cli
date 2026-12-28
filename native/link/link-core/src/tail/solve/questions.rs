//! One run of the solver, to be asked about.

use super::SolveOptions;
use crate::dump::{Answer, Params};
use crate::tail::{FlowHost, HandedNeed, LinkId, Links, MethodRef};
use crate::{Cx, Res};
use model::{FunctionInfo, Id};

/// What a solve over these links holds in the end, and the questions that it asked of the linker on the way.
pub struct FlowQuestions<'a, 'r, 'm> {
    host: FlowHost<'a, 'r, 'm>,
}

impl<'a, 'r, 'm> FlowQuestions<'a, 'r, 'm> {
    /// `fanouts` as for [`FlowHost::new`]. The list of the links stays as it is; copies of some of them come beside it.
    pub fn new(cx: Cx<'r, 'm>, links: &'a mut Links, fanouts: [&[LinkId]; 2], options: SolveOptions) -> Res<Self> {
        Ok(FlowQuestions { host: FlowHost::new(cx, links, fanouts, options)? })
    }

    /// Answers the question of the name. `None`: there is none of it.
    ///
    /// * `cells`: every place in the order in which it was met, each as `[key, targets]`.
    /// * `cells.walk`: the same before the first links are made.
    /// * `callees`: every call with what it reaches.
    /// * `links`, `needs`: what the solve gives.
    /// * `again`: whether a second solve could find more.
    /// * `resolveSeed` (file, symbol, name, line): the function that a name means, or null.
    /// * `resolveSeed.within` (…, the calls of the function that it is written in): the same with that function.
    /// * `implementersOf` (file, symbol, line): the methods that answer the requirement.
    pub fn ask(&self, name: &str, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Option<Res<()>> {
        Some(match name {
            "cells" | "cells.walk" | "callees" | "links" | "needs" | "again" => self.solved(name, answer),
            "resolveSeed" => self.resolve_seed(asked, None, answer),
            "resolveSeed.within" => self.resolve_seed(asked, asked.function_or_none(self.host.cx.run, 4), answer),
            "implementersOf" => self.implementers_of(asked, answer),
            _ => return None,
        })
    }

    fn solved(&self, name: &str, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let needs: Vec<HandedNeed> = Vec::new();
        unwritten!("solve", 423; self.host.options, name, answer, needs)
    }

    fn resolve_seed(&self, asked: Params<'r, 'm>, within: Option<Id<FunctionInfo>>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let found = self.host.resolve_seed(asked.file(0), asked.text(1), asked.text(2), asked.number(3), within)?;
        answer.record(found, |record, of| record.file("file", of.file).text("symbol", of.symbol).number("line", of.line).number("column", of.column))
    }

    fn implementers_of(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let requirement = MethodRef { file: asked.file(0), symbol: asked.text(1), line: asked.number(2) };
        answer.places(&self.host.implementers_of(requirement, None)?)
    }
}
