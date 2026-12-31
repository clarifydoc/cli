//! The parameters of a declaration.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{is_word, trim, trim_start};

use crate::facts::Param;
use crate::lines::{has, Line};

/// Reads one parameter as it is written.
pub type ParamParser = for<'a> fn(&'a str) -> Option<Param<'a>>;

/// The lines a list may span.
// port: src/extractors/plugins/shared/regex-base.ts#PARAM_LINES@43b76ff6dea4
pub const PARAM_LINES: usize = 12;

/// The parameters of the function `name` that is declared on the first of `lines`; its list may go on below. None where
/// there is no list, or no end of it.
pub fn params<'t>(lines: &[Line<'t>], name: &str, parse: ParamParser) -> Vec<Param<'t>> {
    match param_list(lines, name) {
        Some(Cow::Borrowed(list)) => read_list(list, parse),
        Some(Cow::Owned(list)) => read_list(&list, parse).into_iter().map(Param::into_owned).collect(),
        None => Vec::new(),
    }
}

/// The list of these parameters as it is written, with a blank between two lines of it.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractParamsFromDeclaration@ebabfec11f67
// port: src/extractors/plugins/shared/regex-base.ts#readParamList@da8ed8d1a629
pub fn param_list<'t>(lines: &[Line<'t>], name: &str) -> Option<Cow<'t, str>> {
    let start = list_start(&lines[0], name)?;
    let mut depth = 1;
    let mut end_in = |text: &str| {
        text.bytes().position(|byte| {
            depth += i32::from(byte == b'(') - i32::from(byte == b')');
            depth == 0
        })
    };
    let first = &lines[0].text[start..];
    if let Some(end) = end_in(first) {
        return Some(first[..end].into());
    }
    let mut list = format!("{first} ");
    for line in lines.iter().take(PARAM_LINES).skip(1) {
        if let Some(end) = end_in(line.text) {
            list.push_str(&line.text[..end]);
            return Some(list.into());
        }
        list.push_str(line.text);
        list.push(' ');
    }
    None
}

impl Param<'_> {
    fn into_owned<'o>(self) -> Param<'o> {
        Param { name: Cow::Owned(self.name.into_owned()), default: self.default.map(|text| Cow::Owned(text.into_owned())) }
    }
}

/// The byte behind the `(` that opens the list: the one behind the name, else the first of the line.
fn list_start(line: &Line, name: &str) -> Option<usize> {
    if !line.has(has::PAREN) {
        return None;
    }
    let text = line.text;
    let mut from = 0;
    while let Some(at) = text[from..].find(name).map(|at| from + at) {
        let in_word = text[..at].ends_with(is_word);
        if !in_word {
            if let Some(list) = list_after_name(&text[at + name.len()..]) {
                return Some(text.len() - list.len());
            }
        }
        from = at + text[at..].chars().next().map_or(1, char::len_utf8);
    }
    let start = text.find('(')?;
    let at = text.find(name)?;
    // A call behind the start of the body: `a = goal(1)`.
    let between = if at < start { text.get(at + name.len()..start).unwrap_or("") } else { "" };
    (!js_regex!(r"(?:(?<![=!<>])=(?![=>~])|;).*\w\s*$").test(between)).then_some(start + 1)
}

/// What stands behind the `(` that follows a name, with a `]` and blanks between them at most.
///
// port: src/extractors/plugins/shared/regex-base.ts#LIST_AFTER_NAME@cddea43f4c27
fn list_after_name(behind: &str) -> Option<&str> {
    trim_start(behind.strip_prefix(']').unwrap_or(behind)).strip_prefix('(')
}

fn read_list(list: &str, parse: ParamParser) -> Vec<Param<'_>> {
    if trim(list).is_empty() {
        return Vec::new();
    }
    split_list(list).into_iter().filter_map(parse).collect()
}

