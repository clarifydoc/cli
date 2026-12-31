//! What is read of Go's text without a tree: quotes, brackets, and the types that a signature gives.

use std::borrow::Cow;

use js_regex::{built, js_regex, JsRegex};
use model::{depth_of, is_space, is_word_byte, outside, split_top_level, trim, trim_end, Hidden, Split, Tail, BRACKETS};

pub use model::without_space;

/// A name of Go in a pattern: a letter that is not ASCII belongs to it too, one past U+FFFF as well.
// port: src/extractors/plugins/go/syntax.ts#GO_NAME@4ee74029d97a
pub const NAME: &str = r"[^\x00-@\[-^`{-\x7f][^\x00-/:-@\[-^`{-\x7f]*";

/// The strings and characters of Go. Between backticks a backslash is a sign like any other.
///
// port: src/extractors/plugins/go/syntax.ts#literalEnd@a264a71617a3
pub const STRINGS: Hidden = Hidden::strings("\"'`", "\"'");

/// The strings alone: a `'` is a sign like any other.
pub const TEXTS: Hidden = Hidden::strings("\"`", "\"");

/// Where the statement around the place `from` ends on a line: at its `;` or at the `}` of what it stands in, else with the
/// line.
///
// port: src/extractors/plugins/go/syntax.ts#statementEnd@9d588b0949f2
pub fn statement_end(line: &str, from: usize) -> usize {
    let mut depth = 0;
    for (at, byte) in outside(line, from.min(line.len()), STRINGS) {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b';' | b'}' if depth <= 0 => return at,
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
    }
    line.len()
}

/// A line without its comment.
///
// port: src/extractors/plugins/go/syntax.ts#stripGoComment@f7ce9494894e
pub fn without_comment(line: &str) -> &str {
    if !line.contains("//") {
        return line;
    }
    let bytes = line.as_bytes();
    let comment = outside(line, 0, STRINGS).find(|(at, byte)| *byte == b'/' && bytes.get(at + 1) == Some(&b'/'));
    comment.map_or(line, |(at, _)| &line[..at])
}

/// A line without what stands behind its first `//`, in a string as well: `line.replace(/\/\/.*$/, "")`. A `.` of JavaScript
/// matches no character that ends a line, so a `//` before a U+2028 cuts nothing.
pub fn cut_at_slashes(line: &str) -> &str {
    let Some(first) = line.find("//") else { return line };
    let ends = line[first..].char_indices().rfind(|(_, char)| matches!(char, '\n' | '\r' | '\u{2028}' | '\u{2029}'));
    let from = ends.map_or(first, |(at, _)| first + at);
    line[from..].find("//").map_or(line, |at| &line[..from + at])
}

/// A line that has no comment, with `""` for each string and character.
///
// port: src/extractors/plugins/go/syntax.ts#codeOfLine@5b32003c127d
// port: src/extractors/plugins/go/syntax.ts#blankGoLiterals@f08e8d877327
// port: src/extractors/plugins/go/syntax.ts#GO_LITERAL@52183728c65a
pub fn without_literals(line: &str) -> Cow<'_, str> {
    if !line.contains(['"', '`', '\'']) {
        return line.into();
    }
    js_regex!(r#""(?:[^"\\]|\\.)*"|`[^`]*`|'(?:[^'\\]|\\.)*'"#, "g").replace(line, "\"\"").into()
}

/// The names that the short declarations of a line bind (`a, b := …`), in their order. Of `x.a, b := …` only the last.
///
// port: src/extractors/plugins/go/syntax.ts#shortDeclNames@8ab5335ad9d7
pub fn short_declared(code: &str) -> Vec<&str> {
    let mut all = Vec::new();
    for (at, _) in code.match_indices(":=") {
        let from = all.len();
        let mut rest = trim_end(&code[..at]);
        loop {
            let head = rest.trim_end_matches(|c: char| c.is_ascii() && is_word_byte(c as u8));
            let name = &rest[head.len()..];
            if name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) || head.ends_with('.') {
                break;
            }
            all.push(name);
            let Some(before) = trim_end(head).strip_suffix(',') else { break };
            rest = trim_end(before);
        }
        all[from..].reverse();
    }
    all
}

