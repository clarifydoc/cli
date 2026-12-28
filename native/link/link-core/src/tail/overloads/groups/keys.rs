//! What two spellings of one type have in common: the keys that arguments and parameters are held against each other by.

use super::super::{LinkId, OverloadId, Param, Picking, VariadicTail};
use crate::basics::arg_fit::{Ranking, TypeFacts};
use crate::Res;
use link_api::Text;
use model::{FileId, FunctionInfo, Language};

/// The written type without the blanks around it and without the `?` at its end: how a type parameter is named.
// port: src/core/symbol-linker.ts#plainParamType@71aee96a63a7
pub(in crate::tail::overloads) fn plain_param_type(written: &str) -> &str {
    let written = model::trim(written);
    written.strip_suffix('?').unwrap_or(written)
}

/// The type of the elements where a variadic parameter is written as the array of them.
// port: src/core/symbol-linker.ts#variadicElement@d76aea081bcd
pub(in crate::tail::overloads) fn variadic_element(written: &str) -> &str {
    let plain = plain_param_type(written);
    ["[]", "*", "..."].iter().find_map(|mark| plain.strip_suffix(mark)).unwrap_or(plain)
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// The key of the type as it is written in the file: an alias of a primitive as what it stands for. `language` is the one
    /// whose spelling counts, that of the overload. `variable` is the caller, where the type is that of one of its variables: an
    /// alias that stands for nothing known is then `~Offset`.
    pub(in crate::tail::overloads) fn key_in(
        &self,
        language: Language,
        file: FileId,
        written: Text,
        ranked: Ranking<'m>,
        variable: Option<&'m FunctionInfo>,
    ) -> Res<Text> {
        unwritten!("keyIn", 3157; language, file, written, ranked, variable)
    }

    /// The key that an argument of the kind is held against at the parameter. `written` is the type of the parameter, or what
    /// the type parameters of its class make of it. None where nothing is known, as for a `null` that the parameter takes.
    pub(in crate::tail::overloads) fn key_for(
        &self,
        overload: OverloadId,
        param: Param<'m>,
        kind: Option<Text>,
        language: Language,
        written: Text,
    ) -> Res<Option<Text>> {
        unwritten!("keyFor", 3190; overload, param, kind, language, written)
    }

    /// The parameters of the overload as the types of them spell alike (`Club,int`). It reads the file, the parameters and how
    /// they are compared, so it is asked of a function that is no overload too.
    pub(in crate::tail::overloads) fn signature_of(
        &self,
        file: FileId,
        params: &[Param<'m>],
        language: Option<Language>,
        ranked: Ranking<'m>,
    ) -> Res<Vec<Text>> {
        unwritten!("signatureOf", 4133; file, params, language, ranked)
    }

    /// What the arguments behind the fixed ones are held against, for a variadic parameter of the overload.
    pub(in crate::tail::overloads) fn variadic_tail(&self, overload: OverloadId, language: Language) -> Res<VariadicTail> {
        unwritten!("variadicTail", 2411; overload, language)
    }

    /// The types of the project with what the language of the file states of its library beside them.
    pub(in crate::tail::overloads) fn types_of_language(&self, file: FileId) -> Res<TypeFacts<'r, 'm>> {
        unwritten!("typesWithLanguageHooks", 2973; file)
    }

    /// The language whose rules of calls the file follows. None where its language has none.
    pub(in crate::tail::overloads) fn calls_language(&self, file: FileId) -> Option<Language> {
        let language = self.cx.run.language_of(file);
        self.cx.run.call_facts(language).map(|_| language)
    }

    /// The last name of a path, without `new` and type arguments.
    pub(in crate::tail::overloads) fn leaf_of<'t>(&self, name: &'t str) -> Res<&'t str> {
        unwritten!("leafOf", 3198; name)
    }

    /// Whether the last name of the call is the one that the target bears, so that its arguments are the target's.
    pub(in crate::tail::overloads) fn names_target(&self, link: LinkId, call_leaf: &str) -> Res<bool> {
        unwritten!("namesTarget", 3205; link, call_leaf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_element_of_a_variadic_parameter_goes_without_its_mark() {
        assert_eq!(["Club[]", " Club*? ", "Club...", "Club[][]", "Club"].map(variadic_element), ["Club", "Club", "Club", "Club[]", "Club"]);
    }
}
