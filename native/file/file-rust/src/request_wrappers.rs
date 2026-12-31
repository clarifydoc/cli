//! Requests through a function of the project (`src/extractors/plugins/rust/request-wrappers.ts`):
//!
//! ```rust,ignore
//! impl Api {
//!     fn post(&self, path: &str) -> RequestBuilder { self.request(Method::POST, path) }
//!     fn request(&self, method: Method, path: &str) -> RequestBuilder {
//!         self.http.client.request(method, api_url(&self.origin, path)) // a request of `${self.origin}${path}`
//!     }
//! }
//! session.api.post("/clubs/transfer").send().await?; // says the address
//! ```
//!
//! A later pass joins the two, call by call.

use std::borrow::Cow;

use file_core::is_http_verb;
use file_program::{code_of, DataSource, Language, PathCall};
use js_regex::{column, js_regex};
use model::{is_space, trim, trim_end};

use crate::once::Once;
use crate::rust_code::{argument_spans, type_name, RustCode, Written};
use crate::syntax::closing_in_code;
use crate::text::last_units;
use crate::Rust;

/// A word before a bracket that is no function.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#KEYWORDS@4fcd44f26ac8
#[rustfmt::skip]
const KEYWORDS: [&str; 24] = [
    "if", "while", "for", "match", "return", "loop", "in", "as", "let", "fn", "move", "async", "await", "unsafe", "where", "impl", "dyn", "mut", "ref",
    "else", "Some", "Ok", "Err", "None",
];

/// What a string holds: `"/x"`, `"/x".to_string()`. None for any other value.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#stringLiteral@aaf7dbf4f41c
fn string_literal(argument: &str) -> Option<Cow<'_, str>> {
    let text = js_regex!(r#"^&?\s*"((?:[^"\\]|\\.)*)"(?:\s*\.\s*(?:to_string|to_owned|into)\s*\(\s*\))?$"#, "s").first_group(trim(argument))?;
    Some(unescaped(text))
}

fn unescaped(text: &str) -> Cow<'_, str> {
    if text.contains('\\') {
        Cow::Owned(js_regex!(r"\\(.)", "g").replace(text, "$1"))
    } else {
        Cow::Borrowed(text)
    }
}

/// The arguments of a list that stands in no text of a file.
fn listed(list: &str) -> Vec<String> {
    let list = ["(", list, ")"].concat();
    argument_spans(&list, &code_of(&list, &Rust::LEXICON), 0, list.len() - 1, false).into_iter().map(|argument| trim(argument).to_string()).collect()
}

/// `format!("/clubs/{club_id}/players/{}", id)` with each argument in its place: a name as `${…}`, a text as it is, and `{}` for
/// all else. None for any other value.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#formatTemplate@c6f6f5620561
fn formatted(argument: &str) -> Option<String> {
    let call = js_regex!(r#"^&?\s*format!\s*\(\s*"((?:[^"\\]|\\.)*)"\s*(?:,(.*))?\)(?:\s*\.\s*(?:as_str|to_string)\s*\(\s*\))?$"#, "s");
    let found = call.exec(trim(argument), 0)?;
    let arguments = found.get(2).filter(|list| !trim(list).is_empty()).map(listed).unwrap_or_default();
    let mut next = arguments.iter();
    let text = js_regex!(r"\{\{|\}\}|\{([^{}]*)\}", "g").replace_with(found.get(1).unwrap_or_default(), |hole| {
        match hole.as_str() {
            "{{" => return "{".to_string(),
            "}}" => return "}".to_string(),
            _ => {}
        }
        let name = trim(hole.get(1).unwrap_or_default().split(':').next().unwrap_or_default());
        if js_regex!(r"^[A-Za-z_]\w*$").test(name) {
            return ["${", name, "}"].concat();
        }
        let is_number = !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_digit());
        let value = if is_number { name.parse().ok().and_then(|index: usize| arguments.get(index)) } else { next.next() };
        let value = value.map(String::as_str).unwrap_or_default();
        if let Some(text) = string_literal(value) {
            return text.into_owned();
        }
        let bare = trim(value.strip_prefix('&').unwrap_or(value));
        if js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$").test(bare) {
            ["${", bare, "}"].concat()
        } else {
            "{}".to_string()
        }
    });
    Some(match unescaped(&text) {
        Cow::Owned(text) => text,
        Cow::Borrowed(_) => text,
    })
}

