//! The types that a file uses by address: only `*T` has the methods with a pointer for a receiver.

use std::borrow::Cow;
use std::sync::LazyLock;

use js_regex::{js_regex, JsRegex};
use lookup::{LookupMap, LookupSet};

use crate::text::Text;

/// The lines without comments, with `""` for each string and `''` for each rune, across lines too.
///
// port: src/extractors/plugins/go/addressed-types.ts#code@37f3ce210c38
pub fn code_lines(text: &Text) -> Vec<String> {
    let (mut in_comment, mut in_raw) = (false, false);
    (0..text.count()).map(|row| code_line(text.raw(row), &mut in_comment, &mut in_raw)).collect()
}

fn code_line(line: &str, in_comment: &mut bool, in_raw: &mut bool) -> String {
    let bytes = line.as_bytes();
    let mut code = String::with_capacity(line.len());
    let (mut from, mut at) = (0, 0);
    // What stands before `at` and is code goes over; the text goes on at `next`.
    let take = |code: &mut String, from: &mut usize, at: usize, next: usize| {
        code.push_str(&line[*from..at]);
        *from = next.min(line.len());
        next
    };
    while at < bytes.len() {
        if *in_comment || *in_raw {
            let end = if *in_comment { line[at..].find("*/").map(|end| end + 2) } else { line[at..].find('`').map(|end| end + 1) };
            let Some(end) = end else { return code };
            (*in_comment, *in_raw) = (false, false);
            at += end;
            from = at;
            continue;
        }
        at = match (bytes[at], bytes.get(at + 1)) {
            (b'/', Some(b'*')) => {
                *in_comment = true;
                take(&mut code, &mut from, at, at + 2)
            }
            (b'/', Some(b'/')) => {
                code.push_str(&line[from..at]);
                return code;
            }
            (b'`', _) => {
                *in_raw = true;
                take(&mut code, &mut from, at, at + 1)
            }
            // One sign that is two characters to JavaScript is no rune there.
            (b'\'', _) => match js_regex!(r"^'(?:\\.[^']*|[^'\\])'")
                .exec(&line[at..], 0)
                .filter(|rune| rune.as_str().starts_with(r"'\") || js_regex::units(rune.as_str()) == 3)
            {
                Some(rune) => {
                    let next = take(&mut code, &mut from, at, at + rune.end());
                    code.push_str("''");
                    next
                }
                None => at + 1,
            },
            (b'"', _) => {
                let mut end = at + 1;
                while end < bytes.len() && bytes[end] != b'"' {
                    end += if bytes[end] == b'\\' { 2 } else { 1 };
                }
                let next = take(&mut code, &mut from, at, end + 1);
                code.push_str("\"\"");
                next
            }
            _ => at + 1,
        };
    }
    code.push_str(&line[from..]);
    code
}

/// The piece of a name in the patterns of this file.
const NAME: &str = r"[A-Za-z_]\w*";

// port: src/extractors/plugins/go/addressed-types.ts#LOCAL_COMPOSITE_RE@c5269025d380
static LOCAL_COMPOSITE: LazyLock<JsRegex> =
    LazyLock::new(|| JsRegex::new(&[r"(", NAME, r")\s*:?=\s*(?:\w+\.)?(", NAME, r")\s*\{"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#LOCAL_PARAM_RE@731d06e8a919
static LOCAL_PARAM: LazyLock<JsRegex> =
    LazyLock::new(|| JsRegex::new(&[r"(?:\bvar\s+|[(,]\s*)(", NAME, r")\s+(?:\w+\.)?([A-Z]\w*)\b"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#VALUE_DECLARED_RE@55b887184f4f
static VALUE_DECLARED: LazyLock<JsRegex> =
    LazyLock::new(|| JsRegex::new(&[r"(?:\[\w*\]|\bmap\[[^\]]*\]|\b", NAME, r"\s)\s*(?:\w+\.)?([A-Z]\w*)\b"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#STAR_RE@c60ec5ff0eb8
static STAR: LazyLock<JsRegex> = LazyLock::new(|| JsRegex::new(&[r"\*\s*(?:\w+\.)*(", NAME, r")"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#PAREN_STAR_RE@b48655bfe250
static PAREN_STAR: LazyLock<JsRegex> = LazyLock::new(|| JsRegex::new(&[r"\)\s*\*\s*(?:\w+\.)*(", NAME, r")"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#AMP_LITERAL_RE@df60207adf4f
static AMP_LITERAL: LazyLock<JsRegex> = LazyLock::new(|| JsRegex::new(&[r"&\s*(?:\w+\.)*(", NAME, r")\s*[{\[]"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#NEW_RE@6c0e1f7b8d9a
static NEW: LazyLock<JsRegex> = LazyLock::new(|| JsRegex::new(&[r"\bnew\s*\(\s*(?:\w+\.)*(", NAME, r")"].concat(), "g").expect("the pattern is one"));
// port: src/extractors/plugins/go/addressed-types.ts#AMP_VALUE_RE@8c2f079b1ffb
static AMP_VALUE: LazyLock<JsRegex> = LazyLock::new(|| JsRegex::new(&[r"&\s*(", NAME, r")\b(?!\s*[{(])"].concat(), "g").expect("the pattern is one"));

/// The first group of each place where a pattern is found.
fn names<'l>(pattern: &'static JsRegex, line: &'l str) -> impl Iterator<Item = &'l str> {
    pattern.match_all(line).filter_map(|found| found.get(1))
}

/// The types that a file uses by address, in the order of their names: `&T{…}`, `*T`, `new(T)`, and `&x` of a value of one.
/// Where the type of `x` is not stated it is each that the file has a value of.
///
// port: src/extractors/plugins/go/addressed-types.ts#goAddressedTypes@e4355bd5626d
pub fn addressed(code: &[String]) -> Vec<String> {
    let lines: Vec<Cow<str>> = code.iter().map(|line| without_receiver(line)).collect();
    let mut all: LookupSet<&str> = LookupSet::new();
    let mut list = Vec::new();
    let taken: LookupSet<&str> = code.iter().filter(|line| line.contains('&')).flat_map(|line| names(&AMP_VALUE, line)).collect();
    let mut add = |name| {
        if all.insert(name) {
            list.push(name);
        }
    };
    let mut locals: LookupMap<&str, Vec<&str>> = LookupMap::new();
    if !taken.is_empty() {
        for line in &lines {
            let mut pairs = |pattern: &'static JsRegex| {
                for found in pattern.match_all(&**line) {
                    let (Some(name), Some(of)) = (found.get(1), found.get(2)) else { continue };
                    if taken.contains(name) {
                        locals.entry(name).or_default().push(of);
                    }
                }
            };
            if line.contains('{') && line.contains('=') {
                pairs(&LOCAL_COMPOSITE);
            }
            pairs(&LOCAL_PARAM);
        }
    }
    let mut values: Option<Vec<&str>> = None;
    let values_of = || {
        let mut values = Vec::new();
        for line in code {
            if line.contains('{') {
                values.extend(names(js_regex!(r"(?:\]|\b)\s*(?:\w+\.)?([A-Z]\w*)\s*\{", "g"), line));
            }
            values.extend(names(&VALUE_DECLARED, line));
        }
        values
    };
    for rest in &lines {
        let rest = &**rest;
        if rest.contains('*') {
            for found in STAR.match_all(rest) {
                let is_value = rest[..found.start()].ends_with(|c| model::is_word(c) || matches!(c, ')' | ']'));
                found.get(1).filter(|_| !is_value).into_iter().for_each(&mut add);
            }
            names(&PAREN_STAR, rest).for_each(&mut add);
        }
        if rest.contains('&') {
            names(&AMP_LITERAL, rest).for_each(&mut add);
            for name in names(&AMP_VALUE, rest) {
                let known = locals.get(name).unwrap_or_else(|| values.get_or_insert_with(values_of));
                known.iter().copied().for_each(&mut add);
            }
        }
        if rest.contains("new") {
            names(&NEW, rest).for_each(&mut add);
        }
    }
    list.sort_unstable();
    list.into_iter().map(str::to_string).collect()
}

/// A line without the receiver of the method that it declares: that names the form with a pointer and does not use it.
///
// port: src/extractors/plugins/go/addressed-types.ts#RECEIVER_RE@5b5b9c679cf2
fn without_receiver(line: &str) -> Cow<'_, str> {
    if line.contains("func") {
        js_regex!(r"^\s*func\s*\([^)]*\)").replace(line, "func ").into()
    } else {
        line.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str) -> Vec<String> {
        with_text(source, |text| addressed(&code_lines(text)))
    }

    #[test]
    fn the_code_of_lines() {
        let read = |source: &str| with_text(source, code_lines);
        assert_eq!(read("a /* b\nc */ d \"x\\\"//\" 'é' '\"' // e\n`f\ng` h '\\'' \"i"), ["a ", " d \"\" '' '' ", "", " h '' \"\""]);
        assert_eq!(read("'🏆' 'ab' \"\\"), ["'🏆''ab' \"\""]);
    }

    #[test]
    fn a_type_that_is_used_by_address() {
        assert_eq!(
            told("func (c *Club) Kick() { a := &kit.Match{}; b := new(Car); d := x * Two }\nvar e *kit.Bay\nf(a)*Seat\nvar g = &T[int]{}"),
            ["Bay", "Car", "Match", "Seat", "T", "Two"]
        );
        assert_eq!(told("func (*Club) Kick(a Car, b kit.Bay) {}"), [""; 0]);
    }

    #[test]
    fn the_address_of_a_value_is_one_of_its_type() {
        assert_eq!(told("func f(a Car, b Bay) { g(&a); c := Club{}; g(&c.d) }"), ["Car", "Club"]);
        assert_eq!(told("func f(a Car, b []Bay) { g(&x); y := Club{}; var z map[string]kit.Kit }"), ["Bay", "Car", "Club", "Kit"]);
    }
}
