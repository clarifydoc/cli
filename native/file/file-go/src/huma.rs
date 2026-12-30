//! The operations that a file registers with Huma: `src/extractors/plugins/go/huma.ts`.
//!
//! The path of an operation stands under that of the API it is registered on, which is made elsewhere: the whole project says
//! where that is (`prefix_unresolved`), out of the servers that a file names.

use std::borrow::Cow;

use file_program::{CallList, Hole, Route, RouteFact};
use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;
use model::{split_top_level, trim, trim_start, Split, Writer};

use crate::member_effects::BINARY_OP;
use crate::routes::closure_calls;
use crate::text::Text;

/// The operations of a file, read from its lines without samples (`Text::served`), and where it serves an API.
///
// port: src/extractors/plugins/go/huma.ts#extractHumaRoutes@c1bc16d82dbe
pub fn routes<'t>(text: &Text<'t>, facts: &mut Vec<RouteFact<'t>>) -> Vec<Route<'t>> {
    let source = text.served.text;
    if !source.contains("huma") {
        return Vec::new();
    }
    let mut reading = Reading { text, source, constants: constants(source), functions: functions(source), routes: Vec::new() };
    reading.registered_operations();
    reading.registered_verbs();
    reading.servers(facts);
    reading.routes
}

/// A function of the file.
struct Function<'t> {
    at: usize,
    /// A method has its type before it: `Club.Register`.
    name: Cow<'t, str>,
}

struct Reading<'t, 'f> {
    text: &'f Text<'t>,
    source: &'t str,
    constants: LookupMap<&'t str, &'t str>,
    functions: Vec<Function<'t>>,
    routes: Vec<Route<'t>>,
}

/// An operation as a call registers it.
struct Operation<'t> {
    method: Cow<'t, str>,
    path: String,
    /// The names in the path that no constant gives.
    names: Vec<&'t str>,
    handler: &'t str,
    /// Where it begins, and the bracket that ends the call.
    at: usize,
    end: usize,
}

