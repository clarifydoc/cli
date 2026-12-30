//! The methods that a function hands on as values, for a file without a tree: `Wrap(h.Health)`.

use file_program::{Call, Function, Param, Route};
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

/// Takes the methods that a function hands on out of its calls where they are the handlers of routes that it registers.
///
// port: src/extractors/plugins/go/index.ts#dropRouteHandlerValues@2def0c9e8709
pub fn drop_handlers(function: &mut Function, routes: &[Route]) {
    if !function.calls.iter().any(|call| call.facts().is_passed) {
        return;
    }
    let lines = function.line..=function.end_line;
    let handlers: Vec<&str> =
        routes.iter().filter(|route| lines.contains(&route.line)).filter_map(|route| route.handler.as_deref()).filter(|handler| !handler.is_empty()).collect();
    if handlers.is_empty() {
        return;
    }
    let is_handler = |name: &str| handlers.iter().any(|handler| handler.strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with('.')));
    function.calls.list.retain(|call| !call.facts().is_passed || !is_handler(&call.name));
    function.calls.forget_held();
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
    use super::{add, drop_handlers};
    use crate::testkit::with_text;
    use file_program::{Call, Function, Param, Route};

    #[test]
    fn a_method_is_handed_on() {
        let source = "\nfunc (h *Club) Go(m Match) {\n\tx, _ := f()\n\tuse(1, h.a.Kick, x.Stop, m.Run, y.Go, _.A)\n\tlen(h.Name)\n\tfmt.Print(h.Name)\n\tuse(h.a.Kick)\n}";
        with_text(source, |text| {
            let mut function = Function::new("Go", 2, 8);
            function.params = vec![Param { name: "m".into(), of: None }];
            function.calls.list = vec![Call::new("m.Run", 9, 0)];
            add(&mut function, &text.served);
            let told: Vec<_> = function.calls.iter().map(|call| (&*call.name, call.line, call.column)).collect();
            assert_eq!(told, [("m.Run", 9, 0), ("a.Kick", 4, 8), ("x.Stop", 4, 18)]);
        });
    }
    #[test]
    fn the_handler_of_a_route_is_not_handed_on() {
        let passed = |name: &'static str| {
            let mut call = Call::new(name, 3, 0);
            call.facts_mut().is_passed = true;
            call
        };
        let left = |line| {
            let mut function = Function::new("Serve", 2, 8);
            function.calls.list = vec![passed("clubs.List"), passed("List"), passed("ist"), Call::new("s.clubs.List", 3, 0)];
            drop_handlers(&mut function, &[Route { handler: Some("s.clubs.List".into()), line, ..Route::default() }, Route { line: 3, ..Route::default() }]);
            function.calls.iter().map(|call| call.name.to_string()).collect::<Vec<_>>()
        };
        assert_eq!(left(8), ["ist", "s.clubs.List"]);
        assert_eq!(left(9).len(), 4);
    }
}
