//! The lines of a file put together to whole statements, for what reads a declaration that can stand on several of them.
//!
//! A bracket in a string counts for nothing. In each kind of string a backslash hides the sign behind it, whatever the
//! language says of that kind.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{closing, depth_of, outside, trim, Hidden};

/// Lines that belong together, without their comments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Statement<'t> {
    pub text: Cow<'t, str>,
    /// Where it begins in the lines that were read, from 0.
    pub row: usize,
}

/// How many more brackets of any kind a line opens than it closes.
///
// port: src/extractors/entities/base.ts#EntityExtractor.bracketDelta@d56c653b9715
fn bracket_delta(line: &str) -> i32 {
    outside(line, 0, Hidden::ESCAPED).map(|(_, byte)| depth_of(byte)).sum()
}

/// A line without the comments that begin and end on it, up to where one of `line_comments` begins.
///
// port: src/extractors/entities/base.ts#EntityExtractor.stripLineComment@4679fbacc2c0
pub fn without_comments<'t>(line: &'t str, line_comments: &[&str]) -> Cow<'t, str> {
    let end_of = |text: &str| {
        let begins = |&(at, _): &(usize, u8)| line_comments.iter().any(|comment| text.as_bytes()[at..].starts_with(comment.as_bytes()));
        outside(text, 0, Hidden::ESCAPED).find(begins).map_or(text.len(), |(at, _)| at)
    };
    if !line.contains("/*") {
        return line[..end_of(line)].into();
    }
    let mut text = js_regex!(r"\/\*.*?\*\/", "g").replace(line, "");
    text.truncate(end_of(&text));
    text.into()
}

/// The statements of some lines: one ends where its brackets are closed. Blank lines before it are no part of it.
///
// port: src/extractors/entities/base.ts#EntityExtractor.logicalLines@b3120cece1a6
pub fn statements<'t>(lines: impl IntoIterator<Item = &'t str>, line_comments: &[&str]) -> Vec<Statement<'t>> {
    let mut all = Vec::new();
    let mut open: Option<Statement> = None;
    let mut depth = 0;
    for (row, line) in lines.into_iter().enumerate() {
        let line = without_comments(line, line_comments);
        depth += bracket_delta(&line);
        let statement = match open.take() {
            None if trim(&line).is_empty() => continue,
            None => Statement { text: line, row },
            Some(mut statement) => {
                statement.text.to_mut().extend(["\n", &*line]);
                statement
            }
        };
        if depth <= 0 {
            all.push(statement);
            depth = 0;
        } else {
            open = Some(statement);
        }
    }
    all.extend(open);
    all
}

/// Where the bracket at `open` is closed. Brackets of the other kinds do not count.
///
// port: src/extractors/entities/base.ts#EntityExtractor.matchBracket@d9a4913316f8
pub fn matching_bracket(text: &str, open: usize) -> Option<usize> {
    let kind = ["()", "[]", "{}"].into_iter().find(|kind| text.as_bytes().get(open) == kind.as_bytes().first())?;
    closing(text, open, Hidden::ESCAPED, kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(text: &str) -> Vec<(usize, String)> {
        statements(text.split('\n'), &["//", "#"]).into_iter().map(|statement| (statement.row, statement.text.into_owned())).collect()
    }

    #[test]
    fn a_statement_ends_with_its_brackets() {
        let text = "\n  club(\n\n goals, // (\n) }\ncar\n\"(\" '[' `{`\n)";
        let all = [(1, "  club(\n\n goals, \n) }"), (5, "car"), (6, "\"(\" '[' `{`"), (7, ")")];
        assert_eq!(told(text), all.map(|(row, text)| (row, text.to_string())));
        assert_eq!(told("a {\nb"), [(0, "a {\nb".to_string())]);
        assert_eq!(told(" \n// away\n"), []);
    }

    #[test]
    fn a_comment_is_no_part_of_a_line() {
        let cleaned = |line| without_comments(line, &["//", "#"]).into_owned();
        assert_eq!(
            ["a /* b */c/**/ d // e", "a '//' # b", "/* a", "'é\\'#' # b", "`\\` // a"].map(cleaned),
            ["a c d ", "a '//' ", "/* a", "'é\\'#' ", "`\\` // a"]
        );
        assert_eq!(without_comments("a // b", &[]), "a // b");
    }

    #[test]
    fn a_bracket_has_one_that_closes_it() {
        let text = "é(a(b), \")\", [(])";
        assert_eq!((matching_bracket(text, 2), matching_bracket(text, 4)), (None, Some(6)));
        assert_eq!((matching_bracket(text, 14), matching_bracket(text, 0), matching_bracket("(", 1)), (Some(16), None, None));
    }
}