/// The text cut at its commas outside of brackets and strings. A closing bracket that nothing opened counts for nothing, and
/// a last piece that is blank is none.
///
// port: src/extractors/plugins/shared/regex-base.ts#splitBracketedArgs@675d71fcc228
pub fn split_list(text: &str) -> Vec<&str> {
    split_list_with(text, string_length)
}

/// The same, where the language says how long the literal is that a quote opens: the quote alone where it opens none.
pub fn split_list_with(text: &str, literal_length: fn(&str) -> usize) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut depth = 0u32;
    let mut at = 0;
    while let Some(byte) = text.as_bytes().get(at) {
        match byte {
            b'"' | b'\'' => {
                at += literal_length(&text[at..]);
                continue;
            }
            b'(' | b'[' | b'<' | b'{' => depth += 1,
            b')' | b']' | b'>' | b'}' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                pieces.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    pieces.extend(Some(&text[start..]).filter(|last| !trim(last).is_empty()));
    pieces
}

/// The length of the string that a text begins with: it ends at the next quote of its kind, or with the text.
pub fn string_length(text: &str) -> usize {
    text[1..].find(&text[..1]).map_or(text.len(), |end| end + 2)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    fn read(text: &str, name: &str) -> Vec<String> {
        let lines: Vec<Line> = text.split('\n').map(Line::new).collect();
        params(&lines, name, |raw| Some(Param { name: trim(raw).into(), default: None })).into_iter().map(|p| p.name.into_owned()).collect()
    }

    #[test]
    fn a_list_is_cut_at_its_commas() {
        assert_eq!(read("@mixin kit($a, $b: f(1, 2), $c: \"x, y\", $d: [1, 2])", "kit"), ["$a", "$b: f(1, 2)", "$c: \"x, y\"", "$d: [1, 2]"]);
        assert_eq!(read("@mixin kit($a > 1, $b)", "kit"), ["$a > 1", "$b"]);
        assert_eq!(read("@mixin kit($a < 1, $b)", "kit"), ["$a < 1, $b"]);
        assert_eq!(read("@mixin kit( )", "kit"), [""; 0]);
        assert_eq!(read("@mixin kit($a, , $b, )", "kit"), ["$a", "", "$b"]);
        assert_eq!(read("@mixin kit", "kit"), [""; 0]);
    }

    #[test]
    fn a_list_goes_on_below() {
        assert_eq!(read("@mixin kit(\n  $a,\n  $b\n) {", "kit"), ["$a", "$b"]);
        assert_eq!(read(&format!("@mixin kit({}\n)", "\n$a,".repeat(10)), "kit").len(), 10);
        assert_eq!(read(&format!("@mixin kit({}\n)", "\n$a,".repeat(11)), "kit"), [""; 0]);
    }

    #[test]
    fn the_list_is_the_one_behind_the_name() {
        assert_eq!(read("@mixin kit-a(1) kit (2)", "kit"), ["2"]);
        assert_eq!(read("@mixin (1) [kit](2)", "kit"), ["2"]);
        assert_eq!(read("(1) kits", "kit"), ["1"]);
        assert_eq!(read("kit = goal(1)", "kit"), [""; 0]);
        assert_eq!(read("kit == goal(1)", "kit"), ["1"]);
        assert_eq!(read("kit = (1)", "kit"), ["1"]);
        assert_eq!(read("kit { a: b; c: goal(1)", "kit"), [""; 0]);
    }

    #[test]
    fn a_list_follows_a_name_where_the_pattern_says_so() {
        const PIECES: [&str; 8] = ["]", "(", " ", "\t", "\u{a0}", "a", "[", ")"];
        let pattern = js_regex!(r"\]?\s*\(", "y");
        each_text(&PIECES, 5, |code| {
            let found = pattern.exec(code, 0).map(|found| &code[found.end()..]);
            assert_eq!(list_after_name(code), found, "{code:?}");
        });
    }
}
