//! Functions that a class keeps in objects which describe something, and that are called through an element handed around.
//!
//! `tasks = [{ name: "convert", api: this.server.convert() }]` and later `task.api.subscribe()`: the call through the element is
//! one of what the objects hold under that key. Where they hold different values, nothing says which element runs, and each is
//! a call that may be. The element is a parameter or a local of the method, and the objects stand in fields of the class.

use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use crate::index::Index;
use crate::records::{Analysis, Call, Function};
use crate::shared::text_scan::{matching_bracket, LineStarts};

/// The names of the calls that stand under a key.
type Held<'t> = LookupMap<&'t str, Vec<&'t str>>;

/// Adds the calls through the elements to the methods of the classes. It reads the file as it is written.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#addDescriptorCalls@0b0a4f5be73b
pub fn add_descriptor_calls<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) {
    let raw = index.file.text;
    if !js_regex!(r"=\s*\[\s*\{|=\s*\{").test(raw) {
        return;
    }
    let lines = LineStarts::of(raw);
    for class in &mut analysis.classes {
        let held = held_values(raw, &lines, class.line, class.end_line, class.properties.iter().map(|field| &*field.name));
        if held.is_empty() {
            continue;
        }
        for method in &mut class.methods {
            add_calls(raw, &lines, &held, method);
        }
    }
}

fn add_calls<'t>(raw: &'t str, lines: &LineStarts, held: &Held<'t>, method: &mut Function<'t>) {
    let through = |name: &str| {
        let mut parts = name.split('.');
        let (element, key, operator) = (parts.next()?, parts.next()?, parts.next());
        let is_one = parts.next().is_none() && element != "this" && element != "super";
        let is_run = operator.is_none_or(|operator| js_regex!(r"^(?:subscribe|pipe|toPromise)$").test(operator));
        held.get(key).filter(|_| is_one && is_run).map(|values| (element.to_string(), values))
    };
    let sites: Vec<_> = method.calls.iter().filter_map(|call| through(&call.name).map(|(element, values)| (element, values, call.line))).collect();
    if sites.is_empty() {
        return;
    }
    let locals = local_names(raw, lines, method);
    for (_, values, line) in sites.into_iter().filter(|(element, ..)| locals.contains(element)) {
        let is_one = values.len() == 1;
        for name in values {
            if method.calls.iter().any(|call| call.name == *name) {
                continue;
            }
            method.calls.push(Call {
                name: (*name).into(),
                line,
                confidence: Some(if is_one { "INFERRED" } else { "AMBIGUOUS" }),
                alternative: !is_one,
                ..Call::default()
            });
        }
    }
}

/// The calls that the objects in the fields of a class hold, by the key.
fn held_values<'t, 'f>(raw: &'t str, lines: &LineStarts, line: u32, end_line: u32, fields: impl Iterator<Item = &'f str>) -> Held<'t> {
    let span = lines_of(raw, lines, line, end_line);
    let mut held = Held::new();
    for field in fields {
        let Some(start) = initializer_start(raw, field, span) else { continue };
        for object in object_literals(raw, start) {
            for (key, value) in entries(object) {
                for call in held_calls(value) {
                    let values = held.entry(key).or_default();
                    if !values.contains(&call) {
                        values.push(call);
                    }
                }
            }
        }
    }
    held
}

/// The bytes from the beginning of a line to the end of another. A line that is the last of the text is left out.
fn lines_of(raw: &str, lines: &LineStarts, first: u32, last: u32) -> (usize, usize) {
    let count = lines.line(raw.len());
    let end = (last + 1).min(count);
    (lines.start(first.max(1)).unwrap_or(0), lines.start(end).unwrap_or(raw.len()))
}

