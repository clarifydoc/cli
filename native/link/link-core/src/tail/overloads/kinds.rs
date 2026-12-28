//! What the kind of an argument says by its form alone.

use super::chosen::{By, Passing};
use crate::basics::arg_fit::{arg_fit, lambda_shape, Ranking, TypeFacts, ASSIGNABLE, CONSTANT, EXACT, NEVER, NUMERIC};
use crate::basics::names::{is_deferred_kind, is_value_key};
use link_api::{Run, ValueForm};
use model::Str;

/// Whether the argument is a type that is passed as a value (`Club.self`, of the kind `Club.Type`).
// port: src/core/overload-args.ts#isTypeArgumentKind@7c470761ff89
pub(in crate::tail) fn is_type_argument_kind(kind: &str) -> bool {
    kind.ends_with(".Type") && !is_deferred_kind(kind)
}

/// Whether both are functions that take the same number of parameters, where both state it.
// port: src/core/overload-args.ts#functionAritiesMatch@b59348572276
pub(in crate::tail) fn function_arities_match(one: &str, other: &str) -> bool {
    arities(one, other).is_some_and(|[one, other]| one == other)
}

/// Whether both are functions that take a different number of parameters. One that states no number says nothing.
// port: src/core/overload-args.ts#functionAritiesDiffer@9ea559ab5e66
pub(in crate::tail) fn function_arities_differ(one: &str, other: &str) -> bool {
    arities(one, other).is_some_and(|[one, other]| one != other)
}

/// Whether the argument is a value: never an array, and of no class of the project. `extra` are the keys of values that only
/// the language has.
// port: src/core/overload-args.ts#isValueKind@15d1a68e3dcd
pub(in crate::tail) fn is_value_kind(run: &Run, kind: &str, extra: &[Str]) -> bool {
    kind == NUMERIC || is_value_key(run, kind, extra)
}

/// Whether the argument, as the call states it, is only there for the call: a literal, a cast that the call writes, or a new
/// value of a type that the language converts. The name of a class says no such thing, as it stands for `*owner` too.
// port: src/core/overload-args.ts#isTemporaryKind@f400299cbe2d
pub(in crate::tail) fn is_temporary_kind<'m>(run: &Run<'m>, kind: &str, ranked: Ranking<'m>) -> bool {
    !kind.is_empty() && (kind.starts_with('~') || is_value_kind(run, kind, ranked.among(run)) || ranked.is_converted(run, kind))
}

/// Whose type parameter a parameter is typed by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::tail) enum TypedBy {
    /// Of the method, which takes every reference.
    Method,
    Class,
}

/// How an argument of the kind gets into a parameter of the key (none where it is not known), where each of the two may be a primitive
/// or the box of one.
// port: src/core/overload-args.ts#passingOf@9df380837844
pub(in crate::tail) fn passing_of(
    kind: &str,
    form: Option<ValueForm>,
    param: Option<&str>,
    declared: Option<ValueForm>,
    types: &TypeFacts,
    typed_by: Option<TypedBy>,
) -> Passing {
    let unknown = Passing { by: By::Unknown, taken: None, exact: false };
    if kind == "?" || kind.starts_with(['~', CONSTANT]) || is_deferred_kind(kind) {
        return unknown;
    }
    let by = match (form, declared) {
        (Some(ValueForm::Primitive), None | Some(ValueForm::Boxed)) | (Some(ValueForm::Boxed), Some(ValueForm::Primitive)) => By::Boxing,
        _ => By::Strict,
    };
    let is_closure = lambda_shape(kind).is_some();
    if let Some(typed_by) = typed_by {
        return Passing { by, taken: (typed_by == TypedBy::Method && !is_closure).then_some(true), exact: false };
    }
    let Some(param) = param else { return unknown };
    let fit = arg_fit(kind, param, types, Ranking::default());
    // A box is made into nothing else, and a primitive only into its own box: a `Long` never takes an `int`.
    if fit == NEVER || form.is_some() && declared == Some(ValueForm::Boxed) && fit == ASSIGNABLE {
        return Passing { by, taken: Some(false), exact: false };
    }
    if fit == EXACT {
        return Passing { by, taken: Some(true), exact: by == By::Strict && !is_closure };
    }
    let is_of_library = || {
        let value = if kind == NUMERIC { "int" } else { kind };
        is_value_kind(types.run, kind, &[]) && types.values(value).is_some_and(|takes| takes.contains(&param))
    };
    let sure = match fit {
        ASSIGNABLE => !is_closure,
        _ => param == "object" || kind == "null" || is_of_library() || kind == NUMERIC && param == "double",
    };
    Passing { by, taken: sure.then_some(true), exact: false }
}