/// A line with each string blanked that holds code: one that quotes a string of its own or writes a call of a member.
///
// port: src/extractors/plugins/go/syntax.ts#blankCodeInStrings@d9efc9fe7779
// port: src/extractors/plugins/go/syntax.ts#SELECTOR_CALL@3e7e9075503e
pub fn without_code_in_strings(line: &str) -> Cow<'_, str> {
    if !line.contains(['"', '`']) {
        return line.into();
    }
    let bytes = line.as_bytes();
    let (mut out, mut copied, mut at) = (String::new(), 0, 0);
    while at < bytes.len() {
        let byte = bytes[at];
        if byte == b'\'' {
            let rune = js_regex!(r"^'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|.)|[^\\'])'");
            // The longest one has twelve signs.
            let rest = &line[at..line.len().min(line.floor_char_boundary(at + 16))];
            at += rune.exec(rest, 0).map(|found| found.end()).filter(|end| rest[..*end].chars().all(|c| c.len_utf16() == 1)).unwrap_or(1);
            continue;
        }
        if byte != b'"' && byte != b'`' {
            at += 1;
            continue;
        }
        let mut end = at + 1;
        while end < bytes.len() && bytes[end] != byte {
            end += if byte == b'"' && bytes[end] == b'\\' { 2 } else { 1 };
        }
        let text = &line[at + 1..line.ceil_char_boundary(end.min(bytes.len()))];
        if text.contains(['"', '`']) || js_regex!(r"[A-Za-z_]\w*\s*\.\s*[A-Za-z_]\w*\s*\(").test(text) {
            out.push_str(&line[copied..=at]);
            out.push_str(&file_program::blanked_text(text));
            copied = at + 1 + text.len();
        }
        at = end + 1;
    }
    if copied == 0 {
        return line.into();
    }
    out.push_str(&line[copied..]);
    out.into()
}

/// Where the bracket ends that stands at a place. Which kinds of brackets lie between does not count.
///
// port: src/extractors/plugins/go/syntax.ts#matchingClose@dcf736587bab
pub fn closing(text: &str, open: usize) -> Option<usize> {
    model::closing(text, open, STRINGS, BRACKETS)
}

/// The members of a type that stand on one line.
///
// port: src/extractors/plugins/go/syntax.ts#splitGoStatements@084f5955060e
// port: src/extractors/plugins/go/syntax.ts#splitGoOutside@a39b5da977a2
pub fn statements(text: &str) -> Vec<&str> {
    split_top_level(text, Split { separator: ';', escapes: STRINGS.escapes, tail: Tail::Keep, ..Split::default() })
}

/// The entries of a list, without the white space around them. A comma at its end begins none.
///
// port: src/extractors/plugins/go/syntax.ts#splitGoTopLevel@f0edb3020439
pub fn entries(text: &str) -> Vec<&str> {
    split_top_level(text, Split { escapes: STRINGS.escapes, trim: true, ..Split::default() })
}

/// How many more brackets a line opens than it closes.
///
// port: src/extractors/plugins/go/syntax.ts#bracketDelta@dadbd4c00b23
pub fn bracket_delta(line: &str) -> i32 {
    outside(line, 0, STRINGS).map(|(_, byte)| depth_of(byte)).sum()
}

/// Where the value ends that begins at a place: at a line feed or a `;` outside of brackets, or where the brackets around it do.
pub fn value_end(text: &str, from: usize, by: Hidden) -> usize {
    let mut depth = 0;
    let ends = |&(_, byte): &(usize, u8)| {
        depth += depth_of(byte);
        depth < 0 || depth == 0 && matches!(byte, b'\n' | b';')
    };
    outside(text, from, by).find(ends).map_or(text.len(), |(at, _)| at)
}

/// The name of one type without its package and what it is made of. None: a list, a function, a type without a name.
///
// port: src/extractors/plugins/go/syntax.ts#goSimpleTypeName@60207b69b1de
pub fn simple_type_name(written: &str) -> Option<&str> {
    let of = trim(written);
    let of = js_regex!(r"^\*+\s*").strip_start(of);
    let of = trim(js_regex!(r"\[.*\]$", "s").exec(of, 0).map_or(of, |arguments| &of[..arguments.start()]));
    if !js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(of) {
        return None;
    }
    of.rsplit('.').next().filter(|name| !is_type_keyword(name))
}

/// Whether a word begins a type that has no name.
pub fn is_type_keyword(word: &str) -> bool {
    // port: src/extractors/plugins/go/syntax.ts#GO_TYPE_KEYWORDS@50c7595a8ca7
    const WORDS: [&str; 5] = ["struct", "interface", "map", "func", "chan"];
    WORDS.contains(&word)
}

