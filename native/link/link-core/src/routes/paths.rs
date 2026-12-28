//! The path of a route or of a call in the form in which two of them are compared.

use js_regex::js_regex;
use link_api::Run;
use model::{trim, RouteInfo};

/// What stands for a parameter while a path is read. No source writes it.
const HOLE: char = '\0';
/// A parameter in a path that is ready to be compared.
pub(super) const PARAMETER: &str = "{}";

/// A path without its host, its query and its format, each parameter `{}`, in small letters and digits alone:
/// `/League-Table/clubs/{clubId:guid}` and `https://cup.example/league-table/clubs/${id}?full=1` are both
/// `/leaguetable/clubs/{}`.
// port: src/core/route-linker.ts#normalizeRoutePath@868819482cf5
pub(crate) fn normalize_route_path(raw: &str) -> String {
    let path = without_host(trim(raw));
    // The parameters go first: a `?` or a `/` inside one is no part of the path.
    let masked = if is_regex_route(path) { mask_regex_route(path) } else { mask_holes(path) };
    let path = masked.split(['?', '#']).next().unwrap_or("");
    // One that is glued to the end of a word is the query that a client builds, and those glued together are one segment.
    let path = js_regex!("([^/\0])\0+$").replace(path, "$1");
    let path = js_regex!("\0{2,}", "g").replace(&*path, "\0");
    // The format of the answer is no part of what is asked for, as a parameter or as an ending.
    let path = js_regex!("\\.\0(?=/|$)", "g").replace(&*path, "");
    let path = js_regex!(r"\.(json|xml|html?|csv|pdf|txt|ya?ml|rss|atom)$", "i").replace(&*path, "");
    let segments = path.split('/').filter(|segment| !segment.is_empty() && *segment != ".").map(normalize_segment);
    format!("/{}", segments.collect::<Vec<_>>().join("/"))
}

/// A URL from its path on.
pub(super) fn without_host(url: &str) -> &str {
    js_regex!(r"^https?:\/\/[^/]+", "i").exec(url, 0).map_or(url, |host| &url[host.end()..])
}

/// The path with one [`HOLE`] for each parameter whose brackets close: `${…}`, `#{…}`, `{…}`, `<name>`, `<type:name>`,
/// `<type(…):name>` and `:name(…)`. A plain `:name` is read with its segment.
// port: src/core/route-linker.ts#maskHoles@59bb9fdd12f3
fn mask_holes(path: &str) -> String {
    let mut masked = String::with_capacity(path.len());
    let mut rest = path;
    while let Some(first) = rest.chars().next() {
        let end = hole_end(first, rest);
        masked.push(if end.is_some() { HOLE } else { first });
        rest = &rest[end.unwrap_or(first.len_utf8())..];
    }
    masked
}

/// Where the parameter ends that the text begins with.
fn hole_end(first: char, text: &str) -> Option<usize> {
    match first {
        '$' | '#' if text[1..].starts_with('{') => matching_close(text, 1, b"{}"),
        '{' => matching_close(text, 0, b"{}"),
        '<' => js_regex!(r"^<(?:[A-Za-z_]\w*:)?[A-Za-z_]\w*>").exec(text, 0).map(|named| named.end()).or_else(|| {
            // The type has arguments, which may hold any bracket: `<regex("[0-9]+"):id>`.
            let open = js_regex!(r"^<[A-Za-z_]\w*\(").exec(text, 0)?.end() - 1;
            let close = matching_close(text, open, b"()")?;
            js_regex!(r"^:[A-Za-z_]\w*>").exec(&text[close..], 0).map(|name| close + name.end())
        }),
        ':' => matching_close(text, js_regex!(r"^:[A-Za-z_]\w*\(").exec(text, 0)?.end() - 1, b"()"),
        _ => None,
    }
}

/// The place behind the bracket that closes the one at `open`. What a backslash stands before counts as no bracket.
// port: src/core/route-linker.ts#matchingClose@06123a1b017a
fn matching_close(text: &str, open: usize, [opens, closes]: &[u8; 2]) -> Option<usize> {
    let mut depth = 0;
    let mut bytes = text.bytes().enumerate().skip(open);
    while let Some((at, byte)) = bytes.next() {
        if byte == b'\\' {
            bytes.next();
        } else if byte == *opens {
            depth += 1;
        } else if byte == *closes {
            depth -= 1;
            if depth == 0 {
                return Some(at + 1);
            }
        }
    }
    None
}

/// Whether a route is written as a regular expression: `^clubs/(?P<club>[^/]+)/$`.
// port: src/core/route-linker.ts#isRegexRoute@5aec8198fa2b
fn is_regex_route(path: &str) -> bool {
    path.starts_with('^') || path.contains("(?P<") || path.ends_with('$')
}

