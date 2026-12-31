//! The functions of a file, from its tree or from its lines, and what the file runs outside of them.

use std::borrow::Cow;
use std::ops::Range;

use file_core::Line;
use js_regex::{escape, js_regex};
use lookup::{LookupMap, LookupSet};

use crate::attributes::attributes_above;
use crate::call::{Call, CallList};
use crate::class::Class;
use crate::flow::Flow;
use crate::forms::{blanked_text, Forms};
use crate::function::Function;
use crate::parsed::Span;
use crate::program::{Declared, Draft, Language, Program};
use crate::recorder::{calls_in, calls_of_lines, record, FoundCall};

/// The functions that a tree gives, each with what its declaration says.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractFunctionsFromParse@b68ab25ebf1c
pub fn of_tree<'t, L: Language>(forms: &Forms<'t>, program: &L::Reading<'t>, spans: Vec<Span<'t>>) -> Vec<Function<'t>> {
    spans.into_iter().map(|span| of_span::<L>(forms, program, span)).collect()
}

fn of_span<'t, L: Language>(forms: &Forms<'t>, program: &L::Reading<'t>, span: Span<'t>) -> Function<'t> {
    let row = (span.line as usize).saturating_sub(1);
    let line = forms.raw.get(row).map_or("", |line| line.text);
    let at = place_of_name(line, &span.name);
    let mut function = of_head::<L>(forms, program, row, at, span.name, span.end_line);
    function.calls = with_passed(record::<L>(span.calls), span.passed);
    function.flow = span.flow;
    mark_references::<L>(forms, &mut function);
    program.handler(&mut function);
    function
}

/// A function with what its declaration says. `at` is the place of its name in the line.
fn of_head<'t, L: Language>(forms: &Forms<'t>, program: &L::Reading<'t>, row: usize, at: Option<usize>, name: Cow<'t, str>, end_line: u32) -> Function<'t> {
    let head = program.head(row, &name, at);
    let mut function = Function::new(name, row as u32 + 1, end_line);
    function.is_exported = program.is_exported(row, &function.name);
    function.params = head.params;
    function.return_type = head.return_type;
    function.is_async = head.is_async;
    function.decorators = attributes_above::<L>(&forms.raw, row);
    function
}

/// The place of a function's name in the line that declares it.
pub fn place_of_name(line: &str, name: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(at) = line[from..].find(name).map(|at| from + at) {
        let behind = model::trim_start(&line[at + name.len()..]);
        if !line[..at].ends_with(|c| model::is_word(c) || c == '$') && behind.starts_with(['<', '(', '[']) {
            return Some(at);
        }
        from = at + line[at..].chars().next().map_or(1, char::len_utf8);
    }
    line.find(name)
}

/// The calls with each member that is handed on and not called.
///
// port: src/extractors/plugins/go/tree-sitter.ts#withPassedValues@2b67aecd08b1
fn with_passed<'t>(mut calls: CallList<'t>, passed: Vec<FoundCall<'t>>) -> CallList<'t> {
    let mut known: LookupSet<Cow<str>> = if passed.is_empty() { LookupSet::new() } else { calls.iter().map(|call| call.name.clone()).collect() };
    for value in passed {
        if known.insert(value.name.clone()) {
            let mut call = Call::new(value.name, value.line, value.column);
            call.facts_mut().is_passed = true;
            calls.push(call);
        }
    }
    calls
}

/// Marks what is stored in a parameter that is declared by reference.
///
// port: src/extractors/plugins/shared/value-flow-live.ts#markStores@a18ce030bee1
// port: src/extractors/plugins/shared/value-flow-live.ts#referenceParams@d51a4bf4e82e
// port: src/extractors/plugins/shared/regex-base.ts#signatureText@a31eaf3cff75
fn mark_references<L: Language>(forms: &Forms, function: &mut Function) {
    let is_stored = |flow: &mut Vec<Flow>, name: &str| flow.iter_mut().filter_map(Flow::stored_in).any(|cell| cell.member.is_none() && cell.name == name);
    let is_word = |name: &str| !name.is_empty() && name.bytes().all(model::is_word_byte);
    let stored: Vec<Cow<str>> =
        function.params.iter().map(|param| param.name.clone()).filter(|name| is_word(name) && is_stored(&mut function.flow, name)).collect();
    if stored.is_empty() {
        return;
    }
    let text = forms.rows(forms.text, function.line as usize - 1, function.end_line as usize);
    let text = &text[text.find(&*function.name).unwrap_or(0)..];
    let text = js_regex!(r"\{(?!\s*\})").exec(text, 0).map_or(text, |body| &text[..body.start()]);
    for name in stored {
        let reference = L::reference(&escape(&name));
        if !reference.test(text) {
            continue;
        }
        for cell in function.flow.iter_mut().filter_map(Flow::stored_in) {
            cell.into |= cell.member.is_none() && cell.name == name;
        }
    }
}

