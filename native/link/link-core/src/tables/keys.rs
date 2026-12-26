//! The keys of the tables that are spelled and not written in the source.

use link_api::{Run, Text};
use std::borrow::Cow;

/// What the key of a class-level member carries before its name, where an instance member of that name is declared beside it.
pub(super) const CLASS_LEVEL: &str = ".self";

/// The key of a member of the class object beside that of an instance member. `None` where nobody has kept such a text: no
/// table has it.
// port: src/core/symbol-linker.ts#classLevelKey@0e63e95daf5c
pub(crate) fn class_level_key(run: &Run, owner: Text, name: Text) -> Option<Text> {
    run.texts.find(&[run.texts.get(owner), CLASS_LEVEL, ".", run.texts.get(name)].concat())
}

/// A type as written without its arguments and its namespace: `Base<T>`, Python's `Base[T]`, `league.Base`.
// port: src/core/symbol-linker.ts#bareClassName@fca47ad910e9
pub(crate) fn bare_class_name(written: &str) -> Cow<'_, str> {
    let bare = model::trim(before_arguments(written));
    Cow::Borrowed(bare.rsplit('.').next().unwrap_or(bare))
}

/// `written.replace(/[<[].*$/, "")`. The point takes no line end and `$` is the end of the text, so what goes begins with a
/// bracket that has none behind it.
fn before_arguments(written: &str) -> &str {
    let last_line = written.rfind(['\n', '\r', '\u{2028}', '\u{2029}']).unwrap_or(0);
    let cut = written[last_line..].find(['<', '[']).map_or(written.len(), |at| last_line + at);
    &written[..cut]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::symbol_index::testing::{with_run, NO_FACTS};
    use js_regex::js_regex;

    #[test]
    fn a_class_level_key_is_one_that_somebody_kept() {
        with_run("[]", NO_FACTS, |run| {
            let (garage, park) = (run.texts.keep("Garage"), run.texts.keep("park"));
            assert_eq!(class_level_key(run, garage, park), None);
            let kept = run.texts.keep("Garage.self.park");
            assert_eq!(class_level_key(run, garage, park), Some(kept));
            assert_eq!(class_level_key(run, park, garage), None);
        });
    }

    #[test]
    fn a_type_is_bare_without_its_arguments_and_its_namespace() {
        for (written, bare) in [
            ("Match", "Match"),
            ("league.cup.Match<Club>", "Match"),
            ("Base[Club, Kit]", "Base"),
            (" league.Match ", "Match"),
            ("Match<league.Club>", "Match"),
            ("league.", ""),
            ("<Club>", ""),
            ("", ""),
        ] {
            assert_eq!(bare_class_name(written), bare, "{written:?}");
        }
    }

    #[test]
    fn arguments_go_as_the_pattern_takes_them() {
        let arguments = js_regex!(r"[<[].*$");
        for written in ["Match", "Match<Club>", "Kit[a]<b>", "Kit<a\nb>", "Kit<a\n[b]<c>", "Kit\u{2028}<é>", "<\r", "[", "a\u{2029}", "\n<a", ""] {
            assert_eq!(before_arguments(written), arguments.replace(written, ""), "{written:?}");
        }
    }
}