impl<'t> Reading<'t, '_> {
    /// `huma.Register(api, huma.Operation{…}, clubs.Show)`: whatever is called with an operation as its second argument.
    fn registered_operations(&mut self) {
        let source = self.source;
        // port: src/extractors/plugins/go/huma.ts#OPERATION_RE@d4e48c9abb0e
        for literal in js_regex!(r"&?huma\.Operation\s*\{", "g").match_all(source) {
            // What stands less than 200 signs before it: the call, with one more around the operation at most.
            let from = back(source, literal.start(), 200);
            // port: src/extractors/plugins/go/huma.ts#CALL_HEAD_RE@7d7e172378b6
            let head = js_regex!(r"([\w.]+)\s*(?:\[[^\]\n]*\]\s*)?\(\s*[\w.]+\s*,\s*(?:[\w.]+\s*\(\s*)?$");
            let Some(head) = head.exec(&source[from..literal.start()], 0) else { continue };
            let at = from + head.start();
            let Some(open) = source[at..].find('(').map(|open| at + open) else { continue };
            let Some((arguments, end)) = arguments(source, open).filter(|(arguments, _)| arguments.len() >= 3) else { continue };
            let without_address = |text: &'t str| text.strip_prefix('&').unwrap_or(text);
            let mut operation = trim(without_address(arguments[1]));
            if let Some(inner) = js_regex!(r"^[\w.]+\s*\(\s*(&?huma\.Operation\s*\{[\s\S]*\})\s*\)$").first_group(operation) {
                operation = without_address(inner);
            }
            if !js_regex!(r"^huma\.Operation\s*\{").test(operation) {
                continue;
            }
            let mut names = Vec::new();
            let path = field(operation, "Path").and_then(|written| self.path(written, &mut names));
            let (Some(method), Some(path)) = (method(operation), path.filter(|path| path.starts_with('/'))) else { continue };
            self.register(Operation { method, path, names, handler: arguments[2], at, end });
        }
    }

    /// `huma.Get(api, "/clubs/{id}", clubs.Show)`.
    fn registered_verbs(&mut self) {
        let source = self.source;
        // port: src/extractors/plugins/go/huma.ts#VERB_RE@32d4fff6f374
        for call in js_regex!(r"\bhuma\.(Get|Post|Put|Patch|Delete|Head|Options)\s*(?:\[[^\]\n]*\]\s*)?\(", "g").match_all(source) {
            let Some((arguments, end)) = arguments(source, call.end() - 1).filter(|(arguments, _)| arguments.len() >= 3) else { continue };
            let mut names = Vec::new();
            let Some(path) = self.path(arguments[1], &mut names).filter(|path| path.starts_with('/')) else { continue };
            // port: src/extractors/plugins/go/huma.ts#VERB_FUNCS@4b68ca245afe
            let method = call.get(1).unwrap_or_default().to_ascii_uppercase().into();
            self.register(Operation { method, path, names, handler: arguments[2], at: call.start(), end });
        }
    }

    fn register(&mut self, operation: Operation<'t>) {
        let handler = trim(operation.handler);
        let is_inline = js_regex!(r"^func\s*\(").test(handler);
        let function = self.functions[..self.functions.partition_point(|function| function.at <= operation.at)].last();
        let holes = function.map_or_else(Vec::new, |function| self.holes(&operation, function.at));
        self.routes.push(Route {
            method: Some(operation.method),
            // port: src/extractors/plugins/go/huma.ts#handlerOf@1d46e4241fff
            handler: Some(handler).filter(|name| !is_inline && js_regex!(r"^[\w.]+$").test(*name)).map(Cow::Borrowed),
            calls: if is_inline { self.calls_of(handler, operation.end) } else { CallList::default() },
            line: self.line(operation.at),
            // port: src/extractors/plugins/go/huma.ts#HUMA_OWNER@c8ec90ac05be
            owner: Some("huma".into()),
            registrar: function.map(|function| function.name.clone()),
            holes,
            prefix_unresolved: Some("base:huma".into()),
            path: operation.path.into(),
            ..Route::default()
        });
    }

    /// From 1.
    fn line(&self, at: usize) -> u32 {
        self.text.served.row_of(at) as u32 + 1
    }

    /// The calls of a function that is written on the spot: they are the operation's own.
    fn calls_of(&self, function: &str, end: usize) -> CallList<'t> {
        let Some(head) = js_regex!(r"^func\s*\([^)]*\)[^{]*\{").exec(function, 0) else { return CallList::default() };
        // The last one that begins before the call ends.
        let within = self.source.floor_char_boundary(end + function.len());
        let Some(at) = self.source[..within].rfind(function) else { return CallList::default() };
        let brace = at + head.end() - 1;
        let row = self.text.served.row_of(brace);
        let last = self.text.served.row_of(at + function.len() - 1);
        closure_calls(self.text, (row, brace - self.text.served.start_of(row) + 1), row + 1..last + 1)
    }

    /// The names in a path that are what the function around it is given, or what a method of that gives.
    fn holes(&self, operation: &Operation<'t>, function: usize) -> Vec<Hole<'t>> {
        let mut holes: Vec<Hole> = Vec::new();
        if operation.names.is_empty() {
            return holes;
        }
        let params = params(self.source, function);
        let param = |name: &str| params.iter().position(|param| *param == name).map(|param| param as u32);
        let before = &self.source[function..operation.at];
        for name in &operation.names {
            let hole = ["{", name, "}"].concat();
            if holes.iter().any(|known| known.hole == hole) {
                continue;
            }
            if let Some(param) = param(name) {
                // One that is set anew holds something else than the caller gives.
                if !is_set(name, before) {
                    holes.push(Hole { hole: hole.into(), param: Some(param), method: None });
                }
            } else if let Some((of, method)) = read_off(name, before) {
                if let Some(param) = param(of) {
                    holes.push(Hole { hole: hole.into(), param: Some(param), method: Some(method.into()) });
                }
            }
        }
        holes
    }

    /// The path that strings, constants and names make which are put together with `+`. A name that no constant gives is one
    /// part of the path: `/clubs/{name}/kit`.
    ///
    // port: src/extractors/plugins/go/huma.ts#pathValue@ece00cee58df
    fn path(&self, written: &'t str, names: &mut Vec<&'t str>) -> Option<String> {
        let summands = summands(written);
        if summands.is_empty() {
            return None;
        }
        let mut path = String::new();
        for summand in summands {
            if let Some(text) = self.value(summand) {
                path.push_str(text);
            } else if is_name(summand) && path.ends_with('/') {
                path.extend(["{", summand, "}"]);
                names.push(summand);
            } else {
                return None;
            }
        }
        Some(path)
    }

    /// The text that a string or a constant is.
    ///
    // port: src/extractors/plugins/go/huma.ts#stringValue@ea4cb5eaf8da
    fn value(&self, written: &'t str) -> Option<&'t str> {
        let written = trim(written);
        let text = js_regex!(r#"^"((?:[^"\\]|\\.)*)"$"#).first_group(written);
        text.or_else(|| js_regex!(r"^`([^`]*)`$").first_group(written)).or_else(|| self.constants.get(written).copied())
    }

    /// Where the file says that it serves an API, and that each path with a GET and a PUT has a PATCH too.
    fn servers(&self, facts: &mut Vec<RouteFact<'t>>) {
        let mut tell = |kind, at, data| facts.push(RouteFact { kind, line: self.line(at), owner: None, data });
        // port: src/extractors/plugins/go/huma.ts#SERVER_RE@95710ed8f263
        for server in js_regex!(r"huma\.Server\s*\{[^}]*?\bURL\s*:\s*([^,}\n]+)", "g").match_all(self.source) {
            // port: src/extractors/plugins/go/huma.ts#HUMA_SERVER_FACT@52ee007bfe0f
            tell("huma-server", server.start(), self.server(trim(server.get(1).unwrap_or_default())));
        }
        if let Some(auto) = js_regex!(r"\bautopatch\.AutoPatch\s*\(").exec(self.source, 0) {
            // port: src/extractors/plugins/go/huma.ts#HUMA_AUTOPATCH_FACT@6314b630f607
            tell("huma-autopatch", auto.start(), "null".into());
        }
    }

    /// The path of a server where the file says it, and the constant that its address ends with.
    ///
    // port: src/extractors/plugins/go/huma.ts#serverFact@7efb9e3c4869
    fn server(&self, written: &'t str) -> String {
        let parts: Vec<_> = written.split('+').map(trim).collect();
        let values: Vec<_> = parts.iter().map(|part| self.value(part)).collect();
        let all = |values: &[Option<&str>]| values.iter().copied().collect::<Option<String>>();
        // Where only the host before it is not known, the path is what stands behind.
        let behind_a_host = || all(&values[1..]).filter(|path| values[0].is_none() && path.starts_with('/'));
        let address = all(&values).or_else(behind_a_host);
        let path = address.map(|address| {
            let path = js_regex!(r"^[a-z]+:\/\/[^/]+", "i").replace(&*address, "");
            path.trim_end_matches('/').to_owned()
        });
        let mut out = Writer::default();
        out.object(|out| {
            out.key("path").text_or_null(path.as_deref());
            out.key("name").text_or_null(parts.last().copied().filter(|last| is_name(last)));
        });
        out.finish()
    }
}

fn is_name(written: &str) -> bool {
    js_regex!(r"^[A-Za-z_]\w*$").test(written)
}

/// The place `count` UTF-16 units before another one. One inside of a character is behind that.
fn back(text: &str, at: usize, count: usize) -> usize {
    let mut left = count;
    let mut from = at;
    for (place, c) in text[..at].char_indices().rev() {
        let Some(rest) = left.checked_sub(c.len_utf16()) else { break };
        (left, from) = (rest, place);
    }
    from
}

/// The functions of a file in their order.
fn functions(source: &str) -> Vec<Function<'_>> {
    let all = js_regex!(r"^func\s+(?:\(\s*\w*\s*\*?\s*(\w+)[^)]*\)\s*)?([A-Za-z_]\w*)", "gm").match_all(source);
    let named = all.filter_map(|found| {
        let name = found.get(2)?;
        Some(Function { at: found.start(), name: found.get(1).map_or(name.into(), |of| [of, ".", name].concat().into()) })
    });
    named.collect()
}

/// The names of what a function is given. One without a name is empty.
fn params(source: &str, function: usize) -> Vec<&str> {
    let head = &source[function..];
    let head = js_regex::offset_of(head, 400).map_or(head, |end| &head[..end]);
    let Some(open) = js_regex!(r"^func\s+(?:\([^)]*\)\s*)?[A-Za-z_]\w*\s*(?:\[[^\]\n]*\]\s*)?\(").exec(head, 0) else { return Vec::new() };
    let params = arguments(source, function + open.end() - 1).map_or_else(Vec::new, |(params, _)| params);
    params.into_iter().map(|param| js_regex!(r"^[A-Za-z_]\w*").exec(param, 0).map_or("", |name| name.as_str())).collect()
}

/// A name with the operator that gives it a value behind it.
fn setting(name: &str, before: &str) -> std::rc::Rc<JsRegex> {
    let pattern = [before, &js_regex::escape(name), r"\s*", BINARY_OP, "?:?=(?!=)"].concat();
    js_regex::dynamic(&pattern, "g").expect("a name is a pattern")
}

/// Whether a code gives a name another value.
fn is_set(name: &str, code: &str) -> bool {
    setting(name, r"\b").exec(code, 0).is_some()
}

/// What a name is read off where a code sets it once: `name := club().Name()` gives `club` and `Name`.
fn read_off<'t>(name: &str, code: &'t str) -> Option<(&'t str, &'t str)> {
    let pattern = setting(name, r"(?<![\w.])");
    let mut all = pattern.match_all(code);
    let set = all.next().filter(|_| all.next().is_none())?;
    let behind = trim_start(&code[set.start() + name.len()..]);
    let read = js_regex!(r"^:=\s*([A-Za-z_]\w*)\(\s*\)\.([A-Za-z_]\w*)\(\s*\)[^\S\n]*(?:\n|$)").exec(behind, 0)?;
    Some((read.get(1)?, read.get(2)?))
}

