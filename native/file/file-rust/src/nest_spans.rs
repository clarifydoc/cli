//! Routers below a prefix (`.nest("/league", …)`), over the ends of lines (`src/extractors/plugins/rust/nest-spans.ts`).

use js_regex::{js_regex, offset_of};

use crate::syntax::closing;

/// One call of `nest` and what is inside it.
pub struct NestSpan<'t> {
    /// The place of the `.` before it.
    pub at: usize,
    /// The prefix as it is written.
    pub prefix: &'t str,
    /// Where the router begins, and the place behind the bracket that closes the call.
    pub from: usize,
    pub end: usize,
    /// What the router is made by or named: `api::routes`. None: it is written there.
    pub callee: Option<&'t str>,
    /// The callee is the name of a value, and no call.
    pub is_value: bool,
}

/// How much of a router is read to know what makes it, in UTF-16 units.
const HEAD: usize = 200;

/// All such calls of a text without comments.
///
// port: src/extractors/plugins/rust/nest-spans.ts#nestSpans@02c00d19217a
// port: src/extractors/plugins/rust/nest-spans.ts#NEST_OPEN_RE@dea962c0fb20
pub fn nest_spans(text: &str) -> Vec<NestSpan<'_>> {
    let mut spans = Vec::new();
    for found in js_regex!(r#"\.[^\S\r\n]*nest(?:_service)?[^\S\r\n]*\(\s*"((?:[^"\\\r\n]|\\.)*)"\s*,"#, "g").match_all(text) {
        let Some(close) = text[found.start()..].find('(').and_then(|open| closing(text, found.start() + open)) else { continue };
        let (from, end) = (found.end(), close + 1);
        let router = &text[from..end];
        let head = &router[..offset_of(router, HEAD).unwrap_or(router.len())];
        // port: src/extractors/plugins/rust/nest-spans.ts#CALLEE_RE@58692e1e5c5c
        let made = js_regex!(r"^\s*((?:\w+::)*\w+)\s*(\(|\)|,|\.|$)").exec(head, 0);
        // port: src/extractors/plugins/rust/nest-spans.ts#INLINE_ROUTER_RE@14c8405bb14a
        let callee = made.as_ref().and_then(|made| made.get(1)).filter(|callee| !js_regex!(r"^Router(?:::<.*>)?::new$").test(*callee));
        let is_value = callee.is_some() && made.is_some_and(|made| made.get(2) != Some("("));
        spans.push(NestSpan { at: found.start(), prefix: found.get(1).unwrap_or_default(), from, end, callee, is_value });
    }
    spans
}

/// The prefixes of the routers around a place, the outermost first.
///
// port: src/extractors/plugins/rust/nest-spans.ts#enclosingPrefix@2407208eabfb
pub fn enclosing_prefix(spans: &[NestSpan], at: usize) -> String {
    spans.iter().filter(|span| (span.from..span.end).contains(&at)).flat_map(|span| ["/", span.prefix]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Vec<(&str, Option<&str>, bool)> {
        nest_spans(text).into_iter().map(|span| (span.prefix, span.callee, span.is_value)).collect()
    }

    #[test]
    fn a_nested_router_is_named_or_written_there() {
        let text = "app.nest(\n \"/clubs\",\n clubs::routes()\n)\n. nest_service (\"/kits\", kits.clone()).nest(\"/bays\", bays)";
        assert_eq!(read(text), [("/clubs", Some("clubs::routes"), false), ("/kits", Some("kits"), true), ("/bays", Some("bays"), true)]);
        let text = "nest(\"/a\", b).nest(PATH, b).nest(\"/a\", { b }).nest(\"/a\", Router::new()).nest(\"/a\", \")\", b";
        assert_eq!(read(text), [("/a", None, false), ("/a", None, false)]);
    }

    #[test]
    fn a_router_is_known_by_its_head() {
        let long = |letters: usize| format!(".nest(\"/a\",{}b.c())", "b".repeat(letters));
        assert_eq!(read(&long(198))[0].1.map(str::len), Some(199));
        assert_eq!(read(&long(300))[0].1.map(str::len), Some(200));
        assert_eq!(read(&format!(".nest(\"/a\",{}🏆)", "b".repeat(199)))[0].1, None);
    }

    #[test]
    fn a_place_has_the_prefixes_around_it() {
        let text = ".nest(\"/league/\", Router::new().nest(\"clubs\", here())).nest(\"/a\", b())";
        let spans = nest_spans(text);
        assert_eq!(enclosing_prefix(&spans, text.find("here").unwrap()), "//league//clubs");
        assert_eq!(enclosing_prefix(&spans, text.find("Router").unwrap()), "//league/");
        assert_eq!(enclosing_prefix(&spans, 0), "");
    }
}
