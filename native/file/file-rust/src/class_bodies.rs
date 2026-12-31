//! The types that the lines of a file declare: their names, fields and the functions in their bodies.

use file_core::{is_keyword, undecorated, Blanked, Line};
use file_program::{attributes_above, calls_of_lines, inline_body_column, of_line, Class, ClassKind, Field, Forms, Function, Program as _};
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use crate::params::{self, split_list};
use crate::program::{declared_name, is_open, Program};
use crate::Rust;

/// The name of the type that a line declares.
fn declared_type(line: &str) -> Option<(js_regex::Match<'_>, Option<ClassKind>)> {
    if !(line.contains("struct") || line.contains("enum") || line.contains("trait")) {
        return None;
    }
    let plain = js_regex!(r"(?:pub\s+)?struct\s+([A-Z]\w*)").exec(line, 0).or_else(|| js_regex!(r"(?:pub\s+)?enum\s+([A-Z]\w*)").exec(line, 0));
    match plain {
        Some(found) => Some((found, None)),
        // It is implemented only where an `impl` says so.
        None => js_regex!(r"(?:pub\s+)?trait\s+([A-Z]\w*)").exec(line, 0).map(|found| (found, Some(ClassKind::Interface))),
    }
}

// port: src/extractors/plugins/shared/regex-base.ts#extractClassesWithSpec@e15b599b7d09
// port: src/extractors/plugins/shared/regex-base.ts#linesInside@7bfbfd882266
pub fn declared<'t>(forms: &'t Forms<'t>, program: &Program<'t>, functions: &[Function<'t>]) -> Vec<Class<'t>> {
    let mut read: LookupMap<(u32, &str), &Function> = LookupMap::new();
    for function in functions {
        read.insert((function.line, &*function.name), function);
    }
    let mut classes: Vec<Class<'t>> = Vec::new();
    for (row, line) in forms.raw.iter().enumerate() {
        if line.is_comment() {
            continue;
        }
        let Some((found, kind)) = declared_type(line.text) else { continue };
        let end = forms.block_end(row);
        let mut methods: Vec<Function> = Vec::new();
        for row in row + 1..end {
            if !forms.raw[row].is_comment() {
                methods.extend(program.declared(row).map(|declared| match read.get(&(row as u32 + 1, declared.name)) {
                    // It is read already. One that the tree ends elsewhere has other names in its lines.
                    Some(known) if known.end_line as usize == forms.block_end(row) => Function { flow: Vec::new(), ..(*known).clone() },
                    _ => of_line::<Rust>(forms, program, row, declared),
                }));
            }
        }
        if methods.is_empty() && end == row + 1 {
            let open = line.text[found.start()..].find('{').map(|at| found.start() + at + 1);
            let close = open.and_then(|open| body_end(line, open));
            let close = close.unwrap_or(line.text.len());
            methods = methods_in(&line.text[..close], &forms.kept(row)[..close], row);
        }
        let open = (row..end.max(row + 1)).find(|row| forms.raw[*row].text.contains('{')).unwrap_or(row);
        classes.push(Class {
            name: found.get(1).unwrap_or_default().into(),
            decorators: attributes_above::<Rust>(&forms.raw, row),
            methods,
            fields: fields(&forms.raw[(open + 1).min(end)..end]),
            is_exported: true,
            line: row as u32 + 1,
            end_line: end as u32,
            kind,
            order: vec![("kind", "endLine")],
            ..Class::default()
        });
    }
    // A method is one of the innermost type around it. One on the line where that type begins is not in it.
    let extents: Vec<(u32, u32)> = classes.iter().map(|class| (class.line, class.end_line)).collect();
    for class in &mut classes {
        if !class.methods.is_empty() {
            let inner: Vec<_> = extents.iter().filter(|(line, end)| *line > class.line && *end <= class.end_line).collect();
            class.methods.retain(|method| !inner.iter().any(|(line, end)| *line < method.line && method.line <= *end));
        }
    }
    classes
}

/// Where the body of a type closes that opens before `from` on its own line.
///
// port: src/extractors/plugins/shared/regex-base.ts#headerLineClose@5bfa7f1b09a6
// port: src/extractors/plugins/shared/regex-base.ts#scanHeaderLine@5a00218bf3ac
fn body_end(line: &Line, from: usize) -> Option<usize> {
    let mut blanked = Blanked::default();
    let code = blanked.line(line);
    let mut depth = 0;
    let close = code.bytes().skip(from).position(|byte| {
        depth += i32::from(byte == b'{') - i32::from(byte == b'}');
        depth < 0
    });
    close.map(|at| from + at + 1)
}

/// The functions that a line declares behind its first `{`, each up to the next one; `kept` is the line without comments.
///
// port: src/extractors/plugins/shared/regex-base.ts#headerLineMethods@c8589a5037c6
pub fn methods_in<'t>(line: &'t str, kept: &'t str, row: usize) -> Vec<Function<'t>> {
    let mut starts = Vec::new();
    let mut from = line.find('{').map_or(line.len(), |open| open + 1);
    while let Some(found) = js_regex!(r"(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z_]\w*)\s*[<(]").exec(&line[from..], 0) {
        let Some(name) = found.get(1).filter(|name| !is_keyword(name)) else { break };
        starts.push((from + found.start(), name));
        from += found.end();
    }
    let ends = starts.iter().skip(1).map(|(at, _)| *at).chain([line.len()]).collect::<Vec<_>>();
    starts.into_iter().zip(ends).map(|((at, name), end)| method_of(&line[at..end], &kept[at..end], name, row as u32 + 1)).collect()
}

fn method_of<'t>(text: &'t str, kept: &'t str, name: &'t str, line: u32) -> Function<'t> {
    let mut function = Function::new(name, line, line);
    function.params = params::params_in(kept, name);
    function.return_type = params::return_type(text, 0).map(Into::into);
    function.is_async = text.contains("async ") && declared_name(text).is_some();
    function.is_exported = is_open(text);
    let behind = text.find(name).map_or(0, |at| at + name.len());
    if let Some(from) = inline_body_column(text, behind).filter(|_| !Line::new(text).is_comment()) {
        function.calls = calls_of_lines::<Rust>(&[Line::new(&text[from..])]);
        function.calls.forget_held();
        let column = js_regex::units(&text[..from]) as u32;
        for call in function.calls.iter_mut() {
            call.line = line;
            call.column += column;
        }
    }
    function
}

