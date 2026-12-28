//! A parameter that a name is bound to, and the function of the file that a call hands to it by that name.

use crate::groups::{add_once, Groups};
use crate::scopes::{HandedReach, ScopeNode};
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfo, DeclarationSpan, FileId, FunctionInfo, Id};
use std::rc::Rc;

/// A call, and the function that it is written in.
pub(super) type PassedCall = (Id<FunctionInfo>, Id<CallInfo>);

/// Which function a file hands on: by the name of the call, and by the line that its link leads to.
pub(super) type Handed = (FileId, Text, u32);

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the parameter that the name of a call is bound to, one of a function around the caller, holds the function of the
    /// link: a function of the file hands it on by name, call by call, down to that parameter (`logLap` in
    /// `createLap(doc, logLap)`). The calls that the holder itself makes are not told here.
    // port: src/core/symbol-linker.ts#handedToHolder@2215ec179941
    pub(super) fn handed_to_holder(self, site: Site<'m>, span: Id<DeclarationSpan>, link: &Link) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let Some(scopes) = self.nested_scopes_of(site.file) else { return Ok(false) };
        let bound = span.of(model);
        let mut holder: Option<&ScopeNode> = None;
        for at in scopes.spanning_nodes(model, site.line) {
            let node = &scopes.nodes[at as usize];
            let of = node.function.of(model);
            let takes = || of.params.of(model).iter().any(|param| Text::from(param.name) == site.name);
            if of.line <= bound.line && bound.end_line <= of.end_line && takes() && holder.is_none_or(|holder| node.depth > holder.depth) {
                holder = Some(node);
            }
        }
        let Some(holder) = holder else { return Ok(false) };
        let own = Text::from(holder.function.of(model).name);
        if holder.class.map_or(own, |class| run.texts.member(class, own)) == site.symbol {
            return Ok(false);
        }
        let reach: Rc<HandedReach> = self.caches.rules.around.handed_on_by.get_or_try((site.file, site.name, link.target_line), || {
            let mut from = Vec::new();
            for (function, call) in self.passed_calls_of(site.file).of(site.name) {
                if call.of(model).declared_at(model).is_none_or(|declared| self.on_declaration(&[declared], link)) {
                    add_once(&mut from, function);
                }
            }
            Res::Ok(Rc::new(self.handed_reach(scopes, &from, site.name, 0)?))
        })?;
        Ok(reach.holds(holder.function, site.name))
    }

    /// The calls in the functions of a file that hand a name on, by the name.
    // port: src/core/symbol-linker.ts#passedCallsOf@a9931a80526e
    fn passed_calls_of(self, file: FileId) -> &'r Groups<PassedCall> {
        let model = self.run.model();
        self.caches.rules.around.passed_calls.of(self.run, file, || {
            let functions = self.run.analysis(file).functions.ids();
            let calls = functions.flat_map(|function| function.of(model).calls.ids().map(move |call| (function, call)));
            let passed = calls.filter(|(_, call)| call.of(model).passed(model).is_some());
            Groups::new(passed.map(|(function, call)| (call.of(model).name.into(), (function, call))).collect())
        })
    }
}
