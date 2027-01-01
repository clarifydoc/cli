//! The names that the parts of a function say, and whether a text has one.

use js_regex::{dynamic, js_regex};
use model::is_word_byte;

use crate::part::Part;

/// Whether a text says the name of a variable, and not that of a member of something (`club.name`). A `$` before a name is
/// part of it, and a point before the `$` puts two texts together.
///
// port: src/extractors/plugins/shared/handler-taint.ts#mentions@b187f1234943
// port: src/extractors/plugins/shared/handler-taint.ts#isIdentCode@7ca7acf9910a
pub(crate) fn mentions(text: &str, name: &str) -> bool {
    if name.is_empty() {
        return dynamic(r"(?<![\w$.])(?![\w$])", "").expect("the pattern is one").test(text);
    }
    let in_name = |byte: &u8| is_word_byte(*byte) || *byte == b'$';
    let is_whole = |at: usize| {
        let (before, behind) = (text.as_bytes()[..at].last(), text.as_bytes().get(at + name.len()));
        !before.is_some_and(|byte| in_name(byte) || (*byte == b'.' && !name.starts_with('$'))) && !behind.is_some_and(in_name)
    };
    let mut from = 0;
    while let Some(found) = text[from..].find(name) {
        if is_whole(from + found) {
            return true;
        }
        from += found + name.chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// The names that the left side of a statement gives a value: `x`, `a, b`, `{ id, name: n }`, `[first]`.
///
// port: src/extractors/plugins/shared/handler-taint.ts#boundIdentifiers@82d91a2c3260
pub fn bound_names<'a>(target: Option<Part<'a>>) -> Vec<&'a str> {
    let mut left: Vec<_> = target.into_iter().collect();
    let mut names = Vec::new();
    while let Some(part) = left.pop() {
        match part.kind() {
            "identifier" | "shorthand_property_identifier_pattern" => names.push(part.text()),
            "pair_pattern" => left.extend(part.field("value")),
            _ => left.extend(part.named().into_iter().rev()),
        }
    }
    names
}

/// The names that `of` finds in a part and in all named ones in it, each once.
pub fn names_where<'a>(root: Part<'a>, of: impl Fn(Part<'a>) -> Vec<&'a str>) -> Vec<&'a str> {
    let mut names = Vec::new();
    root.each_named(&mut |part| {
        for name in of(part) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    });
    names
}

/// The names of the parameters of a function, whatever the grammar calls the parts of their list.
///
// port: src/extractors/plugins/shared/handler-taint.ts#defaultParamNames@e2182fc964fd
pub(crate) fn parameter_names(function: Part<'_>) -> Vec<&str> {
    let is_list = |part: &Part| js_regex!(r"parameters|parameter_list").test(part.kind());
    let list = function.field("parameters").or_else(|| function.named().into_iter().find(is_list));
    let is_parameter = |part: &Part| !js_regex!(r"comment|decorator|annotation|modifiers?$").test(part.kind());
    let names = list.into_iter().flat_map(Part::named).filter(is_parameter).filter_map(name_of);
    names.filter(|name| !name.is_empty()).collect()
}

fn name_of(parameter: Part<'_>) -> Option<&str> {
    let is_name = |part: &Part| matches!(part.kind(), "identifier" | "variable_name");
    if is_name(&parameter) {
        return Some(parameter.text());
    }
    match parameter.field("name").or_else(|| parameter.field("pattern")) {
        Some(named) => Some(name_of(named).unwrap_or(named.text())),
        None => parameter.named().into_iter().find(is_name).map(Part::text),
    }
}

/// Whether a kind is a list of parameters, and not one of the parameters of a type.
///
// port: src/extractors/plugins/shared/handler-taint.ts#PARAM_LIST_RE@5a5a009e1992
fn is_parameter_list(part: Part) -> bool {
    js_regex!(r"^(?!type_)\w*parameters$|parameter_list$").test(part.kind())
}

/// The names that a function in another one has as its parameters. One whose value is the outer one where it is not given
/// (`lambda kit=kit: …`) still has that.
///
// port: src/extractors/plugins/shared/handler-taint.ts#ownParams@7bfeceaf4033
pub(crate) fn own_parameters(function: Part<'_>) -> Vec<&str> {
    let list = function.field("parameters").or_else(|| function.field("parameter"));
    let Some(list) = list.or_else(|| function.named().into_iter().find(|part| is_parameter_list(*part))) else { return Vec::new() };
    let parameters = if is_parameter_list(list) { list.named() } else { vec![list] };
    let names = parameters.into_iter().flat_map(|parameter| {
        let value = parameter.text().split_once('=').map(|(_, value)| value);
        bound_parameters(parameter).into_iter().filter(move |name| !value.is_some_and(|value| mentions(value, name)))
    });
    names.collect()
}

/// Every name that a parameter or a list of them gives a value, those in a pattern too: no type and no value it has where it
/// is not given.
///
// port: src/extractors/plugins/shared/handler-taint.ts#boundParams@aadfb9a5041e
// port: src/extractors/plugins/shared/handler-taint.ts#PARAM_NAME_TYPES@4a43b7580e7e
fn bound_parameters(part: Part<'_>) -> Vec<&str> {
    match part.kind() {
        "identifier"
        | "simple_identifier"
        | "variable_name"
        | "implicit_parameter"
        | "shorthand_property_identifier_pattern"
        | "shorthand_field_identifier" => return vec![part.text()],
        kind if js_regex!(r"attribute|annotation|modifier").test(kind) => return Vec::new(),
        _ => {}
    }
    if let Some(pattern) = part.field("pattern") {
        return bound_parameters(pattern);
    }
    let named = if is_parameter_list(part) { Vec::new() } else { part.fields("name") };
    if !named.is_empty() {
        return named.into_iter().flat_map(bound_parameters).collect();
    }
    let (of_type, mut names, mut is_value) = (part.field("type"), Vec::new(), false);
    for child in part.children() {
        if matches!(child.kind(), "=" | ",") {
            is_value = child.is("=");
        } else if child.is_named() && !is_value && Some(child) != of_type {
            names.extend(bound_parameters(child));
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::each_text;

    #[test]
    fn a_name_is_said_where_the_pattern_finds_it() {
        let names = ["kit", "$kit", "ki", "kiki", "é", "club.kit"].map(|name| {
            let before = if name.starts_with('$') { r"[\w$]" } else { r"[\w$.]" };
            (name, dynamic(&format!(r"(?<!{before}){}(?![\w$])", js_regex::escape(name)), "").unwrap())
        });
        each_text(&["ki", "t", "$", ".", " ", "é", "_", "1", "club"], 6, |text| {
            for (name, pattern) in &names {
                assert_eq!(mentions(text, name), pattern.test(text), "{name} {text:?}");
            }
        });
        assert_eq!((mentions("a", ""), mentions("(", ""), mentions("", "")), (false, true, true));
    }
}
