//! A whole text without its comments and strings, for a language whose strings can go on over lines.

use std::borrow::Cow;

/// A text with white space for its comments, `/* … */` and `// …`, and for what stands between the quotes of its strings. Its
/// line feeds stay, and each place is the one it was. A string that nothing closes goes on to the end, and so does a comment.
///
/// Of the options of the TypeScript only those are here that a ported caller sets.
// port: src/extractors/plugins/shared/text-scan.ts#blankStringAwareComments@9b5d8e9ae4da
pub fn without_comments_and_strings(text: &str, quotes: &[u8]) -> String {
    blank(text, quotes, Strings::Blank)
}

/// The same with what stands between the quotes as it is.
pub fn without_comments(text: &str, quotes: &[u8]) -> String {
    blank(text, quotes, Strings::Kept)
}

/// The same of a language whose strings end on their lines, for one line: a quote that nothing closes there is a sign as all
/// others (`stringsEndAtLine`).
pub fn line_without_comments_and_strings(line: &str, quotes: &[u8]) -> String {
    blank(line, quotes, Strings::OfLine)
}

/// What becomes of the strings.
#[derive(Clone, Copy, PartialEq)]
enum Strings {
    Blank,
    Kept,
    /// Blank where they are closed.
    OfLine,
}

fn blank(text: &str, quotes: &[u8], strings: Strings) -> String {
    let bytes = text.as_bytes();
    let (mut blanks, mut at) = (Vec::new(), 0);
    while let Some(byte) = bytes.get(at) {
        if quotes.contains(byte) {
            let start = at + 1;
            at = start;
            while bytes.get(at).is_some_and(|inner| inner != byte) {
                at += if bytes[at] == b'\\' { 2 } else { 1 };
            }
            if strings == Strings::OfLine && at >= bytes.len() {
                at = start;
                continue;
            }
            if strings != Strings::Kept {
                blanks.push(start..at.min(bytes.len()));
            }
            at += 1;
            continue;
        }
        let end = match (byte, bytes.get(at + 1)) {
            (b'/', Some(b'*')) => text[at + 2..].find("*/").map_or(bytes.len(), |end| at + 2 + end + 2),
            (b'/', Some(b'/')) => text[at..].find('\n').map_or(bytes.len(), |end| at + end),
            _ => {
                at += 1;
                continue;
            }
        };
        blanks.push(at..end);
        at = end;
    }
    js_regex::mask(text, blanks)
}

/// `blanked`, which has a space for each byte that is blanked in `line`, with one for each UTF-16 unit. It may end before the line
/// does.
pub fn one_space_a_unit<'b>(line: &str, blanked: impl Into<Cow<'b, str>>) -> Cow<'b, str> {
    let blanked = blanked.into();
    if line.is_ascii() {
        return blanked;
    }
    let signs = line.char_indices().take_while(|(at, _)| *at < blanked.len());
    signs.map(|(at, c)| if blanked.as_bytes()[at] == b' ' { &"  "[..c.len_utf16()] } else { &blanked[at..at + c.len_utf8()] }).collect::<String>().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_and_strings_are_blank() {
        let blank = |text| without_comments_and_strings(text, b"\"'`");
        assert_eq!(blank("a(\"b//\", 'c\\'') // d\ne /* f\ng */ h"), "a(\"   \", '   ')     \ne     \n     h");
        assert_eq!(blank("`a\né` b"), "` \n  ` b");
        assert_eq!(without_comments("a // é\n'//' /* b\nc */ d 'a\\'//' /* e", b"'"), "a      \n'//'     \n     d 'a\\'//'     ");
        assert_eq!((blank("a \"b\\"), blank("a /* b"), blank("a / b")), ("a \"  ".into(), "a     ".into(), "a / b".into()));
    }

    #[test]
    fn a_quote_that_a_line_does_not_close_is_a_sign() {
        let blank = |line| line_without_comments_and_strings(line, b"\"");
        assert_eq!(blank("a \"b\" c \"d // e"), "a \" \" c \"d     ");
        assert_eq!(blank("a \"b\\"), "a \"b\\");
    }

    #[test]
    fn a_blank_stands_for_a_unit() {
        let told = |line: &str, end| one_space_a_unit(line, &line_without_comments_and_strings(line, b"\"")[..end]).into_owned();
        assert_eq!([told("é \"é漢🏆a\" é", 18), told("é // é", 3), told("a \"b\"", 5)], ["é \"     \" é", "é ", "a \" \""]);
    }
}
