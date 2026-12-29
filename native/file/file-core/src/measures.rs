//! What is worked out of the functions: how many ways lead through each, and the types it names.

use js_regex::js_regex;
use model::is_space;

use crate::code::Blanked;
use crate::facts::{Complexity, Function, TypeReference, SETUP};
use crate::lines::Line;

/// The complexity of each function: one, and one for each branch, logical operator and conditional value in its body.
///
// port: src/extractors/shared/complexity-defaults.ts#REGEX_COMPLEXITY_DEFAULT@36d41261292a
// port: src/core/control-flow-regex.ts#TERNARY@1d5d6b3c5ad2
// port: src/core/control-flow-regex.ts#ternaryCount@312b3ef771d0
// port: src/core/complexity-regex.ts#computeRegexComplexity@c87c793b9cea
pub fn complexities<'t>(lines: &[Line], functions: &[Function<'t>], blanked: &mut Blanked) -> Vec<Complexity<'t>> {
    let mut found = Vec::new();
    for function in functions.iter().filter(|function| function.name != SETUP) {
        let body = &lines[function.line as usize..(function.end_line as usize).clamp(function.line as usize, lines.len())];
        let decisions: u32 = body.iter().map(|line| decisions(blanked.line_without_backticks(line))).sum();
        found.push(Complexity {
            function: function.name,
            value: 1 + decisions,
            line: function.line,
            end_line: function.end_line,
            params: function.params.len(),
        });
    }
    found
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The decisions of a line without strings and comments. `end if` closes one and is none.
fn decisions(code: &str) -> u32 {
    count(code, true).unwrap_or_else(|| {
        let open = js_regex!(r"\bend\s+(?:if|do|select|while|for|case|match|loop|try|with)\b", "gi").replace(code, " ");
        count(&open, false).unwrap_or(0)
    })
}

/// The decisions in the code, or none where a word ends one and `ends` asks for that.
fn count(code: &str, ends: bool) -> Option<u32> {
    let mut found = 0;
    let bytes = code.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            byte if is_word(byte) => {
                let len = bytes[at..].iter().position(|b| !is_word(*b)).unwrap_or(bytes.len() - at);
                let word = &bytes[at..at + len];
                if ends && word.eq_ignore_ascii_case(b"end") && closes(&code[at + len..]) {
                    return None;
                }
                found += u32::from(decides(word));
                at += len;
                continue;
            }
            b'&' | b'|' if bytes.get(at + 1) == Some(&bytes[at]) => {
                found += 1;
                at += 1;
            }
            b'?' if code[..at].ends_with(is_space) && code[at + 1..].starts_with(is_space) => found += 1,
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
            | b"and"
            | b"or"
            | b"andalso"
            | b"orelse"
    )
}

/// Whether the word that an `end` closes stands behind it.
fn closes(behind: &str) -> bool {
    js_regex!(r"^\s+(?:if|do|select|while|for|case|match|loop|try|with)\b", "i").test(behind)
}

/// The types that the functions name in a call of one of their members, each once a line.
///
// port: src/core/type-reference-extractor.ts#extractTypeReferences@c16784f31b0f
// port: src/core/type-reference-extractor.ts#emitClassMethodCallRefs@759e37d8da1d
pub fn type_references<'f>(functions: &'f [Function]) -> Vec<TypeReference<'f>> {
    let mut found: Vec<TypeReference> = Vec::new();
    for function in functions {
        let first = found.len();
        for call in &function.calls {
            let Some(name) = named_type(&call.name) else { continue };
            if !found[first..].iter().any(|known| known.name == name && known.line == call.line) {
                found.push(TypeReference { name, line: call.line, function: function.name });
            }
        }
    }
    found
}

/// `Kit` of `Kit.map`.
///
// port: src/core/type-reference-extractor.ts#DOT_CALL@8c2a6aca30b8
fn named_type(call: &str) -> Option<&str> {
    let (head, member) = call.split_once('.')?;
    let named = head.starts_with(|c: char| c.is_ascii_uppercase()) && head.bytes().all(is_word);
    (named && member.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')).then_some(head)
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
        let logical = js_regex!(r"&&|\|\||\b(?:and|or|andalso|orelse)\b", "g");
        let conditional = js_regex!(r"(?<=\s)\?(?=\s)", "g");
        [branches, logical, conditional].map(|pattern| pattern.match_all(code.as_str()).count() as u32).iter().sum()
    }

    #[test]
    fn the_decisions_are_those_of_the_patterns() {
        const PIECES: [&str; 26] = [
            "@if", " ", " ", "and", "or", "else-if", "elseif", "&", "|", "&&", "?", " ? ", "end", "END", "if", "If", "_", "é", "\u{a0}", "for", "with",
            "select", "-", "loop", "(", "9",
        ];
        each_text(&PIECES, 8, |code| {
            assert_eq!(decisions(code), plain(code), "{code:?}");
        });
    }

    #[test]
    fn a_type_is_named_where_the_pattern_finds_one() {
        const PIECES: [&str; 9] = ["K", "it", ".", ".", "_", "9", "-", "é", "T"];
        let pattern = js_regex!(r"^([A-Z][A-Za-z0-9_]*)\.[A-Za-z_]");
        each_text(&PIECES, 5, |code| {
            assert_eq!(named_type(code), pattern.exec(code, 0).and_then(|found| found.get(1)), "{code:?}");
        });
    }

    #[test]
    fn a_type_is_named_before_a_point() {
        assert_eq!(named_type("Kit.map"), Some("Kit"));
        assert_eq!(named_type("KIT._map"), Some("KIT"));
        for call in ["kit.map", "Kit", "Ki-t.map", "Kit.-map"] {
            assert_eq!(named_type(call), None, "{call}");
        }
    }
}
