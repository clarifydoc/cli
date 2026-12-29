//! What two spellings of one type have in common: the keys that arguments and parameters are held against each other by.

use super::super::{LinkId, OverloadId, Param, Picking, VariadicTail};
use super::aliases::Aliases;
use crate::basics::arg_fit::{Ranking, TypeFacts};
use crate::basics::names::{before_generics, before_last, is_value_key, last_step, pointer_parts};
use crate::Res;
use js_regex::js_regex;
use link_api::{once_or_try, NamesInSight, Text};
use model::{is_space, FileId, FunctionInfo, Language, SymbolLinkStrategy};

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

/// The name without `new` before it.
fn without_new(name: &str) -> &str {
    name.strip_prefix("new").filter(|rest| rest.starts_with(is_space)).map_or(name, |rest| rest.trim_start_matches(is_space))
}

/// The last name of a path, without `new` and type arguments (`leafOf`, symbol-linker.ts:3198).
pub(in crate::tail::overloads) fn leaf_of(name: &str) -> &str {
    last_step(before_generics(without_new(name)))
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// The key of the type as it is written in the file: an alias of a primitive as what it stands for (`keyIn`,
    /// symbol-linker.ts:3157). `language` is the one whose spelling counts, that of the overload. `variable` is the caller,
    /// where the type is that of one of its variables: an alias that stands for nothing known is then `~Offset`.
    pub(in crate::tail::overloads) fn key_in(
        &self,
        language: Language,
        file: FileId,
        written: Text,
        ranked: Ranking<'m>,
        variable: Option<&'m FunctionInfo>,
    ) -> Res<Text> {
        let (cx, run) = (self.cx, self.cx.run);
        let (texts, types) = (&run.texts, cx.type_hierarchy()?);
        let key_of = |written: Text| self.groups.type_key(cx, language, written);
        let is_class = |name: &str| types.ancestors(run, name).is_some();
        let spelled = texts.get(written);
        let whole = key_of(written)?;
        // `Ticket.Tag` is what `Ticket` declares under that name, an alias perhaps, and never the class `Tag` of another scope.
        if run.call_facts(run.language_of(file)).is_some_and(|calls| calls.undeclared_types_unknown == Some(true)) && is_class(texts.get(whole)) {
            let path = js_regex!(r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+", "").exec(before_generics(spelled), 0);
            let ends_so = |path: &&str| path.strip_suffix(texts.get(whole)).is_some_and(|before| before.ends_with('.'));
            if let Some(path) = path.map(|path| path.text()).filter(ends_so) {
                if !types.declares(run, &path.replace('.', "::")) {
                    return Ok(texts.keep(path));
                }
            }
        }
        let known = once_or_try(&self.groups.aliases, || Res::Ok(Aliases::of(run)))?;
        // A pointer keeps its stars, and the alias under it stands for what it stands for alone. A pointer to a class of the
        // project is that class.
        let pointer = pointer_parts(texts.get(whole)).map(|(element, stars)| (texts.keep(element), stars));
        let (key, stars) = pointer.unwrap_or((whole, 0));
        if stars == 1 && is_class(texts.get(key)) {
            return Ok(key);
        }
        let Some(known) = known else { return Ok(whole) };
        // An alias that is written through a class (`Gearbox::Offset`) is that class's own.
        let is_through_class = spelled.contains(['.', ':']) && {
            let path = js_regex!(r"\b(?:const|volatile)\b|[&*\s]", "g").replace(spelled, "");
            let before = &path[..path.len() - last_step(&path).len()];
            let around = before.strip_suffix("::").or_else(|| before.strip_suffix('.'));
            around.is_some_and(|around| is_class(last_step(around)))
        };
        let folded = if is_through_class {
            key
        } else {
            let among = ranked.among(run);
            known.fold(run, key, file, key_of, |name| is_class(texts.get(name)), |key| is_value_key(run, texts.get(key), among))?
        };
        if stars > 0 {
            return key_of(texts.keep(&format!("{}{}", texts.get(folded), "*".repeat(stars))));
        }
        // A variable of an alias that stands for nothing known is known by its spelling alone. It is no class that no parameter
        // takes, and the primitive that it may stand for stays possible.
        let is_alias_here = |variable: &FunctionInfo| {
            let own = variable.local_aliases(run.model()).unwrap_or_default().of(run.model());
            known.declares(run, texts.get(key)) || own.iter().any(|alias| Text::from(alias.name) == key)
        };
        if variable.is_some_and(|variable| folded == key && !is_class(texts.get(key)) && is_alias_here(variable)) {
            return Ok(texts.keep(&format!("~{}", texts.get(key))));
        }
        Ok(folded)
    }

    /// The key that an argument of the kind is held against at the parameter (`keyFor`, symbol-linker.ts:3190). `written` is
    /// the type of the parameter, or what the type parameters of its class make of it. None where nothing is known, as for a
    /// `null` that the parameter takes though its type has the key of a value (`int?`).
    pub(in crate::tail::overloads) fn key_for(
        &self,
        overload: OverloadId,
        param: Param<'m>,
        kind: Option<Text>,
        language: Language,
        written: Text,
    ) -> Res<Option<Text>> {
        let run = self.cx.run;
        let (file, ranked) = (self.overload(overload).file, self.overload(overload).ranked);
        let key = self.key_in(language, file, written, ranked, None)?;
        if kind.is_none_or(|kind| run.texts.get(kind) != "null") || !is_value_key(run, run.texts.get(key), &[]) {
            return Ok(Some(key));
        }
        let refuses = match run.ask(run.language_of(file)).calls() {
            Some(calls) => calls.refuses_argument()?,
            None => None,
        };
        let declared = param.written().map_or("", |of| run.texts.get(of));
        let takes_null = refuses.is_some_and(|refuses| refuses("null", declared, &NamesInSight::NONE) == Some(false));
        Ok((!takes_null).then_some(key))
    }

    /// The parameters of the overload as the types of them spell alike (`Club,int`, `signatureOf`, symbol-linker.ts:4135). It
    /// reads the file, the parameters and how they are compared, so it is asked of a function that is no overload too.
    pub(in crate::tail::overloads) fn signature_of(
        &self,
        file: FileId,
        params: &[Param<'m>],
        language: Option<Language>,
        ranked: Ranking<'m>,
    ) -> Res<Vec<Text>> {
        let of = |param: &Param<'m>| match (param.written().filter(|of| *of != Text::EMPTY), language) {
            (Some(of), Some(language)) => self.key_in(language, file, of, ranked, None),
            (Some(of), None) => Ok(of),
            (None, _) => Ok(self.cx.run.texts.keep("?")),
        };
        params.iter().map(of).collect()
    }

    /// What the arguments behind the fixed ones are held against, for a variadic parameter of the overload: the key of an
    /// element (`Object... args`) and that of the array. A type parameter of the overload says nothing.
    // port: src/core/symbol-linker.ts#variadicTail@c3d4a83e795e
    pub(in crate::tail::overloads) fn variadic_tail(&self, overload: OverloadId, language: Language) -> Res<VariadicTail> {
        let (cx, texts, overload) = (self.cx, &self.cx.run.texts, self.overload(overload));
        let variadic = overload.params.iter().find(|param| param.is_variadic(cx.run.model())).and_then(Param::written);
        let element = variadic.map_or("", |of| variadic_element(texts.get(of)));
        let is_open = || overload.type_parameters.as_ref().is_some_and(|names| names.has_text(texts, element));
        if element.is_empty() || is_open() {
            return Ok(VariadicTail::Unknown { array: None });
        }
        let array = self.groups.type_key(cx, language, texts.keep(&format!("{element}[]")))?;
        Ok(VariadicTail::Of { element: self.groups.type_key(cx, language, texts.keep(element))?, array: Some(array) })
    }

    /// The types of the project with what the language of the file states of its library beside them
    /// (`typesWithLanguageHooks`, symbol-linker.ts:2973).
    pub(in crate::tail::overloads) fn types_of_language(&self, file: FileId) -> Res<TypeFacts<'r, 'm>> {
        let run = self.cx.run;
        let types = TypeFacts::of(run, self.cx.type_hierarchy()?);
        let language = run.language_of(file);
        let Some(calls) = run.ask(language).calls() else { return Ok(types) };
        let (value_supertypes, library_ancestors) = (calls.value_supertypes()?, calls.library_ancestors()?);
        Ok(TypeFacts { value_supertypes, library_ancestors, stated: run.call_facts(language), ..types })
    }

    /// The language whose rules of calls the file follows. None where its language has none.
    pub(in crate::tail::overloads) fn calls_language(&self, file: FileId) -> Option<Language> {
        let language = self.cx.run.language_of(file);
        self.cx.run.call_facts(language).map(|_| language)
    }

    /// Whether the last name of the call is the one that the target bears, so that its arguments are the target's
    /// (`namesTarget`, symbol-linker.ts:3205): a super call that reached the method of its caller's name, and a call that
    /// builds a class (`Club.Create(x)`) onto the constructor of it, name the target too.
    pub(in crate::tail::overloads) fn names_target(&self, link: LinkId, call_leaf: &str) -> Res<bool> {
        let (cx, texts, link) = (self.cx, &self.cx.run.texts, self.link(link));
        let symbol = texts.get(link.target_symbol);
        let language = cx.run.language_of(link.source_file);
        let called = texts.keep(call_leaf);
        if cx.same_name(language, called, texts.keep(leaf_of(symbol))) {
            return Ok(true);
        }
        if texts.get(link.call_name) == "super" {
            return Ok(link.strategy == SymbolLinkStrategy::Inheritance);
        }
        let class = before_last(symbol, ".");
        Ok(!class.is_empty()
            && cx.is_constructor_call(Some(language), called)
            && self.constructors_of(link.target_file, texts.keep(class)) == Some(link.target_symbol))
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