/// What stands between the `+` of a text. With a bracket outside of its strings it is one whole.
///
// port: src/extractors/plugins/go/huma.ts#splitPlus@56e9bc4796f1
fn summands(written: &str) -> Vec<&str> {
    let bytes = written.as_bytes();
    let (mut all, mut start, mut at) = (Vec::new(), 0, 0);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'"' | b'`' => at = string_end(written, at),
            b'(' | b'[' | b'{' => return vec![trim(written)],
            b'+' => {
                all.push(trim(&written[start..at]));
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    all.push(trim(&written[start..]));
    all.retain(|part| !part.is_empty());
    all
}

/// The method of an operation: a constant of `net/http` or a string.
///
// port: src/extractors/plugins/go/huma.ts#fieldMethod@a763456ff4b4
fn method(operation: &str) -> Option<Cow<'_, str>> {
    let written = field(operation, "Method")?;
    if let Some(constant) = js_regex!(r"^http\.(Method\w+)$").first_group(written) {
        // port: src/extractors/plugins/go/huma.ts#METHOD_CONST@0e4fe2221cb7
        let method = match constant {
            "MethodGet" => "GET",
            "MethodPost" => "POST",
            "MethodPut" => "PUT",
            "MethodPatch" => "PATCH",
            "MethodDelete" => "DELETE",
            "MethodHead" => "HEAD",
            "MethodOptions" => "OPTIONS",
            _ => return None,
        };
        return Some(method.into());
    }
    js_regex!(r#"^"(\w+)"$"#).first_group(written).map(|word| word.to_ascii_uppercase().into())
}

/// What a composite literal gives one of its fields.
///
// port: src/extractors/plugins/go/huma.ts#field@2208858fa687
fn field<'t>(literal: &'t str, name: &str) -> Option<&'t str> {
    let open = literal.find('{').map_or(0, |open| open + 1);
    // Without a brace at its end the TypeScript leaves out the last unit, which is half of a wide character.
    let end = literal.rfind('}').or_else(|| literal.char_indices().next_back().map(|(at, c)| if c.len_utf16() > 1 { literal.len() } else { at }));
    let written = js_regex::dynamic(&format!(r"^{name}\s*:\s*([\s\S]+)$"), "").expect("a name is a pattern");
    let fields = list(literal.get(open..end?)?);
    fields.into_iter().find_map(|field| {
        let comments = js_regex!(r"^(?:\s*\/\/[^\n]*\n)+").exec(field, 0).map_or(0, |found| found.end());
        written.first_group(trim(&field[comments..])).map(trim)
    })
}

