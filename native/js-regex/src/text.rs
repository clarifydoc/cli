//! Texts, positions and masking.
//!
//! Inside a module every position is a byte offset into UTF-8. What leaves it (a column, a length) is counted in
//! UTF-16 units, as JavaScript counts: `units` and `column` do that, always on the original text, never on a masked
//! one. No half of a surrogate pair exists here: a text crosses from JavaScript through `TextEncoder`, which writes
//! U+FFFD for a half, one unit long like the half it stands for.

use std::ops::Range;

/// A text to search, with what a search needs to know of all of it. Make it once per text, not once per call: a loop
/// that made it anew for each step would read the whole text each time.
#[derive(Clone, Copy, Debug)]
pub struct Text<'t> {
    text: &'t str,
    ascii: bool,
}

impl<'t> Text<'t> {
    pub fn new(text: &'t str) -> Self {
        Text { text, ascii: text.is_ascii() }
    }

    pub fn as_str(&self) -> &'t str {
        self.text
    }

    pub fn is_ascii(&self) -> bool {
        self.ascii
    }

    /// `offset`, or the next one that does not stand inside a character; None past the end.
    pub(crate) fn boundary(&self, offset: usize) -> Option<usize> {
        if offset > self.text.len() {
            return None;
        }
        if self.ascii {
            return Some(offset);
        }
        (offset..=self.text.len()).find(|&i| self.text.is_char_boundary(i))
    }

    /// The offset one character after `offset`; one past the end when there is none.
    pub(crate) fn step(&self, offset: usize) -> usize {
        if self.ascii {
            return offset + 1;
        }
        self.text[offset.min(self.text.len())..].chars().next().map_or(self.text.len() + 1, |c| offset + c.len_utf8())
    }
}

impl<'t> From<&'t str> for Text<'t> {
    fn from(text: &'t str) -> Self {
        Text::new(text)
    }
}

/// The length of `text` in UTF-16 units: what `.length` says in JavaScript.
pub fn units(text: &str) -> usize {
    // One for each byte that begins a character, and one more for a character of four bytes.
    text.bytes().map(|b| usize::from(b & 0xc0 != 0x80) + usize::from(b >= 0xf0)).sum()
}

/// The column of `offset` in its line of `text`, in UTF-16 units from 0.
pub fn column(text: &str, offset: usize) -> usize {
    units(&text[text[..offset].rfind('\n').map_or(0, |i| i + 1)..offset])
}

/// The byte offset of the UTF-16 position `at`; a position inside a pair gives the offset after it. None past the end.
pub fn offset_of(text: &str, at: usize) -> Option<usize> {
    let mut seen = 0;
    for (offset, c) in text.char_indices() {
        if seen >= at {
            return Some(offset);
        }
        seen += c.len_utf16();
    }
    (seen >= at).then_some(text.len())
}

/// `text` as a pattern that matches it and nothing else. The one place that escapes text for a pattern.
// port: src/extractors/plugins/shared/path-utils.ts#escapeRegex@fa78026dd85d
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if ".*+?^${}()|[]\\".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// `text` with everything but its line feeds turned into spaces, one for each byte: what `text.replace(/[^\n]/g, " ")`
/// is for in JavaScript. The masked text has the byte offsets of the original, so a match in it is a place in the
/// original, and a column is counted there. (`/[^\n]/g` itself would write one space for each character, which keeps
/// neither the offsets nor the columns of a text with an emoji.)
pub fn masked(text: &str) -> String {
    text.bytes().map(|b| if b == b'\n' { '\n' } else { ' ' }).collect()
}

/// `text` with the given spans masked, in one pass. The spans are in order and do not overlap.
pub fn mask(text: &str, spans: impl IntoIterator<Item = Range<usize>>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut kept = 0;
    for span in spans {
        out.push_str(&text[kept..span.start]);
        out.push_str(&masked(&text[span.clone()]));
        kept = span.end;
    }
    out.push_str(&text[kept..]);
    out
}
