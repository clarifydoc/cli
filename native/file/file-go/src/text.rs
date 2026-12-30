//! The lines of a file in the forms that Go is read in: each is made once, and all that is read of a line is borrowed from it.

use std::borrow::Cow;
use std::fmt::Write;

use file_core::{Blanked, Line};
use file_program::{Code, Forms};
use lookup::LookupMap;

use crate::syntax::{cut_at_slashes, without_code_in_strings, without_comment, without_literals};

/// The lines of a file, by their places from 0. One behind the last is empty.
pub struct Text<'t> {
    pub forms: &'t Forms<'t>,
    /// Without its comment.
    plain: Vec<&'t str>,
    /// Without its comment, and with `""` for each string: places in it are no places of the line.
    code: Vec<&'t str>,
    /// Without its comment, and with each string blanked: a place in it is one of the line.
    blanked: Vec<&'t str>,
    blanked_text: &'t str,
    /// Where each line begins in it.
    starts: Vec<usize>,
    /// Without what stands behind the first `//` of a line, in a string as well (`cut_at_slashes`): the TypeScript reads the
    /// origins of values from lines that are cut so.
    cut_text: &'t str,
    cut_starts: Vec<usize>,
    /// Without comments, strings of several lines and the code that a string holds: what routes are read from.
    pub served: Code<'t>,
}

/// What a character outside ASCII is blanked with (`blanked_text`). The TypeScript blanks with spaces alone.
const WIDE: [char; 2] = ['\u{a0}', '\u{2000}'];

/// The lines without samples, or what is made of them, with a space for each byte of the white space that a comment outside
/// ASCII leaves: for a pattern that names the space. White space that the file has itself stays, beside a comment as well.
pub fn with_spaces<'c>(blanked: &'c str, forms: &Forms) -> Cow<'c, str> {
    if !blanked.contains(WIDE) {
        return blanked.into();
    }
    let is_blank = |c: char| c == ' ' || c == '\n' || WIDE.contains(&c);
    let mut out = String::with_capacity(blanked.len());
    while out.len() < blanked.len() {
        let rest = &blanked[out.len()..];
        // A comment begins and ends between two of its other signs, whatever lines it has.
        let run = &rest[..rest.find(|c| !is_blank(c)).unwrap_or(rest.len())];
        if !run.contains(WIDE) {
            let behind = rest[run.len()..].find(is_blank).map_or(rest.len(), |end| run.len() + end);
            out.push_str(&rest[..behind]);
            continue;
        }
        let end = out.len() + run.len();
        while out.len() < end {
            let own = &forms.text[out.len()..end];
            // What the file has here and no longer shows: up to where it ends, or the run.
            let begun = [("/*", "*/"), ("//", "\n"), ("`", "`"), ("\"", "\n")].into_iter().find(|(begin, _)| own.starts_with(begin));
            let hidden = begun.map(|(begin, close)| own[begin.len()..].find(close).map_or(own.len(), |at| begin.len() + at + close.len()));
            let first = own.chars().next().map_or(0, char::len_utf8);
            if hidden.is_none() && blanked[out.len()..].starts_with(&own[..first]) {
                out.push_str(&own[..first]);
            } else {
                out.push_str(&js_regex::masked(&own[..hidden.unwrap_or(first)]));
            }
        }
    }
    out.into()
}

/// What is told of the strings of a file to others: a blanked one has a space for each of its signs there.
pub struct Told<'f> {
    text: &'f Text<'f>,
    /// Whether white space that was read is that of a blanked string, and not of the file itself.
    is_blanked: LookupMap<String, bool>,
}

impl<'f> Told<'f> {
    pub fn new(text: &'f Text<'f>) -> Self {
        Told { text, is_blanked: LookupMap::new() }
    }

    /// A text that was read from the lines without samples. None: nothing in it is to change.
    pub fn of(&mut self, read: &str) -> Option<String> {
        if !read.contains(WIDE) {
            return None;
        }
        let is_white = |c: char| c == ' ' || WIDE.contains(&c);
        let (mut out, mut rest) = (String::with_capacity(read.len()), read);
        while let Some(at) = rest.find(is_white) {
            let end = rest[at..].find(|c| !is_white(c)).map_or(rest.len(), |end| at + end);
            out.push_str(&rest[..at]);
            out.push_str(&self.spaces(&rest[at..end]));
            rest = &rest[end..];
        }
        out.push_str(rest);
        Some(out)
    }

