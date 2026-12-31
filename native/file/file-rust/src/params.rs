//! The parameters of a function and what it gives.

use std::borrow::Cow;
use std::iter;

use file_core::{param_list, undecorated, Line};
use file_program::{character_literal, Forms, Param};
use js_regex::js_regex;
use model::{split_clamped, trim, Split};

/// The most lines a list is read over.
// port: src/extractors/plugins/rust/params.ts#PARAM_LINES@40e33e80b1a5
const PARAM_LINES: usize = 50;

/// The parameters of the function `name` that a line declares.
///
// port: src/extractors/plugins/rust/params.ts#parseRustParam@b75c331dc3b3
pub fn params<'t>(forms: &'t Forms<'t>, row: usize, name: &str) -> Vec<Param<'t>> {
    list_at(forms, row, name).map_or_else(Vec::new, of_list)
}

/// The list of its parameters, without the comments between them.
fn list_at<'t>(forms: &'t Forms<'t>, row: usize, name: &str) -> Option<&'t str> {
    let list = param_list(&Line::new(forms.kept(row)), forms.kept_from(row + 1).take(PARAM_LINES - 1), name)?;
    (!has_statement(&list)).then(|| forms.keep(list))
}

/// A list whose `)` is missing runs on into the body, where a `;` stands outside of `[Kit; 4]`.
///
// port: src/extractors/plugins/rust/params.ts#splitRustParams@85a25f05da97
// port: src/extractors/plugins/rust/params.ts#rustParamsAt@8286afcb4736
fn has_statement(list: &str) -> bool {
    let mut open = 0i32;
    list.bytes().any(|byte| {
        open += i32::from(byte == b'[') - i32::from(byte == b']');
        byte == b';' && open <= 0
    })
}

/// The same, each with its name and its type.
pub fn names_and_types<'t>(forms: &'t Forms<'t>, row: usize, name: &str) -> Vec<(&'t str, &'t str)> {
    let list = list_at(forms, row, name).unwrap_or_default();
    split_list(list).into_iter().filter_map(named).map(|(name, of, _)| (name, of)).collect()
}

/// The same of a declaration that is a part of a line.
pub fn params_in<'t>(text: &'t str, name: &str) -> Vec<Param<'t>> {
    match param_list(&Line::new(text), iter::empty(), name) {
        Some(Cow::Borrowed(list)) if !has_statement(list) => of_list(list),
        _ => Vec::new(),
    }
}

fn of_list(list: &str) -> Vec<Param<'_>> {
    split_list(list).into_iter().filter_map(param).collect()
}

/// The text cut at its commas outside of brackets, strings and characters: the `'` of a lifetime opens nothing.
///
// port: src/extractors/plugins/rust/lexicon.ts#splitRustList@04fa412806b5
pub fn split_list(text: &str) -> Vec<&str> {
    split_clamped(text, Split { brackets: "()[]<>{}", quotes: "\"", ..Split::default() }, Some(character_literal))
}

/// `name: Type`, or a pattern in place of the name: `Json(club): Json<Club>`. The name of a pattern is the first one in it
/// that can be a variable. `self` is no parameter.
pub fn param(text: &str) -> Option<Param<'_>> {
    let (name, of, pattern) = named(text)?;
    // `State(Clubs { db, .. }): State<Clubs>` names a part of the value, and `State(clubs)` all of it.
    let is_part = name != pattern && !js_regex!(r"^[\w:]+\(\s*(?:ref\s+)?(?:mut\s+)?\w+\s*\)$").test(pattern);
    Some(Param { name: name.into(), of: Some(of.into()), is_part })
}

/// The name, the type and the pattern that names it.
fn named(text: &str) -> Option<(&str, &str, &str)> {
    let text = trim(text);
    if js_regex!(r"^&?(?:mut\s+)?self\s*:").test(text) {
        return None;
    }
    let colon = single_colon(text)?;
    let pattern = trim(&text[..colon]);
    let pattern = js_regex!(r"^mut\s+").strip_start(pattern);
    let of = trim(&text[colon + 1..]);
    let name = if js_regex!(r"^[a-zA-Z_]\w*$").test(pattern) {
        pattern
    } else {
        js_regex!(r"[a-zA-Z_]\w*", "g").match_all(pattern).map(|found| found.as_str()).find(|name| is_binding(name))?
    };
    (!of.is_empty()).then(|| (name, undecorated(of), pattern))
}

fn is_binding(name: &str) -> bool {
    !name.starts_with(|c: char| c.is_ascii_uppercase()) && !matches!(name, "mut" | "ref")
}

/// The first `:` that is none of a `::`.
pub fn single_colon(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    (0..bytes.len()).find(|&at| bytes[at] == b':' && bytes.get(at + 1) != Some(&b':') && (at == 0 || bytes[at - 1] != b':'))
}

