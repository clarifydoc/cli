//! The functions that make a request of what they are given, and the calls that give them its address:
//! `NewRequest(ctx, setting.LocalURL+"api/club", "POST")`. A later pass joins the two, call by call.

use std::borrow::Cow;
use std::cell::LazyCell;

use file_core::is_http_verb;
use file_program::{DataSource, PathCall};
use js_regex::{column, dynamic, js_regex, Match};
use lookup::{LookupMap, LookupSet};

use crate::functions::{function_at, GoFunction};
use crate::imports::imports;
use crate::module_values::terms;
use crate::mq_destinations::{arguments, arguments_at};
use crate::scope::{is_name, string_literal};
use crate::syntax::http_method;
use crate::text::Text;

/// The packages whose calls take no address of the project.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#STDLIB@56cc3d59a15b
#[rustfmt::skip]
const LIBRARY: [&str; 31] = [
    "fmt", "strings", "strconv", "errors", "log", "slog", "url", "json", "time", "os", "filepath", "path", "context", "bytes", "io", "sort", "sync",
    "http", "regexp", "utf8", "unicode", "math", "reflect", "base64", "hex", "atomic", "runtime", "httptest", "assert", "require", "util",
];

// port: src/extractors/plugins/go/path-arg-calls.ts#KEYWORDS@2f846f3c1c2a
#[rustfmt::skip]
const KEYWORDS: [&str; 27] = [
    "if", "for", "switch", "func", "return", "go", "defer", "select", "case", "make", "new", "len", "cap", "append", "panic", "recover", "copy",
    "delete", "string", "int", "int64", "byte", "rune", "float64", "error", "bool", "any",
];

/// The name of a parameter that is given an address.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#URL_PARAM@b3e1451abb84
fn names_an_address(name: &str) -> bool {
    js_regex!(r"url|uri|path|endpoint|link", "i").test(name)
}

/// The method that an argument says: `"GET"`, `http.MethodGet`.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#VERB_LITERAL@857f6eb4496b
fn method(argument: &str) -> Option<Cow<'_, str>> {
    let word = argument.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')).filter(|word| is_http_verb(word));
    word.or_else(|| http_method(argument.strip_prefix("http.")?)).map(Cow::Borrowed)
}

/// Whether the request that a line builds is handed to a router later in its function (`router.ServeHTTP(recorder, request)`),
/// so that a route answers it.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#servedInProcess@368604d618f3
pub fn is_served(text: &Text, row: usize, functions: &[GoFunction]) -> bool {
    let name = js_regex!(r"\b([A-Za-z_]\w*)\s*(?:,\s*[A-Za-z_]\w*\s*)?:?=\s*(?:http|httptest)\.NewRequest").first_group(text.raw(row));
    let Some((name, function)) = name.zip(function_at(functions, row)) else { return false };
    let mut serves = None;
    (row + 1..=function.end).map(|row| text.raw(row)).filter(|line| line.contains(".ServeHTTP")).any(|line| {
        serves
            .get_or_insert_with(|| dynamic(&[r"\.ServeHTTP\s*\(\s*(?:[^,()]|\([^()]*\))+,\s*", name, r"\s*\)"].concat(), "").expect("a name is a pattern"))
            .test(line)
    })
}

/// The text of `fmt.Sprintf("clubs/%d", id)`, with the text of its argument for each verb, and for each part of a format that is
/// no literal (`base+"/clubs/%d"`). None for any other value.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#sprintfText@f2dad0d3e832
// port: src/extractors/plugins/go/path-arg-calls.ts#FORMAT_VERB@321c8131ad85
pub fn formatted(value: &str, text: &dyn Fn(&str) -> String) -> Option<String> {
    let call = value.starts_with("fmt.").then(|| js_regex!(r"^fmt\.Sprintf\s*\(").exec(value, 0)).flatten()?;
    let given = arguments(&value[call.end()..]);
    let format = terms(given.first()?);
    if !format.iter().any(|part| string_literal(part).is_some()) {
        return None;
    }
    let mut next = 1;
    let mut filled = |verb: &Match| {
        if verb.as_str() == "%%" {
            return "%".to_owned();
        }
        // `*` is a width that takes an argument of its own; `[2]` says which argument comes next.
        for flag in js_regex!(r"\*|\[(\d+)\]", "g").match_all(verb.get(1).unwrap_or_default()) {
            // One of a number that no call has names nothing.
            next = flag.get(1).map_or(next + 1, |at| at.parse().unwrap_or(usize::MAX / 2));
        }
        next += 1;
        given.get(next - 1).filter(|argument| !argument.is_empty()).map_or_else(|| "{}".to_owned(), |argument| text(argument))
    };
    let mut all = String::new();
    for part in format {
        match string_literal(part) {
            Some(literal) => all.push_str(&js_regex!(r"%(?:%|((?:[-+# 0-9.*]|\[\d+\])*)[A-Za-z])", "g").replace_with(literal, &mut filled)),
            None => all.push_str(&text(part)),
        }
    }
    Some(all)
}

