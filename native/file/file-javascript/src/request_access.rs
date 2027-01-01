//! What a handler reads of its request.

use std::rc::Rc;

use js_regex::{dynamic, escape, js_regex, JsRegex, Match};
use lookup::LookupSet;

use crate::records::RequestParam;

/// The names that a handler has for its request.
// port: src/extractors/plugins/javascript/request-access.ts#REQUEST_PARAM_NAMES@2be34f17431e
pub const REQUEST_PARAM_NAMES: [&str; 3] = ["req", "request", "ctx"];

/// The reads of a request in the text of a handler, by the name that it has for it, each of them once and in the order of the
/// text. Express, Koa and Fastify declare nothing of them in the parameters.
///
/// ```text
/// const { name, season: s } = req.body      name and season of the body
/// req.params.id   req.query["page"]         id of the path, page of the query
/// req.body        req.files                 body, files
/// req.headers.get("x-club")                 x-club, a header
/// ```
///
/// `ctx.request` of Koa is the request too. `ctx.body` is what it answers.
///
// port: src/extractors/plugins/javascript/request-access.ts#scanRequestAccess@87b4e80f50d8
// port: src/extractors/plugins/javascript/request-access.ts#IDENT@abb061300148
pub fn scan_request_access<'t>(text: &'t str, request: &str) -> Vec<RequestParam<'t>> {
    let is_name = js_regex!(r"^[A-Za-z_$][\w$]*$");
    if !is_name.test(request) || !text.contains(request) {
        return Vec::new();
    }
    let base = format!(r"\b{}(\.request)?", escape(request));
    let find = |pattern: Rc<JsRegex>| -> Vec<Match<'t>> { pattern.match_all(text).collect() };
    let is_answer = |source: &str, of_request: Option<&str>| request == "ctx" && source == "body" && of_request.is_none();
    // Where each read stands, and what it reads.
    let mut reads: Vec<(usize, &'static str, &'t str)> = Vec::new();
    let mut taken_apart = LookupSet::new();
    for found in find(dynamic(&format!(r"\{{([^{{}}]*)\}}\s*=\s*(?:await\s+)?{base}\.(params|query|body)\b(?![.\[])"), "g").expect("a name is a pattern")) {
        let source = found.get(3).unwrap_or_default();
        if is_answer(source, found.get(2)) {
            continue;
        }
        // The body is read here, and not as a whole once more.
        taken_apart.insert(found.start() + found.as_str().rfind(request).unwrap_or_default());
        for part in found.get(1).unwrap_or_default().split(',') {
            let part = model::trim(part);
            let name = model::trim(part.strip_prefix("...").unwrap_or(part).split([':', '=']).next().unwrap_or_default());
            if is_name.test(name) {
                reads.push((found.start(), binding_of(source), name));
            }
        }
    }
    for found in
        find(dynamic(&format!(r#"{base}\.(params|query|body|headers)(?:\.([A-Za-z_$][\w$]*)|\[\s*(['"])([^'"]+)\4\s*\])?"#), "g").expect("a name is a pattern"))
    {
        let source = found.get(2).unwrap_or_default();
        if taken_apart.contains(&found.start()) || is_answer(source, found.get(1)) {
            continue;
        }
        let name = found.get(3).or(found.get(5));
        // `headers.get("x-club")` names its header in the call.
        if source == "headers" && matches!(name, Some("get" | "has")) && text[found.end()..].starts_with('(') {
            continue;
        }
        if let Some(name) = name.or((source == "body").then_some("body")) {
            reads.push((found.start(), binding_of(source), name));
        }
    }
    for found in find(dynamic(&format!(r#"{base}\.(?:get|header|headers\.get)\(\s*(['"`])([^'"`]+)\2\s*\)"#), "g").expect("a name is a pattern")) {
        reads.push((found.start(), "header", found.get(3).unwrap_or_default()));
    }
    for found in find(dynamic(&format!(r"{base}\.(files?)\b(?!\s*\()"), "g").expect("a name is a pattern")) {
        reads.push((found.start(), "form", found.get(2).unwrap_or_default()));
    }
    reads.sort_by_key(|(at, ..)| *at);
    let mut known = LookupSet::new();
    reads.retain(|(_, binding, name)| known.insert((*binding, *name)));
    reads.into_iter().map(|(_, binding, name)| RequestParam { name: name.into(), binding: Some(binding), ..RequestParam::default() }).collect()
}

fn binding_of(source: &str) -> &'static str {
    match source {
        "params" => "route",
        "headers" => "header",
        "query" => "query",
        _ => "body",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reads(text: &str, request: &str) -> String {
        let line = |read: RequestParam| format!("{} {}", read.binding.unwrap_or_default(), read.name);
        scan_request_access(text, request).into_iter().map(line).collect::<Vec<_>>().join(", ")
    }

    #[test]
    fn what_is_read_of_a_request_is_named_once_in_the_order_of_the_text() {
        let text = r#"
            const { name, season: s, kit = "red", ...rest } = await req.body;
            const id = req.params.id, page = req.query["page"], again = req.params.id;
            if (req.headers.authorization && req.headers["x-club"]) save(req.file, req.files);
            req.get("x-kit"); req.header('x-fan'); req.headers.get(`x-goal`); req.files();
        "#;
        assert_eq!(
            reads(text, "req"),
            concat!(
                "body name, body season, body kit, body rest, route id, query page, header authorization, header x-club, ",
                "form file, form files, header x-kit, header x-fan, header x-goal"
            )
        );
        assert_eq!(reads("save(req.body)", "req"), "body body");
        assert_eq!(reads("save(request.body.kit)", "request"), "body kit");
    }

    #[test]
    fn the_body_of_koa_is_what_it_answers() {
        assert_eq!(reads("ctx.body = { goals: 4 }; const { a } = ctx.body;", "ctx"), "");
        assert_eq!(
            reads("const { kit } = ctx.request.body; save(ctx.request.body, ctx.request.query.page, ctx.params.id);", "ctx"),
            "body kit, body body, query page, route id"
        );
    }

    #[test]
    fn a_text_without_the_request_reads_nothing() {
        assert_eq!(reads("save(club.body)", "req"), "");
        assert_eq!(reads("save(prereq.body)", "req"), "");
        assert_eq!(reads("save(req.body)", "{ body }"), "");
    }
}