/// A route that is a regular expression as the path it takes: a group and a class of characters are each a [`HOLE`] with
/// what counts them, what is escaped is itself, and the ends and a `?` go.
// port: src/core/route-linker.ts#maskRegexRoute@7cd5576a0d9d
fn mask_regex_route(path: &str) -> String {
    let body = path.strip_prefix('^').unwrap_or(path);
    let body = body.strip_suffix("\\Z").or_else(|| body.strip_suffix('$')).unwrap_or(body);
    let mut masked = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(first) = rest.chars().next() {
        let group = match first {
            '(' => matching_close(rest, 0, b"()"),
            '[' => matching_close(rest, 0, b"[]"),
            _ => None,
        };
        if let Some(end) = group {
            masked.push(HOLE);
            rest = rest[end..].trim_start_matches(['+', '*', '?']);
            let counted = rest.strip_prefix('{').and_then(|count| count.split_once('}'));
            rest = counted.map_or(rest, |(_, behind)| behind);
            continue;
        }
        rest = &rest[first.len_utf8()..];
        match (first, rest.chars().next()) {
            ('\\', Some(escaped)) => {
                masked.push(escaped);
                rest = &rest[escaped.len_utf8()..];
            }
            ('?', _) => {}
            _ => masked.push(first),
        }
    }
    mask_holes(&masked)
}

/// One segment as it is compared. The version of an API is `v{}` whether it is written (`v4`) or a parameter.
// port: src/core/route-linker.ts#normalizeSegment@7b9fdcb2a789
fn normalize_segment(segment: &str) -> String {
    let segment = js_regex!(":[^/]+", "g").replace(segment, "\0").to_lowercase();
    let kept = js_regex!("[^a-z0-9\0]", "g").replace(&*segment, "").replace(HOLE, PARAMETER);
    if js_regex!(r"^v\d+$").test(&*kept) {
        return "v{}".to_owned();
    }
    kept
}

/// The paths that a call can name the route by: its own and its aliases, without those that hold a constant whose value
/// nothing states. A mount that no pass could place and a row that names an operation have none.
// port: src/core/route-linker.ts#routeUrlNames@b227a069179d
pub(crate) fn route_url_names<'m>(run: &Run<'m>, route: &RouteInfo) -> Vec<&'m str> {
    let model = run.model();
    if route.mount(model).is_some() || route.prefix_unresolved(model).is_some_and(|prefix| run.text(prefix).starts_with("contract:")) {
        return Vec::new();
    }
    let holes = route.path_unresolved(model).map_or(&[][..], |holes| holes.of(model));
    let aliases = route.aliases(model).map_or(&[][..], |aliases| aliases.of(model));
    let own = holes.is_empty().then_some(route.path);
    let paths = own.into_iter().chain(aliases.iter().copied()).map(|path| run.text(path));
    paths.filter(|path| is_joinable_route_path(path) && !holes.iter().any(|hole| path.contains(run.text(*hole)))).collect()
}

/// The path that stands for the route: the first that names it, or its own.
pub(super) fn route_url<'m>(run: &Run<'m>, route: &RouteInfo) -> &'m str {
    route_url_names(run, route).first().copied().unwrap_or_else(|| run.text(route.path))
}

/// Whether a call can name the route by a URL.
// port: src/core/route-linker.ts#isJoinableRoute@4cbea71aaf0b
pub(crate) fn is_joinable_route(run: &Run, route: &RouteInfo) -> bool {
    !route_url_names(run, route).is_empty()
}

