//! The body of a function, for a language whose lines give what stands in it.

use crate::code::Code;
use crate::forms::Forms;

pub struct Body<'t> {
    /// The line that it begins on, from 1.
    pub line: u32,
    /// Its lines as they are written.
    pub raw: Vec<&'t str>,
    /// All of it without comments, with each string blanked, and with its line feeds.
    pub text: &'t str,
}

impl<'t> Body<'t> {
    /// The body of a function that stands in `lines`, both from 1: what is on the first from `inline` on, and the lines
    /// behind that one. `blanked` is the file as it is read here, and `alone` makes the same of what stands on one line.
    pub fn of(forms: &'t Forms<'t>, blanked: &Code<'t>, alone: impl Fn(&str) -> String, lines: (u32, u32), inline: Option<usize>) -> Self {
        let from = (lines.0 as usize).min(forms.count());
        let to = (lines.1 as usize).clamp(from, forms.count());
        let behind = forms.raw[from..to].iter().map(|line| line.text);
        let Some(inline) = inline else {
            return Body { line: lines.0 + 1, raw: behind.collect(), text: blanked.rows(from, to).0 };
        };
        let row = lines.0 as usize - 1;
        let first = &forms.raw[row].text[inline..];
        let mut text = alone(first);
        let text = if blanked.row(row).get(inline..) == Some(&text) {
            &blanked.rows(row, to).0[inline..]
        } else {
            // The line reads in another way from its start on: a comment before the body.
            if to > from {
                text.extend(["\n", blanked.rows(from, to).0]);
            }
            forms.hold(row, text)
        };
        Body { line: lines.0, raw: std::iter::once(first).chain(behind).collect(), text }
    }

    /// Its lines without comments, with each string blanked.
    pub fn lines(&self) -> impl Iterator<Item = &'t str> {
        self.text.split('\n').take(self.raw.len())
    }
}

#[cfg(test)]
mod tests {
    use super::Body;
    use crate::code::Code;
    use crate::forms::tests::blankings;

    #[test]
    fn a_body_begins_on_the_line_of_its_function() {
        let all = blankings("f { a(\"x\")\n\"y\"\n} g { b(\"z\") }");
        let (forms, blanked) = (all.forms(), Code::of("f { a(\" \")\n\" \"\n} g { b    } "));
        let alone = |line: &str| line.replace(['x', 'z'], " ");
        let read = |lines, inline| {
            let body = Body::of(&forms, &blanked, alone, lines, inline);
            (body.line, body.raw.clone(), body.text, body.lines().count())
        };
        assert_eq!(read((1, 3), None), (2, vec!["\"y\"", "} g { b(\"z\") }"], "\" \"\n} g { b    } ", 2));
        assert_eq!(read((1, 2), Some(4)), (1, vec!["a(\"x\")", "\"y\""], "a(\" \")\n\" \"", 2));
        // The line reads in another way from there on.
        assert_eq!(read((3, 3), Some(6)), (3, vec!["b(\"z\") }"], "b(\" \") }", 1));
        assert_eq!(read((3, 9), None), (4, vec![], "", 0));
    }
}