/// The functions that the lines declare, each with the calls of its body.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractFunctionsWithSpec@170c7109d5eb
pub fn of_lines<'t, L: Language>(forms: &'t Forms<'t>, program: &L::Reading<'t>) -> Vec<Function<'t>> {
    let mut functions = Vec::new();
    for (row, line) in forms.raw.iter().enumerate() {
        if line.is_comment() {
            continue;
        }
        let Some(declared) = program.declared(row) else { continue };
        functions.push(of_line::<L>(forms, program, row, declared));
    }
    functions
}

/// The function that a line declares, with all that its lines say.
pub fn of_line<'t, L: Language>(forms: &'t Forms<'t>, program: &L::Reading<'t>, row: usize, declared: Declared<'t>) -> Function<'t> {
    let end = forms.block_end(row);
    let body = program.body_column(row, declared.at + declared.name.len());
    let mut function = of_head::<L>(forms, program, row, Some(declared.at), declared.name.into(), end as u32);
    function.calls = calls_of_body::<L>(forms, body.map(|from| (row, from)), row + 1..end);
    program.handler(&mut function);
    function
}

/// The calls of a body without the ones of the functions and types that it declares.
///
// port: src/extractors/plugins/shared/regex-base.ts#callLinesOfBody@59d1451fc5d9
fn calls_of_body<'t, L: Language>(forms: &'t Forms<'t>, inline: Option<(usize, usize)>, rows: Range<usize>) -> CallList<'t> {
    let rows = rows.start..rows.end.min(forms.count()).max(rows.start);
    // The rows that hold a part of what is declared, each with its line without that part.
    let mut rest: Vec<(usize, String)> = Vec::new();
    let (mut row, mut from) = (rows.start, 0);
    while row < rows.end {
        let Some(at) = L::own_block(forms.code[row].text, from) else {
            (row, from) = (row + 1, 0);
            continue;
        };
        let end = item_end(&forms.code[..rows.end], row, at).unwrap_or_else(|| (forms.block_end(row).max(row + 1).min(rows.end), 0));
        for (held, from) in (row..=end.0.min(rows.end - 1)).zip(std::iter::once(at).chain(std::iter::repeat(0))) {
            if rest.last().is_none_or(|(last, _)| *last != held) {
                rest.push((held, forms.call_line(held).text.to_string()));
            }
            let Some((_, line)) = rest.last_mut() else { continue };
            let to = if held == end.0 { end.1 } else { line.len() };
            let blank = blanked_text(&line[from..to]);
            line.replace_range(from..to, &blank);
        }
        (row, from) = end;
    }
    let rest: Vec<(usize, Line)> = rest.into_iter().map(|(row, line)| (row, Line::new(forms.hold(line)))).collect();
    let line_at = |row: usize| rest.binary_search_by_key(&row, |(held, _)| *held).map_or_else(|_| forms.call_line(row), |at| rest[at].1);
    calls_in::<L>(&line_at, inline, rows)
}

/// The row and the place where what is declared at a place ends: behind its `}` or its `;`, or before the bracket around it.
///
// port: src/extractors/plugins/shared/regex-base.ts#itemEnd@c0b3dd75cefa
fn item_end(code: &[Line], row: usize, at: usize) -> Option<(usize, usize)> {
    let mut depth = 0;
    for (n, line) in code.iter().enumerate().skip(row) {
        let from = if n == row { at } else { 0 };
        for (place, sign) in line.text.bytes().enumerate().skip(from) {
            match sign {
                b'{' | b'(' | b'[' => depth += 1,
                b'}' | b')' | b']' if depth == 0 => return Some((n, place)),
                b'}' | b')' | b']' => {
                    depth -= 1;
                    if depth == 0 && sign == b'}' {
                        return Some((n, place + 1));
                    }
                }
                b';' if depth == 0 => return Some((n, place + 1)),
                _ => {}
            }
        }
    }
    None
}

/// The types of a file, with the functions that are methods in them.
///
// port: src/core/regex-extractor.ts#readStructure@78649d55faec
pub fn structure<'t, P: Program<'t>>(program: &P, draft: &mut Draft<'t>) {
    let before: Vec<(u32, Cow<str>)> = draft.functions.iter().map(|function| (function.line, function.name.clone())).collect();
    let extents: Vec<(u32, u32)> = draft.functions.iter().map(|function| (function.line, function.end_line)).collect();
    draft.classes = program.classes(&mut draft.functions, draft.is_parsed);
    if draft.classes.is_empty() {
        return;
    }
    if draft.is_parsed {
        adopt(draft, &extents);
    }
    // A function on the line of a method is that method, unless several stand there.
    let mut methods: LookupMap<u32, LookupSet<&str>> = LookupMap::new();
    for method in draft.classes.iter().flat_map(|class| &class.methods) {
        methods.entry(method.line).or_default().insert(&method.name);
    }
    let mut on_line: LookupMap<u32, Vec<&str>> = LookupMap::new();
    before.iter().for_each(|(line, name)| on_line.entry(*line).or_default().push(name));
    draft.functions.retain(|function| {
        let Some(names) = methods.get(&function.line) else { return true };
        let all = on_line.get(&function.line).map_or(&[][..], Vec::as_slice);
        all.len() > 1 && !names.contains(&*function.name) && all.iter().any(|name| names.contains(name))
    });
}

