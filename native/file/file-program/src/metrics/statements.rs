//! What a line of a body says first: which statement it begins, and what decides there.

use js_regex::js_regex;
use model::{is_space, is_word_byte, trim_start, LINE_ENDS};

/// What a statement does to the way through a body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    If,
    Loop,
    /// A loop whose condition stands behind its body.
    LoopBefore,
    Switch,
    Try,
    /// It leaves the function, with a value.
    Leave,
    /// It goes on somewhere else in it.
    Jump,
}

impl Kind {
    /// What stands behind it in the same block is not reached from it.
    ///
    // port: src/core/control-flow-regex.ts#isJump@c9daa7a73acd
    pub fn is_jump(self) -> bool {
        matches!(self, Kind::Leave | Kind::Jump)
    }
}

/// What has to stand behind the word of a statement.
#[derive(Debug, Clone, Copy)]
pub enum Tail {
    /// Anything.
    Any,
    /// Anything that no other sign than a line feed ends.
    Rest,
    /// Nothing, or `{`.
    Open,
    /// What decides, in brackets or not, and `{` or not.
    Head,
}

/// A statement of a language: the word that a line begins with.
#[derive(Debug, Clone, Copy)]
pub struct BlockStatement {
    pub word: &'static str,
    pub tail: Tail,
    pub kind: Kind,
    /// Whether the word stands behind the `=` of an assignment: `let goals = match shot {`.
    pub assigned: bool,
}

/// How an arm of a switch begins.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Labels {
    /// `case 1:` and `default:`.
    Words,
    /// `Some(shot) if shot.high =>`, on one line or several.
    Arrows,
}

/// The part of a line, from its first sign on, that decides what a statement does.
pub type Span = (usize, usize);

/// The statement that a line without white space around it begins, and its head. Those of the language come first.
///
// port: src/core/control-flow-regex.ts#classify@5ff72e90f1eb
pub fn statement(line: &str, own: &[BlockStatement]) -> Option<(Kind, Option<Span>)> {
    let ours = own.iter().filter_map(|statement| {
        let from = if statement.assigned { behind_assignment(line, statement.word)? } else { behind_word(line, 0, statement.word)? };
        Some((statement.kind, statement.tail, from))
    });
    ours.chain(shared(line)).find_map(|(kind, tail, from)| fits(line, from, tail).map(|head| (kind, head)))
}

/// The place behind a word that stands at a place.
fn behind_word(line: &str, at: usize, word: &str) -> Option<usize> {
    let end = at + word.len();
    (line[at..].starts_with(word) && !line.as_bytes().get(end).is_some_and(|byte| is_word_byte(*byte))).then_some(end)
}

/// The place behind a word whose value goes to a variable, a field or an element.
fn behind_assignment(line: &str, word: &str) -> Option<usize> {
    let behind = |equals: usize| behind_word(line, line.len() - trim_start(&line[equals + 1..]).len(), word);
    let declared = &line[..line.find(LINE_ENDS).unwrap_or(line.len())];
    let declares = behind_word(line, 0, "let").is_some();
    let kept = declared.match_indices('=').filter(|_| declares).find_map(|(at, _)| behind(at));
    kept.or_else(|| behind(line.len() - assigned(line)?.len()))
}

/// The rest of a line from the `=` on that gives a variable, a field or an element its value.
fn assigned(line: &str) -> Option<&str> {
    let target = line.bytes().take_while(|byte| is_word_byte(*byte) || matches!(byte, b'.' | b'[' | b']' | b'*')).count();
    if target == 0 {
        return None;
    }
    let rest = trim_start(&line[target..]);
    let rest = rest.strip_prefix(['-', '+', '*', '/', '%', '&', '|', '^']).unwrap_or(rest);
    rest.starts_with('=').then_some(rest)
}

/// The statement of the languages with braces: its kind, what has to follow, and where its word ends.
///
// port: src/extractors/shared/control-flow-defaults.ts#BRACE_STATEMENTS@ba8efa8f9e34
fn shared(line: &str) -> Option<(Kind, Tail, usize)> {
    if let Some(end) = else_if(line) {
        return Some((Kind::If, Tail::Head, end));
    }
    let end = line.bytes().position(|byte| !is_word_byte(byte)).unwrap_or(line.len());
    let (kind, tail) = match &line[..end] {
        "return" | "throw" | "raise" | "panic" => (Kind::Leave, Tail::Rest),
        "break" | "continue" => (Kind::Jump, Tail::Any),
        "if" => (Kind::If, Tail::Head),
        "while" | "until" | "for" | "foreach" => (Kind::Loop, Tail::Head),
        "loop" | "do" => (Kind::Loop, Tail::Open),
        "switch" | "match" | "select" => (Kind::Switch, Tail::Head),
        "try" => (Kind::Try, Tail::Any),
        _ => return None,
    };
    Some((kind, tail, end))
}

