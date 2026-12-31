//! A call through a type in angle brackets: `<Club as Ranked>::rank(x)` is the trait's member, `<Club>::rank(x)` the type's.

use file_program::blanked_text;
use file_program::{FoundCall, Receiver};
use js_regex::{built, js_regex, JsRegex};
use model::{is_space, turn_of_angle};

/// Blanks the types that a call is given: `parse::<Vec<(u8, u8)>>(` is a call of `parse`.
///
// port: src/extractors/plugins/rust/qualified-self.ts#withoutTurbofish@4b4202048913
pub fn blank_turbofish(line: &mut [u8]) {
    let written = std::str::from_utf8(line).unwrap_or_default();
    let mut blanks: Vec<(usize, String)> = Vec::new();
    let mut from = 0;
    while let Some(open) = written[from..].find("::<").map(|at| from + at) {
        let mut depth = 1;
        let close = (open + 3..written.len()).find(|at| {
            depth += turn_of_angle(written.as_bytes(), *at);
            depth <= 0
        });
        // One that goes on below this line.
        let Some(close) = close else { break };
        blanks.push((open, blanked_text(&written[open..=close])));
        from = close + 1;
    }
    for (at, blank) in blanks {
        line[at..at + blank.len()].copy_from_slice(blank.as_bytes());
    }
}

use crate::syntax::is_type_path;

/// The path without its type arguments and blanks, and without the `::` that it begins with.
///
// port: src/extractors/plugins/rust/qualified-self.ts#withoutGenerics@21450427f7c8
fn plain(text: &str) -> String {
    let mut depth = 0usize;
    let mut out = String::with_capacity(text.len());
    for (at, c) in text.char_indices() {
        match turn_of_angle(text.as_bytes(), at) {
            0 if depth == 0 && !is_space(c) => out.push(c),
            turn => depth = depth.saturating_add_signed(turn as isize),
        }
    }
    if out.starts_with("::") {
        out.drain(..2);
    }
    out
}

/// Whether a path leads into the standard library (`std::error::Error`): no type of the project is named by its last part.
/// A module follows the root, as `core::Club` is of a crate that the file calls `core`.
///
// port: src/extractors/plugins/rust/qualified-self.ts#isLibraryTypePath@90a17e210fec
// port: src/extractors/plugins/rust/qualified-self.ts#LIBRARY_TYPE_PATH@1835f0abaa5f
pub fn is_library_path(path: &str) -> bool {
    // Each of the words is one of `is_library_root`.
    built!(JsRegex::new(r"^(?:::)?(?:std|core|alloc)\s*::\s*[a-z_]\w*\s*::", "")).test(path)
}

/// The crates of the standard library.
///
// port: src/extractors/plugins/rust/qualified-self.ts#LIBRARY_ROOTS@80599e16308c
pub fn is_library_root(name: &str) -> bool {
    matches!(name, "std" | "core" | "alloc")
}

fn owner(path: &str) -> &str {
    path.rsplit(':').next().unwrap_or(path)
}

/// The call of `leaf` through a type and maybe a trait of it. None where the type has no name: nothing of the project is
/// called then.
///
// port: src/extractors/plugins/rust/qualified-self.ts#qualifiedSelfCall@f82d4697f0ab
fn call<'t>(of: &str, as_trait: Option<&str>, leaf: &'t str) -> Option<FoundCall<'t>> {
    let own = plain(of);
    let path = as_trait.map_or_else(|| own.clone(), plain);
    if !is_type_path(&path) {
        return None;
    }
    let mut receiver = Receiver::default();
    let mut found = FoundCall { leaf: leaf.into(), ..FoundCall::default() };
    // An own implementation of the method is called where the trait is none of the project. A parameter of one or two
    // capitals has none, and `Self` can have the method of several traits.
    if as_trait.is_some() {
        if own == "Self" {
            receiver.fallback_trait = Some(owner(&path).to_string().into());
        } else if is_type_path(&own) && !js_regex!(r"^[A-Z][A-Z0-9]?$").test(&*own) {
            found.fallback_name = Some([owner(&own), ".", leaf].concat().into());
            receiver.fallback_of = Some(own.into());
        }
    }
    if is_library_path(&path) {
        found.name = [&path, "::", leaf].concat().into();
        found.keeps_noise = true;
    } else {
        found.name = [owner(&path), ".", leaf].concat().into();
        receiver.of = Some(path.into());
    }
    found.receiver = (receiver != Receiver::default()).then(|| Box::new(receiver));
    Some(found)
}

