//! The first sentence of the comment that documents a function (`doc` of a record).
//!
//! What a language needs of it is here as far as one has asked: comments of whole lines, and blocks of them. A docstring and
//! what else `DocCommentSpec` has in TypeScript is not there yet.

use std::borrow::Cow;

use js_regex::{js_regex, units};
use model::{cut_text, depth_of, is_space, trim};

/// The shape of the comments that document something.
pub struct DocComments {
    /// What such a line begins with; the first that fits is taken for the whole comment.
    pub line: &'static [&'static str],
    /// What a comment of several lines begins and ends with; the first that fits is taken.
    pub block: &'static [(&'static str, &'static str)],
    /// Whether a line is a decorator or an attribute, which can stand between the comment and what it is about.
    pub is_attribute: fn(&str) -> bool,
}

/// Comments of lines with `#`.
// port: src/extractors/shared/doc-comment-specs.ts#HASH_DOCS@53ab9cacc9d3
pub const HASH_DOCS: DocComments = DocComments { line: &["#'", "##", "#"], block: &[], is_attribute: |line| js_regex!(r"^\s*@[\w.]+").test(line) };

/// Comments with `//`, `/* … */` and what documents in them.
// port: src/extractors/shared/doc-comment-specs.ts#C_STYLE_DOCS@6eb1930b7b24
// port: src/extractors/shared/doc-comment-specs.ts#AT_OR_BRACKET@ca954bb36b91
pub const C_STYLE_DOCS: DocComments = DocComments {
    line: &["///", "//"],
    block: &[("/**", "*/"), ("/*", "*/")],
    is_attribute: |line| js_regex!(r"^\s*(?:@[\w.]+|\[[A-Za-z][^\]]*\]|#\[)").test(line),
};

/// The longest one that is kept, in UTF-16 units.
// port: src/core/doc-comments.ts#MAX_DOC_LENGTH@b0100d5a0146
const MAX_DOC_LENGTH: usize = 200;
/// The lines that an attribute can take.
// port: src/core/doc-comments.ts#MAX_ATTRIBUTE_ROWS@dc4031cccc14
const MAX_ATTRIBUTE_ROWS: usize = 15;
/// The lines that a block can take.
const MAX_BLOCK_ROWS: usize = 80;

/// The comments of a file.
pub struct Docs<'t> {
    lines: Vec<&'t str>,
    of: &'static DocComments,
}

impl<'t> Docs<'t> {
    /// The text is the one of the file as it is written.
    pub fn new(text: &'t str, of: &'static DocComments) -> Self {
        let mut lines: Vec<&str> = text.split('\n').collect();
        // The last one has no end whose return it could be.
        let ended = lines.len() - 1;
        lines[..ended].iter_mut().for_each(|line| *line = line.strip_suffix('\r').unwrap_or(line));
        Docs { lines, of }
    }

    /// What the comment above a line says, counted from 1.
    // port: src/core/doc-comments.ts#attachDocComments@b6167f18c268
    // port: src/core/doc-comments.ts#commentAbove@33597b7942ea
    pub fn above(&self, line: u32) -> Option<String> {
        let mut rows = self.lines.get(..line as usize)?.split_last()?.1;
        while let Some((last, above)) = rows.split_last() {
            if (self.of.is_attribute)(last) {
                rows = above;
            } else if let Some(opener) = self.attribute_opening(rows) {
                rows = &rows[..opener];
            } else {
                break;
            }
        }
        let last = trim(rows.last()?);
        let ends = |close: &str| last.ends_with(close);
        let blocks = self.of.block.iter().filter(|(_, close)| ends(close));
        if let Some(said) = blocks.clone().find_map(|block| block_above(rows, *block)) {
            return said;
        }
        if blocks.count() > 0 {
            return None;
        }
        let prefix = self.of.line.iter().find(|prefix| last.starts_with(**prefix))?;
        // `#!/bin/sh` in the first line says what runs the file.
        let is_other = |(n, row): (usize, &&str)| !trim(row).starts_with(prefix) || (n == 0 && trim(row).starts_with("#!"));
        let first = rows.iter().enumerate().rposition(is_other).map_or(0, |row| row + 1);
        first_sentence(rows[first..].iter().map(|row| &trim(row)[prefix.len()..]))
    }

    /// The row of the attribute whose arguments end in the last one of these.
    // port: src/core/doc-comments.ts#attributeOpening@25d193f7a342
    fn attribute_opening(&self, rows: &[&str]) -> Option<usize> {
        let end = rows.len() - 1;
        let above = (end.saturating_sub(MAX_ATTRIBUTE_ROWS)..end).rev().take_while(|row| !trim(rows[*row]).is_empty());
        let opener = above.into_iter().find(|row| (self.of.is_attribute)(rows[*row]))?;
        let mut depth = 0;
        let closed = (opener..=end).all(|row| {
            depth += bracket_delta(rows[row]);
            (depth > 0) == (row < end) && depth >= 0
        });
        closed.then_some(opener)
    }
}

