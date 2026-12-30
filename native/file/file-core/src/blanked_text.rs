//! A whole text without its comments and strings, for a language whose strings can go on over lines.

/// A text with white space for its comments, `/* … */` and `// …`, and for what stands between the quotes of its strings. Its
/// line feeds stay, and each place is the one it was. A string that nothing closes goes on to the end, and so does a comment.
///
/// Of the options of the TypeScript only those are here that a ported caller sets.
// port: src/extractors/plugins/shared/text-scan.ts#blankStringAwareComments@9b5d8e9ae4da
pub fn without_comments_and_strings(text: &str, quotes: &[u8]) -> String {
    let bytes = text.as_bytes();
    let (mut blanks, mut at) = (Vec::new(), 0);
    while let Some(byte) = bytes.get(at) {
        if quotes.contains(byte) {
            let start = at + 1;
            at = start;
            while bytes.get(at).is_some_and(|inner| inner != byte) {
                at += if bytes[at] == b'\\' { 2 } else { 1 };
            }
            blanks.push(start..at.min(bytes.len()));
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

#[cfg(test)]
mod tests {
    use super::without_comments_and_strings;

    #[test]
    fn comments_and_strings_are_blank() {
        let blank = |text| without_comments_and_strings(text, b"\"'`");
        assert_eq!(blank("a(\"b//\", 'c\\'') // d\ne /* f\ng */ h"), "a(\"   \", '   ')     \ne     \n     h");
        assert_eq!(blank("`a\né` b"), "` \n  ` b");
        assert_eq!((blank("a \"b\\"), blank("a /* b"), blank("a / b")), ("a \"  ".into(), "a     ".into(), "a / b".into()));
    }
}
