//! A text that is cut where a link carries it: counted as JavaScript counts, and never in the middle of a character.

use js_regex::units;
use model::cut_text;
use std::borrow::Cow;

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
    }
}