/// What the block that ends with the last row says: nothing where code stands before it. None: it is no such block.
fn block_above(rows: &[&str], (open, close): (&str, &str)) -> Option<Option<String>> {
    let end = rows.len() - 1;
    let first = rows.len().saturating_sub(MAX_BLOCK_ROWS);
    let (row, at) = (first..=end).rev().find_map(|row| {
        let text = trim(rows[row]);
        let at = text.find(open)?;
        (row < end || at + open.len() + close.len() <= text.len()).then_some((row, at))
    })?;
    if at > 0 {
        return Some(None);
    }
    let mut body = trim(rows[row])[open.len()..].to_string();
    for row in &rows[row + 1..] {
        body.push('\n');
        body.push_str(trim(row));
    }
    body.truncate(body.rfind(close).unwrap_or(body.len()));
    Some(first_sentence(body.split('\n').map(|line| js_regex!(r"^\s*\*(?!\))\s?").strip_start(line))))
}

/// How many more brackets a row opens than it closes, without those in quotes.
// port: src/core/doc-comments.ts#bracketDelta@4438785c4df9
fn bracket_delta(row: &str) -> i32 {
    let code = js_regex!(r#""(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`"#, "g").replace(row, "");
    code.bytes().map(depth_of).sum()
}

/// The first sentence of a comment. Tags, licences, directives and code are none.
// port: src/core/doc-comments.ts#clean@92eb72cea97d
// port: src/core/doc-comments.ts#WRAPPER@34b5d80ccbdf
// port: src/core/doc-comments.ts#TAG@de149b330fb2
// port: src/core/doc-comments.ts#LICENCE@0e55947c15ac
// port: src/core/doc-comments.ts#DIRECTIVE@bfac2b4778ab
// port: src/core/doc-comments.ts#CODE_LINE@e0fa9cfadb24
fn first_sentence<'r>(rows: impl Iterator<Item = &'r str>) -> Option<String> {
    let mut said = String::new();
    for row in rows {
        let text = js_regex!(r"^\s*[*#!/]*\s?").replace(row, "");
        let text = js_regex!(r"\s*\*+\/?\s*$").replace(&*text, "");
        let text = js_regex!(r"<\/?summary>|\\brief\s*", "gi").replace(&*text, "");
        let text = trim(&text);
        if text.is_empty() {
            if said.is_empty() {
                continue;
            }
            break;
        }
        if js_regex!(r"^\.(?:SYNOPSIS|DESCRIPTION)$", "i").test(text) {
            continue;
        }
        if js_regex!(r"^(?:@\w|:(?:param|returns?|raises?|type|rtype)\b|\\(?:param|return)\b|<(?:param|typeparam|returns?|remarks|exception|example)\b|(?:Args|Arguments|Returns|Raises|Parameters|Example|Examples):$)", "i").test(text) || js_regex!(r"^\.(?:PARAMETER|EXAMPLE|NOTES|LINK|INPUTS|OUTPUTS)\b", "i").test(text) {
            break;
        }
        if !said.is_empty() {
            said.push(' ');
        }
        said.push_str(text);
    }
    let mut text = one_spaced(&said).into_owned();
    if units(&text) < 3
        || js_regex!(r"\b(?:copyright|licen[cs]ed?|spdx-license|all rights reserved)\b", "i").test(&*text)
        || js_regex!(r"^(?:frozen_string_literal|typed:|(?:en)?coding[:=]|@generated|auto-?generated|do not edit|go:\w|\+build|eslint|prettier|istanbul|tslint|@ts-|ts-|noqa|type:\s*ignore|pylint|rubocop|region\b|endregion\b|#region|nolint|nosec|todo\b|fixme\b|hack\b|xxx\b|-\*-|<reference\b)", "i").test(&*text)
        || js_regex!(r"(?:[;{}]\s*$)|^(?:import|export|const|let|var|return|if|for|while|def|fn|func|function|class|public|private)\b[^.]*[=({]").test(&*text)
    {
        return None;
    }
    // Taking a tag away can leave another one.
    while text.contains('<') {
        let without = js_regex!(r"<\/?[a-z]+[^>]*>", "gi").replace(&*text, "");
        if without == text {
            break;
        }
        text = without;
    }
    let text = one_spaced(&text);
    if !js_regex!(r"[A-Za-z]{2}").test(&*text) {
        return None;
    }
    let sentence = js_regex!(r"^(.{12,}?[.!?])(?=\s|$)").first_group(&*text).unwrap_or(&text);
    if units(sentence) <= MAX_DOC_LENGTH {
        return Some(sentence.to_string());
    }
    let cut = cut_text(sentence, MAX_DOC_LENGTH - 1);
    let end = cut.rfind(' ').map_or(0, |space| units(&cut[..space])).max(MAX_DOC_LENGTH / 2);
    Some([cut_text(cut, end), "\u{2026}"].concat())
}