/// A function that lies in a type and is none of its methods yet is one from now on.
///
// port: src/core/regex-extractor.ts#adoptParsedMembers@f69e0ffd5885
fn adopt<'t>(draft: &mut Draft<'t>, extents: &[(u32, u32)]) {
    let is_nested = |function: &Function| extents.iter().any(|(line, end)| *line < function.line && function.end_line <= *end);
    let owner_of = |classes: &[Class], function: &Function| {
        let around =
            classes.iter().enumerate().filter(|(_, class)| !class.member_span_only && class.line < function.line && function.end_line <= class.end_line);
        around.fold(None, |best: Option<(usize, u32)>, (at, class)| if best.is_none_or(|(_, line)| class.line > line) { Some((at, class.line)) } else { best })
    };
    for function in std::mem::take(&mut draft.functions) {
        match owner_of(&draft.classes, &function).filter(|_| !is_nested(&function)) {
            Some((at, _)) => {
                let methods = &mut draft.classes[at].methods;
                methods.push(function);
                methods.sort_by_key(|method| method.line);
            }
            None => draft.functions.push(function),
        }
    }
}

/// The methods that are made of the lines of types, with what a tree says of the functions that they are. Those functions
/// go. Of several with one name on a line the last one counts.
///
// port: src/core/regex-extractor.ts#adoptParsedMembers@f69e0ffd5885
pub fn adopt_made<'t>(classes: &mut [Class<'t>], functions: &mut Vec<Function<'t>>) {
    let mut taken = tell_made(classes, functions, &by_place(functions)).into_iter();
    functions.retain(|_| !taken.next().unwrap_or_default());
}

/// Where the function of a line and a name stands: the last one of several.
pub type ByPlace<'t> = LookupMap<(u32, Cow<'t, str>), usize>;

/// What `adopt_made` does, and the functions stay. Gives for each whether a method is made of it.
pub fn tell_made<'t>(classes: &mut [Class<'t>], functions: &[Function<'t>], by_place: &ByPlace<'t>) -> Vec<bool> {
    let mut taken = vec![false; functions.len()];
    for method in classes.iter_mut().flat_map(|class| &mut class.methods) {
        let Some(at) = by_place.get(&(method.line, method.name.clone())) else { continue };
        taken[*at] = true;
        tell(method, &functions[*at]);
    }
    taken
}

pub fn by_place<'t>(functions: &[Function<'t>]) -> ByPlace<'t> {
    let mut out = LookupMap::new();
    for (at, function) in functions.iter().enumerate() {
        out.insert((function.line, function.name.clone()), at);
    }
    out
}

/// A method takes over what a tree says of the function that it is. A part that it had none of stands at its end.
pub fn tell<'t>(method: &mut Function<'t>, function: &Function<'t>) {
    method.calls = function.calls.clone();
    method.end_line = function.end_line;
    method.flow_last = method.flow.is_empty();
    method.flow = function.flow.clone();
    method.locals_last = method.locals.is_empty();
    method.locals = function.locals.clone();
    method.request_access = function.request_access.clone();
}

/// What the file runs outside of its functions, as a function of its own. None where it calls nothing there and `data`, the
/// lines of what it reads and writes, has none there.
///
// port: src/core/regex-extractor.ts#topLevelSetup@3eda3a35681b
pub fn setup<'t, L: Language>(forms: &Forms<'t>, draft: &Draft<'t>, outside: Option<Vec<FoundCall<'t>>>, data: &[u32]) -> Option<Function<'t>> {
    if !L::SETUP {
        return None;
    }
    let mut lines: Vec<Line> = (0..forms.count()).map(|row| forms.call_line(row)).collect();
    let spans = draft.members().map(|function| (function.line, function.end_line)).chain(draft.classes.iter().map(|class| (class.line, class.end_line)));
    for (line, end) in spans {
        let end = (end as usize).min(lines.len());
        lines[(line as usize - 1).min(end)..end].fill(Line::new(""));
    }
    let calls = outside.map_or_else(|| calls_of_lines::<L>(&lines), record::<L>);
    let runs = !calls.is_empty() || data.iter().any(|line| lines.get(*line as usize - 1).is_some_and(|line| !line.is_blank()));
    runs.then(|| Function::setup(calls))
}
