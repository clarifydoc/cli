//! Lines and brackets of a text.

use model::{closing, Hidden, BRACKETS};

/// Where the lines of a text begin.
pub struct LineStarts(Vec<usize>);

impl LineStarts {
    // port: src/extractors/plugins/shared/text-scan.ts#lineStarts@ebe7cb91cfbf
    pub fn of(text: &str) -> Self {
        LineStarts(std::iter::once(0).chain(text.match_indices('\n').map(|(at, _)| at + 1)).collect())
    }

    /// The line of a byte, from 1.
    ///
    // port: src/extractors/plugins/shared/text-scan.ts#lineOfOffset@7dc1841e4e7f
    // port: src/extractors/plugins/shared/text-scan.ts#lineIndex@847fc54555a4
    pub fn line(&self, at: usize) -> u32 {
        self.0.partition_point(|start| *start <= at) as u32
    }

    pub fn start(&self, line: u32) -> Option<usize> {
        self.0.get((line as usize).checked_sub(1)?).copied()
    }
}

/// Where the bracket at `open` is closed: any of `([{` by any of `)]}`. `quotes` are the signs that open a string, none for a text
/// in which the strings are blank.
///
// port: src/extractors/plugins/shared/text-scan.ts#matchingBracket@c5eb58ac48ef
pub fn matching_bracket(text: &str, open: usize, quotes: &str) -> Option<usize> {
    closing(text, open, Hidden::strings(quotes, quotes), BRACKETS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_offset_has_a_line() {
        let lines = LineStarts::of("home\n\naway\n");
        assert_eq!([0, 4, 5, 6, 10, 11, 99].map(|at| lines.line(at)), [1, 1, 2, 3, 3, 4, 4]);
        assert_eq!((LineStarts::of("").line(0), lines.start(3), lines.start(0), lines.start(9)), (1, Some(6), None, None));
    }

    #[test]
    fn a_bracket_is_closed_by_any() {
        let text = r#"play([1, ")\")"], {a: (2]}) )"#;
        assert_eq!(matching_bracket(text, 4, "\""), Some(26));
        assert_eq!((matching_bracket("(\"", 0, "\""), matching_bracket("a)", 0, "\""), matching_bracket("(]", 0, "")), (None, None, Some(1)));
    }
}