/// The field that a line is.
fn field(line: &str) -> Option<Field<'_>> {
    if !line.contains(':') {
        return None;
    }
    let found = js_regex!(r"^\s+(?:pub(?:\([^)]+\))?\s+)?([a-zA-Z_]\w*)\s*:\s*(.+?),?\s*$").exec(line, 0)?;
    let (name, of) = (found.get(1)?, trim(found.get(2)?));
    if of.is_empty() || of.contains(['{', '(', '=', ';']) || js_regex!(r"^\s*(?:let|const|static)\b").test(line) {
        return None;
    }
    Some(Field { name: name.into(), of: Some(undecorated(of).into()), is_public: true, ..Field::default() })
}

/// The fields of a body: what stands in no braces of its own.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractPropertiesFromBody@1be8807b0df2
fn fields<'t>(lines: &[Line<'t>]) -> Vec<Field<'t>> {
    let mut out = Vec::new();
    let mut depth = 0u32;
    for (row, line) in lines.iter().enumerate() {
        if depth == 0 {
            if let Some(mut field) = field(line.text) {
                field.decorators = attributes_above::<Rust>(lines, row);
                out.push(field);
            }
        }
        for byte in line.text.bytes() {
            match byte {
                b'{' => depth += 1,
                b'}' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    out
}

/// The fields of a struct whose body stands on the line that declares it.
///
// port: src/extractors/plugins/rust/classes.ts#readInlineFields@c12b4b44a322
pub fn fields_in<'t>(forms: &'t Forms<'t>, row: usize) -> Vec<Field<'t>> {
    let line = forms.raw[row].text;
    let (Some(open), Some(close)) = (line.find('{'), line.rfind('}')) else { return Vec::new() };
    if close <= open {
        return Vec::new();
    }
    split_list(&line[open + 1..close]).into_iter().filter_map(|text| field(forms.hold([" ", trim(text)].concat()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{with_classes, with_forms};

    #[test]
    fn a_line_declares_a_type() {
        let told = |line| declared_type(line).map(|(found, kind)| (found.get(1).unwrap().to_owned(), kind == Some(ClassKind::Interface)));
        assert_eq!(told("pub(crate) struct Club<'a> {"), Some(("Club".into(), false)));
        assert_eq!((told("enum Card { Red }"), told("pub trait Scorer {")), (Some(("Card".into(), false)), Some(("Scorer".into(), true))));
        assert_eq!((told("struct club;"), told("fn play() {")), (None, None));
    }

    #[test]
    fn the_fields_of_a_body_are_read() {
        let text = "struct Club {\n    #[serde(default)]\n    pub name: String,\n    pub(crate) kits: Vec<(u8, u8)>,\n    home: Ground,\n}\n";
        with_classes(text, |classes, _| {
            let fields: Vec<_> = classes[0].fields.iter().map(|field| (&*field.name, field.of.as_deref(), field.decorators.len())).collect();
            // A type with a bracket is none of the shape.
            assert_eq!(fields, [("name", Some("String"), 1), ("home", Some("Ground"), 0)]);
        });
    }

    #[test]
    fn a_body_on_one_line_has_fields_and_functions() {
        with_forms("struct Kit { size: u8, of: Club }", |forms| {
            let fields = fields_in(forms, 0);
            assert_eq!(fields.iter().map(|field| (&*field.name, field.of.as_deref())).collect::<Vec<_>>(), [("size", Some("u8")), ("of", Some("Club"))]);
        });
        let line = "impl Kit { fn wash(&self) { self.go(); } pub async fn wear(&self, by: Player) -> u8 { by.on() } }";
        let methods = methods_in(line, line, 4);
        assert_eq!(
            methods.iter().map(|of| (&*of.name, of.line, of.is_async, of.is_exported, of.calls.len())).collect::<Vec<_>>(),
            [("wash", 5, false, false, 1), ("wear", 5, true, true, 1)]
        );
        assert_eq!(methods[1].params[0].of.as_deref(), Some("Player"));
    }

    #[test]
    fn a_method_belongs_to_the_innermost_type() {
        // The first type is not closed before the end.
        let text = "enum League {\n    Cup,\nfn play() { struct Kit {\n    size: u8,\n    }\n}\nstruct Bay {\n    fn wash() {}\n}\n}\n";
        with_forms(text, |forms| {
            let program = Program::new(file_program::Texts { forms, written: forms, text }, &file_core::File { text, ..file_core::File::default() });
            let told = |class: &Class| format!("{} {}", class.name, class.methods.iter().map(|method| &*method.name).collect::<Vec<_>>().join(","));
            assert_eq!(declared(forms, &program, &[]).iter().map(told).collect::<Vec<_>>(), ["League play", "Kit ", "Bay wash"]);
            // A function that is read already is taken as it is, if it ends where its lines do.
            let read = |end_line| Function { returns_text: Some("read".into()), ..Function::new("wash", 8, end_line) };
            let taken = |end_line| declared(forms, &program, &[read(end_line)])[2].methods[0].returns_text.is_some();
            assert_eq!((taken(8), taken(9)), (true, false));
        });
    }

    #[test]
    fn the_function_of_a_trait_is_its_method() {
        let text = "pub trait Scorer {\n    fn score(&self) -> u8;\n    fn rest(&self) {\n        self.score();\n    }\n}\n";
        with_classes(text, |classes, _| {
            assert_eq!(classes[0].methods.iter().map(|method| (&*method.name, method.line)).collect::<Vec<_>>(), [("score", 2), ("rest", 3)]);
        });
    }
}