/// The text of an address with a hole for each name in it: `"/clubs/" + id`, `fmt.Sprintf("clubs/%d", id)`. A local variable
/// stands for what it holds. None for any other value.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#renderUrl@a1f547c988f5
fn address<'t>(value: &'t str, locals: &LookupMap<&'t str, Cow<'t, str>>) -> Option<Cow<'t, str>> {
    let hole = |name: &str| ["${", name, "}"].concat();
    let mut all = Cow::Borrowed("");
    for term in terms(value) {
        if let Some(text) = string_literal(term) {
            all += text;
        } else if let Some(text) = formatted(term, &|name| if is_name(name) { hole(name) } else { "{}".to_string() }) {
            all.to_mut().push_str(&text);
        } else if js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(term) {
            match locals.get(term) {
                Some(text) => all.to_mut().push_str(text),
                None => all.to_mut().push_str(&hole(term)),
            }
        } else {
            return None;
        }
    }
    Some(all)
}

/// Whether a text is a path or an address: `/clubs`, `api/clubs`, `${base}/clubs`.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#URLISH@c43d12b28a7f
// port: src/extractors/plugins/go/path-arg-calls.ts#MIME@b1b7da1b6246
fn is_address(text: &str) -> bool {
    text.contains('/')
        && js_regex!(r"^(?:\/|\$\{|https?:\/\/|[\w.-]+\/)\S*$").test(text)
        && !js_regex!(r"^[a-z]+\/[a-z0-9.+-]+$", "i").test(text)
        && js_regex!(r"\$\{[^}]*\}", "g").replace(text, "").contains('/')
}

/// Whether an address is longer than one that is put together from what one name is given again and again may be.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#LONGEST_ADDRESS@e1a96adfc545
pub fn is_too_long(address: &str) -> bool {
    const LONGEST_ADDRESS: usize = 2000;
    address.len() > LONGEST_ADDRESS && address.encode_utf16().count() > LONGEST_ADDRESS
}

