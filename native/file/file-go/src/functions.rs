//! The functions of a file as its lines give them, with the lines that they lie on.

use std::borrow::Cow;

use file_program::Forms;
use js_regex::js_regex;

use crate::signature::{grouped_params, signature};

pub struct GoFunction<'t> {
    #[cfg_attr(not(test), expect(dead_code, reason = "what a path given to a function reads"))]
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
    #[cfg_attr(not(test), expect(dead_code, reason = "what a path given to a function reads"))]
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
    let has_strings = line.contains(['"', '\'', '`']);
    let code = if has_strings { js_regex!(r#"(["'`])(?:\\.|(?!\1).)*\1"#, "g").replace(line, "").into() } else { Cow::Borrowed(line) };
    let code = code.split_once("//").map_or(&*code, |(before, _)| before);
    code.bytes().map(|byte| i32::from(byte == b'{') - i32::from(byte == b'}')).sum()
}

/// The functions that begin at the start of a line.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#goFunctions@d33be71da999
pub fn functions<'t>(forms: &Forms<'t>) -> Vec<GoFunction<'t>> {
    let mut all = Vec::new();
    let opened = |row: usize| opened(forms.raw[row].text);
    let mut start = 0;
    while start < forms.count() {
        let Some(signature) = forms.raw[start].text.starts_with("func").then(|| signature(forms, start, None)).flatten() else {
            start += 1;
            continue;
        };
        let mut end = start + signature.breaks;
        let mut depth: i32 = (start..=end).map(opened).sum();
        while depth > 0 && end + 1 < forms.count() {
            end += 1;
            depth += opened(end);
        }
        let params = grouped_params(&signature.params).into_iter().map(|param| param.name).collect();
        all.push(GoFunction { name: signature.name, is_method: signature.is_method, params, param_text: signature.param_text, start, end });
        start = end + 1;
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_function_has_its_lines() {
        let source =
            "func Kick(a, _ int,\n\tb string) {\n\tx := \"{\" // {\n\ty('\\'', `{`)\n}\nvar a = 1\nfunc (c *Club) Go(t *testing.T) { go() }\nfunc Stop() {\n";
        let told = with_forms(source, |forms| {
            functions(forms).iter().map(|f| (f.name.to_string(), f.is_method, f.params.join(" "), f.start, f.end, f.helps_a_test())).collect::<Vec<_>>()
        });
        assert_eq!(
            told,
            [
                ("Kick".into(), false, "a _ b".into(), 0, 4, false),
                ("Go".into(), true, "t".into(), 6, 6, true),
                ("Stop".into(), false, String::new(), 7, 8, false)
            ]
        );
    }
}
