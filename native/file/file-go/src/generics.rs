//! Type parameters: the ones that a declaration names, and what is known of the functions of libraries that have some.

use std::borrow::Cow;

use file_core::undecorated;
use file_program::{Generic, Param};
use js_regex::js_regex;
use lookup::LookupMap;

use crate::initializer::listed;
use crate::signature::{stated_result, Signature};
use crate::syntax::{container, without_space};
use crate::text::Text;

/// The names of a list of type parameters: `K comparable, V any`.
///
// port: src/extractors/plugins/go/generic-signature.ts#goTypeParameterNames@24ce3808b024
pub fn type_parameter_names(list: &str) -> Vec<&str> {
    listed(list).into_iter().filter_map(first_name).collect()
}

fn first_name(part: &str) -> Option<&str> {
    js_regex!(r"^[A-Za-z_]\w*").exec(part, 0).map(|name| name.as_str())
}

/// The names in the type parameters of a declaration, borrowed where its text is.
pub fn names_in<'t>(list: &Cow<'t, str>) -> Vec<Cow<'t, str>> {
    match list {
        Cow::Borrowed(list) => type_parameter_names(list).into_iter().map(Cow::Borrowed).collect(),
        Cow::Owned(list) => type_parameter_names(list).into_iter().map(|name| name.to_string().into()).collect(),
    }
}

/// The type parameters of a function and what each parameter is written as. A type parameter that stands for a type made of
/// others is that type, unless the function gives it.
///
// port: src/extractors/plugins/go/generic-signature.ts#goGenericSignature@89f005dd9d61
pub fn generic<'t>(signature: Option<&Signature<'t>>, params: &[Param<'t>], written: &LookupMap<Cow<'t, str>, Cow<'t, str>>) -> Option<Generic<'t>> {
    let signature = signature.filter(|signature| !signature.is_method && !signature.type_params.is_empty())?;
    let type_params = names_in(&signature.type_params);
    if type_params.is_empty() {
        return None;
    }
    let mut composed = composed_constraints(&signature.type_params);
    if let Some(result) = stated_result(&signature.results) {
        result.split(|c| !model::is_word(c)).for_each(|name| {
            composed.remove(name);
        });
    }
    let of = |param: &Param<'t>| {
        let of = written.get(&*param.name)?;
        Some(composed.get(&**of).map_or_else(|| of.clone(), |of| of.clone().into()))
    };
    Some(Generic { type_params, params: params.iter().map(of).collect() })
}

/// The type parameters whose constraint is one type that is made of others: `S ~[]Car`, `M interface{ ~map[K]V }`.
///
// port: src/extractors/plugins/go/generic-signature.ts#composedConstraints@48dd7c30ad01
fn composed_constraints(list: &str) -> LookupMap<&str, String> {
    let mut found = LookupMap::new();
    let mut constraint: Option<String> = None;
    // A name alone has the constraint that is written behind it: `A, B ~[]Car`.
    for part in listed(list).into_iter().rev() {
        let Some(name) = first_name(part) else { continue };
        let text = without_space(&part[name.len()..]);
        if !text.is_empty() {
            let of = text.strip_prefix("interface{").and_then(|text| text.strip_suffix('}')).unwrap_or(&text);
            let of = of.strip_prefix('~').unwrap_or(of);
            constraint = (!of.contains(['|', ';']) && is_composed(of)).then(|| of.to_string());
        }
        if let Some(constraint) = &constraint {
            found.insert(name, constraint.clone());
        }
    }
    found
}

/// Whether a type without blanks is a slice, an array, a pointer, a channel or a map.
///
// port: src/extractors/plugins/go/composed-type.ts#goComposedType@38406391614c
// port: src/extractors/plugins/go/composed-type.ts#PREFIXES@5ca76fac359c
fn is_composed(of: &str) -> bool {
    if js_regex!(r"^\[(?:\d+|\.\.\.)?\]").test(of) || js_regex!(r"^\*").test(of) || js_regex!(r"^(?:<-)?chan(?:<-)?").test(of) {
        return true;
    }
    if !of.starts_with("map[") {
        return false;
    }
    let mut depth = 0i32;
    let close = of.bytes().enumerate().skip(3).find_map(|(at, byte)| {
        depth += i32::from(byte == b'[') - i32::from(byte == b']');
        (depth == 0).then_some(at)
    });
    close.is_some_and(|close| close > 4 && close + 1 < of.len())
}

