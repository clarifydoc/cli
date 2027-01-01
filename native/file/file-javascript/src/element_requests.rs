//! What a form or a link of a page asks of the server that shows it.

use js_regex::js_regex;
use lookup::LookupSet;
use model::{first_units, trim};

use crate::records::{Analysis, DataSource, Function, InteractiveElement};

/// Each request of an element is one to the server as every other. It is sent from a function that has the name of the
/// element's handler, so that the call stands in something. Elements that ask for the same under the same name share it.
// port: src/extractors/plugins/shared/element-requests.ts#materializeElementRequests@b2f6f2dfc18d
pub fn add_element_requests(analysis: &mut Analysis) {
    let mut named: LookupSet<String> = analysis.functions.iter().map(|function| function.name.to_string()).collect();
    let mut sent = LookupSet::default();
    for element in &analysis.elements {
        let Some(request) = element.request.as_ref().filter(|request| request.target.starts_with('/')) else { continue };
        let Some(handler) = element.handler.as_ref().filter(|handler| !handler.is_empty()) else { continue };
        if !sent.insert([handler, " ", &*request.method, " ", &*request.target].concat()) {
            continue;
        }
        // A form can leave its method to a script.
        let method = Some(&*request.method).filter(|method| !method.is_empty());
        analysis.sources.push(DataSource {
            kind: "api-call",
            name: method.map_or_else(|| request.target.clone(), |method| [method, " ", &*request.target].concat().into()),
            target: Some(request.target.clone()),
            line: element.line,
            column: element.column,
            order: vec![("calls", "target")],
            ..DataSource::default()
        });
        if named.insert(handler.to_string()) {
            analysis.functions.push(Function { name: handler.clone(), line: element.line, end_line: element.line, ..Function::default() });
        }
    }
}

/// The path of the application that an address asks for, without the expression before it that names where the application is.
/// What is worked out in it is `:param`.
// port: src/extractors/plugins/shared/element-requests.ts#literalPath@bda83a0e202f
// port: src/extractors/plugins/shared/element-requests.ts#BASE_EXPRESSION@978fd2d687ce
pub fn literal_path(address: &str) -> Option<String> {
    let lead = js_regex!(r"^(?:\{\{[^}]*\}\}|\$\{?[\w.]+\}?)+").exec(address, 0).map_or("", |lead| lead.as_str());
    let names_base = js_regex!(r"(?:sub)?ur[li]|path|base|root|ctx\b|context|prefix|origin|site|domain|host|app", "i");
    if !lead.is_empty() && !names_base.test(lead) {
        return None;
    }
    let rest = trim(&address[lead.len()..]);
    // A place in the page itself.
    if js_regex!(r"^\/?#").test(rest) {
        return None;
    }
    let path = js_regex!(r"[?#].*$").replace(rest, "");
    let is_own = path.starts_with('/') && !path.starts_with("//");
    is_own.then(|| js_regex!(r"\{\{[^}]*\}\}|\$\{?[\w.]+\}?", "g").replace(&*path, ":param"))
}

/// The name of the function that sends a request: `POST /clubs/kits` is `post_clubs_kits`, `GET /clubs` is `clubs`.
// port: src/extractors/plugins/shared/element-requests.ts#handlerOf@1d822e6bb89f
pub fn handler_of(method: &str, target: &str) -> String {
    let name = js_regex!(r"^\/|^page:\/").replace(target, "").replace(":param", "x");
    let name = js_regex!(r"[^\w]+", "g").replace(&*name, "_");
    let name = js_regex!(r"^_|_$", "g").replace(&*name, "");
    let name = if name.is_empty() { "root" } else { &*name };
    match method {
        "GET" => name.to_string(),
        _ => [&method.to_lowercase(), "_", name].concat(),
    }
}

/// An element keeps its column where the text before it is the one of the file, not one from which something was taken out.
// port: src/extractors/plugins/shared/element-requests.ts#keepSourceColumns@de6ee7086dd8
pub fn keep_source_columns(elements: &mut [InteractiveElement], markup: &[&str], source: &[&str]) {
    for element in elements {
        let row = element.line as usize - 1;
        let is_there = |column: &u32| source.get(row).zip(markup.get(row)).is_some_and(|(line, seen)| line.starts_with(first_units(seen, *column as usize)));
        element.column = element.column.filter(is_there);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::ElementRequest;

    #[test]
    fn an_address_of_the_application_is_a_path() {
        let of = |address| literal_path(address).unwrap_or_default();
        assert_eq!(["/clubs?a=1", "${ctx}/clubs/${club.id}", "{{base}} /a/{{b}}#c", "/a?b\nc"].map(of), ["/clubs", "/clubs/:param", "/a/:param", "/a?b\nc"]);
        assert_eq!(["", "clubs", "//a.b/c", "/#/clubs", "{{.Link}}/edit", "#a", "https://a.b"].map(of), [""; 7]);
    }

    #[test]
    fn a_request_gives_its_function_a_name() {
        assert_eq!(handler_of("POST", "/clubs/:param/kits/"), "post_clubs_x_kits");
        assert_eq!([handler_of("GET", "/"), handler_of("GET", "/_clubs-é"), handler_of("", "/a")], ["root", "clubs", "_a"]);
    }

    fn element(handler: Option<&'static str>, line: u32, method: &'static str, target: &'static str) -> InteractiveElement<'static> {
        let request = Some(ElementRequest { method: method.into(), target: target.into(), attribute: None });
        InteractiveElement { handler: handler.map(Into::into), line, request, ..InteractiveElement::default() }
    }

    #[test]
    fn the_same_request_is_sent_once() {
        let mut analysis = Analysis {
            functions: vec![Function { name: "kits".into(), ..Function::default() }],
            elements: vec![
                element(Some("clubs"), 2, "GET", "/clubs"),
                element(Some("clubs"), 3, "GET", "/clubs"),
                element(Some("clubs"), 4, "", "/clubs"),
                element(Some("kits"), 5, "GET", "/kits"),
                element(None, 6, "GET", "/a"),
                element(Some("b"), 7, "GET", "kits/index"),
            ],
            ..Analysis::default()
        };
        add_element_requests(&mut analysis);
        let sources: Vec<_> = analysis.sources.iter().map(|source| (&*source.name, source.line)).collect();
        assert_eq!(sources, [("GET /clubs", 2), ("/clubs", 4), ("GET /kits", 5)]);
        assert_eq!(analysis.functions.iter().map(|function| (&*function.name, function.line)).collect::<Vec<_>>(), [("kits", 0), ("clubs", 2)]);
    }

    #[test]
    fn a_column_stays_where_the_text_before_it_does() {
        let at = |column| InteractiveElement { line: 1, column: Some(column), ..InteractiveElement::default() };
        let mut elements = [at(3), at(4), InteractiveElement { line: 2, column: Some(0), ..InteractiveElement::default() }];
        keep_source_columns(&mut elements, &["🏆é <a>"], &["🏆é\t<a>"]);
        assert_eq!(elements.map(|element| element.column), [Some(3), None, None]);
    }
}
