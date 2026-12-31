//! The functions of a file, and what it runs outside of them.

use crate::blocks::inline_body;
use crate::calls::{is_keyword, LineCalls};
use crate::code::Blanked;
use crate::facts::{Function, SETUP};
use crate::lines::Line;
use crate::params::params;
use crate::spec::Spec;

/// The functions that the lines declare, each with the calls of its body.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractFunctionsWithSpec@4d2cf5069d65
// port: src/extractors/plugins/shared/regex-base.ts#extractCallsFromBody@6b842b9884a6
pub fn functions<'t>(lines: &[Line<'t>], spec: &Spec, blanked: &mut Blanked) -> Vec<Function<'t>> {
    let mut functions = Vec::new();
    for (row, line) in lines.iter().enumerate() {
        if line.is_comment() {
            continue;
        }
        let named = spec.functions.iter().filter_map(|pattern| pattern.read(line)?.get(1));
        let Some(name) = named.into_iter().find(|name| !name.is_empty() && !is_keyword(name)) else { continue };
        let end = (spec.end_line)(lines, row);
        let mut calls = LineCalls::default();
        // The name as the line writes it first, which may be a part of the word that declares: `x` of `@mixin x`.
        let name_end = line.text.find(name).unwrap_or(0) + name.len();
        if let Some(from) = inline_body(line.text, name_end) {
            calls.read(spec.calls, line, (row, from), blanked);
        }
        read_calls(&mut calls, lines, row + 1..end, spec, blanked);
        let params = params(&lines[row..], name, spec.param);
        functions.push(Function { params, calls: calls.finish(), ..Function::new(name, row as u32 + 1, end as u32) });
    }
    if let Some(after) = spec.after_functions {
        after(lines, &mut functions);
    }
    functions
}

fn read_calls<'t>(calls: &mut LineCalls<'t>, lines: &[Line<'t>], rows: std::ops::Range<usize>, spec: &Spec, blanked: &mut Blanked) {
    let from = rows.start;
    for (n, line) in lines.get(from..rows.end.min(lines.len())).unwrap_or_default().iter().enumerate() {
        if !line.is_comment() {
            calls.read(spec.calls, line, (from + n, 0), blanked);
        }
    }
}

/// The calls on the lines that no function holds, as those of a function of their own. None where there is none.
///
// port: src/core/regex-extractor.ts#topLevelSetup@3eda3a35681b
pub fn setup<'t>(lines: &[Line<'t>], functions: &[Function<'t>], spec: &Spec, blanked: &mut Blanked) -> Option<Function<'t>> {
    let mut calls = LineCalls::default();
    let mut from = 0;
    // The functions stand in the order of their lines; one may lie in another.
    for function in functions {
        read_calls(&mut calls, lines, from..function.line as usize - 1, spec, blanked);
        from = from.max(function.end_line as usize);
    }
    read_calls(&mut calls, lines, from..lines.len(), spec, blanked);
    (!calls.is_empty()).then(|| Function { calls: calls.finish(), ..Function::new(SETUP, 1, 1) })
}