/// What the function gives whose name stands at `at` in a line: a line can have several.
///
// port: src/extractors/plugins/rust/index.ts#parseRustReturnType@356e81a61b57
pub fn return_type(line: &str, at: usize) -> Option<&str> {
    let head = &line[at..];
    if !head.contains("->") {
        return None;
    }
    let of = js_regex!(r"^[^(]*\((?:[^()]|\([^()]*\))*\)\s*->\s*([^{]+?)(?:\s+where\s|\s*\{|\s*;|\s*$)").first_group(head).or_else(|| {
        let has_list = js_regex!(r"^[^(]*\((?:[^()]|\([^()]*\))*\)").test(head);
        (!has_list).then(|| js_regex!(r"->\s*([^{]+?)(?:\s+where\s|\s*\{|\s*;|\s*$)").first_group(head)).flatten()
    })?;
    Some(undecorated(trim(of)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn read(text: &str) -> Vec<String> {
        with_forms(text, |forms| params(forms, 0, "play").iter().map(|param| format!("{} {}", param.name, param.of.as_deref().unwrap_or_default())).collect())
    }

    #[test]
    fn a_parameter_is_a_name_or_a_pattern() {
        assert_eq!(read("fn play(&self, mut club: &mut Club, kits: Vec<(u8, Kit)>) {"), ["club Club", "kits Vec<(u8, Kit)>"]);
        assert_eq!(
            read("fn play(Json(club): Json<Club>, Path((ref id, sub)): Path<(u64, u64)>, Query(Page { size, .. }): Query<Page>)"),
            ["club Json<Club>", "id Path<(u64, u64)>", "size Query<Page>"]
        );
        assert_eq!(read("fn play(self: Arc<Self>, league::Id(a): league::Id, Kit: u8, _: u8, (): (), x:)"), ["league league::Id", "Kit u8", "_ u8"]);
        assert_eq!(read("fn play(\n    club: &Club,\n    kit: Kit,\n) {"), ["club Club", "kit Kit"]);
        assert_eq!(read("fn play(club: &'a mut Club, kit: Kit)"), ["club Club", "kit Kit"]);
        assert_eq!(read("fn play(club: &Club"), [""; 0]);
    }

    #[test]
    fn a_list_has_up_to_fifty_lines_and_comments_between_them() {
        let list = |count: usize| format!("fn play(\n{}) {{", "    kit: Kit, // old: Kit, (one of last year\n".repeat(count));
        assert_eq!([11, 12, 48, 49].map(|count| read(&list(count)).len()), [11, 12, 48, 0]);
        assert_eq!(read("fn play(\n    club: Club, // the home side :)\n    /* ball: Ball, */ kit: Kit,\n) {"), ["club Club", "kit Kit"]);
    }

    #[test]
    fn a_body_holds_no_parameters() {
        for list in ["", "\n", "club: &Club"] {
            let end = if list.starts_with('c') { "" } else { ")" };
            let text = format!("fn play({list}{end} {{\n    let kit: Kit = wash(club: Club);\n    fold(kit);\n}}\n\nfn stop(kit: Kit) {{}}");
            assert_eq!(read(&text), [""; 0], "{text}");
        }
        assert_eq!(read("fn play(club: &Club {\n    let kit = 1;\n    fold(kit));\n}"), [""; 0]);
        assert_eq!(read("fn play(kits: [[Kit; 4]; 2], ball: Ball) {}"), ["kits [[Kit; 4]; 2]", "ball Ball"]);
    }

    #[test]
    fn a_character_hides_what_it_holds_and_a_lifetime_nothing() {
        assert_eq!(
            split_list("a: [u8; b',' as usize], b: X<{ '(' }>, c: &'a Y, d: Z<'a', '\\''>, e: \"x, 'y\", f"),
            ["a: [u8; b',' as usize]", " b: X<{ '(' }>", " c: &'a Y", " d: Z<'a', '\\''>", " e: \"x, 'y\"", " f"]
        );
        assert_eq!(split_list("'a, 'é', \"b, '"), ["'a", " 'é'", " \"b, '"]);
    }

    #[test]
    fn the_type_stands_behind_the_arrow_of_the_function() {
        let read = |line: &'static str| return_type(line, line.find("play").unwrap());
        assert_eq!(read("fn play(a: fn(u8) -> u8) -> Result<Club, ()> where T: X {"), Some("Result<Club, ()>"));
        assert_eq!(read("fn stop() -> u8 { } fn play() -> &'a Club;"), Some("Club"));
        assert_eq!(read("fn play(a: impl Fn() -> u8) { b(|| -> i8 {}) }"), None);
        assert_eq!(read("fn play(a: impl Fn((u8, (u8,))) -> u8"), Some("u8"));
        assert_eq!(read("fn play() -> Club"), Some("Club"));
        assert_eq!(read("fn play() {}"), None);
    }
}
