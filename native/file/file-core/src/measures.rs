//! What is worked out of the functions: how many ways lead through each, and the types it names.

use js_regex::js_regex;
use lookup::LookupSet;
use model::{begins_name, is_space, is_word_byte};

use crate::code::Blanked;
use crate::facts::Function;
use crate::lines::Line;
use crate::records::TypeReference;

/// The complexity of each function, which has a body of its own: one, and one for each branch, logical operator and conditional value in its body.
///
// port: src/extractors/shared/complexity-defaults.ts#REGEX_COMPLEXITY_DEFAULT@13fba7f95a5b
// port: src/core/control-flow-regex.ts#TERNARY@1d5d6b3c5ad2
// port: src/core/control-flow-regex.ts#ternaryCount@312b3ef771d0
// port: src/core/complexity-regex.ts#computeRegexComplexity@262c3bdf3cbc
pub fn complexities(lines: &[Line], functions: &[Function], blanked: &mut Blanked) -> Vec<u32> {
    functions.iter().map(|function| complexity(lines, function.line, function.end_line, true, blanked)).collect()
}

/// The complexity of the function on these lines, from 1. `conditional` says whether `a ? b : c` decides something.
pub fn complexity(lines: &[Line], line: u32, end_line: u32, conditional: bool, blanked: &mut Blanked) -> u32 {
    let from = (line as usize).min(lines.len());
    let body = &lines[from..(end_line as usize).clamp(from, lines.len())];
    1 + body.iter().map(|line| decisions(blanked.line_without_backticks(line), conditional)).sum::<u32>()
}

/// The decisions of a line without strings and comments. `end if` closes one and is none.
fn decisions(code: &str, conditional: bool) -> u32 {
    count(code, true, conditional).unwrap_or_else(|| {
        let open = js_regex!(r"\bend\s+(?:if|do|select|while|for|case|match|loop|try|with)\b", "gi").replace(code, " ");
        count(&open, false, conditional).unwrap_or(0)
    })
}

/// The decisions in the code, or none where a word ends one and `ends` asks for that.
fn count(code: &str, ends: bool, conditional: bool) -> Option<u32> {
    let mut found = 0;
    let bytes = code.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            byte if is_word_byte(byte) => {
                let len = bytes[at..].iter().position(|b| !is_word_byte(*b)).unwrap_or(bytes.len() - at);
                let word = &bytes[at..at + len];
                if ends && word.eq_ignore_ascii_case(b"end") && closes(&code[at + len..]) {
                    return None;
                }
                found += u32::from(decides(word) || is_logical_word(bytes, at, len));
                at += len;
                continue;
            }
            b'&' | b'|' if bytes.get(at + 1) == Some(&bytes[at]) => {
                found += 1;
                at += 1;
            }
            b'?' if conditional && code[..at].ends_with(is_space) && code[at + 1..].starts_with(is_space) => found += 1,
            _ => {}
        }
        at += 1;
    }
    Some(found)
}

fn decides(word: &[u8]) -> bool {
    matches!(
        word,
        b"if"
            | b"elif"
            | b"elsif"
            | b"elseif"
            | b"for"
            | b"foreach"
            | b"while"
            | b"until"
            | b"unless"
            | b"case"
            | b"when"
            | b"match"
            | b"catch"
            | b"rescue"
            | b"except"
            | b"guard"
            | b"cond"
            | b"loop"
            | b"select"
    )
}

/// Whether the word at a place is a logical operator, and no method of that name (`first.or(second)`).
///
// port: src/extractors/shared/complexity-defaults.ts#REGEX_COMPLEXITY_DEFAULT@13fba7f95a5b
pub fn is_logical_word(text: &[u8], at: usize, len: usize) -> bool {
    match &text[at..at + len] {
        b"and" | b"or" => at == 0 || text[at - 1] != b'.' || text.get(at + len) == Some(&b'.'),
        b"andalso" | b"orelse" => at == 0 || text[at - 1] != b'.',
        _ => false,
    }
}

/// Whether the word that an `end` closes stands behind it.
fn closes(behind: &str) -> bool {
    js_regex!(r"^\s+(?:if|do|select|while|for|case|match|loop|try|with)\b", "i").test(behind)
}

