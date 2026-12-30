//! The lines between two braces.
//!
//! A `'` opens a string here, as in the TypeScript: a lifetime hides the braces behind it on its line.

use file_program::without_comments;
use js_regex::js_regex;
use model::{outside, Hidden};

use super::COMMENTS;

/// The lines of a block, from 0: the one that opens it and the one that closes it, or the last one of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Block {
    pub first: usize,
    pub last: usize,
}

impl Block {
    /// The block that the first `{` from a line on opens.
    ///
    // port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.blockFrom@8d7a9c37f5e5
    pub fn from(lines: &[&str], row: usize) -> Option<Block> {
        opening_row(lines, row).map(|first| Block::at(lines, first))
    }

    /// The block that is opened on a line.
    ///
    // port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.blockAt@400fd74f31bc
    fn at(lines: &[&str], first: usize) -> Block {
        let mut depth = 0;
        let mut is_open = false;
        let mut in_comment = false;
        for (row, line) in lines.iter().enumerate().skip(first) {
            let turn = without_block_comments(line, in_comment).map_or(0, |text| brace_delta(&without_comments(&text, COMMENTS)));
            in_comment = ends_in_comment(line, in_comment);
            is_open |= turn != 0;
            depth += turn;
            if is_open && depth <= 0 {
                return Block { first, last: row };
            }
        }
        Block { first, last: lines.len() - 1 }
    }

    /// What stands between the first `{` of the first line and the last `}` of the last one.
    ///
    // port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.innerBody@1ae0e976251e
    pub fn inside<'l>(self, lines: &[&'l str]) -> Vec<&'l str> {
        let mut inside = lines[self.first..=self.last].to_vec();
        if let Some((_, behind)) = inside[0].split_once('{') {
            inside[0] = behind;
        }
        let last = inside.len() - 1;
        if let Some((before, _)) = inside[last].rsplit_once('}') {
            inside[last] = before;
        }
        inside
    }
}

/// The first line from `row` on with a `{` that is in no comment.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.findBraceOpen@6ca4059edb01
fn opening_row(lines: &[&str], row: usize) -> Option<usize> {
    (row..lines.len()).find(|&row| without_comments(lines[row], COMMENTS).contains('{'))
}

/// How many more braces a line opens than it closes.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.braceDelta@09e09db29e1e
fn brace_delta(line: &str) -> i32 {
    outside(line, 0, Hidden::ESCAPED).map(|(_, byte)| i32::from(byte == b'{') - i32::from(byte == b'}')).sum()
}

/// A line with a space for each comment that ends on it. None where all of it is in one that began before.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.maskBlockComment@2116fb38c4f0
fn without_block_comments(line: &str, in_comment: bool) -> Option<String> {
    let line = if in_comment { line.split_once("*/")?.1 } else { line };
    Some(js_regex!(r"\/\*[^]*?\*\/", "g").replace(line, " "))
}

/// Whether a comment goes on behind a line.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.endsInsideBlockComment@8485982d5314
fn ends_in_comment(line: &str, mut in_comment: bool) -> bool {
    let mut rest = line;
    while let Some((_, behind)) = rest.split_once(if in_comment { "*/" } else { "/*" }) {
        in_comment = !in_comment;
        rest = behind;
    }
    in_comment
}
