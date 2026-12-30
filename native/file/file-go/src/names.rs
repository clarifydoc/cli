//! Where a line uses a name.

use js_regex::{js_regex, JsRegex};
use model::{is_word_byte, trim_start};

/// The places where a text has a name that begins there and is no member: `(?<![\w.])name(?!\w)`.
pub fn uses<'x>(text: &'x str, name: &'x str) -> impl Iterator<Item = usize> + 'x {
    let bytes = text.as_bytes();
    let is_whole = move |at: usize| {
        (at == 0 || !is_word_byte(bytes[at - 1]) && bytes[at - 1] != b'.') && !bytes.get(at + name.len()).is_some_and(|byte| is_word_byte(*byte))
    };
    text.match_indices(name).map(|(at, _)| at).filter(move |at| is_whole(*at))
}

/// Whether the function of a name is called in a text.
pub fn is_called(text: &str, name: &str) -> bool {
    uses(text, name).any(|at| trim_start(&text[at + name.len()..]).starts_with('('))
}

/// The members of a name that a text calls: `club.Kick(` and `club . Kick (`, each with the place of the name.
///
// port: src/extractors/plugins/go/classes.ts#callSiteRegex@fc4a1675b958
pub fn member_calls<'x>(text: &'x str, name: &'x str) -> impl Iterator<Item = (usize, &'x str)> {
    uses(text, name).filter_map(move |at| {
        let rest = trim_start(trim_start(&text[at + name.len()..]).strip_prefix('.')?);
        let end = rest.bytes().position(|byte| !is_word_byte(byte)).unwrap_or(rest.len());
        (end > 0 && !rest.as_bytes()[0].is_ascii_digit() && trim_start(&rest[end..]).starts_with('(')).then(|| (at, &rest[..end]))
    })
}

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

/// The name and the member of a call of two names.
pub fn pair(name: &str) -> Option<(&str, &str)> {
    name.split_once('.').filter(|(_, member)| !member.contains('.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_stands_alone() {
        assert_eq!(uses("a.club club aclub clubs (club) é club", "club").collect::<Vec<_>>(), [7, 25, 34]);
        assert!(is_called("x := club (1)", "club") && !is_called("a.club(1); club.f(", "club"));
    }

    #[test]
    fn a_name_is_declared() {
        let at = |text: &str| uses(text, "club").map(|at| is_declared_at(text, at, "club")).collect::<Vec<_>>();
        assert_eq!(at("a, club , b := club; var club Car; club = 1; f(club, a); envar club"), [true, false, true, false, false, false]);
        assert_eq!((ranged("for i, c := range clubs {"), ranged("for c := range clubs {")), (Some(("c", "clubs")), None));
    }

    #[test]
    fn a_member_is_called() {
        assert_eq!(member_calls("c.Kick(1); c . Pass (); c.d.E(); c.f; a.c.G(); c.1(", "c").collect::<Vec<_>>(), [(0, "Kick"), (11, "Pass")]);
        assert_eq!(member_calls("a(c.Kick(), c.Pass ())", "c").collect::<Vec<_>>(), [(2, "Kick"), (12, "Pass")]);
        assert_eq!((pair("a.b"), pair("a.b.c"), pair("a")), (Some(("a", "b")), None, None));
    }
}
