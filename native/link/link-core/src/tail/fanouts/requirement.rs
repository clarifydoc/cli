//! A requirement and a body that may answer it, by what both write in their parentheses.

use crate::basics::overloads::arity_of;
use crate::Res;
use link_api::{OverloadTypeKey, Run};
use model::{FunctionInfo, ParamInfo};

/// How the language of a body holds two parameters against each other.
#[derive(Clone, Copy, Default)]
pub(in crate::tail) struct Same {
    /// What two spellings of one type have in common (`calls.overloadTypeKey`), where the language says that.
    pub(in crate::tail) type_key: Option<OverloadTypeKey>,
    /// The labels of the arguments bind (`bindingLabels`).
    pub(in crate::tail) labels_bind: bool,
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
/// bind, each with the type that the requirement writes.
pub(in crate::tail) fn states_parameters_of(run: &Run, requirement: &FunctionInfo, body: &FunctionInfo, same: Same) -> Res<bool> {
    unwritten!("statesParametersOf", 212; run, requirement, body, same)
}

/// Whether a body in another part of the type of the requirement may be the default that a call of the requirement runs.
pub(in crate::tail) fn may_be_default_of(run: &Run, requirement: &FunctionInfo, body: &FunctionInfo, same: Same) -> Res<bool> {
    unwritten!("mayBeDefaultOf", 253; run, requirement, body, same)
}
