//! `self.init(…)`, which hands the making of an instance to another initializer.

use crate::basics::limits::SELF_HEADS;
use crate::classes::declaration::is_constructor;
use crate::{Cx, Link, TypeRef};
use model::FunctionInfo;

impl Cx<'_, '_> {
    /// Whether the link is a `self.init(…)` that is written in the very initializer it would reach, where the language reads such
    /// a call as handing the construction to another one (`overloadsDelegate`, Swift). Unless the labels that it writes are
    /// exactly that initializer's own and no other's (a recursion, as written), the call is another initializer's: the
    /// memberwise one of a library's type, where the project only extends the type. Elsewhere `self:init()` runs a method again
    /// like any other call. It is `delegatesToItself` of `linkFiles` (line 1096).
    pub(super) fn delegates_to_itself(self, link: &Link) -> bool {
        if link.source_file != link.target_file {
            return false;
        }
        let (run, model) = (self.run, self.run.model());
        let Some((_, name)) = run.texts.get(link.call_name).split_once('.').filter(|(own, name)| SELF_HEADS.contains(own) && !name.contains('.')) else {
            return false;
        };
        let target = run.texts.get(link.target_symbol);
        let target = target.split_once('(').map_or(target, |(target, _)| target);
        let Some((class, _)) = target.rsplit_once('.').filter(|(class, member)| !class.is_empty() && *member == name) else { return false };
        if !run.states(run.language_of(link.source_file), |stated| stated.overloads_delegate) {
            return false;
        }
        let Some(class) = run.texts.find(class).and_then(|class| self.class_info(TypeRef { name: class, file: link.target_file })) else { return false };
        // By name and line: a class that is written on one line declares every member there.
        let methods = class.methods.of(model);
        let Some(at) = methods.iter().position(|method| method.line == link.target_line && run.text(method.name) == name) else { return false };
        let own = &methods[at];
        let is_around = own.line <= link.source_line && link.source_line <= own.end_line;
        if !is_around || !(own.is_constructor(model).is_some() || is_constructor(run, own, class)) {
            return false;
        }
        // A recursion is read only from labels that are written in full: exactly those of the initializer, no closure behind them,
        // and no other initializer of the part that has the same (`init(_ hex: String, alpha:)` beside `init(_ value: Int, alpha:)`).
        let mut calls = own.calls.of(model).iter();
        let call = calls.find(|call| call.line == link.source_line && link.call_name == call.name.into());
        let Some(labels) = call.filter(|call| call.trailing_closure(model).is_none()).and_then(|call| call.arg_labels(model)) else { return true };
        let labels = labels.of(model).iter().map(|label| run.text(*label)).collect::<Vec<_>>().join(":");
        let written = |method: &FunctionInfo| {
            let params = method.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true));
            let names = params.map(|param| run.text(param.argument_label.unwrap_or(param.name)));
            names.filter(|label| *label != "_").collect::<Vec<_>>().join(":")
        };
        let is_other = |(place, other): (usize, &FunctionInfo)| place != at && run.text(other.name) == name && written(other) == labels;
        written(own) != labels || methods.iter().enumerate().any(is_other)
    }
}