/// The constants with a text, by their names. The first of a name counts.
///
// port: src/extractors/plugins/go/huma.ts#stringConsts@4dfebd83cabc
fn constants(source: &str) -> LookupMap<&str, &str> {
    let mut all = LookupMap::new();
    let constant = js_regex!(r#"^[^\S\r\n\u2028\u2029]*(?:const\s+)?([A-Za-z_]\w*)\s*(?:string\s*)?=\s*"((?:[^"\\]|\\.)*)"\s*$"#, "gm");
    for found in constant.match_all(source) {
        if let (Some(name), Some(text)) = (found.get(1), found.get(2)) {
            all.entry(name).or_insert(text);
        }
    }
    all
}

/// The arguments of the call whose bracket stands at a place, and where the call ends. None: it does not.
///
// port: src/extractors/plugins/go/huma.ts#callArgs@3b18581bb578
fn arguments(text: &str, open: usize) -> Option<(Vec<&str>, usize)> {
    let end = closing(text, open)?;
    Some((list(&text[open + 1..end]), end))
}

/// The bracket that closes the one at a place.
///
// port: src/extractors/plugins/go/huma.ts#matching@9eda1cf94458
fn closing(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, open);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => at = string_end(text, at),
            b'/' if bytes.get(at + 1) == Some(&b'/') => at += text[at..].find('\n')?,
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// The quotes that end the string which begins at a place, or the end of the text. A backslash passes over the sign behind it,
/// except in a raw string.
///
// port: src/extractors/plugins/go/huma.ts#skipString@4d6299439947
fn string_end(text: &str, start: usize) -> usize {
    let bytes = text.as_bytes();
    let (quote, mut at) = (bytes[start], start + 1);
    while let Some(byte) = bytes.get(at) {
        if *byte == b'\\' && quote != b'`' {
            at += 1;
        } else if *byte == quote {
            return at;
        }
        at += 1;
    }
    text.len()
}

/// The parts of a list that are not blank, without the white space around them.
///
// port: src/extractors/plugins/go/huma.ts#splitTop@10cbfee414e5
fn list(body: &str) -> Vec<&str> {
    split_top_level(body, Split { escapes: "\"'", line_comment: "//", trim: true, drop_blank: true, ..Split::default() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn read(source: &str) -> (Vec<String>, Vec<String>) {
        with_text(source, |text| {
            let mut facts = Vec::new();
            let routes = routes(text, &mut facts);
            let routes = routes.iter().map(|route| {
                let calls: String = route.calls.iter().map(|call| format!(" {}()", call.name)).collect();
                let holes: String =
                    route.holes.iter().map(|hole| format!(" {}={}{}", hole.hole, hole.param.unwrap(), hole.method.as_deref().unwrap_or_default())).collect();
                let (method, handler) = (route.method.as_deref().unwrap(), route.handler.as_deref().unwrap_or("-"));
                format!("{method} {} {handler} {} {}{holes}{calls}", route.path, route.line, route.registrar.as_deref().unwrap_or("-"))
            });
            (routes.collect(), facts.into_iter().map(|fact| format!("{} {} {}", fact.kind, fact.line, fact.data)).collect())
        })
    }

    #[test]
    fn an_operation_is_registered() {
        let text = "const base = \"/api\"\nfunc (h *Hall) Serve(api huma.API) {\n\thuma.Register(api, huma.Operation{\n\t\tMethod: http.MethodGet, Path: base + \"/clubs/{id}\",\n\t}, h.show)\n\tregister[In, Out](api, limited(huma.Operation{Path: \"/a\", Method: \"post\"}), add)\n}";
        assert_eq!(read(text).0, ["GET /api/clubs/{id} h.show 3 Hall.Serve", "POST /a add 6 Hall.Serve"]);
        assert_eq!(
            read("huma.Register(api, huma.Operation{Method: http.MethodTrace, Path: \"/a\"}, a)\nx := huma.Operation{}\nhuma.Get(api, \"a\", b)").0,
            [""; 0]
        );
    }

    #[test]
    fn a_verb_is_registered_with_a_function_on_the_spot() {
        let text = "huma.Get(api, \"/a\", func(c Ctx) (x, error) {\n\treturn find(c)\n})";
        assert_eq!(read(text).0, ["GET /a - 1 - find()"]);
    }

    #[test]
    fn a_name_in_a_path_is_what_the_function_is_given() {
        let serve = |lines: &str| read(&["func Serve[T any](api huma.API, club string, of func() Club) {\n", lines, "\n}"].concat()).0;
        assert_eq!(serve("huma.Get(api, \"/a/\" + club + \"/b/\" + club, a)"), ["GET /a/{club}/b/{club} a 2 Serve {club}=1"]);
        assert_eq!(serve("club = low(club)\nhuma.Get(api, \"/a/\" + club, a)"), ["GET /a/{club} a 3 Serve"]);
        assert_eq!(serve("name := of().Name()\nhuma.Get(api, \"/a/\" + name, a)"), ["GET /a/{name} a 3 Serve {name}=2Name"]);
        assert_eq!(serve("name := of().Name()\nname = b\nhuma.Get(api, \"/a/\" + name, a)"), ["GET /a/{name} a 4 Serve"]);
        assert_eq!(serve("huma.Get(api, \"/a\" + club, a)\nhuma.Get(api, \"/a/\" + club[1], a)"), [""; 0]);
    }

    #[test]
    fn a_server_has_a_path() {
        let text = "const base = \"/api/\"\na := huma.Server{URL: \"https://club.example/v1/\"}\nb := huma.Server{Name: x, URL: host + base}\nc := huma.Server{URL: host}\nautopatch.AutoPatch(api)";
        let facts = [
            r#"huma-server 2 {"path":"/v1","name":null}"#,
            r#"huma-server 3 {"path":"/api","name":"base"}"#,
            r#"huma-server 4 {"path":null,"name":"host"}"#,
            "huma-autopatch 5 null",
        ];
        assert_eq!(read(text).1, facts);
    }

    #[test]
    fn units_are_counted_back() {
        assert_eq!((back("abc", 2, 1), back("a😀b", 5, 1), back("a😀b", 5, 2), back("é", 2, 9)), (1, 5, 1, 0));
    }
}
