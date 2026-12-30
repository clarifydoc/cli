//! What the type of a handler's parameter says of the request (`src/extractors/plugins/rust/request-schema.ts`).

use js_regex::js_regex;
use model::{split_top_level, trim, Split, Tail};

/// What a parameter gets, and through which type.
#[derive(Debug, PartialEq, Eq)]
pub struct Extracted<'t> {
    /// `body`, `query`, `route`, … None: the type does not say it.
    pub binding: Option<&'static str>,
    /// The type of the value itself.
    pub inner: &'t str,
    /// The type that lets in only who may call the route.
    pub guard: Option<&'t str>,
}

/// What the framework hands to a handler that is no part of the request.
const SERVICES: &str = "services";

/// What the type of a parameter says. `Option<Json<Club>>` and `Result<Json<Club>, Error>` say what `Json<Club>` does.
///
// port: src/extractors/plugins/rust/request-schema.ts#classifyRustParamType@d443b17508e3
pub fn extracted(of: &str) -> Extracted<'_> {
    let mut of = without_references(of);
    let mut generic = Generic::of(of);
    for _ in 0..3 {
        let Some(first) = generic.arguments.first().filter(|_| matches!(leaf(generic.name), "Option" | "Result")) else { break };
        of = without_references(first);
        generic = Generic::of(of);
    }
    let name = leaf(generic.name);
    let of_type = |binding, guard| Extracted { binding, inner: of, guard };
    // `web::Data` is what the application holds. Rocket has a `Data<'_>` too, the body.
    // port: src/extractors/plugins/rust/request-schema.ts#ACTIX_DATA_RE@08585765b819
    let holds = name == "Data" && matches!(generic.arguments[..], [only] if !only.starts_with('\''));
    if holds || js_regex!(r"(?:^|::)web::Data\s*<").test(of) {
        return of_type(Some(SERVICES), None);
    }
    if let Some(binding) = binding(name) {
        return Extracted { binding: Some(binding), inner: generic.arguments.first().copied().unwrap_or(of), guard: None };
    }
    if is_service(name) {
        return of_type(Some(SERVICES), None);
    }
    // port: src/extractors/plugins/rust/request-schema.ts#GUARD_TYPE_RE@bd9a3f3549d4
    if js_regex!(r"auth|claims|token|user|admin|apikey|api_key|session|principal|identity", "i").test(name) {
        return of_type(Some(SERVICES), Some(name));
    }
    of_type(None, None)
}

/// The part of the request that a type reads.
///
// port: src/extractors/plugins/rust/request-schema.ts#EXTRACTOR_BINDINGS@c1b0901b4cfa
fn binding(name: &str) -> Option<&'static str> {
    Some(match name {
        "Json" | "Bytes" | "String" | "Body" | "Payload" | "BodyStream" | "Text" | "Data" | "Xml" | "Cbor" | "MsgPack" | "Protobuf" => "body",
        "Form" | "RawForm" | "Multipart" | "MultipartForm" => "form",
        "Query" | "RawQuery" => "query",
        "Path" => "route",
        "HeaderMap" | "TypedHeader" | "Header" => "header",
        _ => return None,
    })
}

// port: src/extractors/plugins/rust/request-schema.ts#SERVICE_TYPES@b4d71ebae401
#[rustfmt::skip]
fn is_service(name: &str) -> bool {
    matches!(
        name,
        "State" | "Extension" | "HttpRequest" | "HttpResponse" | "Request" | "Parts" | "ConnectInfo"
            | "Cookies" | "CookieJar" | "PrivateCookieJar" | "SignedCookieJar" | "WebSocketUpgrade"
            | "Host" | "OriginalUri" | "MatchedPath" | "NestedPath" | "Uri" | "Method" | "Version" | "Session" | "Identity"
            | "ServiceConfig" | "ReqData" | "Shutdown" | "Config" | "Socket" | "SocketAddr" | "Sender" | "Receiver" | "Client" | "Pool"
            | "PgPool" | "MySqlPool" | "SqlitePool" | "DatabaseConnection" | "Connection" | "Context" | "Cancellation" | "CancellationToken"
    )
}

/// A type and what it is of: `Result<Club, Error>`.
struct Generic<'t> {
    name: &'t str,
    arguments: Vec<&'t str>,
}

impl<'t> Generic<'t> {
    // port: src/extractors/plugins/rust/request-schema.ts#splitGeneric@b4a30ae504f8
    fn of(of: &'t str) -> Self {
        match of.split_once('<').and_then(|(name, list)| Some((name, list.strip_suffix('>')?))) {
            Some((name, list)) => {
                let by = Split { brackets: "<>()[]", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() };
                Generic { name: trim(name), arguments: split_top_level(list, by) }
            }
            None => Generic { name: of, arguments: Vec::new() },
        }
    }
}

/// `Json` of `web::Json`.
///
// port: src/extractors/plugins/rust/request-schema.ts#leaf@46d5a82b6380
fn leaf(name: &str) -> &str {
    trim(name.rsplit("::").next().unwrap_or(name))
}

/// `Club` of `&'a mut Club` and of `impl Club`.
///
// port: src/extractors/plugins/rust/request-schema.ts#stripRefs@af04a6f8ca20
fn without_references(of: &str) -> &str {
    let mut of = trim(of);
    loop {
        let mut less = of;
        for sign in [js_regex!(r"^&\s*(?:'\w+\s+)?(?:mut\s+)?"), js_regex!(r"^mut\s+"), js_regex!(r"^(?:dyn|impl)\s+")] {
            less = sign.exec(less, 0).map_or(less, |found| &less[found.end()..]);
        }
        less = trim(less);
        if less == of {
            return of;
        }
        of = less;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(of: &str) -> (Option<&'static str>, &str, Option<&str>) {
        let Extracted { binding, inner, guard } = extracted(of);
        (binding, inner, guard)
    }

    #[test]
    fn a_type_says_where_its_value_comes_from() {
        for (of, binding, inner) in [
            ("web::Json<NewClub>", "body", "NewClub"),
            ("Option<Json<Vec<(u8, Kit)>>>", "body", "Vec<(u8, Kit)>"),
            ("Result<Option<&'a mut Query<Page>>, Error>", "query", "Page"),
            ("Path<(u64, u64)>", "route", "(u64, u64)"),
            ("&HeaderMap", "header", "HeaderMap"),
            ("Form<>", "form", ""),
            ("Data<'_>", "body", "'_"),
            ("rocket::Data", "body", "rocket::Data"),
            ("impl Into<Body>", "", "Into<Body>"),
            ("State < Pool >", "services", "State < Pool >"),
            ("actix_web::web::Data<'a>", "services", "actix_web::web::Data<'a>"),
            ("Data<League>", "services", "Data<League>"),
            ("Option<Option<Option<Option<Json<Club>>>>>", "", "Option<Json<Club>>"),
            ("Json<Club", "", "Json<Club"),
            ("Option", "", "Option"),
        ] {
            assert_eq!(read(of), (Some(binding).filter(|binding| !binding.is_empty()), inner, None), "{of}");
        }
    }

    #[test]
    fn a_type_that_lets_in_a_caller_is_a_guard() {
        assert_eq!(read("Option<league::AuthReferee>"), (Some("services"), "league::AuthReferee", Some("AuthReferee")));
        assert_eq!(read("&mut Session"), (Some("services"), "Session", None));
    }
}
