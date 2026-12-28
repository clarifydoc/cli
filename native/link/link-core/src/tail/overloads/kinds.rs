//! What the kind of an argument says by its form alone.

use crate::basics::arg_fit::lambda_shape;
use crate::basics::names::is_deferred_kind;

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

fn arities(one: &str, other: &str) -> Option<[f64; 2]> {
    let arity = |kind| lambda_shape(kind).and_then(|shape| shape.arity);
    Some([arity(one)?, arity(other)?])
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