/// The text that an argument holds or makes.
fn text_of(argument: &str) -> Option<Cow<'_, str>> {
    string_literal(argument).or_else(|| formatted(argument).map(Cow::Owned))
}

/// The variable that an argument hands on: `name`, `&name`, `name.as_str()`, `&name.clone()`.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#bareName@0f56eefb6878
fn bare_name(argument: &str) -> Option<&str> {
    js_regex!(r"^&?\s*([a-z_]\w*)(?:\s*\.\s*(?:as_str|as_ref|clone|to_string|to_owned)\s*\(\s*\))?$").first_group(trim(argument))
}

/// The method that an argument says: `Method::POST`, `reqwest::Method::DELETE`.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#verbArg@5629e546e5da
fn method(argument: &str) -> Option<&str> {
    js_regex!(r"^(?:\w+::)*Method::([A-Z]+)$").first_group(trim(argument)).filter(|word| is_http_verb(word))
}

/// The address that an argument of a client's call says, with a hole `${…}` for each name in it: a text, a `format!`, a parameter
/// of the function around it, or a call that is given that parameter last (`api_url(&self.origin, path)` is
/// `${self.origin}${path}`).
///
// port: src/extractors/plugins/rust/request-wrappers.ts#rustUrlArg@d6fff5643474
fn address<'t>(argument: &'t str, function: Option<&Written<'t>>) -> Option<Cow<'t, str>> {
    if let Some(text) = text_of(argument) {
        return Some(text);
    }
    let is_param = |name: &str| function.is_some_and(|function| function.param(name).is_some());
    if let Some(name) = bare_name(argument) {
        return is_param(name).then(|| Cow::Owned(["${", name, "}"].concat()));
    }
    let list = js_regex!(r"^&?\s*((?:[\w]+::)*[a-z_]\w*|self\.[a-z_]\w*)\s*\((.*)\)$", "s").exec(trim(argument), 0)?.get(2)?;
    let parts = listed(list);
    let last = parts.last().and_then(|last| bare_name(last)).filter(|last| is_param(last))?;
    let base = (parts.len() == 2).then(|| js_regex!(r"^&?\s*((?:self\.)?[a-z_]\w*(?:\.[a-z_]\w*)*)$").first_group(&*parts[0])).flatten();
    Some(Cow::Owned(match base {
        Some(base) => ["${", base, "}${", last, "}"].concat(),
        None => ["${", last, "}"].concat(),
    }))
}

/// The requests of a client whose method is an argument (`client.request(Method::POST, url)`), or a parameter of the function
/// around it, which the callers say.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#rustClientRequests@61d1c5600659
// port: src/extractors/plugins/rust/request-wrappers.ts#CLIENT_REQUEST_RE@07da78fdef8d
pub fn client_requests<'t>(code: &RustCode<'t>) -> Vec<DataSource<'t>> {
    let of = code.forms;
    let mut all = Vec::new();
    for found in js_regex!(r"\.\s*request\s*\(", "g").match_all(of.code_text) {
        let before = trim_end(last_units(&of.code_text[..found.start()], 200));
        // A name that ends in `client`, `Client::new()` or `client()`.
        if !js_regex!(r"(?:\b\w*client|Client::new\s*\(\s*\)|\bclient\s*\(\s*\))$", "i").test(before) {
            continue;
        }
        let open = found.end() - 1;
        let Some(close) = closing_in_code(of.code_text, open) else { continue };
        let [verb, url] = code.arguments(open, close)[..] else { continue };
        let function = code.function_at(found.start());
        let name = match method(verb) {
            Some(method) => method,
            None if bare_name(verb).is_some_and(|name| function.is_some_and(|function| function.param(name).is_some())) => "request",
            None => continue,
        };
        // It begins at its `.request`; a chain over several lines has no column.
        let is_on_one_line = code.line_at(found.start()) == code.line_at(open);
        all.push(DataSource {
            kind: "api-call",
            name: Cow::Borrowed(name),
            target: address(url, function),
            line: code.line_at(open),
            column: is_on_one_line.then(|| column(of.text, found.start()) as u32),
            ..DataSource::default()
        });
    }
    all
}