/// The place behind `else if`, which a `}` may stand before.
fn else_if(line: &str) -> Option<usize> {
    let rest = without_close(line).strip_prefix("else")?;
    let rest = trim_start(rest.strip_prefix(is_space)?).strip_prefix("if")?;
    (!rest.starts_with(|c: char| c.is_ascii() && is_word_byte(c as u8))).then(|| line.len() - rest.len())
}

/// A line without the `}` it begins with.
fn without_close(line: &str) -> &str {
    trim_start(line.strip_prefix('}').unwrap_or(line))
}

/// Whether a line goes on behind a word as it has to, and what stands there as its head.
fn fits(line: &str, from: usize, tail: Tail) -> Option<Option<Span>> {
    let rest = &line[from..];
    match tail {
        Tail::Any => Some(None),
        Tail::Rest => (!rest.contains(LINE_ENDS)).then_some(None),
        Tail::Open => {
            let rest = trim_start(rest);
            trim_start(rest.strip_prefix('{').unwrap_or(rest)).is_empty().then_some(None)
        }
        Tail::Head => {
            let (from, to) = head(line, from);
            (!line[from..to].contains(LINE_ENDS)).then_some(Some((from, to)))
        }
    }
}

/// What stands behind a word without the brackets around it and the brace behind it.
///
// port: src/core/control-flow-regex.ts#HEAD_TAIL@360a188fad41
// port: src/core/control-flow-regex.ts#headTailRule@28c439826cd9
// port: src/core/control-flow-regex.ts#headSpan@e6aec3cb009f
fn head(line: &str, from: usize) -> Span {
    let rest = trim_start(&line[from..]);
    let rest = trim_start(rest.strip_prefix('(').unwrap_or(rest));
    let start = line.len() - rest.len();
    let rest = rest.trim_end_matches(is_space);
    let rest = rest.strip_suffix('{').unwrap_or(rest).trim_end_matches(is_space);
    let rest = rest.strip_suffix(')').unwrap_or(rest).trim_end_matches(is_space);
    (start, start + rest.len())
}

/// The other way that a line gives to the `if` before it.
#[derive(Debug, PartialEq, Eq)]
pub enum Other {
    /// With a condition of its own.
    If(Span),
    Else,
}

// port: src/core/control-flow-regex.ts#chainElse@644922c8b350
// port: src/core/control-flow-regex.ts#elseIfHead@592c906d7ef4
// port: src/core/control-flow-regex.ts#ELSE_IF@db9c25b7a939
pub fn other(line: &str) -> Option<Other> {
    let rest = without_close(line);
    let Some(behind) = else_if(line).or_else(|| {
        let word = ["elif", "elsif"].into_iter().find_map(|word| rest.strip_prefix(word))?;
        (!word.starts_with(|c: char| c.is_ascii() && is_word_byte(c as u8))).then(|| line.len() - word.len())
    }) else {
        return rest.strip_prefix("else").and_then(|rest| fits(rest, 0, Tail::Open)).map(|_| Other::Else);
    };
    Some(Other::If(condition(line, line.len() - trim_start(&line[behind..]).len())))
}

/// The condition from a place on: to the bracket that closes the one it begins with, unless the expression goes on behind
/// that (`(a) && b`), else to the brace that opens the block. A brace in brackets opens none (`f(T{}) && b {`).
///
// port: src/core/control-flow-regex.ts#conditionSpan@69f690594cae
fn condition(line: &str, from: usize) -> Span {
    let begins = line[from..].starts_with('(');
    let mut depth = 0;
    for (at, byte) in line.bytes().enumerate().skip(from) {
        match byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => {
                depth -= 1;
                // port: src/core/control-flow-regex.ts#GOES_ON@88a24ce71c94
                let goes_on = || js_regex!(r"^\s*(?:&&|\|\||[=!]=|[<>.]|(?:and|or)\b|[-+*/%]\s)").test(&line[at + 1..]);
                if depth == 0 && byte == b')' && begins && !goes_on() {
                    return (from + 1, at);
                }
            }
            b'{' if depth <= 0 => return (from, at),
            _ => {}
        }
    }
    (from + usize::from(depth > 0 && begins), line.len())
}

