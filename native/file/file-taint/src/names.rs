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
    let Some(target) = target else { return Vec::new() };
    match target.kind() {
        "identifier" | "shorthand_property_identifier_pattern" => vec![target.text()],
        "pair_pattern" => bound_names(target.field("value")),
        _ => target.named().into_iter().flat_map(|part| bound_names(Some(part))).collect(),
    }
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
