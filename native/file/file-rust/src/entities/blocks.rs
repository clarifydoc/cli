//! The lines between two braces.
//!
//! A `'` opens a string here, as in the TypeScript: a lifetime hides the braces behind it on its line.

use model::{outside, Hidden};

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
    // port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.blockAt@56ad2985e23c
    fn at(lines: &[&str], first: usize) -> Block {
        let mut depth = 0;
        let mut is_open = false;
        for (row, line) in lines.iter().enumerate().skip(first) {
            let turn = brace_delta(line);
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

/// The first line from `row` on with a `{`.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.findBraceOpen@0c1f080b5ada
fn opening_row(lines: &[&str], row: usize) -> Option<usize> {
    (row..lines.len()).find(|&row| lines[row].contains('{'))
}

/// How many more braces a line opens than it closes.
///
// port: src/extractors/plugins/rust/entities.ts#RustEntityExtractor.braceDelta@09e09db29e1e
fn brace_delta(line: &str) -> i32 {
    outside(line, 0, Hidden::ESCAPED).map(|(_, byte)| i32::from(byte == b'{') - i32::from(byte == b'}')).sum()
}