/// Whether the text is a path of this server. It needs no `/`: a framework can declare `health`.
// port: src/core/route-linker.ts#isJoinableRoutePath@16a4cf9fa07a
fn is_joinable_route_path(path: &str) -> bool {
    !trim(path).is_empty() && !js_regex!(r"^https?:\/\/", "i").test(path) && !path.starts_with("mailto:") && !path.starts_with("tel:")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{route, routes, with_project};

    fn assert_paths(cases: &[(&str, &str)]) {
        for (written, compared) in cases {
            assert_eq!(normalize_route_path(written), *compared, "{written:?}");
        }
    }

    #[test]
    fn a_path_is_compared_without_what_only_one_side_writes() {
        assert_paths(&[
            (" /League-Table/clubs/{clubId:guid} ", "/leaguetable/clubs/{}"),
            ("HTTPS://cup.example/league-table/clubs/${id}?full=1", "/leaguetable/clubs/{}"),
            ("clubs#top", "/clubs"),
            ("./clubs//7", "/clubs/7"),
            ("/", "/"),
            ("", "/"),
            ("https://cup.example", "/"),
            ("/é-lite", "/lite"),
            ("/clubs/7.JSON", "/clubs/7"),
            ("/clubs/7.yaml", "/clubs/7"),
            ("/clubs/7.htm", "/clubs/7"),
            ("/clubs/7.png", "/clubs/7png"),
        ]);
    }

    #[test]
    fn a_version_is_one_whether_it_is_written_or_a_parameter() {
        assert_paths(&[("/v4/clubs", "/v{}/clubs"), ("/V12", "/v{}"), ("/v{version}/clubs", "/v{}/clubs"), ("/v1.2/clubs", "/v{}/clubs"), ("/v{a}b", "/v{}b")]);
    }

    #[test]
    fn each_way_to_write_a_parameter_is_one() {
        assert_paths(&[
            (r#"/clubs/${all ? "a?b" : '/c'}/cars"#, "/clubs/{}/cars"),
            ("/clubs/#{club.id}/cars", "/clubs/{}/cars"),
            ("/clubs/<club>", "/clubs/{}"),
            ("/clubs/<int:club>/", "/clubs/{}"),
            (r#"/clubs/<regex("[0-9]+"):club>/cars"#, "/clubs/{}/cars"),
            ("/clubs/:club", "/clubs/{}"),
            ("/clubs/:club(a/b)/cars", "/clubs/{}/cars"),
            (r"/clubs/:club(\\))/x", "/clubs/{}/x"),
            (r"/clubs/:club(\)a)/x", "/clubs/{}/x"),
        ]);
    }

    #[test]
    fn a_bracket_that_does_not_close_is_no_parameter() {
        assert_paths(&[
            ("/clubs/{a", "/clubs/a"),
            ("/clubs/<any(a", "/clubs/anya"),
            ("/clubs/<any(a)>", "/clubs/anya"),
            ("$x#y/1", "/x"),
            ("a#b", "/a"),
            ("/clubs/:club(a", "/clubs/{}"),
            (r#"/clubs/<regex("[0-9)]+"):club>"#, "/clubs/regex09{}"),
        ]);
    }

    #[test]
    fn a_parameter_at_the_end_of_a_word_is_a_query_and_one_behind_a_dot_a_format() {
        assert_paths(&[
            ("/clubs${query({ a: 1 })}", "/clubs"),
            ("/clubs/${a}${b}", "/clubs/{}"),
            ("/clubs/a${a}b", "/clubs/a{}b"),
            ("/clubs.{format}", "/clubs"),
            ("/clubs.${format}/x", "/clubs/x"),
        ]);
    }

    #[test]
    fn a_route_that_is_a_pattern_is_the_path_it_takes() {
        assert_paths(&[
            ("^clubs/(?P<club>[^/]+)/$", "/clubs/{}"),
            (r"^clubs/[0-9]{2,3}/x\.y/?$", "/clubs/{}/xy"),
            (r"clubs/(?P<club>\d+)+/cars\Z", "/clubs/{}/cars"),
            (r"^clubs/(\d+)?*{x", "/clubs/{}x"),
            (r"^clubs/(\d+", "/clubs/d"),
            (r"^a[(]b\", "/a{}b"),
            (r"^clubs\/7$", "/clubs/7"),
            ("^clubs/[0-9]+{2}x$", "/clubs/{}x"),
            ("^$", "/"),
            ("clubs/(?P<a>x){2}(y)$", "/clubs/{}"),
            ("^clubs/{id}/<int:x>$", "/clubs/{}/{}"),
            (r"^\(x\)", "/x"),
            ("/clubs$", "/clubs"),
            (r"clubs/(\d+)$", "/clubs/{}"),
        ]);
    }

    #[test]
    fn a_call_names_a_route_by_its_path_and_its_aliases() {
        let names = |written: &str, more: &str| {
            with_project(&[("api/Clubs.java", &[routes(&[route(written, 1, more)])])], |cx| {
                let route = &cx.run.files()[0].routes.of(cx.run.model())[0];
                let names = route_url_names(cx.run, route);
                assert_eq!(is_joinable_route(cx.run, route), !names.is_empty());
                assert_eq!(route_url(cx.run, route), names.first().copied().unwrap_or(written.split_once(' ').unwrap().1));
                names.join(" ")
            })
        };
        assert_eq!(names("GET /clubs", r#""aliases":["/teams","tel:1","  "]"#), "/clubs /teams");
        assert_eq!(names("GET health", ""), "health", "a framework can declare a path without its /");
        for elsewhere in ["GET HTTPS://cup.example/clubs", "GET mailto:club", "GET tel:1", "GET "] {
            assert_eq!(names(elsewhere, ""), "", "{elsewhere}");
        }
        assert_eq!(names("GET /clubs", r#""mount":true"#), "", "a mount that no pass placed is no endpoint");
        assert_eq!(names("GET /clubs", r#""prefixUnresolved":"contract:Clubs""#), "", "the path is in a contract that is not here");
        assert_eq!(names("GET /clubs", r#""prefixUnresolved":"BASE""#), "/clubs");
        let unstated = r#""pathUnresolved":["BASE"],"aliases":["/BASE/teams","/cars"]"#;
        assert_eq!(names("GET /clubs", unstated), "/cars", "nothing states the constant");
    }
}
