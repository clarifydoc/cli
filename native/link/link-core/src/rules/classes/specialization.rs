//! The template that is written out for its arguments (`template <> void Garage::store<int>(int)`), and whether a bare call
//! runs it.

use crate::basics::fit::{exact_args, passed_params};
use crate::basics::names::{is_deferred_kind, is_value_key, pointer_parts};
use crate::rules::paths_down_to;
use crate::{Cx, Res, Site};
use link_api::{OverloadTypeKey, Run, Text};
use link_shared::written::is_word;
use model::{CallFacts, CallFactsHas, ClassInfo, FunctionInfo, Id, List, ParamInfo};
use std::borrow::Cow;

/// How the kind of a condition is keyed.
const BOOLEAN_KEY: &str = "boolean";

/// What a bare call does with the functions of its name that are written out for some arguments of a template.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Specialized {
    /// It runs none of them.
    No,
    /// Nothing says whether it runs one.
    Maybe,
    Yes,
    /// It runs this one, where an argument is the condition that it looks like.
    By(Id<FunctionInfo>),
}

/// A function that is written out for some arguments, the class of its template, and those arguments as overloads compare them.
type WrittenOut<'r> = (Id<FunctionInfo>, &'r str, Vec<Cow<'r, str>>);

/// Whether the type of a parameter spells a template argument.
fn spells(param: &str, argument: &str) -> bool {
    if argument.is_empty() || !argument.chars().all(is_word) {
        return param.contains(argument);
    }
    param.split(|c| !is_word(c)).any(|word| word == argument)
}

/// The types of the parameters as overloads compare them.
fn keys_of<'r>(run: &'r Run, params: List<ParamInfo>, key_of: OverloadTypeKey) -> Vec<Cow<'r, str>> {
    let written = |param: &ParamInfo| {
        let written = param.type_as_written.map(|written| run.text(written)).filter(|written| written.contains('*'));
        written.or(param.r#type.map(|written| run.text(written))).unwrap_or("?")
    };
    passed_params(run.model(), params).map(|param| key_of(written(param))).collect()
}

