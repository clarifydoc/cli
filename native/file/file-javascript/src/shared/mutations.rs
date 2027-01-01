//! How the value of a change is written.

use js_regex::units;
use model::cut_text;

use crate::records::Text;

/// The text, and what is longer than `length` with `...` for its rest. None for one without a letter.
///
// port: src/extractors/data-mutations/base.ts#DataMutationExtractor.truncate@8231a67ac861
// port: src/core/cut-text.ts#shortened@e97596e42990
pub fn truncate<'t>(text: Option<&str>, length: usize) -> Option<Text<'t>> {
    let text = text.filter(|text| !text.is_empty())?;
    let is_longer = units(text) > length;
    Some(if is_longer { [cut_text(text, length), "..."].concat() } else { text.to_string() }.into())
}

#[cfg(test)]
mod tests {
    use super::truncate;

    #[test]
    fn a_long_value_ends_in_dots() {
        let cut = |text| truncate(Some(text), 4).map(|text| text.into_owned());
        assert_eq!(
            ["goal", "goals", "goa\u{1f3c6}", "\u{e9}\u{e9}\u{e9}\u{e9}"].map(cut),
            ["goal", "goal...", "goa...", "\u{e9}\u{e9}\u{e9}\u{e9}"].map(|text| Some(text.into()))
        );
        assert_eq!((cut(""), truncate(None, 4)), (None, None));
    }
}
