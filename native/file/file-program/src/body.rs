//! The body of a function, for a language whose lines give what stands in it.

use js_regex::js_regex;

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

/// Where in a line a body begins behind the `{` or the `=` that opens it, for a declaration whose name ends at `from`.
///
// port: src/extractors/plugins/shared/regex-base.ts#inlineBodyColumn@4809ab4b600a
pub fn inline_body_column(line: &str, from: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    if from == 0 {
        return None;
    }
    let mut depth = 0usize;
    for (at, byte) in bytes.iter().enumerate().skip(from) {
        match byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            _ if depth > 0 => {}
            b'{' => return Some(at + 1),
            b'=' => match (bytes.get(at + 1), bytes[at - 1]) {
                (Some(b'>'), _) => return Some(at + 2),
                (Some(b'='), _) | (_, b'=' | b'!' | b'<' | b'>' | b':') => {}
                // What holds a function: its body does not begin here.
                _ => return (!js_regex!(r"^\s*(?:function|func|fun|fn|sub|lambda|proc)\b").test(&line[at + 1..])).then_some(at + 1),
            },
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{inline_body_column, Body};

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

    #[test]
    fn a_body_begins_behind_what_opens_it() {
        let body = |line: &str| inline_body_column(line, 4).map(|at| line[at..].to_string());
        for (line, rest) in [
            ("kick(a: [u8; 2]) -> Goal { a }", Some(" a }")),
            ("kick({ a }) { b }", Some(" b }")),
            ("kick = goal()", Some(" goal()")),
            ("kick() => goal()", Some(" goal()")),
            ("kick(a = 1) == b <= c", None),
            ("kick = function(ball)", None),
            ("kick();", None),
        ] {
            assert_eq!(body(line).as_deref(), rest, "{line}");
        }
    }
}
