//! The lines of a file in the forms that Go is read in: each is made once, and all that is read of a line is borrowed from it.

use std::borrow::Cow;
use std::cell::OnceCell;

use file_core::{Blanked, Line};
use file_program::{Body, Code, Forms, Import};
use lookup::LookupMap;

use crate::imports;
use crate::signature::{first_of, Signature};
use crate::syntax::{cut_at_slashes, without_code_in_strings, without_comment, without_literals};

/// The lines of a file, by their places from 0. One behind the last is empty.
pub struct Text<'t> {
    pub forms: &'t Forms<'t>,
    imports: OnceCell<Vec<Import<'t>>>,
    /// Without comments and strings of several lines, and with each string blanked.
    kept_blanked: OnceCell<Code<'t>>,
    /// Without its comment.
    plain: Vec<&'t str>,
    /// Without its comment, and with `""` for each string: places in it are no places of the line.
    code: Code<'t>,
    /// Without its comment, and with each string blanked: a place in it is one of the line.
    blanked: Code<'t>,
    /// Without what stands behind the first `//` of a line, in a string as well (`cut_at_slashes`): the TypeScript reads the
    /// origins of values from lines that are cut so.
    pub cut: Code<'t>,
    /// Without comments, strings of several lines and the code that a string holds: what routes are read from.
    pub served: Code<'t>,
    /// The first signature of each line that has one: several who read a file ask for it.
    pub signatures: LookupMap<usize, Signature<'t>>,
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
pub struct Told<'f, 't> {
    text: &'f Text<'t>,
    /// Whether white space that was read is that of a blanked string, and not of the file itself.
    is_blanked: LookupMap<String, bool>,
}

impl<'f, 't> Told<'f, 't> {
    pub fn new(text: &'f Text<'t>) -> Self {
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
        let mut form = Blanked::default();
        let blanked = forms.joined(|row, out| out.push_str(form.strings(&Line::new(plain[row]))));
        let code = forms.joined(|row, out| out.push_str(&without_literals(plain[row])));
        let cut = forms.joined(|row, out| out.push_str(cut_at_slashes(forms.raw[row].text)));
        let served = forms.joined(|row, out| out.push_str(&without_code_in_strings(forms.kept(row))));
        let mut signatures = LookupMap::new();
        for (row, first) in (0..forms.count()).filter_map(|row| Some((row, first_of(forms, row)?))) {
            signatures.insert(row, first);
        }
        Text { imports: OnceCell::new(), kept_blanked: OnceCell::new(), forms, plain, code, blanked, cut, served, signatures }
    }

    pub fn imports(&self) -> &[Import<'t>] {
        self.imports.get_or_init(|| imports::imports(self))
    }

    pub fn count(&self) -> usize {
        self.plain.len()
    }

    pub fn raw(&self, row: usize) -> &'t str {
        self.forms.raw.get(row).map_or("", |line| line.text)
    }

    // port: src/extractors/plugins/go/syntax.ts#stripGoComment@f7ce9494894e
    pub fn plain(&self, row: usize) -> &'t str {
        self.plain.get(row).copied().unwrap_or_default()
    }

    // port: src/extractors/plugins/go/syntax.ts#codeOfLine@5b32003c127d
    pub fn code(&self, row: usize) -> &'t str {
        self.code.row(row)
    }

    pub fn blanked(&self, row: usize) -> &'t str {
        self.blanked.row(row)
    }

    pub fn kept_blanked(&self, row: usize) -> &'t str {
        let blanked = || {
            let mut form = Blanked::default();
            self.forms.joined(|row, out| out.push_str(form.strings(&Line::new(self.forms.kept(row)))))
        };
        self.kept_blanked.get_or_init(blanked).row(row)
    }

    /// The body of a function: what stands on the line of its declaration from `inline` on, and the lines behind that one.
    pub fn body(&self, line: u32, end_line: u32, inline: Option<usize>) -> Body<'t> {
        let alone = |line: &str| Blanked::default().strings(&Line::new(without_comment(line))).to_owned();
        Body::of(self.forms, &self.blanked, alone, (line, end_line), inline)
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
            assert_eq!((text.cut.rows(0, 5), text.cut.rows(1, 2), text.cut.rows(2, 3)), (("a(\"x\n/* c", 0), ("/* c", 5), ("", 9)));
            assert_eq!([0, 4, 5, 9].map(|at| text.cut.row_of(at)), [0, 0, 1, 1]);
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