/// The calls that are given an address.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#extractGoPathArgCalls@b68f617dac29
pub fn calls<'t>(text: &Text<'t>, functions: &[GoFunction<'t>]) -> Vec<PathCall<'t>> {
    let packages = LazyCell::new(|| imports(text).into_iter().flat_map(|import| import.specifiers).collect::<LookupSet<_>>());
    let is_library = |name: &str| LIBRARY.contains(&name) || !packages.contains(name);
    let mut all = Vec::new();
    for function in functions {
        let is_param = |name: &str| function.params.iter().any(|param| param == name);
        // The addresses that the function has put together so far.
        let mut locals = LookupMap::new();
        for row in function.start + 1..=function.end {
            let line = text.cut.row(row);
            if let Some(given) = line.contains('=').then(|| js_regex!(r"^\s*(?:var\s+)?([A-Za-z_]\w*)\s*:?=\s*(.+?)\s*$").exec(line, 0)).flatten() {
                let name = given.get(1).unwrap_or_default();
                if !is_param(name) {
                    match address(given.get(2).unwrap_or_default(), &locals).filter(|value| value.contains('/') && !is_too_long(value)) {
                        Some(value) => locals.insert(name, value),
                        None => locals.remove(name),
                    };
                }
            }
            for found in js_regex!(r"(?<![\w.])(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)\s*\(", "g").match_all(line) {
                let (receiver, callee) = (found.get(1), found.get(2).unwrap_or_default());
                if KEYWORDS.contains(&callee) || receiver.is_some_and(is_library) {
                    continue;
                }
                let mut call = PathCall { callee: callee.into(), receiver: receiver.map(Cow::Borrowed), line: row as u32 + 1, ..PathCall::default() };
                let mut has_address = false;
                for argument in arguments_at(text.forms, row, found.end() - 1) {
                    let method = method(argument);
                    let name = is_name(argument).then_some(argument);
                    let value = match &method {
                        Some(_) => method.clone(),
                        None if name.is_some_and(|name| !locals.contains_key(name)) => None,
                        None => address(argument, &locals),
                    };
                    let name = name.filter(|_| value.is_none());
                    has_address |= value.as_deref().is_some_and(is_address) || name.is_some_and(|name| is_param(name) && names_an_address(name));
                    call.method = method.or(call.method);
                    call.arguments.push(value);
                    call.argument_names.push(name.map(Cow::Borrowed));
                }
                if has_address {
                    all.push(call);
                }
            }
        }
    }
    let named = named_calls(text, functions, &all);
    all.extend(named);
    all
}

/// The calls that give a function a text for a part of the address that it makes: `kick(ctx, "pre-match")` of one that hands
/// on `fmt.Sprintf("api/%s", name)`.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#literalFactorySites@e79147987a83
fn named_calls<'t>(text: &Text<'t>, functions: &[GoFunction<'t>], calls: &[PathCall<'t>]) -> Vec<PathCall<'t>> {
    // The parameters of each function that stand in an address.
    let mut parts: LookupMap<&str, Vec<usize>> = LookupMap::new();
    for call in calls {
        let row = call.line as usize - 1;
        let Some(function) = function_at(functions, row).filter(|function| !function.is_method) else { continue };
        for argument in call.arguments.iter().flatten() {
            for hole in js_regex!(r"\$\{([A-Za-z_]\w*)\}", "g").match_all(&**argument) {
                if let Some(place) = function.params.iter().position(|param| Some(&**param) == hole.get(1)) {
                    parts.entry(&function.name).or_default().push(place);
                }
            }
        }
    }
    let mut all = Vec::new();
    if parts.is_empty() {
        return all;
    }
    let told: LookupSet<(u32, &str)> = calls.iter().map(|call| (call.line, &*call.callee)).collect();
    for row in 0..text.count() {
        let line = text.cut.row(row);
        for found in js_regex!(r"(?<![\w.])([A-Za-z_]\w*)\s*\(", "g").match_all(line) {
            let name = found.get(1).unwrap_or_default();
            let Some(places) = parts.get(name) else { continue };
            if told.contains(&(row as u32 + 1, name)) || js_regex!(r"^\s*func\b").test(line) {
                continue;
            }
            let arguments: Vec<_> = arguments_at(text.forms, row, found.end() - 1).into_iter().map(|value| string_literal(value).map(Cow::Borrowed)).collect();
            if places.iter().any(|place| arguments.get(*place).is_some_and(Option::is_some)) {
                all.push(PathCall { callee: name.into(), arguments, line: row as u32 + 1, ..PathCall::default() });
            }
        }
    }
    all
}

