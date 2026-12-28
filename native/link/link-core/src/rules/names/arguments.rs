//! What an argument is declared as, and what a function is handed as a parameter of its literal.

use crate::calls::{Receiver, Written};
use crate::{Cx, Link, Place, Point, Res};
use js_regex::js_regex;
use link_api::Text;
use model::{CallInfo, CallInfoReceiverFromHanded, ManifestFactsHas, Str};

impl<'m> Cx<'_, 'm> {
    /// The type that the name of an argument is declared with: of a local or a parameter of the caller, else of a field of its
    /// class. Two locals of the name say nothing, and neither does one without a type.
    // port: src/core/symbol-linker.ts#argumentDeclaredType@1b75815fda6e
    pub(crate) fn argument_declared_type(self, place: Place, arg: &str) -> Res<Option<Written>> {
        let Place { file, symbol, consumer } = place;
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let own = js_regex!(r"^(?:this|self)\.(.+)$").first_group(arg);
        if own.is_none() {
            let key = self.name_key(language, run.texts.keep(arg));
            let is_named = |name: Text| self.name_key(language, name) == key;
            let written = |stated: Str| Text::from(stated).said().map(|text| Written { text, file });
            if let Some(caller) = self.enclosing_callable(file, symbol)? {
                let mut locals = self.locals_in_sight(symbol, caller).filter(|local| is_named(local.name.into()));
                if let Some(local) = locals.next() {
                    return Ok(if locals.next().is_none() { written(local.r#type) } else { None });
                }
                if let Some(param) = caller.of(model).params.of(model).iter().find(|param| is_named(param.name.into())) {
                    return Ok(param.r#type.and_then(written));
                }
            }
            if run.states(language, |facts| facts.explicit_self_members) {
                return Ok(None);
            }
        }
        if !self.own_class(file, consumer) {
            return Ok(None);
        }
        self.field_declared_type((consumer, Some(file)), run.texts.keep(own.unwrap_or(arg)), true)
    }

    /// What a parameter of a function literal is, by the function type that the called function declares for the literal. Every
    /// call of the name on that line has to reach the one function.
    // port: src/core/symbol-linker.ts#handedParameterPoint@6a93627422a1
    pub(crate) fn handed_parameter_point(
        self,
        place: Place,
        receiver: Receiver,
        callee: Text,
        handed: &CallInfoReceiverFromHanded,
        awaited: bool,
    ) -> Res<Option<Point>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(place.file));
        if !run.gives(language, ManifestFactsHas::FunctionTypeParameters) {
            return Ok(None);
        }
        let Some(caller) = self.enclosing_callable(place.file, place.symbol)? else { return Ok(None) };
        let mut link: Option<Link> = None;
        let is_meant = |call: &&CallInfo| call.name == callee && call.line == handed.line;
        for call in caller.of(model).calls.of(model).iter().filter(is_meant) {
            let next = self.written_call_link(place.file, place.symbol, call)?;
            let is_same = |next: &Link| link.as_ref().is_none_or(|link| link.target_file == next.target_file && link.target_line == next.target_line);
            let Some(next) = next.filter(is_same) else { return Ok(None) };
            link = Some(next);
        }
        let Some(link) = link else { return Ok(None) };
        let Some(def) = self.linked_def(&link)? else { return Ok(None) };
        let Some(function) = self.function_of_def(link.target_file, def)? else { return Ok(None) };
        let declared = function.function.of(model).params.of(model).get(handed.arg as usize).and_then(|param| param.r#type);
        let Some(declared) = declared.map(|declared| run.text(declared)).filter(|declared| !declared.is_empty()) else { return Ok(None) };
        let Some(types_of) = run.ask(language).function_type_parameters()? else { return Ok(None) };
        let stated = types_of(declared).and_then(|types| types.get(handed.param as usize).copied()).map(|written| run.texts.keep(written));
        match stated.and_then(Text::said) {
            Some(written) => self.returned_point(Some(written), link.target_file, receiver, awaited, Some(def)),
            None => Ok(None),
        }
    }
}