/// What a line handles of what is tried before it.
#[derive(Debug, PartialEq, Eq)]
pub enum Handler {
    Catch,
    Finally,
}

// port: src/core/control-flow-regex.ts#DEFAULT_CATCH@916449d60d4d
// port: src/core/control-flow-regex.ts#DEFAULT_FINALLY@f97c129e85a5
pub fn handler(line: &str) -> Option<Handler> {
    let rest = without_close(line);
    match &rest[..rest.bytes().position(|byte| !is_word_byte(byte)).unwrap_or(rest.len())] {
        "catch" | "rescue" | "except" => Some(Handler::Catch),
        "finally" | "ensure" => Some(Handler::Finally),
        _ => None,
    }
}

/// Whether a line is the label of an arm.
///
// port: src/core/control-flow-regex.ts#switchBody@c9f0ccdfef2f
pub fn is_label(line: &str) -> bool {
    line.starts_with("default") || line.strip_prefix("case").is_some_and(|rest| rest.starts_with(is_space))
}

/// The place behind the arrow of an arm's label.
pub fn behind_arrow(line: &str) -> Option<usize> {
    line.find("=>").map(|at| at + 2)
}

/// The condition of the guard in a label.
pub fn guard(label: &str) -> Option<&str> {
    js_regex!(r"\bif\b([^]*)").first_group(label)
}