/// The calls that are given a path: a text, a `format!`, or a parameter of the function around them. A call on `self` or on a
/// parameter says the type that it begins from and the fields that lead from there.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#extractRustPathArgCalls@38135fb16dd6
// port: src/extractors/plugins/rust/request-wrappers.ts#rustPathArgCalls@8f0ae36b2f87
// port: src/extractors/plugins/rust/request-wrappers.ts#CHAIN_CALL_RE@f5b2b18bd15d
// port: src/extractors/plugins/rust/request-wrappers.ts#BARE_CALL_RE@5dc787828894
pub fn path_calls<'t>(once: &Once<'t>) -> Vec<PathCall<'t>> {
    let forms = once.forms;
    if !js_regex!(r#"["(]\s*\/|path|url|uri"#, "i").test(forms.text) {
        return Vec::new();
    }
    let code = once.code();
    let mut all = Vec::new();
    // The strings of a line stand here, so that `get("/clubs")` is no `get()` in the middle of a chain.
    let chain = js_regex!(r"(?<![\w.:)\]>])(self|[a-z_]\w*)((?:\s*\.\s*[a-z_]\w*(?:\s*\(\s*\))?)*)\s*\.\s*([a-z_]\w*)\s*\(", "g");
    for found in chain.match_all(forms.kept_text) {
        let at = found.start();
        // One in a string.
        if forms.code_text.as_bytes()[at] != forms.text.as_bytes()[at] {
            continue;
        }
        let of = match found.get(1).unwrap_or_default() {
            "self" => code.type_at(at),
            head => code.function_at(at).and_then(|function| function.param(head)).and_then(type_name),
        };
        let Some((of, called)) = of.zip(found.span(3)) else { continue };
        let Some(call) = given_a_path(code, called.start, &forms.kept_text[called], found.end() - 1) else { continue };
        let fields = found.get(2).unwrap_or_default().split('.').map(without_spaces).filter(|field| !field.is_empty());
        all.push(PathCall { receiver_type: Some(Cow::Borrowed(of)), receiver_fields: fields.collect(), ..call });
    }
    for found in js_regex!(r"(?<![\w.:!])([a-z_]\w*)\s*\(", "g").match_all(forms.code_text) {
        let name = found.get(1).unwrap_or_default();
        if KEYWORDS.contains(&name) || js_regex!(r"\bfn\s+$").test(last_units(&forms.code_text[..found.start()], 8)) {
            continue;
        }
        all.extend(given_a_path(code, found.start(), name, found.end() - 1));
    }
    all.sort_by_key(|call| call.line);
    all
}

fn without_spaces(text: &str) -> Cow<'_, str> {
    if text.contains(is_space) {
        Cow::Owned(text.replace(is_space, ""))
    } else {
        Cow::Borrowed(text)
    }
}

