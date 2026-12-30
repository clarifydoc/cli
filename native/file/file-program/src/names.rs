//! Where a text uses a name, and lists that have each once.

use model::{is_word_byte, trim_start};

/// Adds what a list does not have yet.
pub fn add_once<T: PartialEq>(all: &mut Vec<T>, one: T) {
    if !all.contains(&one) {
        all.push(one);
    }
}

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
    fn a_member_is_called() {
        assert_eq!(member_calls("c.Kick(1); c . Pass (); c.d.E(); c.f; a.c.G(); c.1(", "c").collect::<Vec<_>>(), [(0, "Kick"), (11, "Pass")]);
        assert_eq!(member_calls("a(c.Kick(), c.Pass ())", "c").collect::<Vec<_>>(), [(2, "Kick"), (12, "Pass")]);
        assert_eq!((pair("a.b"), pair("a.b.c"), pair("a")), (Some(("a", "b")), None, None));
    }
}
