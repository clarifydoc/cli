//! A line without what is no code in it: the texts of its strings and the comment behind it.

use model::is_word_byte;

use crate::lines::{has, Line};

/// Lines without their strings. The buffer serves one line after the other.
#[derive(Default)]
pub struct Blanked(Vec<u8>);

impl Blanked {
    /// The line with each character of a string and of a comment as spaces, one for each byte, so that a place in it is a
    /// place in the line. What a string computes (`${…}`, `#{…}`, `\(…)`) is code and stays.
    ///
    // port: src/extractors/plugins/shared/regex-base.ts#blankStringLiterals@7a854aee73ba
    pub fn line<'a>(&'a mut self, line: &Line<'a>) -> &'a str {
        if !line.has(has::QUOTE) && !(line.has(has::SLASH) && line.text.contains("//")) {
            return line.text;
        }
        self.0.clear();
        self.0.extend_from_slice(line.text.as_bytes());
        blank_strings(&mut self.0, true);
        self.text()
    }

    /// The line with its strings blanked alone: a `//` in it is no comment.
    pub fn strings<'a>(&'a mut self, line: &Line<'a>) -> &'a str {
        if !line.has(has::QUOTE) {
            return line.text;
        }
        self.0.clear();
        self.0.extend_from_slice(line.text.as_bytes());
        blank_strings(&mut self.0, false);
        self.text()
    }

    /// `line` with what stands between two backticks blanked before.
    pub fn line_without_backticks<'a>(&'a mut self, line: &Line<'a>) -> &'a str {
        if !line.has(has::BACKTICK) {
            return self.line(line);
        }
        self.0.clear();
        self.0.extend_from_slice(line.text.as_bytes());
        let mut from = 0;
        while let Some(open) = find(&self.0, b'`', from) {
            let Some(close) = find(&self.0, b'`', open + 1) else { break };
            self.0[open..=close].fill(b' ');
            from = close + 1;
        }
        blank_strings(&mut self.0, true);
        self.text()
    }

    fn text(&self) -> &str {
        std::str::from_utf8(&self.0).expect("whole characters are blanked")
    }
}

fn find(text: &[u8], byte: u8, from: usize) -> Option<usize> {
    text[from..].iter().position(|b| *b == byte).map(|at| from + at)
}

fn blank_strings(text: &mut [u8], has_comments: bool) {
    let mut at = 0;
    while at < text.len() {
        let quote = text[at];
        let before = |n: usize| at.checked_sub(n).map(|at| text[at]);
        let opens = match quote {
            b'"' => true,
            // Not after a letter or another quote: `don't`, `''`.
            b'\'' => !before(1).is_some_and(|b| is_word_byte(b) || matches!(b, b'&' | b'<' | b'\'' | b'"')),
            b'/' if has_comments && text.get(at + 1) == Some(&b'/') => {
                text[at..].fill(b' ');
                return;
            }
            _ => false,
        };
        if !opens {
            at += 1;
            continue;
        }
        // port: src/extractors/plugins/shared/regex-base.ts#opensBraceHoles@d95a9d078bc2
        let brace_holes = before(1) == Some(b'$') || (before(1) == Some(b'@') && before(2) == Some(b'$'));
        let Some(close) = close_of(text, at + 1, quote) else { return };
        keep_interpolations(&mut text[at + 1..close], brace_holes);
        at = close + 1;
    }
}

/// Where the string that begins at `from` ends. A backslash passes over the character behind it.
fn close_of(text: &[u8], mut from: usize, quote: u8) -> Option<usize> {
    while from < text.len() {
        match text[from] {
            b'\\' => from += 1,
            b if b == quote => return Some(from),
            _ => {}
        }
        from += 1;
    }
    None
}

/// The text of a string with all but what it computes as spaces.
///
// port: src/extractors/plugins/shared/regex-base.ts#keepInterpolations@75b5eb1159d0
pub fn keep_interpolations(body: &mut [u8], brace_holes: bool) {
    let mut at = 0;
    while at < body.len() {
        let next = body.get(at + 1).copied();
        let hole = match (body[at], next) {
            (b'{', next) if brace_holes && next != Some(b'{') => Some((at, b'{', b'}')),
            (b'$' | b'#', Some(b'{')) => Some((at + 1, b'{', b'}')),
            (b'\\', Some(b'(')) => Some((at + 1, b'(', b')')),
            _ => None,
        };
        let Some((from, open, close)) = hole else {
            body[at] = b' ';
            at += 1;
            continue;
        };
        let mut depth = 0;
        let end = body[from..].iter().position(|byte| {
            depth += i32::from(*byte == open) - i32::from(*byte == close);
            depth == 0
        });
        at = end.map_or(body.len(), |end| from + end + 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blanked(text: &str) -> String {
        Blanked::default().line(&Line::new(text)).to_string()
    }

    #[test]
    fn strings_and_comments_are_blanked() {
        assert_eq!(blanked(r#"a("goal", 'x') // away"#), r#"a("    ", ' ')        "#);
        assert_eq!(blanked("url(//club)"), "url(       ");
        assert_eq!(Blanked::default().strings(&Line::new("url(//club, 'x')")), "url(//club, ' ')");
        assert_eq!(blanked(r#""\"x" y"#), r#""   " y"#);
        assert_eq!(blanked("don't stop('x')"), "don't stop(' ')");
        assert_eq!(blanked(r#"a "open // x"#), r#"a "open // x"#);
        assert_eq!(blanked("'é' b"), "'  ' b");
        assert_eq!(blanked("a / b"), "a / b");
    }

    #[test]
    fn what_a_string_computes_stays() {
        assert_eq!(blanked(r#""a#{kit(1)}b""#), r#"" #{kit(1)} ""#);
        assert_eq!(blanked(r#""${a{b}c}d\(e(f)g)h{i}""#), r#""${a{b}c} \(e(f)g)    ""#);
        assert_eq!(blanked(r#"$"{a}{{b}" $@"{c}" @"{d}""#), r#"$"{a} {b}" $@"{c}" @"   ""#);
        assert_eq!(blanked(r#""a#{b"c"#), r#"" #{b"c"#);
    }

    #[test]
    fn backticks_are_strings_too() {
        let mut blanked = Blanked::default();
        assert_eq!(blanked.line_without_backticks(&Line::new("`a'b` 'c' `d")), "      ' ' `d");
        assert_eq!(blanked.line_without_backticks(&Line::new("a 'b'")), "a ' '");
    }
}