fn arities(one: &str, other: &str) -> Option<[f64; 2]> {
    let arity = |kind| lambda_shape(kind).and_then(|shape| shape.arity);
    Some([arity(one)?, arity(other)?])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, with_run, Given};

    #[test]
    fn a_type_is_passed_as_a_value_by_its_name_alone() {
        assert_eq!(["Club.Type", ".owner.Type", "@Type", "Type"].map(is_type_argument_kind), [true, false, false, false]);
    }

    #[test]
    fn two_functions_are_told_apart_by_the_counts_that_both_state() {
        let pairs = [("->1", "->1:void"), ("->0", "->1"), ("->", "->1"), ("int", "->1")];
        assert_eq!(pairs.map(|(one, other)| function_arities_match(one, other)), [true, false, false, false]);
        assert_eq!(pairs.map(|(one, other)| function_arities_differ(one, other)), [false, true, false, false]);
    }

    const FACTS: &str = r#""calls":{"conversionRanks":true,"convertsTo":{"char*":["string"]},"convertsAmong":["int","wide"]}"#;

    #[test]
    fn what_is_only_there_for_the_call_is_told_by_its_form() {
        with_run(Given { loaded: FACTS, files: &[("club.go", "")], ..Given::default() }, |cx| {
            let ranked = Ranking::of(cx.run.call_facts(model::Language::Go));
            let temporary = |kind| is_temporary_kind(cx.run, kind, ranked);
            assert!(["~Kit", "int", "0", "wide", "char*", "string"].into_iter().all(temporary));
            assert!(!["", "Kit", "@kit", ".kit", "?", "{}", "#Kit"].into_iter().any(temporary));
            assert_eq!(["wide", "char*"].map(|kind| is_temporary_kind(cx.run, kind, Ranking::default())), [false, false]);
        });
    }

    #[test]
    fn an_argument_gets_in_as_it_is_or_by_a_box() {
        use By::{Boxing, Strict, Unknown};
        use ValueForm::{Boxed, Primitive};
        let club = classes(&[class("Keeper", [1, 1], &[], r#""extends":"Player""#), class("Player", [2, 2], &[], "")]);
        with_run(Given { files: &[("club.go", &club)], ..Given::default() }, |cx| {
            let project = cx.type_hierarchy().unwrap();
            let of_library: link_api::ValueSupertypes = |key| (key == "int").then_some(&["Number"]);
            let types = TypeFacts { value_supertypes: Some(of_library), ..TypeFacts::of(cx.run, project) };
            let passing = |kind, form, param, declared, typed_by| {
                let Passing { by, taken, exact } = passing_of(kind, form, param, declared, &types, typed_by);
                (by, taken, exact)
            };
            let plain = |kind, param| passing(kind, None, Some(param), None, None);
            for kind in ["?", "~Kit", "#Kit", "@kit"] {
                assert_eq!(plain(kind, "Player"), (Unknown, None, false), "{kind}");
            }
            assert_eq!(passing("int", None, None, None, None), (Unknown, None, false));
            assert_eq!([passing("int", Some(Primitive), Some("int"), Some(Primitive), None), plain("Player", "Player")], [(Strict, Some(true), true); 2]);
            assert_eq!(passing("int", Some(Primitive), Some("int"), Some(Boxed), None), (Boxing, Some(true), false));
            assert_eq!(passing("int", Some(Boxed), Some("int"), Some(Primitive), None), (Boxing, Some(true), false));
            assert_eq!(passing("int", Some(Primitive), Some("long"), Some(Boxed), None), (Boxing, Some(false), false));
            assert_eq!(passing("int", Some(Primitive), Some("long"), Some(Primitive), None), (Strict, Some(true), false));
            assert_eq!([plain("Player", "Keeper"), plain("Keeper", "Player")], [(Strict, Some(false), false), (Strict, Some(true), false)]);
            assert_eq!([plain("->1:void", "->1:void"), plain("->1", "->")], [(Strict, Some(true), false), (Strict, None, false)]);
            for (kind, param) in [("Player", "object"), ("null", "Player"), ("null", ""), ("int", "Number"), ("0", "Number"), ("0", "double")] {
                assert_eq!(plain(kind, param), (Strict, Some(true), false), "{kind} for {param}");
            }
            assert_eq!([plain("0", "int"), plain("->", "Player"), plain("Lib", "Player[]")], [(Strict, None, false); 3]);
            assert_eq!(passing("Player", None, None, None, Some(TypedBy::Method)), (Strict, Some(true), false));
            assert_eq!(passing("->", None, None, None, Some(TypedBy::Method)), (Strict, None, false));
            assert_eq!(passing("int", Some(Primitive), None, None, Some(TypedBy::Class)), (Boxing, None, false));
        });
    }
}