/// Whether an entry of a list says a name before its type.
///
// port: src/extractors/plugins/go/syntax.ts#namesGoEntry@a52d5f189624
// port: src/extractors/plugins/go/syntax.ts#NAMED_ENTRY@197c6f029503
pub fn names_entry(entry: &str) -> bool {
    // Without white space there is no name with a type behind it.
    entry.contains(is_space)
        && built!(JsRegex::new(&[r"^", NAME, r"\s+\S"].concat(), "s")).test(entry)
        && !js_regex!(r"^(?:chan|func|map|struct|interface)\b").test(entry)
}

/// The types that a signature gives, one for each result. `text` is what stands behind the parameters, up to the body.
///
// port: src/extractors/plugins/go/syntax.ts#goResultTypes@b655206204b0
// port: src/extractors/plugins/go/syntax.ts#NAMED_RESULT@f2295bf67c40
pub fn result_types(text: &str) -> Vec<&str> {
    let text = trim(text);
    if text.is_empty() {
        return Vec::new();
    }
    if !text.starts_with('(') {
        return vec![text];
    }
    let Some(close) = closing(text, 0) else { return Vec::new() };
    let parts = entries(&text[1..close]);
    if !parts.iter().any(|part| names_entry(part)) {
        return parts;
    }
    // A name alone has the type that is said behind it.
    let named = built!(JsRegex::new(&[r"^", NAME, r"\s+(.+)$"].concat(), "s"));
    let mut of = "";
    let mut types: Vec<&str> = parts
        .iter()
        .rev()
        .map(|part| {
            of = named.first_group(*part).map_or(of, trim);
            of
        })
        .collect();
    types.reverse();
    types
}

/// Whether a `{` behind a text is the one of a type and begins no body.
pub fn opens_type(before: &str) -> bool {
    let before = trim_end(before);
    ["interface", "struct"].iter().any(|word| before.strip_suffix(word).is_some_and(|rest| !rest.bytes().next_back().is_some_and(is_word_byte)))
}

/// What stands between the parameters of a function and its body, and where the body begins.
///
// port: src/extractors/plugins/go/syntax.ts#goResultTextAt@a77f1a994d50
pub fn result_text(code: &str, open: usize) -> Option<(&str, Option<usize>)> {
    let from = closing(code, open)? + 1;
    let bytes = code.as_bytes();
    let (mut depth, mut at) = (0i32, from);
    while let Some(byte) = bytes.get(at) {
        match *byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            b'{' if depth == 0 => {
                if !opens_type(&code[from..at]) {
                    return Some((&code[from..at], Some(at)));
                }
                at = closing(code, at)?;
            }
            b'\n' if depth == 0 => return Some((&code[from..at], None)),
            _ => {}
        }
        at += 1;
    }
    Some((&code[from..], None))
}

/// The body of the function whose parameters begin at a place: from behind its `{` to its `}`.
///
// port: src/extractors/plugins/go/syntax.ts#goSignatureAt@0590c2b3e5a9
pub fn body_at(code: &str, open: usize) -> Option<std::ops::Range<usize>> {
    let (_, body) = result_text(code, open)?;
    let body = body?;
    Some(body + 1..closing(code, body)?)
}

/// A type as it is written, without white space, where it holds others of one type: it has none of their methods.
///
// port: src/extractors/plugins/go/syntax.ts#goContainerResult@2e9865c6f69f
pub fn container<'x>(written: &'x str) -> Option<Cow<'x, str>> {
    let of = without_space(written);
    js_regex!(r"^\*?(?:\[\d*\]|map\[|chan\b|<-chan\b)").test(&*of).then_some(of)
}

