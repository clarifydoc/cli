//! How a type satisfies an interface that it does not name (`src/extractors/plugins/go/structural-match.ts`).

use link_api::{NamedType, TypePlace};
use model::is_space;
use std::borrow::Cow;

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The end of the name that begins at the place; `None` where none does.
fn name_end(text: &str, at: usize) -> Option<usize> {
    let bytes = &text.as_bytes()[at..];
    let begins = bytes.first().is_some_and(|byte| is_word(*byte) && !byte.is_ascii_digit());
    begins.then(|| at + bytes.iter().take_while(|byte| is_word(**byte)).count())
}

/// The text without the names that a dot stands behind (`cup.Match`: `Match`).
fn without_qualifiers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let (mut at, mut kept) = (0, 0);
    while at < text.len() {
        match name_end(text, at) {
            Some(end) if text.as_bytes().get(end) == Some(&b'.') => {
                out.push_str(&text[kept..at]);
                (at, kept) = (end + 1, end + 1);
            }
            Some(end) => at = end,
            // Behind a digit no name begins (`2nd.Match`).
            None if is_word(text.as_bytes()[at]) => at += text.as_bytes()[at..].iter().take_while(|byte| is_word(**byte)).count(),
            None => at += 1,
        }
    }
    out.push_str(&text[kept..]);
    out
}

/// Whether the word is spelled as a type parameter (`T`, `K2`).
fn is_type_parameter(word: &[u8]) -> bool {
    matches!(word, [letter] if letter.is_ascii_uppercase()) || matches!(word, [letter, digit] if letter.is_ascii_uppercase() && digit.is_ascii_digit())
}

/// The form in which two methods compare a type: without blanks and packages. Nothing where it is not stated or names a type
/// parameter. The pointer of a result does not count, because the extractor does not always keep it.
// port: src/extractors/plugins/go/structural-match.ts#goStructuralMatch.typeKey@7eaf11fb9796
pub fn type_key(written: Option<&str>, place: TypePlace) -> Option<Cow<'_, str>> {
    let without_blanks: String = written?.chars().filter(|c| !is_space(*c)).collect();
    let key = without_qualifiers(&without_blanks).replace("interface{}", "any");
    let key = match key.strip_prefix('*') {
        Some(value) if place == TypePlace::Result => value.to_string(),
        _ => key,
    };
    let says = !key.is_empty() && !key.as_bytes().split(|byte| !is_word(*byte)).any(is_type_parameter);
    says.then_some(Cow::Owned(key))
}

/// The text without its innermost braces and what they hold: the fields and methods of a type that is written out
/// (`struct{ Id string }`) are names of its own.
fn without_braces(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        let inside = &rest[open + 1..];
        match inside.find(['{', '}']) {
            Some(end) if inside.as_bytes()[end] == b'}' => {
                out.push_str(&rest[..open]);
                rest = &inside[end + 1..];
            }
            Some(end) => {
                out.push_str(&rest[..=open + end]);
                rest = &inside[end..];
            }
            None => break,
        }
    }
    out + rest
}

/// The types that a written type names, each with the package before it. None where a type that is written out holds another
/// one.
// port: src/extractors/plugins/go/structural-match.ts#goStructuralMatch.typeNames@4cb567ca7ab9
pub fn type_names(written: &str) -> Vec<NamedType> {
    let text = without_braces(written);
    let mut names = Vec::new();
    if text.contains('{') {
        return names;
    }
    let (mut at, mut in_function) = (0, false);
    while at < text.len() {
        let Some(end) = name_end(&text, at) else {
            // `...Club` has no qualifier.
            at += if text.as_bytes()[at..].starts_with(b"...") { 3 } else { 1 };
            continue;
        };
        let name = &text[at..end];
        let member = text.as_bytes().get(end).filter(|byte| **byte == b'.').and_then(|_| name_end(&text, end + 1));
        at = member.unwrap_or(end);
        if let Some(last) = member {
            names.push(NamedType { name: text[end + 1..last].to_string(), qualifier: Some(name.to_string()) });
        } else if name == "func" {
            in_function = true;
        } else if !matches!(name, "map" | "chan" | "struct" | "interface") && !(in_function && package_private(name)) {
            // Within a function type a lower-case name may be a parameter's (`func(order *Order) error`).
            names.push(NamedType { name: name.to_string(), qualifier: None });
        }
    }
    names
}

/// Only a type of the interface's own package has a method that is not exported.
// port: src/extractors/plugins/go/structural-match.ts#goStructuralMatch.packagePrivate@c3c1ba0bee9d
pub fn package_private(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_lowercase() || c == '_')
}
