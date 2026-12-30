//! The methods that a function hands on as values, for a file without a tree: `Wrap(h.Health)`.

use file_program::{Call, Function, Param};
use js_regex::{column, js_regex};
use lookup::LookupSet;
use model::{trim, trim_start};

use crate::scan::arguments_at;
use crate::text::Code;

// port: src/extractors/plugins/go/method-values-regex.ts#VALUE_BUILTINS@df94d8162614
const BUILTINS: [&str; 33] = [
    "len", "cap", "make", "new", "delete", "copy", "clear", "close", "min", "max", "print", "println", "panic", "complex", "real", "imag", "string", "bool",
    "byte", "rune", "int", "int8", "int16", "int32", "int64", "uint", "uint8", "uint16", "uint32", "uint64", "uintptr", "float32", "float64",
];
/// Packages that only read what they are handed.
// port: src/extractors/plugins/go/method-values-regex.ts#VALUE_PACKAGES@542c5b66edfa
const PACKAGES: [&str; 5] = ["fmt", "log", "slog", "errors", "strconv"];

/// The names that a function gives a value: its receiver, its parameters, its locals.
///
// port: src/extractors/plugins/go/method-values-regex.ts#boundNames@c9d8354e1e84
fn bound<'c>(params: &'c [Param], head: &'c str, body: &'c str) -> LookupSet<&'c str> {
    let receiver = js_regex!(r"^\s*func\s*\(\s*(\w+)\s").first_group(head);
    let short = js_regex!(r"(?:^|[;{\s])([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=", "g").match_all(body);
    let stated = js_regex!(r"\bvar\s+([A-Za-z_]\w*)", "g").match_all(body);
    let locals = short.chain(stated).filter_map(|found| found.get(1)).flat_map(|names| names.split(',').map(trim));
    params.iter().map(|param| &*param.name).chain(receiver).chain(locals).filter(|name| *name != "_").collect()
}

/// Adds to the calls of a function the methods that it hands on. One that it calls as well is there already.
///
// port: src/extractors/plugins/go/method-values-regex.ts#addRegexMethodValues@5d55dbef44e8
pub fn add(function: &mut Function, code: &Code) {
    if function.line < 1 || function.end_line < function.line {
        return;
    }
    let (body, start) = code.rows(function.line as usize - 1, function.end_line as usize);
    if !body.contains('.') {
        return;
    }
    let bound = bound(&function.params, code.row(function.line as usize - 1), body);
    if bound.is_empty() {
        return;
    }
    let mut called: LookupSet<String> = function.calls.iter().map(|call| call.name.to_string()).collect();
    let mut added = Vec::new();
    for found in js_regex!(r"(?<![\w.])((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)\s*\(", "g").match_all(body) {
        let callee = found.get(1).unwrap_or_default();
        let only_reads = callee.split_once('.').map_or_else(|| BUILTINS.contains(&callee), |(package, _)| PACKAGES.contains(&package));
        if only_reads {
            continue;
        }
        for (argument, at) in arguments_at(body, found.end() - 1) {
            let written = trim(argument);
            let Some(path) = js_regex!(r"^([A-Za-z_]\w*)\.([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?(?:\.([A-Za-z_]\w*))?$").exec(written, 0) else { continue };
            if !path.get(1).is_some_and(|name| bound.contains(name)) {
                continue;
            }
            let member = written.rfind('.').unwrap_or_default();
            let name = &written[written[..member].rfind('.').map_or(0, |point| point + 1)..];
            if !called.insert(name.to_string()) {
                continue;
            }
            let at = start + at + argument.len() - trim_start(argument).len();
            let row = code.row_of(at);
            let mut call = Call::new(name.to_string(), row as u32 + 1, column(code.row(row), at - code.start_of(row)) as u32);
            call.facts_mut().is_passed = true;
            added.push(call);
        }
    }
    if !added.is_empty() {
        function.calls.list.extend(added);
        function.calls.forget_held();
    }
}

#[cfg(test)]
mod tests {
    use super::add;
    use crate::testkit::with_text;
    use crate::text::Code;
    use file_program::{Call, Function, Param};

    #[test]
    fn a_method_is_handed_on() {
        let source = "\nfunc (h *Club) Go(m Match) {\n\tx, _ := f()\n\tuse(1, h.a.Kick, x.Stop, m.Run, y.Go, _.A)\n\tlen(h.Name)\n\tfmt.Print(h.Name)\n\tuse(h.a.Kick)\n}";
        with_text(source, |text| {
            let mut function = Function::new("Go", 2, 8);
            function.params = vec![Param { name: "m".into(), of: None }];
            function.calls.list = vec![Call::new("m.Run", 9, 0)];
            add(&mut function, &Code::new(text.forms.kept.iter().map(|line| line.text.into())));
            let told: Vec<_> = function.calls.iter().map(|call| (&*call.name, call.line, call.column)).collect();
            assert_eq!(told, [("m.Run", 9, 0), ("a.Kick", 4, 8), ("x.Stop", 4, 18)]);
        });
    }
}