/// A call whose bracket is at `open`, where an argument of it is a path.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#URLISH@c43d12b28a7f
// port: src/extractors/plugins/rust/request-wrappers.ts#URL_PARAM@b3e1451abb84
fn given_a_path<'t>(code: &RustCode<'t>, at: usize, callee: &'t str, open: usize) -> Option<PathCall<'t>> {
    let close = closing_in_code(code.forms.code_text, open)?;
    let function = code.function_at(at)?;
    let arguments = code.arguments(open, close);
    let is_path = |text: &Cow<str>| js_regex!(r"^(?:\/|\$\{|https?:\/\/|[\w.-]+\/)\S*$").test(&**text);
    let texts: Vec<_> = arguments.iter().map(|argument| text_of(argument).filter(is_path)).collect();
    let is_handed_on = |name: &&str| function.param(name).is_some() && js_regex!(r"url|uri|path|endpoint|link", "i").test(*name);
    let names: Vec<_> = arguments.iter().map(|argument| bare_name(argument).filter(is_handed_on).map(Cow::Borrowed)).collect();
    if !texts.iter().chain(&names).any(Option::is_some) {
        return None;
    }
    Some(PathCall {
        callee: Cow::Borrowed(callee),
        arguments: texts,
        argument_names: names,
        method: arguments.iter().find_map(|argument| method(argument)).map(Cow::Borrowed),
        method_last: true,
        line: code.line_at(at),
        ..PathCall::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_forms};

    #[test]
    fn a_text_is_told_with_its_arguments() {
        assert_eq!(
            [r#""/a\"b""#, r#"& "/x" . to_owned( )"#, r#""/x".len()"#, "x", r#""a" + "b""#].map(string_literal),
            [Some("/a\"b".into()), Some("/x".into()), None, None, None]
        );
        let told = |argument| formatted(argument).unwrap_or("none".to_string());
        assert_eq!(told(r#"format!("/clubs/{club_id:>3}/{}/{{x}}/{}", id, &club.name)"#), "/clubs/${club_id}/${id}/{x}/${club.name}");
        assert_eq!(told(r#"&format!("{}{1}/{9}/{}", "/a,\"b", f("(", 2)).as_str()"#), "/a,\"b{}/{}/{}");
        assert_eq!(told(r#"format!("/clubs\\{}")"#), "/clubs\\{}");
        assert_eq!([told("format!(TEMPLATE, id)"), told(r#"format!("/a").len()"#)], ["none", "none"]);
    }

    #[test]
    fn an_argument_is_a_name_or_a_method() {
        assert_eq!(["path", "& path.as_str()", "self.path", "Path", "path.len()"].map(bare_name), [Some("path"), Some("path"), None, None, None]);
        assert_eq!(["Method::POST", " reqwest::Method::GET", "Method::KICK", "POST"].map(method), [Some("POST"), Some("GET"), None, None]);
    }

    /// The name, the address, the line and the column of each request.
    fn requests(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let all = client_requests(&RustCode::of(forms));
            all.iter().map(|request| format!("{} {} {} {:?}", request.name, request.target.as_deref().unwrap_or("-"), request.line, request.column)).collect()
        })
    }

    #[test]
    fn a_client_is_asked_with_a_method() {
        let text = r#"impl Api {
    fn send(&self, method: Method, path: &str) {
        /* é 🏆 */ self.client.request(method, api_url(&self.origin, path));
        self.http_client
            .
            request(Method::PUT, path)
        Client::new( ) .request(Method::GET, "/clubs");
        client().request(Method::GET, club::address(1, 2, path.clone()));
        client.request(Method::GET, address(1));
        client.request(other, path); client.request(Method::GET); table.request(Method::GET, path);
        client.request(Method::GET, other);
    }
}
const A: X = client.request(Method::HEAD, address(path));
"#;
        assert_eq!(
            requests(text),
            [
                "request ${self.origin}${path} 3 Some(30)",
                "PUT ${path} 6 None",
                "GET /clubs 7 Some(23)",
                "GET ${path} 8 Some(16)",
                "GET - 9 Some(14)",
                "GET - 11 Some(14)",
                "HEAD - 14 Some(19)"
            ]
        );
    }

    fn given(text: &str) -> Vec<String> {
        with_forms(text, |forms| path_calls(&Once::new(forms)).iter().map(record).collect())
    }

    #[test]
    fn a_call_is_given_a_path() {
        let text = r#"impl Page {
    fn show(&self, session: &league::Session, url: String, id: u8) {
        ask(session, "/players", Method::POST); self.api . clubs ( ).get(&format!("/clubs/{}", id), url);
        session.api().post("clubs/transfer");
        let text = "self.get(url)";
        other.get("/b"); if ("/c") {} play("plain", id); Kit::new("/d"); wash!("/e");
        fn inner("/f") {}
    }
}
ask("/outside");
"#;
        assert_eq!(
            given(text),
            [
                r#"{"callee":"get","args":["/clubs/${id}",null],"argNames":[null,"url"],"line":3,"receiverType":"Page","receiverFields":["api","clubs()"]}"#,
                r#"{"callee":"ask","args":[null,"/players",null],"line":3,"method":"POST"}"#,
                r#"{"callee":"post","args":["clubs/transfer"],"line":4,"receiverType":"Session","receiverFields":["api()"]}"#,
            ]
        );
        assert!(given("fn show(club: Club) { club.go(1); }").is_empty());
    }
}
