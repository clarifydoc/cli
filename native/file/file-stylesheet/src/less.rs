//! Less.

use std::borrow::Cow;

use file_core::{brace_end, has, CallPattern, Function, ImportPattern, Line, Param, Pattern, Spec};
use js_regex::{js_regex, Match};

use crate::values::{param, source};

/// A mixin is a selector with a list of parameters. It is named without the sign before it: `.kit(@color) {` is `kit`.
// port: src/extractors/plugins/stylesheet/index.ts#lessSpec@27fce1b434a3
pub const LESS: Spec = Spec {
    functions: &[Pattern { starts: b".#", pattern: || js_regex!(r"^\s*[.#]([\w-]+)\s*\([^)]*\)\s*(?:!important\s*)?(?:when\s*\(.*\)\s*)?\{") }],
    imports: &[ImportPattern {
        pattern: Pattern { starts: b"@", pattern: || js_regex!(r#"^\s*@import\s+(?:\([\w, ]+\)\s*)?["']([^"']+)["']"#) },
        source: path,
        specifiers: |_| Vec::new(),
    }],
    calls: &[MIXIN_CALL],
    end_line: brace_end,
    param: |raw| param(raw.strip_suffix(';').unwrap_or(raw)),
    after_functions: Some(split_at_semicolons),
    top_level_calls: true,
    ..Spec::NONE
};

/// A call of a mixin is a selector that ends in a `;`: `.kit(red);`, `.clearfix;`, `#league > .kit();` (`league.kit`).
const MIXIN_CALL: CallPattern = CallPattern {
    may_be_in: |line| line.has(has::SEMICOLON) && matches!(line.first(), b'.' | b'#'),
    read: |line, code, calls| {
        let pattern = js_regex!(r"^\s*([.#][\w-]+(?:(?:\s*>\s*|\s*)[.#][\w-]+)*)\s*(?:\([^)]*\))?\s*(?:!important\s*)?;");
        let Some(names) = pattern.exec(code, 0).and_then(|found| found.span(1)).map(|span| &line.text[span]) else { return };
        let parts: Vec<&str> =
            names.split(['.', '#']).map(|part| part.trim_end_matches(|c| c == '>' || model::is_space(c))).filter(|part| !part.is_empty()).collect();
        let name = if let [name] = parts[..] { Cow::Borrowed(name) } else { parts.join(".").into() };
        calls.add(line, name, parts.last().copied().unwrap_or(""), 0);
    },
};

/// The path of an import. One without an ending is that of a Less file.
fn path<'t>(found: &Match<'t>) -> Option<Cow<'t, str>> {
    let path = found.get(1)?;
    let ends = path.ends_with(".less") || js_regex!(r"\.\w+$").test(path);
    source(if ends { path.into() } else { format!("{path}.less").into() })
}

/// The parameters of a list that has a `;` stand between those: a `,` is then part of a value.
fn split_at_semicolons<'t>(lines: &[Line<'t>], functions: &mut [Function<'t>]) {
    for function in functions {
        let line = lines[function.line as usize - 1].text;
        let list = line.split_once('(').and_then(|(_, list)| list.split_once(')')).map_or("", |(list, _)| list);
        if list.contains(';') {
            function.params = list.split(';').filter_map(param).collect::<Vec<Param>>();
        }
    }
}
