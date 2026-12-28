//! A requirement and a body that may answer it, by what both write in their parentheses.

use super::written::{bare_type, spelled};
use crate::basics::names::is_value_key;
use crate::basics::overloads::arity_of;
use crate::tail::overloads::function_arities_differ;
use crate::{Cx, Res};
use link_api::{OverloadTypeKey, Run};
use model::{FileId, FunctionInfo, ParamInfo};
use std::borrow::Cow;

/// How the language of a body holds two parameters against each other.
#[derive(Clone, Copy, Default)]
pub(in crate::tail) struct Same {
    /// What two spellings of one type have in common (`calls.overloadTypeKey`), where the language says that.
    pub(in crate::tail) type_key: Option<OverloadTypeKey>,
    /// The labels of the arguments bind (`bindingLabels`).
    pub(in crate::tail) labels_bind: bool,
}

impl Same {
    /// What the type has in common with its other spellings: its name where the language does not say it.
    pub(super) fn key_of<'t>(&self, written: &'t str) -> Cow<'t, str> {
        self.type_key.map_or_else(|| bare_type(written), |key_of| key_of(written))
    }
}

impl Cx<'_, '_> {
    /// How the language of a body in this file holds its parameters against those of another.
    pub(in crate::tail) fn same_of(self, file: FileId) -> Res<Same> {
        let run = self.run;
        let type_key = run.ask(run.language_of(file)).calls().map_or(Ok(None), |calls| calls.overload_type_key())?;
        Ok(Same { type_key, labels_bind: self.labels_bind(file) })
    }
}

/// The parameters that a call passes: no receiver, and none that only stands for a constraint.
// port: src/core/fanout-overloads.ts#ownParams@a68e106187a5
pub(in crate::tail) fn own_params<'m>(run: &Run<'m>, function: &FunctionInfo) -> impl Iterator<Item = &'m ParamInfo> + Clone + use<'m> {
    let model = run.model();
    let own = |param: &&ParamInfo| param.is_receiver(model) != Some(true) && param.phantom(model).is_none();
    function.params.of(model).iter().filter(own)
}

/// Whether the function can be called with so many arguments.
// port: src/core/fanout-overloads.ts#takesCount@48d7d291dfc7
pub(in crate::tail) fn takes_count(run: &Run, function: &FunctionInfo, count: usize) -> bool {
    let model = run.model();
    let (min, max) = arity_of(model, own_params(run, function), function.variadic(model) == Some(true));
    (min as usize..=max as usize).contains(&count)
}

/// Whether the method of an interface is a static one that has its body there: no class that implements the interface answers it.
// port: src/core/fanout-overloads.ts#isOwnStatic@78dbbd25ff0f
pub(in crate::tail) fn is_own_static(run: &Run, requirement: &FunctionInfo) -> bool {
    requirement.sees_outer_type_parameters(run.model()) == Some(false)
}

/// Whether the method is called on its type and not on an instance, in whichever field its language states that.
// port: src/core/fanout-overloads.ts#calledOnType@558d3e49cc35
pub(in crate::tail) fn called_on_type(run: &Run, method: &FunctionInfo) -> bool {
    let model = run.model();
    method.is_static(model).is_some() || method.class_level(model).is_some() || is_own_static(run, method)
}

/// Whether the parameters of a body say that it is the one of this requirement: as many, under the same labels where labels
/// bind, each with the type that the requirement writes, in one spelling or under one key. A type parameter that another type
/// answers says nothing.
// port: src/core/fanout-overloads.ts#statesParametersOf@846f8b6bf492
pub(in crate::tail) fn states_parameters_of(run: &Run, requirement: &FunctionInfo, body: &FunctionInfo, same: Same) -> bool {
    let (want, have) = (own_params(run, requirement), own_params(run, body));
    if want.clone().count() != have.clone().count() || same.labels_bind && !same_labels(run, requirement, body) {
        return false;
    }
    want.zip(have).all(|(wanted, had)| {
        let (Some(want), Some(have)) = (stated_type(run, wanted), stated_type(run, had)) else { return false };
        let is_letter = |param: &ParamInfo| param.type_parameter(run.model()).is_some_and(|letter| !run.text(letter).is_empty());
        spelled(want) == spelled(have) || !is_letter(wanted) && !is_letter(had) && same.key_of(want) == same.key_of(have)
    })
}

/// Whether a body in another part of the type of the requirement may be the default that a call of the requirement runs: it
/// takes the arguments of the requirement, under its labels where labels bind. No function type stands where one with another
/// number of parameters is wanted, and no type of a value where another one is. Any other type decides nothing, as an alias or
/// a type parameter may spell one type in two ways.
// port: src/core/fanout-overloads.ts#mayBeDefaultOf@95973c75590f
pub(in crate::tail) fn may_be_default_of(run: &Run, requirement: &FunctionInfo, body: &FunctionInfo, same: Same) -> bool {
    let (want, mut have) = (own_params(run, requirement), own_params(run, body));
    if !takes_count_of(run, requirement, body) || same.labels_bind && !same_labels(run, requirement, body) {
        return false;
    }
    let Some(key_of) = same.type_key else { return true };
    want.into_iter().all(|wanted| {
        let had = have.next().and_then(|had| stated_type(run, had));
        let (Some(want), Some(have)) = (stated_type(run, wanted), had) else { return true };
        let (want, have) = (key_of(want), key_of(have));
        !function_arities_differ(&want, &have) && (want == have || !is_value_key(run, &want, &[]) || !is_value_key(run, &have, &[]))
    })
}

/// Whether the body can be called with as many arguments as the requirement states.
// port: src/core/fanout-overloads.ts#takesCountOf@02b7e0b71214
pub(super) fn takes_count_of(run: &Run, requirement: &FunctionInfo, body: &FunctionInfo) -> bool {
    takes_count(run, body, own_params(run, requirement).count())
}

/// Whether a call writes the same labels for the parameters of both.
pub(super) fn same_labels(run: &Run, one: &FunctionInfo, other: &FunctionInfo) -> bool {
    labels_of(run, one) == labels_of(run, other)
}

/// The labels that a call writes for the parameters. A lone parameter without a name is as good as none.
// port: src/core/fanout-overloads.ts#labelsOf@5273775b751b
fn labels_of<'m>(run: &Run<'m>, function: &FunctionInfo) -> Vec<&'m str> {
    let mut labels: Vec<&str> = own_params(run, function).map(|param| run.text(param.argument_label.unwrap_or(param.name))).collect();
    if labels == [""] {
        labels.clear();
    }
    labels
}

/// The type that the parameter states, where it states one.
pub(super) fn stated_type<'m>(run: &Run<'m>, param: &ParamInfo) -> Option<&'m str> {
    param.r#type.map(|written| run.text(written)).filter(|written| !written.is_empty())
}