impl<'m> Cx<'_, 'm> {
    /// Which specialization of a member template of the class or of one around or above it a bare call means. The arguments
    /// that it writes decide alone; else those that a parameter deduces.
    // port: src/core/symbol-linker.ts#meansSpecialization@fbd0c213a79b
    pub(crate) fn means_specialization(self, site: Site<'m>, owner: Text, name: Text) -> Res<Specialized> {
        let (run, model, call, file) = (self.run, self.run.model(), site.call, site.file);
        let language = run.language_of(file);
        let compares = |facts: &CallFacts| facts.has.get(model, CallFactsHas::OverloadTypeKey).is_some();
        if !run.call_facts(language).is_some_and(|facts| facts.explicit_specializations == Some(true) && compares(facts)) {
            return Ok(Specialized::No);
        }
        let Some(calls) = run.ask(language).calls() else { return Ok(Specialized::No) };
        let Some(key_of) = calls.overload_type_key()? else { return Ok(Specialized::No) };
        let texts_of = |list: Option<List<model::Str>>| list.map(|list| list.of(model).iter().map(|text| run.text(*text)));
        let specialized: Vec<WrittenOut> = self
            .functions_named(file, name)
            .filter_map(|id| {
                let function = id.of(model);
                let on = texts_of(function.specialized_on(model))?.map(key_of).collect();
                let of_class = function.specialized_in(model).map(|class| run.text(class)).filter(|class| !class.is_empty())?;
                Some((id, of_class, on))
            })
            .collect();
        if specialized.is_empty() {
            return Ok(Specialized::No);
        }
        let mut reach: Vec<Id<ClassInfo>> = Vec::new();
        for around in paths_down_to(run.texts.get(owner)) {
            reach.extend(self.classes_above(run.texts.keep(around))?.classes);
        }
        let ends_in = |path: &str, last: &str| path.strip_suffix(last).is_some_and(|around| around.is_empty() || around.ends_with("::"));
        let is_near = |of_class: &str| {
            reach.iter().map(|class| run.texts.get(run.class_name(class.of(model)))).any(|class| ends_in(class, of_class) || ends_in(of_class, class))
        };
        let own = specialized.into_iter().filter(|(_, of_class, _)| is_near(of_class));
        if let Some(written) = texts_of(call.template_args(model)) {
            let written: Vec<Cow<str>> = written.map(key_of).collect();
            return Ok(if own.into_iter().any(|(_, _, on)| on == written) { Specialized::Yes } else { Specialized::No });
        }
        let count = exact_args(call);
        let fits = |function: &FunctionInfo| {
            function.params_approximate(model).is_some() || count.is_none_or(|count| passed_params(model, function.params).count() == count as usize)
        };
        let fits: Vec<_> = own.filter(|(id, ..)| fits(id.of(model))).collect();
        if fits.is_empty() {
            return Ok(Specialized::No);
        }
        let passed = self.passed_arguments(site, true)?;
        let kinds: Vec<&str> = passed.as_ref().map(|passed| passed.kinds().collect()).unwrap_or_default();
        let (types, is_foreign) = (self.type_hierarchy()?, calls.known_foreign_type()?);
        // A name that is no type of a value and no class of the project may be an alias of the type that it is compared with.
        let settled = |key: &str| {
            let of = pointer_parts(key).map_or(key, |(element, _)| element);
            is_value_key(run, of, &[])
                || is_foreign.is_some_and(|is_foreign| is_foreign(of))
                || types.ancestors(run, of).is_some() && !self.is_name_of_alias(of)
        };
        let conditions = call.condition_args(model).unwrap_or_default().of(model);
        let is_condition = |place: usize| conditions.iter().any(|condition| *condition as usize == place);
        let (mut maybe, mut likely) = (false, None);
        for (id, _, on) in &fits {
            let function = id.of(model);
            let params = keys_of(run, function.params, key_of);
            // Only a parameter that spells a template argument deduces it: any other one converts what is passed.
            let deduces = |param: &str| on.iter().any(|argument| spells(param, argument));
            let deduced: Vec<usize> = (0..params.len()).filter(|place| deduces(&params[*place])).collect();
            let same = |place: usize| -> Option<bool> {
                let param = &*params[place];
                if is_condition(place) {
                    return (param == BOOLEAN_KEY).then_some(true);
                }
                let kind = *kinds.get(place)?;
                if kind == "?" || is_deferred_kind(kind) {
                    return None;
                }
                if let Some(likely) = kind.strip_prefix('~') {
                    return (likely == param).then_some(true);
                }
                if kind == param {
                    return Some(true);
                }
                (settled(kind) && settled(param)).then_some(false)
            };
            if deduced.iter().any(|place| same(*place) == Some(false)) {
                continue;
            }
            let is_certain = function.params_approximate(model).is_none()
                && on.iter().all(|argument| params.iter().any(|param| spells(param, argument)))
                && deduced.iter().all(|place| same(*place) == Some(true));
            if !is_certain {
                maybe = true;
                continue;
            }
            // A member of the class that is no template comes before a template that takes the same.
            let is_plain = |member: &FunctionInfo| {
                Text::from(member.name) == name && member.templated(model).is_none() && keys_of(run, member.params, key_of).join(",") == params.join(",")
            };
            if reach.iter().any(|class| class.of(model).methods.of(model).iter().any(is_plain)) {
                continue;
            }
            if !deduced.iter().any(|place| is_condition(*place)) {
                return Ok(Specialized::Yes);
            }
            likely = likely.or(Some(*id));
        }
        Ok(match likely {
            Some(function) => Specialized::By(function),
            None if maybe => Specialized::Maybe,
            None => Specialized::No,
        })
    }
}
