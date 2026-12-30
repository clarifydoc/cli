//! The lines of a file without comments and strings, and what is done to a piece of text.

use std::borrow::Cow;

use file_core::{Blanked, Line};
use file_program::{Code, Forms};
use js_regex::js_regex;

/// A line up to its first `//`, in a string as well.
pub fn before_slashes(line: &str) -> &str {
    if !line.contains("//") {
        return line;
    }
    js_regex!(r"\/\/.*$").exec(line, 0).map_or(line, |comment| &line[..comment.start()])
}

/// A line as bodies are read: cut at its `//`, and with its strings blanked. The TypeScript writes it out wherever it does so
/// (`blankStringLiterals(raw.replace(/\/\/.*$/, ""))`).
pub fn plain_line(line: &str) -> String {
    Blanked::default().strings(&Line::new(before_slashes(line))).to_owned()
}

/// The lines of a file as bodies are read.
pub fn plain<'t>(forms: &'t Forms<'t>) -> Code<'t> {
    let mut text = String::with_capacity(forms.text.len());
    let mut form = Blanked::default();
    for (row, line) in forms.raw.iter().enumerate() {
        text.push_str(if row > 0 { "\n" } else { "" });
        text.push_str(form.strings(&Line::new(before_slashes(line.text))));
    }
    Code::of(forms.hold(0, text))
}

/// A text with one blank for each run of white space, and none around it.
pub fn one_spaced(text: &str) -> Cow<'_, str> {
    let text = model::trim(text);
    let is_so = |text: &str| !text.contains("  ") && text.chars().all(|c| c == ' ' || !model::is_space(c));
    if is_so(text) {
        text.into()
    } else {
        js_regex!(r"\s+", "g").replace(text, " ").into()
    }
}

/// The beginning of a text, of so many UTF-16 units at most. A character of two units that would be cut in the middle is not in
/// it.
pub fn first_units(text: &str, count: usize) -> &str {
    if text.len() <= count {
        return text;
    }
    let mut room = count;
    let end = text.char_indices().find(|(_, c)| {
        let left = room.checked_sub(c.len_utf16());
        room = left.unwrap_or(0);
        left.is_none()
    });
    end.map_or(text, |(end, _)| &text[..end])
}

/// The end of a text, of so many UTF-16 units at most. A character of two units that would be cut in the middle is not in it.
pub fn last_units(text: &str, count: usize) -> &str {
    let mut room = count;
    let kept = text.chars().rev().take_while(|c| {
        let left = room.checked_sub(c.len_utf16());
        room = left.unwrap_or(0);
        left.is_some()
    });
    &text[text.len() - kept.map(char::len_utf8).sum::<usize>()..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_line_is_read_without_its_comment_and_its_strings() {
        assert_eq!(plain_line(r#"kick("ball", 'x'); // hard"#), r#"kick("    ", ' '); "#);
        assert_eq!(plain_line(r#"open("ftp://club")"#), r#"open("ftp:"#);
        with_forms("let a = \"b\";\n// c\nd", |forms| assert_eq!(plain(forms).text, "let a = \" \";\n\nd"));
    }

    #[test]
    fn white_space_is_one_blank() {
        assert_eq!(["Vec<Club>", " a \n\t b ", "a\u{a0}b", ""].map(one_spaced), ["Vec<Club>", "a b", "a b", ""]);
    }

    #[test]
    fn a_part_of_a_text_is_counted_as_javascript_counts() {
        assert_eq!([0, 1, 2, 3, 4, 5, 9].map(|count| first_units("aé\u{1f3c6}b", count)), ["", "a", "aé", "aé", "aé\u{1f3c6}", "aé\u{1f3c6}b", "aé\u{1f3c6}b"]);
        assert_eq!([0, 1, 2, 3, 4, 9].map(|count| last_units("aé\u{1f3c6}b", count)), ["", "b", "b", "\u{1f3c6}b", "é\u{1f3c6}b", "aé\u{1f3c6}b"]);
    }
}
