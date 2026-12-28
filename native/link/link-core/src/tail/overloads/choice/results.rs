//! An argument list that is handed to what a call gives back (`calls.resultApplication`).

use super::super::overload::Applied;
use super::super::{CallSite, Line, LinkId, OverloadId, Picking};
use super::fits::fit_of;
use crate::basics::arg_fit::NEVER;
use crate::basics::names::last_step;
use crate::name_set::NameSet;
use crate::Res;
use link_api::Text;
use model::{says, Language};
use std::rc::Rc;

/// The classes of the project that declare a member by which a value takes an argument list (`calls.resultApplication.members`).
pub(super) struct Applicable {
    /// By their paths and by their simple names.
    classes: NameSet,
    /// The keys of the types that an extension declares one on.
    extended: NameSet,
}

impl<'m> Picking<'_, '_, 'm> {
    /// Those classes, for the members of one language (`declaringMember`, symbol-linker.ts:3546).
    fn declaring_member(&self, language: Language) -> Res<Rc<Applicable>> {
        self.choice.applicable.get_or_try(language, || {
            let (run, model) = (self.cx.run, self.cx.run.model());
            let application = run.call_facts(language).and_then(|calls| calls.result_application);
            let members = application.map_or(&[][..], |application| application.of(model).members.of(model));
            let (mut classes, mut extended) = (Vec::new(), Vec::new());
            for file in run.files() {
                for class in file.classes.of(model) {
                    if !class.methods.of(model).iter().any(|method| members.contains(&method.name)) {
                        continue;
                    }
                    let name = run.class_name(class);
                    let path = run.texts.get(name);
                    classes.extend([name, run.texts.keep(path.rsplit("::").next().unwrap_or(path))]);
                    if class.extension.is_some() {
                        extended.push(self.groups.type_key(self.cx, file.language, name)?);
                    }
                }
            }
            Ok(Rc::new(Applicable { classes: classes.into_iter().collect(), extended: extended.into_iter().collect() }))
        })
    }

    /// Whether an argument list may be handed to what the overload gives (`rows(m)(0)` on a `List`, `guard { … }` on the
    /// `Guard` of a getter). Not where the language says that the type takes none, where the whole hierarchy of a class
    /// declares no such member, and for a type constructor that was passed in (`F[Unit]`). None where that is not known.
    ///
    /// Of a property only a type of a library says so, and that not where an extension of the project adds such a member to
    /// anything, for its own type is known by a name that another class may bear. What the closure in a property gives is not
    /// its type (`resultApplies`, symbol-linker.ts:3565).
    pub(in crate::tail::overloads) fn result_applies(&self, overload: OverloadId) -> Res<Option<bool>> {
        if self.facts_of(self.overload(overload).file).is_none_or(|calls| calls.result_application.is_none()) {
            return Ok(Some(false));
        }
        if let Some(known) = self.choice.applied_results.borrow().get(&overload) {
            return Ok(*known);
        }
        let applies = self.applies_anew(overload)?;
        self.choice.applied_results.borrow_mut().insert(overload, applies);
        Ok(applies)
    }

    fn applies_anew(&self, overload: OverloadId) -> Res<Option<bool>> {
        let (cx, run, own) = (self.cx, self.cx.run, self.overload(overload));
        let texts = &run.texts;
        let is_property = own.function.property(run.model()).is_some();
        let Some(result) = said_result(own.result) else { return Ok(None) };
        if is_property && own.function.held_closure(run.model()).is_some() {
            return Ok(None);
        }
        let key = match own.type_key {
            Some(language) => self.groups.type_key(cx, language, result)?,
            None => result,
        };
        let declaring = self.declaring_member(run.language_of(own.file))?;
        let never = match self.hooks_of(own.file).and_then(|calls| calls.result_application()) {
            Some(application) => application.never()?,
            None => None,
        };
        let is_never = match never {
            Some(never) => {
                let names = self.project_type_names()?;
                never(texts.get(result), &|name| names.has_text(texts, name))
            }
            None => false,
        };
        if is_never {
            let may_be_extended = is_property && declaring.extended.len() > 0;
            return Ok(if declaring.extended.contains(key) { Some(true) } else { (!may_be_extended).then_some(false) });
        }
        if own.type_parameters.as_ref().is_some_and(|names| names.contains(key)) {
            let is_plain = texts.get(key) == model::trim(texts.get(result));
            return Ok((!is_property && !is_plain).then_some(false));
        }
        let above = cx.type_hierarchy()?.ancestors(run, texts.get(key));
        if declaring.classes.contains(key) || above.as_ref().is_some_and(|above| above.names.iter().any(|name| declaring.classes.contains(*name))) {
            return Ok(Some(true));
        }
        Ok(above.filter(|above| above.closed && !is_property).map(|_| false))
    }

