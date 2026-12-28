//! What a closure can be passed as.

use super::super::{OverloadId, Picking};
use crate::Res;
use link_api::Text;

impl Picking<'_, '_, '_> {
    /// What the language of the overload says of a closure of the kind, where a parameter is written with the type
    /// (`calls.refusesArgument`). None where it says nothing. `written_out`: the call writes the closure itself.
    pub(in crate::tail::overloads) fn refuses_closure(&self, overload: OverloadId, kind: &str, r#type: &str, written_out: bool) -> Res<Option<bool>> {
        unwritten!("refusesClosure", 3011; overload, kind, r#type, written_out)
    }

    /// The overloads without those that a closure of no parameters fills only by a type parameter standing for nothing, where
    /// the language calls another one. `written` are the kinds as the call states them, `kinds` what was read of them.
    pub(in crate::tail::overloads) fn without_void_fills(&self, family: Vec<OverloadId>, kinds: &[Text], written: &[Text]) -> Res<Vec<OverloadId>> {
        unwritten!("withoutVoidFills", 3141; family, kinds, written)
    }

    /// The key that a closure is held against where only a function type takes one.
    pub(in crate::tail::overloads) fn only_functions(&self, key: Text) -> Res<Text> {
        unwritten!("onlyFunctions", 2999; key)
    }

    /// Whether a closure can stand for the type of the project (`src/core/lambda-targets.ts`). None where the declarations do
    /// not settle that.
    pub(in crate::tail::overloads) fn lambda_target(&self, name: &str) -> Res<Option<bool>> {
        unwritten!("lambdaTargets", 16; name)
    }
}