/// The method that a constant of `net/http` stands for.
///
// port: src/extractors/plugins/go/huma.ts#METHOD_CONST@0e4fe2221cb7
pub fn http_method(constant: &str) -> Option<&'static str> {
    Some(match constant {
        "MethodGet" => "GET",
        "MethodPost" => "POST",
        "MethodPut" => "PUT",
        "MethodPatch" => "PATCH",
        "MethodDelete" => "DELETE",
        "MethodHead" => "HEAD",
        "MethodOptions" => "OPTIONS",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::each_text;

    #[test]
    fn a_comment_ends_a_line_and_a_string_does_not() {
        for (line, code) in
            [("kick() // goal", "kick() "), ("\"//\" // a", "\"//\" "), ("`\\` // a", "`\\` "), (r#""\"//" '/' // a"#, r#""\"//" '/' "#), ("a / b", "a / b")]
        {
            assert_eq!(without_comment(line), code);
        }
        assert_eq!(without_literals(r#"a("x\"(", 'b', `c"`) + "open"#), r#"a("", "", "") + "open"#);
        assert_eq!(without_literals(r#"kick(`{\`, `}`)"#), r#"kick("", "")"#, "a raw string knows no escape");
        let open = format!("// The kit's card: {{{}", r#"\"a\": "#.repeat(100));
        assert_eq!(without_literals(&open), open, "nothing closes the apostrophe");
    }

    #[test]
    fn two_slashes_cut_what_goes_on_to_the_end_of_the_line() {
        for (line, code) in [
            ("kick() // goal // b", "kick() "),
            ("\"http://a\"", "\"http:"),
            ("kick() / 2", "kick() / 2"),
            ("a // b\u{2028} } c", "a // b\u{2028} } c"),
            ("a // b\u{2029}c // d", "a // b\u{2029}c "),
            ("a\u{2028}b // c", "a\u{2028}b "),
        ] {
            assert_eq!(cut_at_slashes(line), code);
        }
    }

    #[test]
    fn the_names_of_short_declarations() {
        assert_eq!(short_declared("a, b := kick(); club.c , d:=1; 1x := 2; e.f := 3; g ,\th := 4"), ["a", "b", "d", "g", "h"]);
        assert_eq!(short_declared(":= a := é := "), ["a"]);
    }

    #[test]
    fn a_string_that_holds_code_is_blanked() {
        assert_eq!(
            without_code_in_strings(r#"a("r.GET(") + "/clubs" + `"x"` + '"' + "é \" 語""#),
            r#"a("      ") + "/clubs" + `   ` + '"' + "      ""#.replace("+ \"      \"", "+ \"\u{a0}    \u{2000}\"")
        );
        assert_eq!(without_code_in_strings("\"a.b(\\"), "\"     ");
        assert_eq!(without_code_in_strings("\"club\""), "\"club\"");
    }

    #[test]
    fn brackets_are_matched_outside_of_strings() {
        assert_eq!(closing("(a[1], \")\", ')', `)`) x", 0), Some(20));
        assert_eq!((closing("(a", 0), closing("a) b", 0)), (None, None));
        assert_eq!(entries("a int, f func(b, c int), \"x,y\", "), ["a int", "f func(b, c int)", "\"x,y\""]);
        assert_eq!(statements("A int `a:\"x;y\"`; B struct{ C int; D int }"), ["A int `a:\"x;y\"`", " B struct{ C int; D int }"]);
        assert_eq!((bracket_delta("a({ [\"(\"]"), bracket_delta("}) (")), (2, -1));
    }

    #[test]
    fn the_results_of_a_signature() {
        assert_eq!(result_types(" *Club "), ["*Club"]);
        assert_eq!(result_types("(*Club, error)"), ["*Club", "error"]);
        assert_eq!(result_types("(home, away *Club, err error)"), ["*Club", "*Club", "error"]);
        assert_eq!(result_types("(chan int, func(a int) error)"), ["chan int", "func(a int) error"]);
        assert_eq!(result_types("(Ω *Club, 𝒳 int)"), ["*Club", "int"]);
        assert_eq!((result_types("(a").len(), result_types("").len()), (0, 0));
        assert_eq!(result_text("f(a) interface{} { x }", 1), Some((" interface{} ", Some(17))));
        assert_eq!(result_text("f(a)\n{", 1), Some(("", None)));
        assert_eq!(body_at("f() (a int) { x() }", 1), Some(13..18));
    }

    #[test]
    fn types_by_their_names() {
        for (written, name) in [("*pkg.Repo", Some("Repo")), (" Repo[T] ", Some("Repo")), ("[]Repo", None), ("struct", None), ("a.b.c", None)] {
            assert_eq!(simple_type_name(written), name, "{written}");
        }
        for (written, of) in
            [("[] Club", Some("[]Club")), ("map[string]*Club", Some("map[string]*Club")), ("<-chan Club", None), ("chan", Some("chan")), ("Club", None)]
        {
            assert_eq!(container(written).as_deref(), of, "{written}");
        }
    }

    #[test]
    fn a_brace_belongs_to_a_type_where_the_pattern_says_so() {
        let pattern = js_regex!(r"\b(?:interface|struct)\s*$");
        each_text(&["interface", "struct", " ", "\n", "x", "é", "."], 4, |text| assert_eq!(opens_type(text), pattern.test(text), "{text:?}"));
    }
}
