//! The functions of a file as its lines give them, with the lines that they lie on.

use std::borrow::Cow;

use js_regex::js_regex;

use crate::signature::{grouped_params, signature};
use crate::syntax::cut_at_slashes;
use crate::text::Text;

pub struct GoFunction<'t> {
    pub name: Cow<'t, str>,
    /// It has a receiver, so no name alone calls it.
    pub is_method: bool,
    /// The names of its parameters. A blank one keeps its place.
    pub params: Vec<Cow<'t, str>>,
    /// Its parameters as they are written, with their line feeds.
    pub param_text: Cow<'t, str>,
    /// Its first and its last line, from 0.
    pub start: usize,
    pub end: usize,
}

impl GoFunction<'_> {
    /// It is handed a test: its requests are those of one.
    pub fn helps_a_test(&self) -> bool {
        js_regex!(r"\btesting\.(?:T|TB|B)\b").test(&*self.param_text)
    }
}

/// The braces that a line opens and does not close.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#braceDelta@b66b84f39e6a
// port: src/extractors/plugins/go/module-values.ts#braceDelta@d43dc6c78906
pub fn opened(line: &str) -> i32 {
    if !line.contains(['{', '}']) {
        return 0;
    }
    braces(cut_at_slashes(&without_strings(line)))
}

/// A line without its strings and characters.
pub fn without_strings(line: &str) -> Cow<'_, str> {
    if !line.contains(['"', '\'', '`']) {
        return line.into();
    }
    js_regex!(r#"(["'`])(?:\\.|(?!\1).)*\1"#, "g").replace(line, "").into()
}

/// How many more braces a text opens than it closes.
pub fn braces(text: &str) -> i32 {
    text.bytes().map(|byte| i32::from(byte == b'{') - i32::from(byte == b'}')).sum()
}

/// The function that holds a line. `functions` are those of the file in their order: none lies in another one.
pub fn function_at<'a, 't>(functions: &'a [GoFunction<'t>], row: usize) -> Option<&'a GoFunction<'t>> {
    let last = functions.partition_point(|function| function.start <= row).checked_sub(1)?;
    functions.get(last).filter(|function| row <= function.end)
}

/// The functions that begin at the start of a line.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#goFunctions@d33be71da999
pub fn functions<'t>(text: &Text<'t>) -> Vec<GoFunction<'t>> {
    let mut all = Vec::new();
    let opened = |row: usize| opened(text.raw(row));
    let mut start = 0;
    while start < text.count() {
        let Some(signature) = text.raw(start).starts_with("func").then(|| signature(text, start, None)).flatten() else {
            start += 1;
            continue;
        };
        let mut end = start + signature.breaks;
        let mut depth: i32 = (start..=end).map(opened).sum();
        while depth > 0 && end + 1 < text.count() {
            end += 1;
            depth += opened(end);
        }
        let params = grouped_params(&signature.params).into_iter().map(|param| param.name).collect();
        all.push(GoFunction { name: signature.name.clone(), is_method: signature.is_method, params, param_text: signature.param_text.clone(), start, end });
        start = end + 1;
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_function_has_its_lines() {
        let source =
            "func Kick(a, _ int,\n\tb string) {\n\tx := \"{\" // {\n\ty('\\'', `{`)\n}\nvar a = 1\nfunc (c *Club) Go(t *testing.T) { go() }\nfunc Stop() {\n";
        let told = with_text(source, |text| {
            functions(text).iter().map(|f| (f.name.to_string(), f.is_method, f.params.join(" "), f.start, f.end, f.helps_a_test())).collect::<Vec<_>>()
        });
        assert_eq!(
            told,
            [
                ("Kick".into(), false, "a _ b".into(), 0, 4, false),
                ("Go".into(), true, "t".into(), 6, 6, true),
                ("Stop".into(), false, String::new(), 7, 8, false)
            ]
        );
        let held = |row| with_text(source, |text| function_at(&functions(text), row).map(|function| function.name.to_string()));
        assert_eq!([0, 4, 5, 6, 8].map(held), [Some("Kick".into()), Some("Kick".into()), None, Some("Go".into()), Some("Stop".into())]);
    }
}
