//! Where a declaration ends, and where the body of one that ends on its own line begins.

use js_regex::js_regex;
use model::{is_space, trim};

use crate::lines::{has, Line};

/// The most lines a body has that nothing closes.
const OPEN_LINES: usize = 30;

/// The last line, from 1, of the declaration that begins on `lines[start]` and has its body in braces.
///
// port: src/extractors/plugins/shared/regex-base.ts#findEndLine@012bdf88494f
// port: src/extractors/plugins/shared/regex-base.ts#blockEndLine@4aeaa87672fd
pub fn brace_end(lines: &[Line], start: usize) -> usize {
    let (mut depth, mut head) = (0i32, 0i32);
    let mut started = false;
    // Conditions of a preprocessor that opened since the declaration began.
    let mut conditions = 0;
    for (n, line) in lines.iter().enumerate().skip(start) {
        if started && !line.has(has::BRACE) {
            continue;
        }
        if !started && n > start && line.first() == b'#' {
            let word = line.trimmed_start()[1..].trim_start_matches(is_space);
            if word.starts_with("if") {
                conditions += 1;
            } else if conditions > 0 && word.strip_prefix("endif").is_some_and(|rest| !rest.starts_with(is_word)) {
                conditions -= 1;
            }
        }
        for byte in line.text.bytes() {
            match byte {
                // Braces inside the parameter list are the head's.
                b'{' | b'}' if !started && head > 0 => head += if byte == b'{' { 1 } else { -1 },
                b'{' => {
                    depth += 1;
                    started = true;
                }
                b'}' => depth -= 1,
                b'(' | b'[' if !started => head += 1,
                b')' | b']' if !started => head -= 1,
                _ => {}
            }
        }
        if started && depth <= 0 {
            return n + 1;
        }
        // A declaration that opens no brace has no body.
        if !started && head <= 0 && conditions == 0 && is_complete(line) && !body_follows(&lines[n + 1..]) {
            return n + 1;
        }
    }
    (start + OPEN_LINES).min(lines.len())
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_comment(trimmed: &str) -> bool {
    trimmed.starts_with("//") || trimmed.starts_with('#') || trimmed.starts_with("/*") || trimmed.starts_with('*')
}

/// Words behind which a declaration goes on, or that its next line begins with.
const CLAUSES: [&str; 5] = ["extends", "implements", "with", "throws", "where"];

/// Whether the line reads as a whole declaration: no comment, and nothing at its end that carries over.
///
// port: src/extractors/plugins/shared/regex-base.ts#declarationComplete@fd1b1a06f104
fn is_complete(line: &Line) -> bool {
    let text = trim(line.text);
    !text.is_empty() && !is_comment(text) && !goes_on(text)
}

/// Whether the end of a line carries over.
///
// port: src/extractors/plugins/shared/regex-base.ts#CONTINUES_RE@1930dbff3796
fn goes_on(text: &str) -> bool {
    // `->` and `=>` end in a `>`, but a `>` alone ends a declaration.
    text.ends_with([',', '=', '+', '-', '*', '/', '&', '|', '.', ':', '?', '<', '\\'])
        || text.ends_with("->")
        || text.ends_with("=>")
        || CLAUSES.iter().any(|word| text.strip_suffix(word).is_some_and(|before| !before.ends_with(is_word)))
}

/// Whether the next line of code opens or continues the declaration.
///
// port: src/extractors/plugins/shared/regex-base.ts#bodyFollows@2e822fde57eb
fn body_follows(lines: &[Line]) -> bool {
    const CONTINUES: [&str; 9] = ["{", ":", ",", "->", "=", "&&", "||", ".", "=>"];
    let next = lines.iter().map(Line::trimmed_start).find(|text| !text.is_empty() && !is_comment(text));
    next.is_some_and(|text| CONTINUES.iter().chain(&CLAUSES).any(|start| text.starts_with(start)))
}

/// The last line, from 1, of the block that is indented under `lines[start]`: blank lines behind it are not its own.
/// A line that begins with `#` is code.
///
// port: src/extractors/plugins/shared/regex-base.ts#indentOf@6bae1ffb15c6
// port: src/extractors/plugins/shared/regex-base.ts#dedentLine@4fe84a60083b
// port: src/extractors/plugins/shared/regex-base.ts#indentBlockEnd@ea1b5cf99cb3
pub fn indent_end(lines: &[Line], start: usize) -> usize {
    let indent = lines[start].indent();
    let below = &lines[start + 1..];
    let block = below.iter().position(|line| !line.is_blank() && line.indent() <= indent).unwrap_or(below.len());
    start + 1 + below[..block].iter().rposition(|line| !line.is_blank()).map_or(0, |last| last + 1)
}

/// The byte where the body of a declaration begins on its own line: behind the `{`, `=>` or `=` that opens it. `from` is
/// the end of its name; brackets behind it are passed over.
///
// port: src/extractors/plugins/shared/regex-base.ts#inlineBodyColumn@4809ab4b600a
pub fn inline_body(line: &str, from: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut depth = 0usize;
    for at in from..bytes.len() {
        match bytes[at] {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            b'{' => return Some(at + 1),
            b'=' if bytes.get(at + 1) == Some(&b'>') => return Some(at + 2),
            b'=' if bytes.get(at + 1) != Some(&b'=') && !matches!(bytes[at - 1], b'=' | b'!' | b'<' | b'>' | b':') => {
                let literal = js_regex!(r"^\s*(?:function|func|fun|fn|sub|lambda|proc)\b").test(&line[at + 1..]);
                return (!literal).then_some(at + 1);
            }
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    fn end(text: &str) -> usize {
        brace_end(&text.split('\n').map(Line::new).collect::<Vec<_>>(), 0)
    }

    #[test]
    fn a_body_ends_with_its_last_brace() {
        assert_eq!(end("@mixin kit($a) {\n a { b }\n}\n}"), 3);
        assert_eq!(end("@mixin kit\n// home\n\n{\n}\n"), 5);
        assert_eq!(end("@mixin kit($a: { b },\n $c) {\n}\n}"), 3);
        assert_eq!(end("@mixin kit(\n$a\n)\n{\n}"), 5);
        assert_eq!(end("@mixin kit { }\n}"), 1);
    }

    #[test]
    fn a_declaration_without_a_body_ends_where_it_is_complete() {
        assert_eq!(end("@mixin kit\n.club { }"), 3 - 1, "a line that begins with a point continues it");
        assert_eq!(end("@mixin kit\nclub { }"), 1);
        assert_eq!(end("@mixin kit\nwithout { }"), 2, "`with` need not be the whole word");
        assert_eq!(end("@mixin kit with\nclub"), 2);
        assert_eq!(end("@mixin kitwith\nclub"), 1);
        assert_eq!(end("@mixin kit >\nclub"), 1);
        assert_eq!(end("@mixin kit =>\nclub"), 2);
        assert_eq!(end("@mixin kit,\n#if a\nclub\n# endif\ngoal\nx"), 5);
        assert_eq!(end("@mixin kit,\n#if a\n#endifs\ngoal\nx"), 5, "an open condition ends nothing");
    }

    #[test]
    fn a_body_that_nothing_closes_is_of_thirty_lines() {
        assert_eq!(end(&format!("@mixin kit {{{}", "\n a".repeat(50))), 30);
        assert_eq!(end("@mixin kit {\n a"), 2);
    }

    #[test]
    fn an_indented_block_ends_with_its_last_line() {
        let end = |text: &str| indent_end(&text.split('\n').map(Line::new).collect::<Vec<_>>(), 0);
        assert_eq!(end("=kit\n  a\n\n  b\n\nclub"), 4);
        assert_eq!(end("=kit\n  a\n#club\n  b"), 2);
        assert_eq!(end("=kit\nclub"), 1);
        assert_eq!(end("=kit\n\n"), 1);
        assert_eq!(end("  =kit\n   a\n  b"), 2);
    }

    #[test]
    fn a_body_on_the_line_of_its_declaration_begins_behind_what_opens_it() {
        assert_eq!(inline_body("@mixin a($b: { c }) { d }", 8), Some(21));
        assert_eq!(inline_body("f = g", 1), Some(3));
        assert_eq!(inline_body("f => g", 1), Some(4));
        assert_eq!(inline_body("f = function (x)", 1), None);
        assert_eq!(inline_body("f = functions", 1), Some(3));
        assert_eq!(inline_body("f == g >= h := i", 1), None);
        assert_eq!(inline_body("f)) {", 1), Some(5));
        assert_eq!(inline_body("f (", 1), None);
    }

    #[test]
    fn a_line_goes_on_where_the_pattern_says_so() {
        const PIECES: [&str; 26] = [
            ",",
            "=",
            "+",
            "-",
            "*",
            "/",
            "&",
            "|",
            ".",
            ":",
            "?",
            "<",
            ">",
            "\\",
            "extends",
            "implements",
            "with",
            "throws",
            "where",
            "kit",
            "_",
            "é",
            " ",
            "{",
            ")",
            "9",
        ];
        let pattern = js_regex!(r"(?:[,=+\-*\/&|.:?<]|->|=>|\\|\b(?:extends|implements|with|throws|where))\s*$");
        each_text(&PIECES, 4, |code| {
            assert_eq!(goes_on(trim(code)), pattern.test(trim(code)), "{code:?}");
        });
    }
}
