//! Where a source writes quoted strings, patterns, comments and templates.

use std::ops::Range;

use lookup::LookupMap;

/// What a character of a source belongs to.
///
// port: src/extractors/plugins/javascript/literal-spans.ts#CODE@587b28156cf9
// port: src/extractors/plugins/javascript/literal-spans.ts#LITERAL@d5ca556e2157
// port: src/extractors/plugins/javascript/literal-spans.ts#COMMENT@3ed9c5c79c59
// port: src/extractors/plugins/javascript/literal-spans.ts#TEMPLATE_TEXT@143d5994154e
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Code,
    /// A quoted string or a pattern.
    Literal,
    Comment,
    /// The text of a template with its quotes and the `${` and `}` of its holes. It is often code itself (a query, a page), so it
    /// is no literal.
    TemplateText,
}

/// A run of the text of a template, the `${` at its end included.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextPart {
    pub from: usize,
    pub to: usize,
    /// The quote that opens the template.
    pub open: usize,
}

/// The templates of a source. The places are bytes of it.
#[derive(Default)]
pub struct TemplateSpans {
    /// In the order of the source.
    pub texts: Vec<TextPart>,
    /// By the quote that opens a template: the last byte of code before it. None is there where no code is.
    pub code_before: LookupMap<usize, usize>,
    /// By a closing bracket of the code: the one it closes.
    pub opener_of: LookupMap<usize, usize>,
    /// By byte.
    pub kinds: Vec<Part>,
}

/// The quoted strings and the patterns of a source, in its order.
#[derive(Default)]
pub struct Literals(pub Vec<Range<usize>>);

impl Literals {
    /// Whether what begins here is data of the code, and no use of what it names.
    pub fn holds(&self, at: usize) -> bool {
        stands_in(&self.0, at)
    }
}

/// Whether a byte is in one of these parts of a text, which stand in its order.
pub fn stands_in(parts: &[Range<usize>], at: usize) -> bool {
    let behind = parts.partition_point(|part| part.end <= at);
    parts.get(behind).is_some_and(|part| part.start <= at)
}

// port: src/extractors/plugins/javascript/literal-spans.ts#jsLiteralAt@8ead26903123
pub fn js_literals(source: &str) -> Literals {
    let spans = read_templates(source);
    let mut literals: Vec<Range<usize>> = Vec::new();
    let mut at = 0;
    for run in spans.kinds.chunk_by(|one, next| one == next) {
        if run[0] == Part::Literal {
            literals.push(at..at + run.len());
        }
        at += run.len();
    }
    Literals(literals)
}

/// One pass over the source.
///
// port: src/extractors/plugins/javascript/literal-spans.ts#readTemplates@cad452e42f65
// port: src/extractors/plugins/javascript/literal-spans.ts#readLiterals@613c3eb9ac14
pub fn read_templates(source: &str) -> TemplateSpans {
    let empty = TemplateSpans { kinds: vec![Part::Code; source.len()], ..TemplateSpans::default() };
    let mut reading = Reading { source: source.as_bytes(), spans: empty, last: None, at: 0, templates: Vec::new(), holes: Vec::new(), depth: 0 };
    reading.read();
    reading.spans
}

struct Reading<'s> {
    source: &'s [u8],
    spans: TemplateSpans,
    /// The last byte of code so far.
    last: Option<usize>,
    at: usize,
    /// The templates that are open.
    templates: Vec<usize>,
    /// How deep the braces are at each open hole.
    holes: Vec<i64>,
    depth: i64,
}