/// What stands between `<` and `>`: the type, and the trait behind ` as `.
///
// port: src/extractors/plugins/rust/qualified-self.ts#splitQualifiedSelf@9895414b4db8
fn parts(inside: &str) -> (&str, Option<&str>) {
    let mut depth = 0;
    for (at, byte) in inside.bytes().enumerate() {
        match byte {
            b'[' | b'(' => depth += 1,
            b']' | b')' => depth -= 1,
            b'<' | b'>' => depth += turn_of_angle(inside.as_bytes(), at),
            b' ' if depth == 0 && inside[at..].starts_with(" as ") => return (model::trim(&inside[..at]), Some(model::trim(&inside[at + 4..]))),
            _ => {}
        }
    }
    (model::trim(inside), None)
}

/// Where the path opens that ends in the `>` at `close`. None where the `>` closes something else, like the arguments of a type.
///
// port: src/extractors/plugins/rust/qualified-self.ts#qualifiedSelfOpen@49ba899ee119
fn opening(line: &str, close: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut depth = 0;
    for at in (0..=close).rev() {
        let turn = if at == close { -1 } else { turn_of_angle(bytes, at) };
        depth += turn;
        if turn > 0 && depth == 0 {
            let before = line[..at].trim_end_matches(' ');
            return (!before.ends_with(|c| model::is_word(c) || matches!(c, '>' | ':'))).then_some(at);
        }
    }
    None
}

/// Whether the name at a place is the member that such a path calls.
///
// port: src/extractors/plugins/rust/qualified-self.ts#qualifiedSelfLeafAt@18a14eea78aa
pub fn is_leaf(line: &str, at: usize) -> bool {
    line[..at].ends_with(">::") && opening(line, at - 3).is_some()
}

/// The call whose `>` stands at `close`. `leaf` is the name behind it.
pub fn call_at<'t>(line: &str, close: usize, leaf: &'t str) -> Option<FoundCall<'t>> {
    let (of, as_trait) = parts(&line[opening(line, close)? + 1..close]);
    call(of, as_trait, leaf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(line: &str) -> Option<(String, String)> {
        let close = line.rfind(">::")?;
        let found = call_at(line, close, "rank")?;
        let receiver = found.receiver.map(|receiver| *receiver).unwrap_or_default();
        let told = [receiver.of, found.fallback_name, receiver.fallback_of, receiver.fallback_trait].map(|text| text.unwrap_or("-".into())).join(" ");
        Some((found.name.into(), told))
    }

    #[test]
    fn a_call_through_a_type_is_one_of_its_trait() {
        let told = |name: &str, more: &str| Some((name.to_owned(), more.to_owned()));
        assert_eq!(read("<Club as Ranked>::rank("), told("Ranked.rank", "Ranked Club.rank Club -"));
        assert_eq!(read("a(<league::Club<Vec<u8>> as ::cup :: Ranked<T>>::rank("), told("Ranked.rank", "cup::Ranked Club.rank league::Club -"));
        assert_eq!(read("<Self as Ranked>::rank("), told("Ranked.rank", "Ranked - - Ranked"));
        assert_eq!(read("<T as Ranked>::rank("), told("Ranked.rank", "Ranked - - -"));
        assert_eq!(read("<Club>::rank("), told("Club.rank", "Club - - -"));
        assert_eq!(read("<Club as std::fmt::Display>::rank("), told("std::fmt::Display::rank", "- Club.rank Club -"));
        assert_eq!(read("<[u8] as Ranked>::rank("), told("Ranked.rank", "Ranked - - -"));
        assert_eq!(read("<fn() -> u8 as Ranked>::rank("), told("Ranked.rank", "Ranked - - -"));
        for none in ["<[u8]>::rank(", "Kit<Club>::rank(", "Kit::<Club>::rank(", "<(A, B)>::rank(", "a > b", "- Club>::rank("] {
            assert_eq!(read(none), None, "{none}");
        }
        assert!(is_leaf("<Club>::rank(", 8));
        assert!(!is_leaf("Kit<Club>::rank(", 11));
        assert!(is_library_path("::core::fmt::Display") && !is_library_path("core::Club") && !is_library_path("stdlib::a::B"));
    }
}
