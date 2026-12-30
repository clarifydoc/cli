//! Brackets and lists in a text of Rust.

use model::{closing as closing_of, split_top_level, Hidden, Split, BRACKETS};

/// Where the bracket at `open` is closed. What strings hold counts for nothing.
///
// port: src/extractors/plugins/rust/data-sources.ts#closingAt@cbab3c012f8d
pub fn closing(text: &str, open: usize) -> Option<usize> {
    closing_of(text, open, Hidden::strings("\"", "\""), BRACKETS)
}

/// The same of a text in which the strings are blank.
///
// port: src/extractors/plugins/shared/text-scan.ts#matchingBracket@c5eb58ac48ef
pub fn closing_in_code(code: &str, open: usize) -> Option<usize> {
    closing_of(code, open, Hidden::strings("", ""), BRACKETS)
}

/// The arguments of a list, as they stand between its commas.
///
// port: src/extractors/plugins/rust/data-sources.ts#splitRustArgs@dc9eaab2b0eb
pub fn arguments(list: &str) -> Vec<&str> {
    split_top_level(list, Split { quotes: "\"", ..Split::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bracket_in_a_string_closes_nothing() {
        let text = r#"play("a) \" (", [1])"#;
        assert_eq!((closing(text, 4), closing(text, 15), closing("play(\")", 4)), (Some(19), Some(18), None));
        assert_eq!(closing_in_code("play([ (  ) ]) x)", 4), Some(13));
    }

    #[test]
    fn a_list_has_its_arguments() {
        assert_eq!(arguments(r#""a, b", kick(1, 2), 'c' , "#), [r#""a, b""#, " kick(1, 2)", " 'c' "]);
        assert_eq!(arguments("club,,"), ["club", ""]);
    }
}
