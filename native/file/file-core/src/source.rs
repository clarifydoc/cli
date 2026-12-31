//! The text of a file and its lines.

use std::borrow::Cow;

use js_regex::{js_regex, units, Text};

/// The longest run of white space and the longest line that a reader of lines is given, in UTF-16 units.
// port: src/extractors/shared/source-lines.ts#MAX_READ_RUN@658d99568156
const MAX_READ_RUN: usize = 256;
// port: src/extractors/shared/source-lines.ts#MAX_READ_LINE@d9271c87e085
pub(crate) const MAX_READ_LINE: usize = 100_000;

/// A file's text, whole and in lines.
pub struct Source<'t> {
    text: Text<'t>,
    all: Vec<&'t str>,
    feeds: usize,
    longest: usize,
}

impl<'t> Source<'t> {
    pub fn new(text: &'t str) -> Self {
        let mut source = Self { text: Text::new(text), all: Vec::new(), feeds: 0, longest: 0 };
        source.split_all_lines(text);
        source
    }

    pub fn text(&self) -> Text<'t> {
        self.text
    }

    /// Every line whole, however long.
    pub fn all_lines(&self) -> &[&'t str] {
        &self.all
    }

    /// The line that holds a place of the text, from 0.
    pub fn row_at(&self, offset: usize) -> usize {
        let place = self.text.as_str().as_ptr() as usize + offset;
        self.all.partition_point(|line| line.as_ptr() as usize <= place) - 1
    }

    /// How many line feeds the text has.
    pub fn feeds(&self) -> usize {
        self.feeds
    }

    /// The most bytes that stand between two line feeds.
    pub fn longest(&self) -> usize {
        self.longest
    }

    /// The lines as a reader of lines gets them: a long run of white space cut, and a line that is still too long empty.
    ///
    // port: src/extractors/shared/source-lines.ts#splitLines@f4f0a063a2b9
    pub fn lines(&self) -> Vec<Cow<'t, str>> {
        self.bounded_lines(MAX_READ_LINE)
    }

    /// The lines of a description of an interface or another document. One in JSON keeps every line, however long: it is
    /// parsed whole, and a tool often writes it on a single one.
    // port: src/extractors/shared/source-lines.ts#documentLines@7d94eb6dd20f
    pub fn document_lines(&self) -> Vec<Cow<'t, str>> {
        self.bounded_lines(if js_regex!(r"^\s*\{").test(self.text) { usize::MAX } else { MAX_READ_LINE })
    }

    // port: src/extractors/shared/source-lines.ts#boundedLines@d6220cfe112e
    fn bounded_lines(&self, longest: usize) -> Vec<Cow<'t, str>> {
        self.all.iter().map(|line| read_line(line, longest)).collect()
    }

    /// Eight bytes at a time: a line is longer than that, and every text comes through here.
    // port: src/extractors/shared/source-lines.ts#splitAllLines@8e9f6262f25e
    fn split_all_lines(&mut self, text: &'t str) {
        let bytes = text.as_bytes();
        let (mut start, mut after_feed) = (0, 0);
        let mut end_at = |at: usize| {
            let feed = bytes[at] == b'\n';
            // The feed of a pair: its return has ended the line.
            if at >= start {
                self.all.push(&text[start..at]);
                start = at + 1 + usize::from(!feed && bytes.get(at + 1) == Some(&b'\n'));
            }
            if feed {
                self.feeds += 1;
                self.longest = self.longest.max(at - after_feed);
                after_feed = at + 1;
            }
        };
        let (words, rest) = bytes.as_chunks::<8>();
        for (n, word) in words.iter().enumerate() {
            let word = u64::from_le_bytes(*word);
            let mut ends = places_of(b'\n', word) | places_of(b'\r', word);
            while ends != 0 {
                end_at(n * 8 + ends.trailing_zeros() as usize / 8);
                ends &= ends - 1;
            }
        }
        for (n, byte) in rest.iter().enumerate() {
            if matches!(byte, b'\n' | b'\r') {
                end_at(words.len() * 8 + n);
            }
        }
        self.all.push(&text[start..]);
        self.longest = self.longest.max(bytes.len() - after_feed);
    }
}

// port: src/extractors/shared/source-lines.ts#LONG_RUN@765c2036471a
fn read_line(line: &str, longest: usize) -> Cow<'_, str> {
    if line.len() <= MAX_READ_RUN || units(line) <= MAX_READ_RUN {
        return Cow::Borrowed(line);
    }
    let cut = js_regex!(r"\s{257,}", "g").replace_with(line, |run| {
        let text = run.as_str();
        text.char_indices().nth(MAX_READ_RUN).map_or(text, |(end, _)| &text[..end])
    });
    if longest < cut.len() && units(&cut) > longest {
        return Cow::Borrowed("");
    }
    if cut.len() == line.len() {
        Cow::Borrowed(line)
    } else {
        Cow::Owned(cut)
    }
}

/// The bytes of a word that are `byte`, each as its highest bit.
fn places_of(byte: u8, word: u64) -> u64 {
    const LOW: u64 = u64::MAX / 255 * 0x7f;
    let other = word ^ (u64::MAX / 255 * u64::from(byte));
    !(((other & LOW) + LOW) | other | LOW)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_ends_at_every_kind_of_line_end() {
        assert_eq!(Source::new("club\r\nmatch\rgoal\n").all_lines(), ["club", "match", "goal", ""]);
        assert_eq!(Source::new("").all_lines(), [""]);
    }

    #[test]
    fn a_line_ends_wherever_it_stands_in_the_text() {
        // Every text of ten characters of these three: each kind of end at each place of a word of bytes.
        for n in 0..3usize.pow(10) {
            let text: String = (0..10).map(|k| ['x', '\r', '\n'][n / 3usize.pow(k) % 3]).collect();
            let source = Source::new(&text);
            let plain: Vec<String> = text.replace("\r\n", "\n").replace('\r', "\n").split('\n').map(str::to_string).collect();
            assert_eq!(source.all_lines(), plain, "{text:?}");
            assert_eq!(source.feeds(), text.matches('\n').count(), "{text:?}");
            assert_eq!(Some(source.longest()), text.split('\n').map(str::len).max(), "{text:?}");
        }
    }

    #[test]
    fn a_place_is_on_the_line_that_holds_it() {
        let source = Source::new("club\r\n\nmatch");
        assert_eq!([0, 4, 6, 7, 11].map(|at| source.row_at(at)), [0, 0, 1, 2, 2]);
    }

    #[test]
    fn a_long_run_of_white_space_is_cut_and_a_long_line_is_empty() {
        let text = format!("club{}goal\n{}", " ".repeat(300), "x".repeat(MAX_READ_LINE + 1));
        let lines = Source::new(&text).lines();
        assert_eq!(lines[0], format!("club{}goal", " ".repeat(MAX_READ_RUN)));
        assert_eq!(lines[1], "");
    }
}
