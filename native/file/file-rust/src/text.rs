//! The lines of a file without comments and strings, and what is done to a piece of text.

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
    let mut form = Blanked::default();
    forms.joined(|row, text| text.push_str(form.strings(&Line::new(before_slashes(forms.raw[row].text)))))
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
}
