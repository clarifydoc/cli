//! A text that is cut where a link carries it: counted as JavaScript counts, and never in the middle of a character.

use js_regex::units;
use std::borrow::Cow;

/// The first `max` characters of a text, without the first half of a character that needs two, and without a joiner that is left
/// hanging behind the first part of a joined emoji.
// port: src/core/cut-text.ts#insideCharacter@37b4b4050a53
// port: src/core/cut-text.ts#cutText@1f9a9535f005
fn cut_text(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut room = max;
    let end = text.char_indices().find(|(_, char)| {
        let left = room.checked_sub(char.len_utf16());
        room = left.unwrap_or(0);
        left.is_none()
    });
    match end {
        Some((end, _)) => text[..end].strip_suffix('\u{200d}').unwrap_or(&text[..end]),
        None => text,
    }
}

/// The text; one that is longer than `max` is cut to `kept` characters and ends in `…`.
// port: src/core/cut-text.ts#shortened@e97596e42990
pub(crate) fn shortened(text: &str, max: usize, kept: usize) -> Cow<'_, str> {
    if text.len() <= max || units(text) <= max {
        return Cow::Borrowed(text);
    }
    Cow::Owned(format!("{}…", cut_text(text, kept)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_cut_by_the_characters_that_javascript_counts() {
        assert_eq!(shortened("Ärger", 5, 4), "Ärger");
        assert_eq!(shortened("Ärger!", 5, 4), "Ärge…");
        assert_eq!(shortened("Garage", 5, 5), "Garag…");
        assert_eq!(cut_text("Ärger", 5), "Ärger");
        assert_eq!(cut_text("club", 0), "");
    }

    #[test]
    fn no_half_of_a_character_and_no_joiner_is_left() {
        assert_eq!(cut_text("go\u{1f3c1}", 3), "go");
        assert_eq!(cut_text("go\u{1f3c1}!", 4), "go\u{1f3c1}");
        assert_eq!(cut_text("\u{1f468}\u{200d}\u{1f527}", 3), "\u{1f468}", "the joiner of a mechanic");
        assert_eq!(cut_text("\u{1f468}\u{200d}\u{1f527}", 4), "\u{1f468}", "and with half of what it joins");
        assert_eq!(cut_text("a\u{200d}\u{200d}b", 3), "a\u{200d}", "one joiner alone");
    }
}