    /// [`Picking::result_applies`], where a result of an unknown type may take one (`resultTakesList`, symbol-linker.ts:3583).
    pub(super) fn result_takes_list(&self, overload: OverloadId) -> Res<bool> {
        Ok(self.overload(overload).result != Applied::Never && self.result_applies(overload)? != Some(false))
    }

    /// Whether a call may hand its arguments to the value of the property. In the body of the property itself a call that
    /// writes labels means a method of its name (`var crest: Crest { crest(for: 1) }`), unless the project declares that the
    /// type of the value takes a call, for a closure is called without labels. A call of another language that passes nothing
    /// reads the property (`[board motto]`). Only asked of a property (`propertyTakesCall`, symbol-linker.ts:3591).
    pub(in crate::tail::overloads) fn property_takes_call(&self, overload: OverloadId, site: &CallSite<'m>) -> Res<bool> {
        let (model, own) = (self.cx.run.model(), self.overload(overload));
        if site.arg_count(model).unwrap_or(0) == 0 && self.calls_language(site.file) != self.calls_language(own.file) {
            return Ok(true);
        }
        if let Some(applies) = self.result_applies(overload)? {
            return Ok(applies);
        }
        let caller = site.function.of(model);
        let in_own_body = site.file == own.file && own.line <= Line::of(caller.line) && caller.end_line <= own.function.end_line;
        let labelled = || site.call.of(model).arg_labels(model).is_some_and(|labels| labels.of(model).iter().any(|label| says(*label)));
        Ok(!(in_own_body && labelled()))
    }

    /// Whether the overload is a getter to whose result the first list of a call may be handed: any count is its own then
    /// (`handsOn`, symbol-linker.ts:3600).
    pub(in crate::tail::overloads) fn hands_on(&self, overload: OverloadId) -> Res<bool> {
        Ok(self.overload(overload).lists == Some(0) && self.result_takes_list(overload)?)
    }

    /// Whether the result of the getter may be what takes the arguments of the call: not where the language states the one list
    /// that a type takes (a `String` or a `List` an `Int`, `calls.resultApplication.takes`) and they misfit it. A class of the
    /// project that is called so states its own (`resultTakesArguments`, symbol-linker.ts:3605).
    pub(super) fn result_takes_arguments(&self, overload: OverloadId, site: &CallSite<'m>, link: LinkId) -> Res<bool> {
        let (cx, run, own) = (self.cx, self.cx.run, self.overload(overload));
        let (Some(result), Some(language)) = (said_result(own.result), own.type_key) else { return Ok(true) };
        let takes = match self.hooks_of(own.file).and_then(|calls| calls.result_application()) {
            Some(application) => application.takes()?,
            None => None,
        };
        let Some(takes) = takes.and_then(|takes| takes(run.texts.get(result))) else { return Ok(true) };
        if cx.type_hierarchy()?.ancestors(run, run.texts.get(self.groups.type_key(cx, language, result)?)).is_some() {
            return Ok(true);
        }
        if site.arg_count(run.model()) != Some(takes.len() as u32) {
            return Ok(false);
        }
        let types = self.types_of_language(own.file)?;
        let read = self.arguments_of(site, link, overload)?;
        for (at, taken) in takes.iter().enumerate() {
            let key = self.groups.type_key(cx, language, run.texts.keep(taken))?;
            let kind = read.kinds.get(at).map_or("?", |kind| run.texts.get(*kind));
            if fit_of(kind, Some(run.texts.get(key)), &types, own.ranked) == NEVER {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn said_result(result: Applied) -> Option<Text> {
    match result {
        Applied::Result(result) => result.said(),
        Applied::Never | Applied::Unstated => None,
    }
}