/// A condition in brackets and what it guards on the same line: `(ready) kick()`.
///
// port: src/core/control-flow-regex.ts#splitInline@d849008f0601
pub fn guarded(line: &str) -> Option<(&str, &str)> {
    let open = line.find('(')?;
    let mut depth = 0;
    let close = line.bytes().enumerate().skip(open).find_map(|(at, byte)| {
        depth += i32::from(byte == b'(') - i32::from(byte == b')');
        (depth == 0).then_some(at)
    })?;
    let tail = trim_start(&line[close + 1..]);
    let tail = trim_start(tail.strip_prefix('{').unwrap_or(tail));
    let tail = tail.trim_end_matches(is_space);
    let tail = tail.strip_suffix('}').unwrap_or(tail).trim_end_matches(is_space);
    (!tail.is_empty()).then(|| (model::trim(&line[open + 1..close]), tail))
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::each_text;
    use js_regex::JsRegex;

    const PIECES: [&str; 44] = [
        "return", "throw", "raise", "panic", "!", "break", "continue", "else", "else ", "if", "if ", "while", "until", "for", "foreach", "loop", "do",
        "switch", "match", "select", "try", " ", " ", " ", "(", ")", "{", "}", "x", "_", "9", ".", "\u{a0}", "\u{2028}", "\r", "é", "elif", "elsif", "catch",
        "ensure", "default", "case ", ":", ";",
    ];

    /// The rules of the TypeScript, one after the other.
    fn plain(line: &str) -> Option<(Kind, Option<Span>)> {
        let rules: [(&JsRegex, Kind); 12] = [
            (js_regex!(r"^select\s*\{?\s*$"), Kind::Switch),
            (js_regex!(r"^return\b(.*)$"), Kind::Leave),
            (js_regex!(r"^(?:throw|raise|panic!?)\b(.*)$"), Kind::Leave),
            (js_regex!(r"^break\b"), Kind::Jump),
            (js_regex!(r"^continue\b"), Kind::Jump),
            (js_regex!(r"^\}?\s*else\s+if\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$"), Kind::If),
            (js_regex!(r"^if\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$"), Kind::If),
            (js_regex!(r"^(?:while|until)\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$"), Kind::Loop),
            (js_regex!(r"^(?:for|foreach)\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$"), Kind::Loop),
            (js_regex!(r"^(?:loop|do)\b\s*\{?\s*$"), Kind::Loop),
            (js_regex!(r"^(?:switch|match|select)\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$"), Kind::Switch),
            (js_regex!(r"^try\b"), Kind::Try),
        ];
        rules.iter().find_map(|(rule, kind)| {
            let found = rule.exec(line, 0)?;
            Some((*kind, found.span(1).filter(|_| !kind.is_jump()).map(|head| (head.start, head.end))))
        })
    }

    const OWN: [BlockStatement; 1] = [BlockStatement { word: "select", tail: Tail::Open, kind: Kind::Switch, assigned: false }];

    #[test]
    fn a_line_begins_the_statement_that_the_patterns_find() {
        let mut found = 0;
        for len in [2, 4, 7] {
            each_text(&PIECES, len, |text| {
                let line = model::trim(text);
                let read = statement(line, &OWN);
                found += usize::from(read.is_some());
                assert_eq!(read, plain(line), "{line:?}");
            });
        }
        assert!(found > 90_000, "{found}");
        for line in ["select {", "select", "select x {", "if (a) && (b) {", "if (a", "for {"] {
            assert_eq!(statement(line, &OWN), plain(line), "{line:?}");
        }
        let own = [("@pass", Tail::Any, Kind::Jump), ("if", Tail::Open, Kind::LoopBefore)].map(|(word, tail, kind)| BlockStatement {
            word,
            tail,
            kind,
            assigned: false,
        });
        assert_eq!(statement("@pass on", &own), Some((Kind::Jump, None)));
        assert_eq!((statement("@passed", &own), statement("if {", &own)), (None, Some((Kind::LoopBefore, None))));
        assert_eq!(statement("if x {", &own), Some((Kind::If, Some((3, 4)))));
    }

    #[test]
    fn a_switch_whose_value_is_kept_is_found_behind_its_assignment() {
        let pattern = js_regex!(r"^(?:let\b.*?|[\w.[\]*]+\s*[-+*/%&|^]?)=\s*match\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$");
        let own = [BlockStatement { word: "match", tail: Tail::Head, kind: Kind::Switch, assigned: true }];
        let mut found = 0;
        for len in [3, 5, 8] {
            each_text(
                &["let", "let ", "match", "match ", "=", " = ", "a", "[", "]", "*", ".", "+", "|", " ", "(", ")", "{", "é", ":", "\r", "\u{a0}"],
                len,
                |text| {
                    let line = model::trim(text);
                    let expected = pattern.exec(line, 0).and_then(|found| found.span(1)).map(|head| (Kind::Switch, Some((head.start, head.end))));
                    found += usize::from(expected.is_some());
                    assert_eq!(statement(line, &own), expected.or_else(|| statement(line, &[])), "{line:?}");
                },
            );
        }
        assert!(found > 1_000, "{found}");
    }

    #[test]
    fn a_line_goes_on_with_an_if_as_the_patterns_say() {
        let (if_else, plain_else) = (js_regex!(r"^\}?\s*(?:else\s+if|elif|elsif)\b\s*"), js_regex!(r"^\}?\s*else\s*\{?\s*$"));
        let (catch, finally) = (js_regex!(r"^\}?\s*(?:catch|rescue|except)\b"), js_regex!(r"^\}?\s*(?:finally|ensure)\b"));
        let label = js_regex!(r"^(?:case\s+([^:]*)|default)\s*:?");
        for len in [2, 4, 6] {
            each_text(&PIECES, len, |text| {
                let line = model::trim(text);
                let expected = match if_else.exec(line, 0) {
                    Some(found) => Some(at(line, condition(line, found.end()))),
                    None => plain_else.test(line).then(|| "else".to_string()),
                };
                let read = other(line).map(|other| match other {
                    Other::If(head) => at(line, head),
                    Other::Else => "else".to_string(),
                });
                assert_eq!(read, expected, "{line:?}");
                let expected = if catch.test(line) { Some(Handler::Catch) } else { finally.test(line).then_some(Handler::Finally) };
                assert_eq!(handler(line), expected, "{line:?}");
                assert_eq!(is_label(line), label.test(line), "{line:?}");
            });
        }
    }

    fn at(line: &str, (from, to): Span) -> String {
        line[from..to].to_string()
    }

    #[test]
    fn a_condition_ends_where_its_block_begins() {
        for (line, head) in [
            ("(a) {", "a"),
            ("(a(b) || c)", "a(b) || c"),
            ("(a) && b {", "(a) && b "),
            ("(a).b == c {", "(a).b == c "),
            ("(a) kick(b && c);", "a"),
            ("(a) *b = c;", "a"),
            ("(a) * b > c {", "(a) * b > c "),
            ("a(b) && c[d] {", "a(b) && c[d] "),
            ("f(T{}) && b {", "f(T{}) && b "),
            ("(a &&", "a &&"),
            ("a) {", "a) "),
        ] {
            assert_eq!(at(line, condition(line, 0)), head, "{line}");
        }
    }

    #[test]
    fn a_condition_guards_what_stands_behind_it() {
        assert_eq!(guarded("if (a(b) > 0) return x;"), Some(("a(b) > 0", "return x;")));
        assert_eq!(guarded("if ( a ) { b; c } "), Some(("a", "b; c")));
        assert_eq!((guarded("for f(a) {"), guarded("if (a"), guarded("if a {"), guarded("x() }")), (None, None, None, None));
    }
}
