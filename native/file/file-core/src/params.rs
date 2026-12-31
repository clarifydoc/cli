//! The parameters of a declaration.

use std::borrow::Cow;

use js_regex::js_regex;
use model::{is_word, split_clamped, trim, trim_start, Split};

use crate::facts::Param;
use crate::lines::{has, Line};

/// Reads one parameter as it is written.
pub type ParamParser = for<'a> fn(&'a str) -> Option<Param<'a>>;

/// The lines a list may span where its language states no other number.
// port: src/extractors/plugins/shared/regex-base.ts#PARAM_LINES@43b76ff6dea4
const PARAM_LINES: usize = 12;

/// The parameters of the function `name` that is declared on the first of `lines`; its list may go on below. None where
/// there is no list, or no end of it.
pub fn params<'t>(lines: &[Line<'t>], name: &str, parse: ParamParser) -> Vec<Param<'t>> {
    let below = lines.iter().take(PARAM_LINES).skip(1).map(|line| line.text);
    match param_list(&lines[0], below, name) {
        Some(Cow::Borrowed(list)) => read_list(list, parse),
        Some(Cow::Owned(list)) => read_list(&list, parse).into_iter().map(Param::into_owned).collect(),
        None => Vec::new(),
    }
}

/// The list of these parameters as it is written, with a blank between two lines of it: it begins on `first` and goes on
/// in the lines `below`, as many as it may have.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractParamsFromDeclaration@ebabfec11f67
// port: src/extractors/plugins/shared/regex-base.ts#readParamList@da8ed8d1a629
pub fn param_list<'t>(first: &Line<'t>, below: impl Iterator<Item = &'t str>, name: &str) -> Option<Cow<'t, str>> {
    list_from(&first.text[list_start(first, name)?..], below)
}

/// The same of a list whose text begins with `first`, behind its `(`.
pub fn list_from<'t>(first: &'t str, below: impl Iterator<Item = &'t str>) -> Option<Cow<'t, str>> {
    let mut depth = 1;
    let mut end_in = |text: &str| {
        text.bytes().position(|byte| {
            depth += i32::from(byte == b'(') - i32::from(byte == b')');
            depth == 0
        })
    };
    if let Some(end) = end_in(first) {
        return Some(first[..end].into());
    }
    let mut list = format!("{first} ");
    for line in below {
        if let Some(end) = end_in(line) {
            list.push_str(&line[..end]);
            return Some(list.into());
        }
        list.push_str(line);
        list.push(' ');
    }
    None
}

impl Param<'_> {
    fn into_owned<'o>(self) -> Param<'o> {
        let own = |text: Cow<str>| Cow::Owned(text.into_owned());
        Param { name: own(self.name), of: self.of.map(own), is_part: self.is_part, default: self.default.map(own) }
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
    split_clamped(text, Split { brackets: "()[]<>{}", quotes: "\"'", ..Split::default() }, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    fn read(text: &str, name: &str) -> Vec<String> {
        let lines: Vec<Line> = text.split('\n').map(Line::new).collect();
        params(&lines, name, |raw| Some(Param { name: trim(raw).into(), ..Param::default() })).into_iter().map(|p| p.name.into_owned()).collect()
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