/// Where a field is given its value, inside the lines of its class.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#fieldInitializerStart@1e2f2006f955
fn initializer_start(raw: &str, field: &str, (begin, end): (usize, usize)) -> Option<usize> {
    let mut from = begin;
    while let Some(at) = raw.get(from..end).and_then(|rest| rest.find(field)).map(|at| from + at) {
        let is_inside = raw[..at].ends_with(|last: char| last.is_ascii_alphanumeric() || "_$.".contains(last));
        let given = js_regex!(r"\s*[!?]?\s*(?::[^=;\n]+)?=\s*(?!=)");
        if let Some(sign) = given.exec_at(raw, at + field.len()).filter(|_| !is_inside) {
            return Some(sign.end());
        }
        from = at + raw[at..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// Where the bracket at a place is closed, past the strings.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#closing@0badc682cc8b
fn closing(raw: &str, open: usize) -> Option<usize> {
    matching_bracket(raw, open, "\"'`")
}

/// What stands between the brackets of the object that begins here, or of each object of a list.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#objectLiterals@c9d222fbcde6
fn object_literals(raw: &str, start: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut at = start + raw[start..].len() - model::trim_start(&raw[start..]).len();
    let bytes = raw.as_bytes();
    let Some(end) = matches!(bytes.get(at), Some(b'{' | b'[')).then(|| closing(raw, at)).flatten() else { return out };
    if bytes[at] == b'{' {
        out.push(&raw[at + 1..end]);
        return out;
    }
    at += 1;
    while at < end {
        if matches!(bytes[at], b'{' | b'(' | b'[') {
            let Some(close) = closing(raw, at) else { break };
            if bytes[at] == b'{' {
                if close > end {
                    break;
                }
                out.push(&raw[at + 1..close]);
            }
            at = close;
        }
        at += 1;
    }
    out
}

/// The members of an object, each as its key and the text of its value.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#entries@b776283eac05
fn entries(body: &str) -> Vec<(&str, &str)> {
    let bytes = body.as_bytes();
    let (mut out, mut from, mut at, mut depth) = (Vec::new(), 0, 0, 0);
    while at <= bytes.len() {
        match bytes.get(at) {
            Some(quote @ (b'"' | b'\'' | b'`')) => {
                at += 1;
                while bytes.get(at).is_some_and(|inside| inside != quote) {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                // The string is not closed, and the last member ends with the text.
                at = at.min(bytes.len() - 1);
            }
            Some(b'(' | b'[' | b'{') => depth += 1,
            Some(b')' | b']' | b'}') => depth -= 1,
            Some(b',') if depth != 0 => {}
            Some(b',') | None => {
                let part = &body[from..at];
                if let Some(key) = js_regex!(r#"^\s*(?:["']([\w$-]+)["']|([A-Za-z_$][\w$]*))\s*:\s*"#).exec(part, 0) {
                    out.extend(key.first_of(1..=2).map(|name| (name, &part[key.end()..])));
                }
                from = at + 1;
            }
            Some(_) => {}
        }
        at += 1;
    }
    out
}

/// The calls of members of `this` that a value makes: the first one of a chain, or all in a function. Other values hold none.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#heldCalls@19bee59e1560
fn held_calls(value: &str) -> Vec<&str> {
    let text = trim(value);
    let is_function = js_regex!(r"^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>|^(?:async\s+)?function\b").test(text);
    if !is_function && !js_regex!(r"^this\.[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\(").test(text) {
        return Vec::new();
    }
    let calls = js_regex!(r"(?<![\w$.])this\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*\(", "g");
    let calls = calls.match_all(text).filter_map(|call| Some(&text[call.start()..call.start() + "this.".len() + call.get(1)?.len()]));
    calls.take(if is_function { usize::MAX } else { 1 }).collect()
}

/// The names that a method binds: its parameters, what it declares, and the parameters of the arrows in it.
///
// port: src/extractors/plugins/javascript/descriptor-values.ts#localNames@ea8b4db55893
fn local_names(raw: &str, lines: &LineStarts, method: &Function) -> LookupSet<String> {
    let (from, to) = lines_of(raw, lines, method.line, method.end_line);
    let body = raw.get(from..to).unwrap_or_default();
    let declared = js_regex!(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b", "g");
    let in_loop = js_regex!(r"\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\b", "g");
    let of_arrow = js_regex!(r"(?:\(\s*([A-Za-z_$][\w$]*)\s*[,)]|(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>)", "g");
    let bound = declared.match_all(body).chain(in_loop.match_all(body)).chain(of_arrow.match_all(body));
    let bound = bound.filter_map(|name| name.first_of(1..=2)).map(str::to_string);
    method.params.iter().map(|parameter| parameter.name.to_string()).chain(bound).collect()
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::records::{Class, Param, Property};
    use crate::{read, Grammar};

    /// The calls that are added to a method of a class. The method stands on the last line but one, has the parameter `task`, and
    /// makes the calls that are given.
    fn added(text: &str, fields: &[&'static str], calls: &[&'static str]) -> Vec<String> {
        let tree = read(Grammar::TypeScript, text).expect("there is a tree");
        let file = File { text, ..File::default() };
        let end_line = text.lines().count() as u32;
        let line = end_line - 1;
        let call = |name: &&'static str| Call { name: (*name).into(), line, ..Call::default() };
        let method = Function {
            params: vec![Param { name: "task".into(), ..Param::default() }],
            calls: calls.iter().map(call).collect::<Vec<_>>().into(),
            line,
            end_line: line,
            ..Function::default()
        };
        let field = |name: &&'static str| Property { name: (*name).into(), ..Property::default() };
        let class = Class { line: 1, end_line, properties: fields.iter().map(field).collect(), methods: vec![method], ..Class::default() };
        let mut analysis = Analysis { classes: vec![class], ..Analysis::default() };
        add_descriptor_calls(&Index::new(&file, &tree, "typescript", false), &mut analysis);
        let new = analysis.classes[0].methods[0].calls[calls.len()..].iter();
        new.map(|call| format!("{} {} {}{}", call.name, call.line, call.confidence.unwrap_or_default(), if call.alternative { " or" } else { "" })).collect()
    }

    #[test]
    fn the_one_value_under_a_key_is_called() {
        let text = "class Garage {\n  tasks: Task[] = [{ name: 'wash, dry', api: this.server.wash().pipe(this.a.b()) }] as const;\n  run(task) { for (const item of this.tasks) item.api(); }\n}\n";
        assert_eq!(added(text, &["tasks"], &["task.api.subscribe", "task.api"]), ["this.server.wash 3 INFERRED"]);
        assert_eq!(added(text, &["tasks"], &["item.api"]), ["this.server.wash 3 INFERRED"]);
        for call in ["this.tasks.api", "task.api.map", "task.name", "task.api.pipe.x", "other.api", "task"] {
            assert_eq!(added(text, &["tasks"], &[call]), [""; 0], "{call}");
        }
        assert_eq!(added(text, &["ask"], &["task.api"]), [""; 0]);
        assert_eq!(added(text, &["tasks"], &["task.api", "this.server.wash"]), [""; 0]);
    }

    #[test]
    fn of_several_values_each_may_be_called() {
        let text = r#"class Garage {
            tasks = [{ "on-run": (car) => this.cars.wash(car) }, wrap({ run: this.no.one() }), { run: async (car) => { this.cars.wash(car); this.cars.park(car); this.stop() } }];
            other = { run: function (car) { return this.cars.sell(car) }, plain: 12, };
            late == { run: this.cars.never() };
            go(task) { (task) }
        }
"#;
        let may = ["this.cars.wash 5 AMBIGUOUS or", "this.cars.park 5 AMBIGUOUS or", "this.cars.sell 5 AMBIGUOUS or"];
        assert_eq!(added(text, &["tasks", "other", "late"], &["task.run"]), may);
        assert_eq!(added(text, &["tasks"], &["task.on-run"]), ["this.cars.wash 5 INFERRED"]);
    }

    #[test]
    fn the_names_that_a_method_binds() {
        let text = "run(task) { const car = 1; for (let wheel of car) {} each((door, seat) => 1); car.map(part => 2); this.x => 3; (key) }\nend";
        let method = Function { line: 1, end_line: 1, ..Function::default() };
        let names = local_names(text, &LineStarts::of(text), &method);
        let asked = ["task", "car", "wheel", "door", "part", "key", "seat", "x", "end"];
        assert_eq!(asked.map(|name| names.contains(name)), [true, true, true, true, true, true, false, false, false]);
    }

    #[test]
    fn a_text_that_ends_too_early_has_what_is_whole() {
        assert_eq!(object_literals("  [{ a: 1 }, (2, { b: 3", 0), [" a: 1 "; 0]);
        assert_eq!(object_literals("[{ a: 1 }, (2, { b: 3 }), { c: 4 }]", 0), [" a: 1 ", " c: 4 "]);
        assert_eq!(entries("a: 1, b: \"open, c: 2"), [("a", "1"), ("b", "\"open, c: 2")]);
    }
}
