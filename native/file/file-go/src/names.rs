//! Where a line declares a name.

use js_regex::{built, js_regex, JsRegex};
use model::{is_word_byte, trim_start};

/// Whether the name at a place is declared there: `name, other := `, `var name`.
pub fn is_declared_at(text: &str, at: usize, name: &str) -> bool {
    let rest = &text[at + name.len()..];
    let is_next = trim_start(rest).starts_with([',', ':']);
    is_next && built!(JsRegex::new(r"^(?:\s*,\s*[A-Za-z_]\w*)*\s*:=", "")).test(rest) || {
        let before = model::trim_end(&text[..at]);
        before.len() < at && before.strip_suffix("var").is_some_and(|before| !before.bytes().next_back().is_some_and(is_word_byte))
    }
}

/// `for _, club := range clubs {`: the name of the element and that of the collection.
// port: src/extractors/plugins/go/table-rows.ts#RANGE_RE@52ef9928f2ef
pub fn ranged(code: &str) -> Option<(&str, &str)> {
    let found = js_regex!(r"^\s*for\s+[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*:=\s*range\s+([A-Za-z_]\w*)\s*\{").exec(code, 0)?;
    found.get(1).zip(found.get(2))
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_program::uses;

    #[test]
    fn a_name_is_declared() {
        let at = |text: &str| uses(text, "club").map(|at| is_declared_at(text, at, "club")).collect::<Vec<_>>();
        assert_eq!(at("a, club , b := club; var club Car; club = 1; f(club, a); envar club"), [true, false, true, false, false, false]);
        assert_eq!((ranged("for i, c := range clubs {"), ranged("for c := range clubs {")), (Some(("c", "clubs")), None));
    }
}