/// The requests that a function makes of its parameters: `http.NewRequest(method, url, nil)`, `http.Request{Method: method}`.
/// One of a test counts where a router gets it.
///
// port: src/extractors/plugins/go/path-arg-calls.ts#goRequestFactoryRows@b7c634caf8d9
pub fn requests<'t>(text: &Text<'t>, functions: &[GoFunction<'t>]) -> Vec<DataSource<'t>> {
    let mut all = Vec::new();
    if !js_regex!(r"http(?:test)?\.(?:NewRequest|Request\s*\{)").test(text.forms.text) {
        return all;
    }
    for function in functions {
        for row in function.start..=function.end {
            let line = text.raw(row);
            if line.contains("http") {
                all.extend(request(text, functions, function, row));
            }
        }
    }
    all
}

fn request<'t>(text: &Text<'t>, functions: &[GoFunction<'t>], function: &GoFunction<'t>, row: usize) -> Option<DataSource<'t>> {
    let line = text.raw(row);
    let of = |name: Cow<'static, str>, address: &str, at: usize| DataSource {
        kind: "api-call",
        name,
        target: Some(["${", address, "}"].concat().into()),
        line: row as u32 + 1,
        column: Some(column(line, at) as u32),
        ..DataSource::default()
    };
    if let Some(found) = js_regex!(r"\b(http|httptest)\.NewRequest(?:WithContext)?\s*\(").exec(line, 0) {
        let package = found.get(1)?;
        if (package == "httptest" || function.helps_a_test()) && !is_served(text, row, functions) {
            return None;
        }
        let arguments = arguments_at(text.forms, row, found.end() - 1);
        let mut arguments = arguments.into_iter().skip(usize::from(found.as_str().contains("WithContext")));
        let (verb, address) = (arguments.next().filter(|verb| !verb.is_empty())?, arguments.next().filter(|address| !address.is_empty())?);
        let is_given = function.params.iter().any(|param| param == address) && method(verb).is_none();
        return is_given.then(|| of([package, ".NewRequest"].concat().into(), address, found.start()));
    }
    let found = js_regex!(r"http\.Request\s*\{[^}]*\bMethod\s*:\s*([A-Za-z_]\w*)").exec(line, 0)?;
    let is_given = function.params.iter().any(|param| Some(&**param) == found.get(1)) && !function.helps_a_test();
    let address = function.params.iter().find(|param| names_an_address(param)).filter(|_| is_given)?;
    Some(of("http.Request".into(), address, found.start()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::{record, with_text};

    #[test]
    fn an_address_has_holes() {
        let mut locals = LookupMap::new();
        locals.insert("base", Cow::Borrowed("/api"));
        for (value, told) in [
            ("\"/clubs/\" + id", Some("/clubs/${id}")),
            ("base + `/clubs`", Some("/api/clubs")),
            ("fmt.Sprintf(\"%s/clubs/%d?q=%-5v&%q\", base, club.ID, f(x))", Some("${base}/clubs/{}?q={}&{}")),
            ("fmt.Sprintf(format, x)", None),
            ("league.Base", Some("${league.Base}")),
            ("f(x)", None),
        ] {
            assert_eq!(address(value, &locals).as_deref(), told, "{value}");
        }
        for (text, told) in [("/clubs", true), ("application/json", false), ("${base}", false), ("api/clubs/", true), ("a b/c", false), ("${a/b}", false)] {
            assert_eq!(is_address(text), told, "{text}");
        }
    }

    #[test]
    fn a_call_is_given_an_address() {
        let source = [
            "import \"example.com/league\"",
            "func Kick(ctx context.Context, clubURL string, name string) {",
            "\taddress := league.Base + \"/clubs/\"",
            "\tuse(ctx, address, http.MethodPost)",
            "\tleague.Get(clubURL)",
            "\tother.Get(clubURL)",
            "\tfmt.Println(\"/clubs\")",
            "\taddress = f(x)",
            "\tuse(address)",
            "\tpost(fmt.Sprintf(\"api/%s\", name)) // use(\"/a\")",
            "}",
            "func (c *Club) Go() {",
            "\tKick(ctx, x, \"pre-match\")",
            "}",
        ];
        let told = with_text(&source.join("\n"), |text| calls(text, &functions(text)).iter().map(record).collect::<Vec<_>>());
        let expected = [
            r#"{"callee":"use","args":[null,"${league.Base}/clubs/","POST"],"argNames":["ctx",null,null],"method":"POST","line":4}"#,
            r#"{"callee":"Get","receiver":"league","args":[null],"argNames":["clubURL"],"line":5}"#,
            r#"{"callee":"post","args":["api/${name}"],"line":10}"#,
            r#"{"callee":"Kick","args":[null,null,"pre-match"],"line":13}"#,
        ];
        assert_eq!(told, expected);
    }

    #[test]
    fn a_function_makes_a_request_of_its_parameters() {
        let source = [
            "func New(method, clubURL string) { return &http.Request{Method: method} }",
            "func Send(ctx context.Context, method, to string) {",
            "\treq, err := http.NewRequestWithContext(ctx, method, to, nil)",
            "\tr := http.NewRequest(\"GET\", to, nil)",
            "}",
            "func ask(t *testing.T, method, to string) {",
            "\treq := httptest.NewRequest(method, to, nil)",
            "\trouter.ServeHTTP(httptest.NewRecorder(), req)",
            "\tno := httptest.NewRequest(method, to, nil)",
            "}",
        ];
        let tell = |of: &DataSource| format!("{} {} {:?} {:?}", of.line, of.name, of.target.as_deref().unwrap_or("-"), of.column);
        let told = with_text(&source.join("\n"), |text| requests(text, &functions(text)).iter().map(tell).collect::<Vec<_>>());
        let expected = ["1 http.Request \"${clubURL}\" Some(43)", "3 http.NewRequest \"${to}\" Some(13)", "7 httptest.NewRequest \"${to}\" Some(8)"];
        assert_eq!(told, expected);
    }
}
