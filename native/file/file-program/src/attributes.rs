//! What stands above a declaration and says something of it: `#[test]`, `[HttpGet("clubs")]`.

use std::borrow::Cow;

use file_core::Line;
use js_regex::js_regex;
use model::{is_space, trim, trim_end};

use crate::program::Language;

/// How many lines above its last one an attribute can begin.
const LONGEST: usize = 10;

/// The attributes above the declaration of a line, the nearest one last. A blank line or a comment ends no stack of them.
///
// port: src/extractors/plugins/shared/regex-base.ts#attributeLinesAbove@064c2f32b136
pub fn attributes_above<'t, L: Language>(lines: &[Line<'t>], row: usize) -> Vec<Cow<'t, str>> {
    let Some(attribute) = L::ATTRIBUTE else { return Vec::new() };
    let mut found: Vec<Cow<str>> = Vec::new();
    let mut at = row;
    while at > 0 {
        at -= 1;
        let line = &lines[at];
        if let Some(text) = attribute(line.text) {
            found.push(trim(text).into());
        } else if let Some((first, text)) = over_lines(lines, at, attribute) {
            found.push(text.into());
            at = first;
        } else if !line.is_blank() && !line.trimmed_start().starts_with(L::LEXICON.line_comment) {
            break;
        }
    }
    found.reverse();
    found
}

/// The attribute of several lines that ends on one, and the line that it begins on.
fn over_lines(lines: &[Line], last: usize, attribute: fn(&str) -> Option<&str>) -> Option<(usize, String)> {
    if !without_comment(lines[last].text).ends_with([')', ']']) {
        return None;
    }
    (last.saturating_sub(LONGEST)..last).rev().find_map(|first| {
        let joined = lines[first..=last].iter().map(|line| without_comment(line.text)).collect::<Vec<_>>().join(" ");
        let text = attribute(&joined).filter(|_| closes_at_end(&joined))?;
        let opened = js_regex!(r"([([])\s+", "g").replace(trim(text), "$1");
        Some((first, js_regex!(r",?\s+([)\]])", "g").replace(&*opened, "$1").into()))
    })
}

/// A line without the comment that goes on to its end. A `//` in a string is none, nor one behind anything but blank space.
fn without_comment(line: &str) -> &str {
    let from = line.rfind('"').map_or(0, |quote| quote + 1);
    let comment = line[from..].match_indices("//").map(|(at, _)| from + at).find(|at| *at == 0 || line[..*at].ends_with(is_space));
    trim(&line[..comment.filter(|at| *at > 0).unwrap_or(line.len())])
}

/// Whether the first bracket that a text opens closes at the end of it, and none before.
///
// port: src/extractors/plugins/shared/regex-base.ts#closesAtEnd@8e700212e4aa
fn closes_at_end(text: &str) -> bool {
    let text = trim_end(text);
    let mut depth = 0i32;
    let mut opened = false;
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            b'(' | b'[' | b'{' => {
                depth += 1;
                opened = true;
            }
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 && opened && at + 1 < text.len() {
                    return false;
                }
            }
            _ => {}
        }
    }
    opened && depth == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::Pitch;

    fn above(text: &str) -> Vec<String> {
        let lines: Vec<Line> = text.split('\n').map(Line::new).collect();
        attributes_above::<Pitch>(&lines, lines.len() - 1).into_iter().map(Cow::into_owned).collect()
    }

    #[test]
    fn the_attributes_of_a_declaration_stand_above_it() {
        assert_eq!(above("kick()\n@[ home ]\n\n// A club.\n@[away(1)]\nclub"), ["home", "away(1)"]);
        assert_eq!(above("club"), [""; 0]);
        assert_eq!(above("@[home]\nlet a = 1\nclub"), [""; 0]);
    }

    #[test]
    fn an_attribute_can_have_several_lines() {
        assert_eq!(above("@[any( // why\n  a = \"//x\",\n  derive(Goal)\n)] // so\nclub"), ["any(a = \"//x\", derive(Goal))"]);
        assert_eq!(above("@[any(a)\nb()]\nclub"), ["any(a) b()"]);
        assert_eq!(above("@[any(a)] b(\n)]\nclub"), [""; 0]);
    }
}
