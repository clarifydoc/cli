//! Braces: how deep a line stands, and where a function on the spot begins and ends.

use js_regex::js_regex;
use lookup::LookupMap;

use super::arguments::unquoted;
use crate::text::Text;

/// How many more braces a line opens than it closes, without those in its strings.
///
// port: src/extractors/plugins/go/routes.ts#braceDelta@0b340c2dd951
pub fn brace_delta(line: &str) -> i64 {
    if !line.contains(['{', '}']) {
        return 0;
    }
    let count = |text: &str| text.bytes().map(|byte| i64::from(byte == b'{') - i64::from(byte == b'}')).sum();
    if !line.contains(['"', '`', '\'']) {
        return count(line);
    }
    count(&js_regex!(r#"(["'`])(?:\\.|(?!\1).)*\1"#, "g").replace(line, ""))
}

/// Where a line closes the block that it stands in, with so many braces open in that one.
///
// port: src/extractors/plugins/go/routes.ts#closeOf@8d353d9b0526
pub fn closing_brace(line: &str, mut open: i64) -> Option<usize> {
    for (at, byte) in unquoted(line, 0) {
        match byte {
            b'{' => open += 1,
            b'}' => {
                open -= 1;
                if open < 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// The body of a function that is written on the spot: the places behind its `{` and of its `}`, each with its line from 0
/// and in bytes of that one.
pub struct Span {
    pub begin: (usize, usize),
    pub end: (usize, usize),
}

/// Where the braces of a file end, by where they begin in its text. They are read once, for the first question.
#[derive(Default)]
pub struct Braces(Option<LookupMap<usize, usize>>);

impl Braces {
    // port: src/extractors/plugins/go/routes.ts#braceEnds@d82c11d8bbf9
    fn end_of(&mut self, open: usize, text: &Text) -> Option<usize> {
        let forms = text.forms;
        let ends = self.0.get_or_insert_with(|| {
            let (mut ends, mut opened) = (LookupMap::new(), Vec::new());
            for (row, line) in forms.code.iter().enumerate() {
                // What is open where a function of the file begins has no end.
                if !opened.is_empty() && js_regex!(r"^func\b").test(line.text) {
                    opened.clear();
                }
                let start = forms.start_of(row);
                for (at, byte) in line.text.bytes().enumerate() {
                    match byte {
                        b'{' => opened.push(start + at),
                        b'}' => {
                            if let Some(open) = opened.pop() {
                                ends.insert(open, start + at);
                            }
                        }
                        _ => {}
                    }
                }
            }
            ends
        });
        ends.get(&open).copied()
    }

    /// The first function on the spot that begins on a line or on one of the eleven below.
    ///
    // port: src/extractors/plugins/go/routes.ts#closureSpan@e018676d81c9
    pub fn function_from(&mut self, row: usize, text: &Text) -> Option<Span> {
        let begins = |row: usize| Some((row, js_regex!(r"\bfunc\s*\([^)]*\)[^{]*\{").exec(text.served.row(row), 0)?.end()));
        let (row, behind) = (row..text.count().min(row + 12)).find_map(begins)?;
        let end = self.end_of(text.forms.start_of(row) + behind - 1, text)?;
        let last = text.forms.row_of(end);
        Some(Span { begin: (row, behind), end: (last, end - text.forms.start_of(last)) })
    }
}

/// The types that the functions of a composite literal give: what stands behind a `return` in it. The literal begins at a
/// place of a line, and is read over forty lines.
///
// port: src/extractors/plugins/go/routes.ts#literalReturnTypes@94faef9b09f0
pub fn returned_types<'t>(text: &Text<'t>, row: usize, open: usize) -> Vec<&'t str> {
    let (lines, _) = text.served.rows(row, row + 40);
    let literal = &lines[open..];
    let mut depth = 0i32;
    let end = literal.bytes().position(|byte| {
        depth += i32::from(byte == b'{') - i32::from(byte == b'}');
        byte == b'}' && depth == 0
    });
    let mut types = Vec::new();
    for found in js_regex!(r"\breturn\s+&?([A-Za-z_][\w.]*)\s*\{", "g").match_all(&literal[..end.unwrap_or(literal.len())]) {
        types.extend(found.get(1).filter(|name| !types.contains(name)));
    }
    types
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn braces_in_strings_do_not_count() {
        for (line, delta) in [("a { b {", 2), ("} \"{\" '}' `{`", -1), (r#""\"{" {"#, 1), ("\" {", 1), ("a", 0)] {
            assert_eq!(brace_delta(line), delta, "{line}");
        }
        assert_eq!((closing_brace("{ } }, \"}\"", 0), closing_brace("\"}\" }", 1), closing_brace("}", i64::MAX / 2)), (Some(4), None, None));
    }

    #[test]
    fn a_function_has_a_span() {
        with_text("r.Get(\"/\",\n\tfunc(c Ctx) error { a(\"}\")\n\t\tb() },\n)\nfunc a() {\nfunc b() { }", |text| {
            let mut braces = Braces::default();
            let of = |span: Option<Span>| span.map(|span| (span.begin, span.end));
            assert_eq!(of(braces.function_from(0, text)), Some(((1, 20), (2, 6))));
            assert_eq!(of(braces.function_from(3, text)), None);
        });
    }

    #[test]
    fn a_literal_gives_types() {
        with_text(
            "h := &a.Web{New: func() C { return &m.Club{} }, All: func() C {\n\treturn\n\tm.Clubs{} }, B: func() C { return &m.Club{} } }\nreturn d{}",
            |text| {
                assert_eq!(returned_types(text, 0, 11), ["m.Club", "m.Clubs"]);
            },
        );
    }
}
