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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{fields, function, functions, param, params, typed, typed_with, with_run, Given};
    use link_api::Hooks;

    /// Asks about two functions with these fields.
    fn of_two<T>(one: &str, other: &str, ask: impl FnOnce(&Run, &FunctionInfo, &FunctionInfo) -> T) -> T {
        let file = functions(&[function("sign", [1, 1], one), function("sign", [2, 2], other)]);
        with_run(Given::of(&Hooks::NONE, "", &[("league.ts", &file)]), |cx| {
            let of = cx.run.analysis(cx.file_of("league.ts")).functions.of(cx.run.model());
            ask(cx.run, &of[0], &of[1])
        })
    }

    fn of_one<T>(one: &str, ask: impl FnOnce(&Run, &FunctionInfo) -> T) -> T {
        of_two(one, "", |run, one, _| ask(run, one))
    }

    /// A type is held against another by what stands before a `/`.
    const KEYS: Same = Same { type_key: Some(|written| written.split('/').next().unwrap_or(written).into()), labels_bind: false };

    const PLAIN: Same = Same { type_key: None, labels_bind: false };

    const LABELS: Same = Same { type_key: None, labels_bind: true };

    #[test]
    fn a_call_passes_neither_the_receiver_nor_what_stands_for_a_constraint() {
        let of = params(&[param("self", r#""isReceiver":true"#), param("player", ""), param("T", r#""phantom":true"#), param("fee", r#""isReceiver":false"#)]);
        let names = of_one(&of, |run, function| own_params(run, function).map(|param| run.text(param.name).to_string()).collect::<Vec<_>>());
        assert_eq!(names, ["player", "fee"]);
    }

    #[test]
    fn a_function_takes_as_many_arguments_as_it_needs_up_to_all_it_has() {
        let of = |more: &str| of_one(more, |run, function| (0..5).filter(|count| takes_count(run, function, *count)).collect::<Vec<_>>());
        let one = [param("self", r#""isReceiver":true"#), param("player", ""), param("fee", r#""defaultValue":"0""#)];
        assert_eq!(of(&params(&one)), [1, 2]);
        assert_eq!(of(&fields(&[r#""variadic":true"#, &params(&one)])), [1, 2, 3, 4]);
        assert_eq!(of(""), [0]);
    }

    #[test]
    fn a_method_on_the_type_is_told_by_each_field_that_states_it() {
        let of = |more: &str| of_one(more, |run, method| (is_own_static(run, method), called_on_type(run, method)));
        assert_eq!(of(""), (false, false));
        assert_eq!([of(r#""isStatic":true"#), of(r#""classLevel":true"#)], [(false, true); 2]);
        assert_eq!(of(r#""seesOuterTypeParameters":false"#), (true, true));
        assert_eq!(of(r#""seesOuterTypeParameters":true"#), (false, false));
    }

    #[test]
    fn a_body_states_the_parameters_that_have_the_same_types_in_their_order() {
        let of =
            |one: &[String], other: &[String], same: Same| of_two(&params(one), &params(other), |run, one, other| states_parameters_of(run, one, other, same));
        let player = || typed("player", "Player");
        assert!(of(&[player()], &[typed("other", " Player")], PLAIN));
        assert!(of(&[], &[], PLAIN));
        assert!(!of(&[player()], &[player(), player()], PLAIN), "another number");
        assert!(!of(&[player()], &[typed("player", "Coach")], PLAIN));
        assert!(!of(&[player()], &[param("player", "")], PLAIN), "it states no type");
        assert!(!of(&[param("player", "")], &[param("player", "")], PLAIN));
        assert!(!of(&[player()], &[typed("other", "Player")], LABELS));
        assert!(of(&[player()], &[player()], LABELS));

        let (pro, young) = (|more: &str| typed_with("player", "Player/pro", more), || typed("player", "Player/young"));
        assert!(of(&[pro("")], &[young()], KEYS));
        let letter = r#""typeParameter":"T""#;
        assert!(!of(&[pro(letter)], &[young()], KEYS), "a type parameter says nothing by its key");
        assert!(!of(&[young()], &[pro(letter)], KEYS));
        assert!(of(&[pro(letter)], &[pro(letter)], KEYS), "one spelling is enough");
        assert!(of(&[pro(r#""typeParameter":"""#)], &[young()], KEYS));
    }

    #[test]
    fn a_body_may_be_the_default_unless_its_parameters_are_of_other_types_for_sure() {
        let of =
            |one: &[String], other: &[String], same: Same| of_two(&params(one), &params(other), |run, one, other| may_be_default_of(run, one, other, same));
        let as_written = Same { type_key: Some(|written| written.into()), labels_bind: false };
        let of_types = |one: &str, other: &str| of(&[typed("player", one)], &[typed("player", other)], as_written);
        assert!(of_types("Player", "Alias"), "an alias may name the type");
        assert!(of_types("int", "Alias"));
        assert!(of_types("int", "int"));
        assert!(!of_types("int", "string"));
        assert!(!of_types("->1", "->2"), "a function with another number of parameters");
        assert!(of_types("->1", "->1"));
        let int = || typed("player", "int");
        assert!(of(&[int()], &[typed("player", "string")], PLAIN), "nothing says what the types have in common");
        assert!(!of(&[int()], &[int(), int()], as_written), "it needs two arguments");
        assert!(of(&[int()], &[int(), typed_with("fee", "int", r#""defaultValue":"0""#)], as_written));
        assert!(of(&[int()], &[param("player", "")], as_written));
        assert!(!of(&[int()], &[typed("other", "int")], LABELS));
        assert!(of(&[int()], &[typed("other", "int")], as_written));
    }

    #[test]
    fn a_label_stands_before_the_name_of_the_parameter_and_a_lone_empty_one_is_none() {
        let of = |more: &str| of_one(more, |run, function| labels_of(run, function).into_iter().map(str::to_string).collect::<Vec<_>>());
        assert_eq!(of(&params(&[param("player", r#""argumentLabel":"from""#), param("fee", "")])), ["from", "fee"]);
        assert_eq!(of(&params(&[param("", "")])), <[&str; 0]>::default());
        assert_eq!(of(&params(&[param("", ""), param("", "")])), ["", ""]);
    }
}