/// The types that the functions name in a call of one of their members, each once a line. A function is its name and its
/// calls, a call its name and its line. No language that is read here has an import prefix that leads to a class.
///
// port: src/core/type-reference-extractor.ts#extractTypeReferences@c6e043913295
// port: src/core/type-reference-extractor.ts#emitClassMethodCallRefs@e469c88e8225
pub fn type_references<'f, C>(functions: impl Iterator<Item = (&'f str, C)>, builtin_types: &[&str]) -> Vec<TypeReference<'f>>
where
    C: Iterator<Item = (&'f str, u32)>,
{
    let mut found: Vec<TypeReference> = Vec::new();
    for (function, calls) in functions {
        let mut seen = LookupSet::default();
        for (call, line) in calls {
            let Some(name) = named_type(call).filter(|name| !builtin_types.contains(name)) else { continue };
            if seen.insert((name, line)) {
                let symbol = function.into();
                found.push(TypeReference { raw: name, name, usage: "instantiation", line, symbol, confidence: "INFERRED", class: None });
            }
        }
    }
    found
}

/// `Kit` of `Kit.map` and of `Kit::map`.
///
// port: src/core/type-reference-extractor.ts#DOT_CALL@8c2a6aca30b8
// port: src/core/type-reference-extractor.ts#COLON_CALL@5b83a0c11097
fn named_type(call: &str) -> Option<&str> {
    let (head, behind) = call.split_at(call.bytes().position(|byte| !is_word_byte(byte))?);
    let member = behind.strip_prefix('.').or_else(|| behind.strip_prefix("::"))?;
    (head.starts_with(|c: char| c.is_ascii_uppercase()) && member.starts_with(begins_name)).then_some(head)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    /// What the three patterns of the TypeScript count, one after the other.
    fn plain(code: &str) -> u32 {
        let code = js_regex!(r"\bend\s+(?:if|do|select|while|for|case|match|loop|try|with)\b", "gi").replace(code, " ");
        let branches =
            js_regex!(r"\b(?:if|elif|elsif|elseif|for|foreach|while|until|unless|case|when|match|catch|rescue|except|guard|cond|loop|select)\b", "g");
        let logical = js_regex!(r"&&|\|\||(?<!\.)\b(?:and|or|andalso|orelse)\b|(?<=\.)(?:and|or)(?=\.)", "g");
        let conditional = js_regex!(r"(?<=\s)\?(?=\s)", "g");
        [branches, logical, conditional].map(|pattern| pattern.match_all(code.as_str()).count() as u32).iter().sum()
    }

    #[test]
    fn the_decisions_are_those_of_the_patterns() {
        const PIECES: [&str; 27] = [
            "@if", " ", " ", "and", "or", "else-if", "elseif", "&", "|", "&&", "?", " ? ", "end", "END", "if", "If", "_", "é", "\u{a0}", "for", "with",
            "select", "-", "loop", "(", "9", ".",
        ];
        each_text(&PIECES, 8, |code| {
            assert_eq!(decisions(code, true), plain(code), "{code:?}");
            assert_eq!(decisions(code, false), plain(&code.replace('?', "!")), "{code:?}");
        });
    }

    #[test]
    fn a_type_is_named_where_the_pattern_finds_one() {
        const PIECES: [&str; 11] = ["K", "it", ".", ".", "::", ":", "_", "9", "-", "é", "T"];
        let dotted = js_regex!(r"^([A-Z][A-Za-z0-9_]*)\.[A-Za-z_]");
        let of_path = js_regex!(r"^((?:[A-Z][A-Za-z0-9_]*)(?:::[A-Z][A-Za-z0-9_]*)*?)::[A-Za-z_]");
        each_text(&PIECES, 5, |code| {
            assert_eq!(named_type(code), dotted.first_group(code).or_else(|| of_path.first_group(code)), "{code:?}");
        });
    }

    #[test]
    fn a_type_is_named_before_a_point() {
        assert_eq!(named_type("Kit.map"), Some("Kit"));
        assert_eq!(named_type("KIT._map"), Some("KIT"));
        assert_eq!(named_type("Kit::Colour::of"), Some("Kit"));
        for call in ["kit.map", "Kit", "Ki-t.map", "Kit.-map"] {
            assert_eq!(named_type(call), None, "{call}");
        }
    }
}
