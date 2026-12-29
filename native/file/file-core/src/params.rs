//! The parameters of a declaration.

use std::borrow::Cow;

use js_regex::js_regex;
use model::trim;

use crate::facts::Param;
use crate::lines::{has, Line};

/// Reads one parameter as it is written.
pub type ParamParser = for<'a> fn(&'a str) -> Option<Param<'a>>;

/// The lines a list may span.
const PARAM_LINES: usize = 12;

/// The parameters of the function `name` that is declared on the first of `lines`; its list may go on below. None where
/// there is no list, or no end of it.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractParamsFromDeclaration@8c8b31dbadc3
// port: src/extractors/plugins/shared/regex-base.ts#readParamList@047033dbc0bc
pub fn params<'t>(lines: &[Line<'t>], name: &str, parse: ParamParser) -> Vec<Param<'t>> {
    let Some(start) = list_start(&lines[0], name) else { return Vec::new() };
    let mut depth = 1;
    let mut end_in = |text: &str| {
        text.bytes().position(|byte| {
            depth += i32::from(byte == b'(') - i32::from(byte == b')');
            depth == 0
        })
    };
    let first = &lines[0].text[start..];
    if let Some(end) = end_in(first) {
        return read_list(&first[..end], parse);
    }
    let mut list = format!("{first} ");
    for line in lines.iter().take(PARAM_LINES).skip(1) {
        if let Some(end) = end_in(line.text) {
            list.push_str(&line.text[..end]);
            return read_list(&list, parse).into_iter().map(Param::into_owned).collect();
        }
        list.push_str(line.text);
        list.push(' ');
    }
    Vec::new()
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
        let in_word = text[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        if !in_word {
            let rest = &text[at + name.len()..];
            let open = trim_start(rest.strip_prefix(']').unwrap_or(rest));
            if open.starts_with('(') {
                return Some(text.len() - open.len() + 1);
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

fn trim_start(text: &str) -> &str {
    text.trim_start_matches(model::is_space)
}

fn read_list(list: &str, parse: ParamParser) -> Vec<Param<'_>> {
    if trim(list).is_empty() {
        return Vec::new();
    }
    pieces(list).into_iter().filter_map(parse).collect()
}

/// The text cut at its commas outside of brackets and strings. A closing bracket that nothing opened counts for nothing.
///
// port: src/extractors/plugins/shared/regex-base.ts#splitBracketedArgs@675d71fcc228
fn pieces(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut depth = 0u32;
    let mut quote = None;
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            _ if quote.is_some() => quote = quote.filter(|open| *open != byte),
            b'"' | b'\'' => quote = Some(byte),
            b'(' | b'[' | b'<' | b'{' => depth += 1,
            b')' | b']' | b'>' | b'}' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                pieces.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    pieces.push(&text[start..]);
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(read("@mixin kit", "kit"), [""; 0]);
    }

    #[test]
    fn a_list_goes_on_below() {
        assert_eq!(read("@mixin kit(\n  $a,\n  $b\n) {", "kit"), ["$a", "$b"]);
        assert_eq!(read(&format!("@mixin kit({}\n)", "\n$a,".repeat(10)), "kit").len(), 11);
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
}