    fn spaces(&mut self, run: &str) -> String {
        let is_blanked = self.is_blanked.get(run).copied().unwrap_or_else(|| {
            let (served, own) = (self.text.served.text, self.text.forms.text);
            let stands = |string: String| served.match_indices(&string).any(|(at, _)| !own.as_bytes()[at..].starts_with(string.as_bytes()));
            let is_blanked = !own.contains(run) || stands(format!("\"{run}\"")) || stands(format!("`{run}`"));
            self.is_blanked.insert(run.to_owned(), is_blanked);
            is_blanked
        });
        if is_blanked {
            run.chars().map(|_| ' ').collect()
        } else {
            run.to_owned()
        }
    }
}

impl<'t> Text<'t> {
    pub fn new(forms: &'t Forms<'t>) -> Self {
        let plain: Vec<&'t str> = forms.raw.iter().map(|line| without_comment(line.text)).collect();
        let texts = forms.further(|| {
            let empty = || String::with_capacity(forms.text.len() + 1);
            let (mut code, mut blanked, mut cut) = (empty(), empty(), empty());
            let mut form = Blanked::default();
            for line in &plain {
                code.push_str(&without_literals(line));
                code.push('\n');
                blanked.push_str(form.strings(&Line::new(line)));
                blanked.push('\n');
            }
            for line in &forms.raw {
                cut.push_str(cut_at_slashes(line.text));
                cut.push('\n');
            }
            let served: Vec<_> = forms.kept.iter().map(|line| without_code_in_strings(line.text)).collect();
            vec![code, blanked, cut, served.join("\n")]
        });
        let lines = |text: &'t str| -> Vec<&'t str> { text.split_terminator('\n').collect() };
        let blanked = lines(&texts[1]);
        let starts_in = |lines: &[&str], text: &str| lines.iter().map(|line| line.as_ptr() as usize - text.as_ptr() as usize).collect();
        let starts = starts_in(&blanked, &texts[1]);
        let cut_starts = starts_in(&lines(&texts[2]), &texts[2]);
        Text { forms, plain, code: lines(&texts[0]), blanked, blanked_text: &texts[1], starts, cut_text: &texts[2], cut_starts, served: Code::of(&texts[3]) }
    }

    pub fn count(&self) -> usize {
        self.plain.len()
    }

    pub fn raw(&self, row: usize) -> &'t str {
        self.forms.raw.get(row).map_or("", |line| line.text)
    }

    // port: src/extractors/plugins/go/syntax.ts#stripGoComment@782d74756360
    pub fn plain(&self, row: usize) -> &'t str {
        self.plain.get(row).copied().unwrap_or_default()
    }

    // port: src/extractors/plugins/go/syntax.ts#codeOfLine@eb1ac89ba33f
    pub fn code(&self, row: usize) -> &'t str {
        self.code.get(row).copied().unwrap_or_default()
    }

    pub fn blanked(&self, row: usize) -> &'t str {
        self.blanked.get(row).copied().unwrap_or_default()
    }

    /// Lines without what stands behind their first `//`, from the one at `from` up to the one at `to`, and where they begin
    /// among all of these lines.
    pub fn cut(&self, from: usize, to: usize) -> (&'t str, usize) {
        let to = to.min(self.count());
        if from >= to {
            return ("", self.cut_text.len());
        }
        let end = self.cut_starts.get(to).map_or(self.cut_text.len(), |end| *end) - 1;
        (&self.cut_text[self.cut_starts[from]..end], self.cut_starts[from])
    }

    /// The line that holds a place among the cut lines, from 0.
    pub fn cut_row(&self, at: usize) -> usize {
        self.cut_starts.partition_point(|start| *start <= at) - 1
    }

    /// The body of a function: what stands on the line of its declaration from `inline` on, and the lines behind that one.
    pub fn body(&self, line: u32, end_line: u32, inline: Option<usize>) -> Body<'t> {
        let from = (line as usize).min(self.count());
        let to = (end_line as usize).clamp(from, self.count());
        let mut raw: Vec<&'t str> = (from..to).map(|row| self.raw(row)).collect();
        let start = |row: usize| self.starts.get(row).copied().unwrap_or(self.blanked_text.len());
        let end = start(to).saturating_sub(1);
        let Some(inline) = inline else {
            return Body { line: line + 1, raw, text: if to > from { &self.blanked_text[start(from)..end] } else { "" } };
        };
        let row = line as usize - 1;
        let first = &self.raw(row)[inline..];
        raw.insert(0, first);
        let mut form = Blanked::default();
        let first = form.strings(&Line::new(without_comment(first))).to_owned();
        let text = if self.blanked(row).get(inline..) == Some(&first) {
            &self.blanked_text[start(row) + inline..end.max(start(row) + inline + first.len())]
        } else {
            // The line reads in another way from its start on: a comment before the body.
            self.forms.keep(row, || {
                let mut text = first;
                (from..to).for_each(|row| write!(text, "\n{}", self.blanked(row)).expect("a String takes all text"));
                text
            })
        };
        Body { line, raw, text }
    }
}