/// What a function says that it gives where that is a collection or a type parameter: neither is the type that it is read as.
///
// port: src/extractors/plugins/go/generic-signature.ts#goDeclaredReturn@5e50640163eb
pub fn declared_return<'t>(results: &[Cow<'t, str>], placeholders: &str) -> Option<Cow<'t, str>> {
    fn read<'x>(result: &'x str, placeholders: &str) -> Option<Cow<'x, str>> {
        container(result).or_else(|| if result.is_empty() { None } else { type_parameter(result, placeholders).map(Cow::Borrowed) })
    }
    match stated_result(results)? {
        Cow::Borrowed(result) => read(result, placeholders),
        Cow::Owned(result) => read(result, placeholders).map(|of| of.into_owned().into()),
    }
}

/// The type parameter that a type is or holds: `*T`, `[]T`.
///
// port: src/extractors/plugins/go/generic-signature.ts#typeParameterOf@a8e1ee514696
pub fn type_parameter<'x>(of: &'x str, list: &str) -> Option<&'x str> {
    Some(undecorated(of)).filter(|bare| !list.is_empty() && type_parameter_names(list).contains(bare))
}

/// The functions of libraries that a file can call and whose first result is a type argument, by the name that they are called
/// by (`lo.Must`). The number is the place of the argument.
///
// port: src/extractors/plugins/go/library-generics.ts#libraryGenericResults@4fc85db34604
pub fn library_results(text: &Text) -> LookupMap<String, usize> {
    // port: src/extractors/plugins/go/library-generics.ts#LIBRARY_GENERIC_RESULTS@1b6007955e56
    const SOURCE: &str = "github.com/samber/lo";
    const FUNCTIONS: [&str; 7] = ["ErrorsAs", "Empty", "Must", "Must1", "ToPtr", "FromPtr", "FromPtrOr"];
    let mut found = LookupMap::new();
    if !text.forms.text.contains("github.com/samber/") {
        return found;
    }
    for name in crate::imports::imports(text).iter().filter(|import| import.source == SOURCE).flat_map(|import| &import.specifiers) {
        FUNCTIONS.iter().for_each(|function| {
            found.insert([name, ".", function].concat(), 0);
        });
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::signature::signature;
    use crate::testkit::{with_forms, with_text};

    #[test]
    fn a_type_parameter_stands_for_what_it_is_made_of() {
        let read = |source: &str, of: &str| {
            with_forms(source, |forms| {
                let signature = signature(forms, 0, None);
                let params = [Param { name: "a".into(), of: None }, Param { name: "b".into(), of: None }];
                let mut written = LookupMap::new();
                written.insert("a".into(), Cow::Owned(of.to_string()));
                generic(signature.as_ref(), &params, &written).map(|generic| format!("{:?} {:?}", generic.type_params, generic.params))
            })
        };
        assert_eq!(read("func Pick[S, R ~[]Car, Car any](a S) Car {", "S").as_deref(), Some(r#"["S", "R", "Car"] [Some("[]Car"), None]"#));
        assert_eq!(read("func Pick[S interface{ ~map[K]V }, K, V any](a S) V {", "S").as_deref(), Some(r#"["S", "K", "V"] [Some("map[K]V"), None]"#));
        assert_eq!(read("func Pick[S ~[]Car, Car any](a S) S {", "S").as_deref(), Some(r#"["S", "Car"] [Some("S"), None]"#));
        assert_eq!((read("func Pick(a S) S {", "S"), read("func (c *Club) Pick(a S) S {", "S")), (None, None));
    }

    #[test]
    fn a_type_is_made_of_others() {
        for (of, is) in
            [("[]A", true), ("[3]A", true), ("*A", true), ("<-chanA", true), ("map[[2]int]A", true), ("map[int]", false), ("A[int]", false), ("map[]A", false)]
        {
            assert_eq!(is_composed(of), is, "{of}");
        }
    }

    #[test]
    fn a_result_that_the_type_does_not_say() {
        for (result, list, of) in [("[] Club", "", Some("[]Club")), ("*T", "T any", Some("T")), ("Squad[T]", "T any", None), ("Club", "T any", None)] {
            assert_eq!(declared_return(&[result.into(), "error".into()], list).as_deref(), of, "{result}");
        }
    }

    #[test]
    fn a_library_has_functions_with_type_parameters() {
        let source = "package a\nimport kit \"github.com/samber/lo\"\nimport \"github.com/samber/lo/parallel\"";
        with_text(source, |text| {
            let found = library_results(text);
            assert_eq!((found.len(), found.get("kit.Must"), found.get("lo.Must")), (7, Some(&0), None));
        });
    }
}
