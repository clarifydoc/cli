//! The keys of the tables that are spelled and not written in the source, and the bare names of written types.

/// What the key of a class-level member carries before its name, where an instance member of that name is declared beside it.
pub(crate) const CLASS_LEVEL: &str = ".self";

/// A type as written without its arguments and its namespace: `Base<T>`, Python's `Base[T]`, `league.Base`.
// port: src/core/symbol-linker.ts#bareClassName@fca47ad910e9
pub(crate) fn bare_class_name(written: &str) -> &str {
    let bare = model::trim(before_arguments(written));
    bare.rsplit('.').next().unwrap_or(bare)
}

/// The simple name of a supertype as written: `Base<T>`, `App.Domain.IRepo`, `\\App\\Repo\\IRepo`, `Mod::Name`, `Base(…)`. An empty
/// last part is passed over.
// port: src/core/typed-receivers.ts#bareSupertypeName@40b8ea2153f6
pub(crate) fn bare_supertype_name(written: &str) -> &str {
    let bare = written.find(['<', '[', '(']).map_or(written, |at| &written[..at]);
    let parts = model::trim(bare).split(['\\', '.']).flat_map(|part| part.split("::"));
    parts.filter(|part| !part.is_empty()).last().unwrap_or("")
}

/// The simple name of a written type without its arguments, its namespace and its package (`league::Table<Club>`).
// port: src/core/symbol-linker.ts#typeLeaf@11aec4e085de
pub(crate) fn type_leaf(written: &str) -> &str {
    let bare = written.find('<').map_or(written, |at| &written[..at]);
    let part = model::trim(bare).rsplit('.').next().unwrap_or("");
    model::trim(part.split("::").last().unwrap_or(""))
}

/// The own name of a supertype as it is written: `Base` of `Base<T>`, `club.Base`, `App\Base` and `Base(metaclass=M)`.
// port: src/core/symbol-linker.ts#writtenTypeLeaf@f0724ce93b6a
pub(crate) fn written_type_leaf(written: &str) -> &str {
    let bare = written.find(['<', '[', '(']).map_or(written, |at| &written[..at]);
    let part = model::trim(bare).rsplit(['.', '\\']).next().unwrap_or("");
    part.split("::").last().unwrap_or("")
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
    fn a_supertype_and_a_written_type_are_bare_too() {
        for (written, supertype, leaf) in [
            ("Base<T>", "Base", "Base"),
            ("App.Domain.IRepo", "IRepo", "IRepo"),
            ("\\App\\Repo\\IRepo", "IRepo", "\\App\\Repo\\IRepo"),
            ("League::Cup.", "Cup", ""),
            ("league:::Cup", ":Cup", ":Cup"),
            ("league:: Table <Club>", " Table", "Table"),
            ("Base[Club]", "Base", "Base[Club]"),
            ("Base(\n<x>)", "Base", "Base("),
            ("::", "", ""),
            ("", "", ""),
        ] {
            assert_eq!((bare_supertype_name(written), type_leaf(written)), (supertype, leaf), "{written:?}");
        }
    }

    #[test]
    fn a_supertype_is_called_by_its_last_name() {
        let written = [
            ("Base<T>", "Base"),
            ("club.Base", "Base"),
            (r"App\Base", "Base"),
            ("league::club.Base", "Base"),
            ("league.club::Base", "Base"),
            (" Base(metaclass=\nleague.M) ", "Base"),
            ("Base [T.V]", "Base"),
            ("a:b", "a:b"),
            ("club.", ""),
            ("", ""),
        ];
        for (written, leaf) in written {
            assert_eq!(written_type_leaf(written), leaf, "{written:?}");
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