/// The body of a function.
pub struct Body<'t> {
    /// The line that it begins on, from 1.
    pub line: u32,
    /// Its lines as they are written.
    pub raw: Vec<&'t str>,
    /// All of it without comments, with each string blanked, and with its line feeds.
    pub text: &'t str,
}

impl<'t> Body<'t> {
    /// Its lines without comments, with each string blanked.
    pub fn lines(&self) -> impl Iterator<Item = &'t str> {
        self.text.split('\n').take(self.raw.len())
    }
}

#[cfg(test)]
mod tests {
    use super::{with_spaces, Told};
    use crate::testkit::with_text;

    #[test]
    fn a_line_has_its_forms() {
        with_text("a(\"x//\") // b\n/* c", |text| {
            assert_eq!((text.plain(0), text.code(0), text.blanked(0)), ("a(\"x//\") ", "a(\"\") ", "a(\"   \") "));
            assert_eq!((text.plain(1), text.raw(1), text.code(2), text.count()), ("/* c", "/* c", "", 2));
            assert_eq!((text.cut(0, 5), text.cut(1, 2), text.cut(2, 3)), (("a(\"x\n/* c", 0), ("/* c", 5), ("", 10)));
            assert_eq!([0, 4, 5, 9].map(|at| text.cut_row(at)), [0, 0, 1, 1]);
        });
    }

    #[test]
    fn the_blanks_of_a_comment_stand_for_spaces() {
        let read = |source: &str| with_text(source, |text| with_spaces(text.served.text, text.forms).into_owned());
        assert_eq!(read("a /* é\n漢 */ b // 🏆\nc"), "a      \n       b        \nc");
        assert_eq!(read("a\u{a0}/* é\u{a0} */\u{2000}b\u{a0}"), "a\u{a0}          \u{2000}b\u{a0}");
        assert_eq!(read("return \"\u{a0}a\n\u{a0}b(`\n\u{a0}é\u{a0}`\u{a0})"), "return     \n\u{a0}b( \n       \u{a0})");
    }

    #[test]
    fn a_blanked_string_is_told_with_spaces() {
        with_text("a(\"漢 b.c(é🏆\")\nd(\"/\u{a0}x\") /* \u{a0} */ e(`\"é\"`)", |text| {
            let blanked = text.served.row(0).trim_start_matches("a(\"").trim_end_matches("\")");
            let mut told = Told::new(text);
            assert_eq!(told.of(&["/x/", blanked, "/y"].concat()), Some("/x/         /y".into()));
            assert_eq!(told.of(" \u{a0} "), Some("   ".into()));
            assert_eq!((told.of("/\u{a0}x"), told.of("/a b")), (Some("/\u{a0}x".into()), None));
            // The text of the file is searched once for each run of white space.
            let mut told = Told::new(text);
            (0..3).for_each(|_| assert_eq!(told.of("/\u{a0}x"), Some("/\u{a0}x".into())));
            assert_eq!(told.is_blanked.len(), 1);
        });
    }

    #[test]
    fn two_slashes_in_a_raw_string_are_no_comment() {
        with_text("a(`//b`, \"c\") // d", |text| assert_eq!(text.blanked(0), "a(`//b`, \" \") "));
    }

    #[test]
    fn a_body_is_the_rest_of_its_line_and_the_lines_behind() {
        let read = |source: &str, end, inline| {
            with_text(source, |text| {
                let body = text.body(1, end, inline);
                (body.line, body.text.to_string(), body.raw.len(), body.lines().count())
            })
        };
        assert_eq!(read("func a() { b(\"c\") // d\n e }\nf", 2, Some(10)), (1, " b(\" \") \n e }".into(), 2, 2));
        assert_eq!(read("func a() { b }\nf", 1, Some(10)), (1, " b }".into(), 1, 1));
        assert_eq!(read("func a() {\nb\n}\nf", 3, None), (2, "b\n}".into(), 2, 2));
        assert_eq!(read("func a() {", 1, None), (2, String::new(), 0, 0));
        assert_eq!(read("func a() // { b\nc", 2, Some(13)), (1, " b\nc".into(), 2, 2));
    }
}