impl Reading<'_> {
    fn byte(&self, at: usize) -> Option<u8> {
        self.source.get(at).copied()
    }

    fn mark(&mut self, from: usize, to: usize, kind: Part) {
        self.spans.kinds[from..to].fill(kind);
    }

    fn literal(&mut self, to: usize) {
        self.mark(self.at, to, Part::Literal);
        self.at = to;
        self.last = Some(to - 1);
    }

    fn comment(&mut self, to: usize) {
        self.mark(self.at, to, Part::Comment);
        self.at = to;
    }

    fn read(&mut self) {
        let end = self.source.len();
        let mut brackets: Vec<usize> = Vec::new();
        while let Some(byte) = self.byte(self.at) {
            let at = self.at;
            match (byte, self.byte(at + 1)) {
                (b'/', Some(b'/')) => {
                    self.comment(self.source[at..].iter().position(|byte| *byte == b'\n').map_or(end, |line| at + line));
                    continue;
                }
                (b'/', Some(b'*')) => {
                    let closing = self.source[at + 2..].windows(2).position(|two| two == b"*/");
                    self.comment(closing.map_or(end, |closing| at + 2 + closing + 2));
                    continue;
                }
                (b'"' | b'\'', _) => {
                    self.literal(self.string_end(at));
                    continue;
                }
                (b'`', _) => {
                    if let Some(last) = self.last {
                        self.spans.code_before.insert(at, last);
                    }
                    self.templates.push(at);
                    self.at += 1;
                    self.template();
                    continue;
                }
                (b'/', _) if self.may_begin_pattern(at) => {
                    if let Some(end) = self.pattern_end(at) {
                        self.literal(end);
                        continue;
                    }
                }
                _ => {}
            }
            match byte {
                b'{' => self.depth += 1,
                b'}' => {
                    self.depth -= 1;
                    if self.holes.last() == Some(&self.depth) {
                        self.holes.pop();
                        self.at += 1;
                        self.template();
                        continue;
                    }
                }
                _ => {}
            }
            match byte {
                b'(' | b'[' | b'{' => brackets.push(at),
                b')' | b']' | b'}' => {
                    if let Some(open) = brackets.pop() {
                        if matches!((self.source[open], byte), (b'(', b')') | (b'[', b']') | (b'{', b'}')) {
                            self.spans.opener_of.insert(at, open);
                        }
                    }
                }
                _ => {}
            }
            if !matches!(byte, b' ' | b'\t' | b'\n' | b'\r') {
                self.last = Some(at);
            }
            self.at += 1;
        }
    }

    /// The text of a template from here, behind its quote or behind a hole, to its end or its next hole.
    fn template(&mut self) {
        let from = self.at;
        while let Some(byte) = self.byte(self.at) {
            let is_hole = byte == b'$' && self.byte(self.at + 1) == Some(b'{');
            if byte != b'`' && !is_hole {
                self.at += if byte == b'\\' { 2 } else { 1 };
                continue;
            }
            self.at += if is_hole { 2 } else { 1 };
            if let Some(&open) = self.templates.last() {
                self.spans.texts.push(TextPart { from, to: self.at, open });
            }
            // The quote or the `}` before the run is the template's too.
            self.mark(from - 1, self.at, Part::TemplateText);
            self.last = Some(self.at - 1);
            if is_hole {
                self.holes.push(self.depth);
                self.depth += 1;
            } else {
                self.templates.pop();
            }
            return;
        }
    }

    /// Behind the string that begins here. It ends with its line at the latest.
    fn string_end(&self, at: usize) -> usize {
        let mut end = at + 1;
        while let Some(byte) = self.byte(end).filter(|byte| *byte != self.source[at] && *byte != b'\n') {
            end += if byte == b'\\' { 2 } else { 1 };
        }
        self.source.len().min(end + 1)
    }

    /// Whether a `/` begins a pattern: a value is expected there, behind a sign, an opening bracket or a word.
    ///
    // port: src/extractors/plugins/javascript/literal-spans.ts#regexMayStart@5a39ccd1fdf4
    fn may_begin_pattern(&self, at: usize) -> bool {
        let before = &self.source[..at];
        // `</div>` closes an element.
        if before.last() == Some(&b'<') {
            return false;
        }
        let Some(last) = before.iter().rposition(|byte| !matches!(byte, b' ' | b'\t' | b'\r')) else { return true };
        if b"\n=(,:[!&|?{};+-*%<>~^".contains(&before[last]) {
            return true;
        }
        let word = before[..=last].iter().rev().take(10).take_while(|byte| model::is_word_byte(**byte)).count();
        let words: [&[u8]; 12] = [b"return", b"case", b"typeof", b"in", b"of", b"do", b"else", b"yield", b"await", b"void", b"delete", b"throw"];
        words.contains(&&before[last + 1 - word..=last])
    }

    /// Behind the pattern that begins here, nothing where the line holds none: it was a division.
    ///
    // port: src/extractors/plugins/javascript/literal-spans.ts#regexEnd@854eaf0ac7ad
    fn pattern_end(&self, at: usize) -> Option<usize> {
        let mut is_class = false;
        let mut end = at + 1;
        loop {
            match self.byte(end)? {
                b'\\' => end += 1,
                b'\n' => return None,
                b'[' => is_class = true,
                b']' => is_class = false,
                b'/' if !is_class => break,
                _ => {}
            }
            end += 1;
        }
        let flags = self.source[end + 1..].iter().take_while(|byte| byte.is_ascii_lowercase()).count();
        Some(end + 1 + flags)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sign per byte: `.` code, `s` literal, `c` comment, `t` template.
    fn drawn(source: &str) -> String {
        let sign = |kind: &Part| match kind {
            Part::Code => '.',
            Part::Literal => 's',
            Part::Comment => 'c',
            Part::TemplateText => 't',
        };
        read_templates(source).kinds.iter().map(sign).collect()
    }

    #[test]
    fn each_byte_has_its_kind() {
        for (source, expected) in [
            (r#"a = "b\"" + 'c'"#, "....sssss...sss"),
            ("a // b\n/* c */ d /* e", "..cccc.ccccccc...cccc"),
            ("a = 'b\nc", "....sss."),
            ("`a${ {b: '}'} }c` d", "tttt.....sss..ttt.."),
            ("a / b / c", "........."),
            ("return /[/]\\//gi.test", ".......sssssssss....."),
            ("$return / b / c", "........sssss.."),
            ("xreturn / b / c", "..............."),
            ("<b></b> / a", "..........."),
            ("(/a\nb/)", "......."),
            ("'é' / 2", "ssss...."),
        ] {
            assert_eq!(drawn(source), expected, "{source}");
        }
    }

    #[test]
    fn a_template_knows_what_stands_before_it_and_its_runs() {
        let spans = read_templates("sql /* c */ `a${f(`b`)}c` (1]");
        assert_eq!((spans.code_before.get(&12), spans.code_before.get(&18)), (Some(&2), Some(&17)));
        let run = |from, to, open| TextPart { from, to, open };
        assert_eq!(spans.texts, [run(13, 16, 12), run(19, 21, 18), run(23, 25, 12)]);
        assert_eq!((spans.opener_of.get(&21), spans.opener_of.get(&28)), (Some(&17), None));
        assert!(read_templates("`a").code_before.is_empty() && read_templates("`a").texts.is_empty());
        let literals = js_literals("'a'+/b/\"c\" d");
        assert_eq!(literals.0, [0..3, 4..10]);
        assert_eq!([0, 2, 3, 4, 9, 10, 99].map(|at| literals.holds(at)), [true, true, false, true, true, false, false]);
    }
}
