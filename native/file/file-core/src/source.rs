//! The text of a file and its lines.

use std::borrow::Cow;

use js_regex::{js_regex, units, Text};

/// The longest run of white space and the longest line that a reader of lines is given, in UTF-16 units.
const MAX_READ_RUN: usize = 256;
const MAX_READ_LINE: usize = 100_000;

/// A file's text, whole and in lines.
pub struct Source<'t> {
    text: Text<'t>,
    all: Vec<&'t str>,
}

impl<'t> Source<'t> {
    pub fn new(text: &'t str) -> Self {
        Self { text: Text::new(text), all: split_all_lines(text) }
    }

    pub fn text(&self) -> Text<'t> {
        self.text
    }

    /// Every line whole, however long.
    pub fn all_lines(&self) -> &[&'t str] {
        &self.all
    }

    /// The lines as a reader of lines gets them: a long run of white space cut, and a line that is still too long empty.
    ///
    // port: src/extractors/shared/source-lines.ts#splitLines@e78e05070f7e
    pub fn lines(&self) -> Vec<Cow<'t, str>> {
        self.all.iter().map(|line| read_line(line)).collect()
    }
}

fn read_line(line: &str) -> Cow<'_, str> {
    if line.len() <= MAX_READ_RUN || units(line) <= MAX_READ_RUN {
        return Cow::Borrowed(line);
    }
    let cut = js_regex!(r"\s{257,}", "g").replace_with(line, |run| {
        let text = run.as_str();
        text.char_indices().nth(MAX_READ_RUN).map_or(text, |(end, _)| &text[..end])
    });
    if units(&cut) > MAX_READ_LINE {
        return Cow::Borrowed("");
    }
    if cut.len() == line.len() { Cow::Borrowed(line) } else { Cow::Owned(cut) }
}

// port: src/extractors/shared/source-lines.ts#splitAllLines@8e9f6262f25e
fn split_all_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0;
    let mut at = 0;
    while at < bytes.len() {
        let end = at;
        match bytes[at] {
            b'\r' if bytes.get(at + 1) == Some(&b'\n') => at += 2,
            b'\r' | b'\n' => at += 1,
            _ => {
                at += 1;
                continue;
            }
        }
        lines.push(&text[start..end]);
        start = at;
    }
    lines.push(&text[start..]);
    lines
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
    fn a_long_run_of_white_space_is_cut_and_a_long_line_is_empty() {
        let text = format!("club{}goal\n{}", " ".repeat(300), "x".repeat(MAX_READ_LINE + 1));
        let lines = Source::new(&text).lines();
        assert_eq!(lines[0], format!("club{}goal", " ".repeat(MAX_READ_RUN)));
        assert_eq!(lines[1], "");
    }
}
