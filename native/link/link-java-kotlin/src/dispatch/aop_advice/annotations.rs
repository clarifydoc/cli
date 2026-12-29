//! What the text of an annotation says: `Before("within(Club)")`, `org.aspectj.lang.annotation.Before(value = "…")`.

use js_regex::js_regex;
use link_shared::written::{after_last, is_word, trim_start};
use link_shared::{split_top_level, Split};
use model::{is_space, trim};

/// The name of an annotation, and what stands between its brackets where it has some.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#parseDecorator@2ea2a82fb0e4
pub(super) fn parse_decorator(written: &str) -> Option<(&str, Option<&str>)> {
    let written = trim(written);
    let (name, rest) = dotted_head(written.strip_prefix('@').unwrap_or(written))?;
    match trim_start(rest) {
        "" => Some((name, None)),
        rest => Some((name, Some(rest.strip_prefix('(')?.strip_suffix(')')?))),
    }
}

/// The name with dots that the text begins with (`/^[\w.]+/`), and what follows it.
pub(super) fn dotted_head(text: &str) -> Option<(&str, &str)> {
    let end = text.find(|c: char| !is_word(c) && c != '.').unwrap_or(text.len());
    (end > 0).then(|| text.split_at(end))
}

// port: src/extractors/plugins/java-kotlin/aop-advice.ts#simpleName@b096957b569f
pub(super) fn simple_name(name: &str) -> &str {
    after_last(name, ".")
}

/// The text that an argument holds: the first one under one of the names, else the first of all where it has no name.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#stringArg@58b4715175b2
pub(super) fn string_arg(arguments: &str, keys: &[&str]) -> Option<String> {
    let mut positional = None;
    for (place, part) in split_args(arguments).into_iter().enumerate() {
        if let Some((name, value)) = named_argument(part) {
            if keys.contains(&name) {
                return literal(value);
            }
        } else if place == 0 {
            positional = literal(part);
        }
    }
    positional
}

/// `/^\s*(\w+)\s*=(?!=)([\s\S]*)$/`.
fn named_argument(part: &str) -> Option<(&str, &str)> {
    let part = trim_start(part);
    let end = part.find(|c: char| !is_word(c)).filter(|end| *end > 0)?;
    let value = trim_start(&part[end..]).strip_prefix('=')?;
    (!value.starts_with('=')).then(|| (&part[..end], value))
}

/// The arguments of an annotation or of a signature. Strings are those of Java.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#splitArgs@138b60883bfe
pub(super) fn split_args(text: &str) -> Vec<&str> {
    split_top_level(text, Split { quotes: "\"", escapes: "\"", ..Split::default() })
}

/// `"a" + "b"`: `ab`, and the text block of Java. Nothing for a constant, an array and a text of Kotlin that holds a `$` or stands
/// between three quotes on one line.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#literal@7bec5b2ea132
fn literal(written: &str) -> Option<String> {
    if let Some(block) = js_regex!(r#"^\s*"""[ \t]*\r?\n([\s\S]*?)"""\s*$"#).first_group(written) {
        let words = || block.split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>();
        return (!block.contains(['$', '\\'])).then(|| words().join(" "));
    }
    let (mut rest, mut text) = (written, None::<String>);
    while !trim(rest).is_empty() {
        let part = js_regex!(r#"^\s*"((?:[^"\\]|\\.)*)"\s*(?:\+|$)"#).exec(rest, 0)?;
        let held = part.get(1).filter(|held| !held.contains('$'))?;
        unescape_into(text.get_or_insert_default(), held);
        rest = &rest[part.end()..];
    }
    text
}

/// Adds the text with `\"` and `\\` as the letters they stand for; another escape stays as it is written.
fn unescape_into(text: &mut String, held: &str) {
    let mut letters = held.chars().peekable();
    while let Some(letter) = letters.next() {
        text.push(letters.next_if(|next| letter == '\\' && matches!(next, '"' | '\\')).unwrap_or(letter));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_annotation_is_a_name_with_or_without_arguments() {
        let read = parse_decorator;
        assert_eq!(read(" @org.league.Before (\"x\") "), Some(("org.league.Before", Some("\"x\""))));
        assert_eq!([read("Audited"), read("Audited()"), read("@@Audited")], [Some(("Audited", None)), Some(("Audited", Some(""))), None]);
        assert_eq!([read(""), read("Audited x"), read("Audited("), read("Audited(1) x"), read("(1)")], [None; 5]);
    }

    #[test]
    fn a_text_is_read_by_name_or_as_the_first_argument() {
        let read = |arguments: &str| string_arg(arguments, &["value", "pointcut"]);
        let is = |text: &str| Some(text.to_string());
        assert_eq!(read(r#""kick()""#), is("kick()"));
        assert_eq!(read(r#"returning = "goal", pointcut = "kick()""#), is("kick()"));
        assert_eq!(read(r#""kick()", value = "pass()""#), is("pass()"), "a name goes before the place");
        assert_eq!([read(r#"returning = "goal""#), read(r#"1, "kick()""#), read("value == \"x\""), read("")], [None, None, None, None]);
    }

    #[test]
    fn a_literal_is_put_together_from_its_parts() {
        let is = |text: &str| Some(text.to_string());
        assert_eq!(literal(r#" "kick()" + " || pass()" "#), is("kick() || pass()"));
        assert_eq!([literal(r#""a" +"#), literal(r#""""#)], [is("a"), is("")]);
        assert_eq!(literal(r#""a\"b\\c\n\\\"""#), is(r#"a"b\c\n\""#));
        assert_eq!(literal("\"\"\"  \r\n  kick()\n   || pass()\n\"\"\" "), is("kick() || pass()"));
        assert_eq!([literal(""), literal("KICK"), literal(r#""a" "b""#), literal("\"a$b\""), literal("\"a\\\nb\"")], [const { None }; 5]);
        assert_eq!([literal("\"\"\"\n$kick\"\"\""), literal("\"\"\"\nkick\\d\"\"\""), literal("\"\"\"kick()\"\"\"")], [const { None }; 3]);
    }
}