/// A text with one blank for each run of white space, and none around it.
pub fn one_spaced(text: &str) -> Cow<'_, str> {
    let text = trim(text);
    if !text.contains("  ") && text.chars().all(|c| c == ' ' || !is_space(c)) {
        text.into()
    } else {
        js_regex!(r"\s+", "g").replace(text, " ").into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn white_space_is_one_blank() {
        assert_eq!(["Vec<Club>", " a \n\t b ", "a\u{a0}b", ""].map(one_spaced), ["Vec<Club>", "a b", "a b", ""]);
    }

    /// What is said above the last line of a text.
    fn said(text: &str) -> Option<String> {
        Docs::new(text, &HASH_DOCS).above(text.split('\n').count() as u32)
    }

    #[test]
    fn the_first_sentence_above_a_function_is_kept() {
        assert_eq!(said("# Starts the match. And more.\nkickoff"), Some("Starts the match.".into()));
        assert_eq!(said("x\n## Starts\r\n##   the match\r\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("#\n#\n# Starts the match\n#\n# With a ball\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("# Starts the match\n# @param ball\n# or not\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("# .SYNOPSIS\n# Starts <b>the <i>match</b>\n# .NOTES\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("# <summary>Starts the match</summary> **\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("# Starts the match\n\nkickoff"), None);
        assert_eq!(said("kickoff"), None);
        assert_eq!(Docs::new("# Starts the match", &HASH_DOCS).above(2), None);
    }

    #[test]
    fn a_block_documents_what_stands_below_it() {
        let said = |text: &str| Docs::new(text, &C_STYLE_DOCS).above(text.split('\n').count() as u32);
        let expected = Some("Starts the match".to_string());
        for text in [
            "/** Starts the match */\nkickoff",
            "/*\n * Starts\n *   the match\n */\nkickoff",
            "x\n/** Starts\nthe match\n\nWith a ball */\nkickoff",
            "/// Starts the match\n[Home]\nkickoff",
            "// Starts the match\n@home\nkickoff",
            "/* x */\n// Starts the match\nkickoff",
        ] {
            assert_eq!(said(text), expected, "{text}");
        }
        for text in ["goal() /* Starts the match */\nkickoff", "Starts the match */\nkickoff", "/** Starts the match */ goal\nkickoff", "/*/\nkickoff"] {
            assert_eq!(said(text), None, "{text}");
        }
        let long = |rows| said(&format!("/** Starts the match{}\n*/\nkickoff", "\n".repeat(rows))).is_some();
        assert_eq!((long(78), long(79)), (true, false));
    }

    #[test]
    fn what_is_no_prose_documents_nothing() {
        for comment in ["# Copyright League", "# shellcheck\n#", "# TODO kick", "# if (ball) {", "# go", "# 1234", "# --- 1 ---", "#!/bin/sh"] {
            let is_said = said(&format!("{comment}\nkickoff")).is_some();
            assert_eq!(is_said, comment.contains("shellcheck"), "{comment}");
        }
        assert_eq!(said("#!/bin/sh\n# Starts the match\nkickoff"), Some("Starts the match".into()));
    }

    #[test]
    fn an_attribute_stands_between() {
        assert_eq!(said("# Starts the match\n@home\n@away({\n  goals: \")\",\n})\nkickoff"), Some("Starts the match".into()));
        assert_eq!(said("# Starts the match\n@away(1)\n  goals)\nkickoff"), None);
        assert_eq!(said("# Starts the match\n@away({\n\n})\nkickoff"), None);
        assert_eq!(said("# Starts the match\n@away(1)\n(2)\nkickoff"), None);
        let long = |rows| said(&format!("# Starts the match\n@away({}\n)\nkickoff", "\n1".repeat(rows)));
        assert_eq!((long(14).is_some(), long(15).is_some()), (true, false));
    }

    #[test]
    fn a_long_sentence_is_cut_at_a_word() {
        let cut = |text: &str| said(&format!("# {text}\nkickoff")).unwrap();
        assert_eq!(cut(&"goal ".repeat(60)), format!("{}goal\u{2026}", "goal ".repeat(38)));
        assert_eq!(units(&cut(&"\u{e9}go".repeat(80))), 101);
        assert_eq!(cut(&format!("{}. x", "\u{1f3c6}go".repeat(49))), format!("{}.", "\u{1f3c6}go".repeat(49)));
    }
}
