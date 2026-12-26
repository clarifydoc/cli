//! The keys of the tables that are spelled and not written in the source.

/// What the key of a class-level member carries before its name, where an instance member of that name is declared beside it.
pub(crate) const CLASS_LEVEL: &str = ".self";

/// A type as written without its arguments and its namespace: `Base<T>`, Python's `Base[T]`, `league.Base`.
// port: src/core/symbol-linker.ts#bareClassName@fca47ad910e9
pub(crate) fn bare_class_name(written: &str) -> &str {
    let bare = model::trim(before_arguments(written));
    bare.rsplit('.').next().unwrap_or(bare)
}

/// `written.replace(/[<[].*$/, "")`. The point takes no line end and `$` is the end of the text, so what goes begins with a
/// bracket that has none behind it.
fn before_arguments(written: &str) -> &str {
    let last_line = written.rfind(model::LINE_ENDS).unwrap_or(0);
    let cut = written[last_line..].find(['<', '[']).map_or(written.len(), |at| last_line + at);
    &written[..cut]
}

#[cfg(test)]
mod tests {
    use super::*;
    use js_regex::js_regex;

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
