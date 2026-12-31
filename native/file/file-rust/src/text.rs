//! The lines of a file as bodies are read.

use file_core::{Blanked, Line};
use file_program::{Code, Forms};
use model::trim_end;

/// A line that has no comments, with its strings blanked: their quotes stay, and what stands behind `"https://…"`. The blanks
/// that a comment leaves at the end do not.
pub fn plain_line(kept: &str) -> String {
    trim_end(Blanked::default().strings(&Line::new(kept))).to_owned()
}

/// The lines of a file as bodies are read for what they bind and store in.
///
// port: src/extractors/plugins/rust/lexicon.ts#rustBodyLines@963dc827da11
pub fn plain<'t>(forms: &'t Forms<'t>) -> Code<'t> {
    let mut form = Blanked::default();
    forms.joined(|row, text| text.push_str(trim_end(form.strings(&Line::new(forms.kept(row))))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_body_is_read_without_its_comments_and_its_strings() {
        let read = |text: &str, all: &str| with_forms(text, |forms| assert_eq!(plain(forms).text, all));
        read("let a = \"b\";\n// c\nd", "let a = \" \";\n\nd");
        read(r#"kick("ball", 'x'); // hard"#, r#"kick("    ", ' ');"#);
        read(r#"open("ftp://club"); let kit = Kit::new();"#, r#"open("          "); let kit = Kit::new();"#);
        read("a /* it's\n\" */ b", "a\n     b");
        read("let a = r\"b\nc = 1;\"; d", "let a =\n       ; d");
    }
}
