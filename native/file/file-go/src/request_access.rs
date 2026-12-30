//! What a handler reads of a request: `c.Param("id")`, `json.NewDecoder(r.Body).Decode(&club)`.

use std::ops::Range;

use file_program::RequestAccess;
use js_regex::{dynamic, js_regex, JsRegex};
use lookup::LookupMap;

use crate::text::Text;

/// What the calls fill that take a part of the request as a whole.
///
// port: src/extractors/plugins/go/request-access.ts#TYPED_BIND@62a369e70d7b
fn wholes() -> [(&'static str, &'static JsRegex); 6] {
    [
        (
            "body",
            js_regex!(
                r"\.\s*(?:ShouldBindJSON|BindJSON|ShouldBind|Bind|MustBindWith|ShouldBindBodyWith|ShouldBindXML|BindXML|ShouldBindYAML|BindYAML|ShouldBindTOML|BodyParser)\s*\(\s*&?([a-zA-Z_]\w*)",
                "g"
            ),
        ),
        ("body", js_regex!(r"json\.NewDecoder\s*\([^)]*\.Body\s*\)\s*\.\s*Decode\s*\(\s*&?([a-zA-Z_]\w*)", "g")),
        ("query", js_regex!(r"\.\s*(?:ShouldBindQuery|BindQuery|QueryParser)\s*\(\s*&?([a-zA-Z_]\w*)", "g")),
        ("route", js_regex!(r"\.\s*(?:ShouldBindUri|BindUri|ParamsParser)\s*\(\s*&?([a-zA-Z_]\w*)", "g")),
        ("header", js_regex!(r"\.\s*(?:ShouldBindHeader|BindHeader|ReqHeaderParser)\s*\(\s*&?([a-zA-Z_]\w*)", "g")),
        ("form", js_regex!(r"\.\s*ShouldBindWith\s*\(\s*&?([a-zA-Z_]\w*)\s*,\s*binding\.Form", "g")),
    ]
}

/// The calls that take a value by its name.
///
// port: src/extractors/plugins/go/request-access.ts#NAMED_ACCESS@fd03962bcd32
fn values() -> [(&'static str, &'static JsRegex); 11] {
    [
        ("route", js_regex!(r#"\.\s*(?:Param|Params|PathValue)\s*\(\s*"([\w.-]+)""#, "g")),
        ("route", js_regex!(r#"\.\s*Params\s*\.\s*ByName\s*\(\s*"([\w.-]+)""#, "g")),
        ("route", js_regex!(r#"\bchi\.URLParam\s*\(\s*\w+\s*,\s*"([\w.-]+)""#, "g")),
        ("route", js_regex!(r#"\bmux\.Vars\s*\(\s*\w+\s*\)\s*\[\s*"([\w.-]+)""#, "g")),
        ("route", js_regex!(r#"\b\w+\.ByName\s*\(\s*"([\w.-]+)""#, "g")),
        ("query", js_regex!(r#"\.\s*(?:Query|DefaultQuery|GetQuery|QueryArray|QueryMap|QueryParam|QueryParams)\s*\(\s*"([\w.-]+)""#, "g")),
        ("query", js_regex!(r#"\.URL\.Query\s*\(\s*\)\s*\.\s*Get\s*\(\s*"([\w.-]+)""#, "g")),
        ("form", js_regex!(r#"\.\s*(?:PostForm|DefaultPostForm|GetPostForm|PostFormArray|FormValue|PostFormValue|FormFile)\s*\(\s*"([\w.-]+)""#, "g")),
        ("header", js_regex!(r#"\.\s*(?:GetHeader)\s*\(\s*"([\w.-]+)""#, "g")),
        ("header", js_regex!(r#"\.Header\s*\.\s*Get\s*\(\s*"([\w.-]+)""#, "g")),
        ("header", js_regex!(r#"\.Header\s*\(\s*\)\s*\.\s*Get\s*\(\s*"([\w.-]+)""#, "g")),
    ]
}

/// What a line declares: `var club Club`, `var club = Club{`, `club := &Club{`, `club := new(Club)`.
fn declared(line: &str) -> Option<(&str, &str)> {
    // port: src/extractors/plugins/go/request-access.ts#VAR_DECL_RE@081b5d4839ea
    let found = js_regex!(r"^\s*var\s+([a-zA-Z_]\w*)\s+\*?([\w.\[\]]+)\s*$").exec(line, 0);
    // port: src/extractors/plugins/go/request-access.ts#VAR_INIT_RE@441de2d7ba8d
    let found = found.or_else(|| js_regex!(r"^\s*var\s+([a-zA-Z_]\w*)\s*=\s*&?([\w.\[\]]+)\s*\{").exec(line, 0));
    // port: src/extractors/plugins/go/request-access.ts#SHORT_LIT_RE@cae47863ea18
    let found = found.or_else(|| js_regex!(r"^\s*([a-zA-Z_]\w*)\s*:=\s*&?([\w.\[\]]+)\s*\{").exec(line, 0));
    // port: src/extractors/plugins/go/request-access.ts#SHORT_NEW_RE@e6296ad51022
    let found = found.or_else(|| js_regex!(r"^\s*([a-zA-Z_]\w*)\s*:=\s*new\s*\(\s*([\w.\[\]]+)\s*\)").exec(line, 0))?;
    found.get(1).zip(found.get(2))
}

/// The parts of a request that a function reads, each once. `rows` are the lines behind the one of its declaration.
///
// port: src/extractors/plugins/go/request-access.ts#extractGoRequestAccess@a0dd72509893
pub fn access<'t>(text: &Text<'t>, rows: Range<usize>) -> Vec<RequestAccess<'t>> {
    let mut all: Vec<RequestAccess> = Vec::new();
    let mut add = |name: Option<&'t str>, of: Option<&'t str>, binding: &'static str| {
        let name = name.unwrap_or_default();
        if !all.iter().any(|known| known.binding == binding && known.name == name) {
            all.push(RequestAccess { name: name.into(), of: of.map(Into::into), binding });
        }
    };
    let mut locals: LookupMap<&str, &str> = LookupMap::new();
    // The names that hold the values of the route, or those of the query.
    let (mut routes, mut queries): (Vec<&str>, Vec<&str>) = (Vec::new(), Vec::new());
    for row in rows {
        let line = text.raw(row);
        let line = if line.contains("//") { js_regex!(r"\/\/.*$").exec(line, 0).map_or(line, |comment| &line[..comment.start()]) } else { line };
        if let Some((name, of)) = declared(line) {
            locals.insert(name, of);
        }
        if line.contains('(') {
            // port: src/extractors/plugins/go/request-access.ts#VARS_ALIAS_RE@4f1d10393099
            note(&mut routes, js_regex!(r"^\s*([a-zA-Z_]\w*)\s*:=\s*mux\.Vars\s*\(").first_group(line));
            // port: src/extractors/plugins/go/request-access.ts#QUERY_ALIAS_RE@2930b85d881f
            note(&mut queries, js_regex!(r"^\s*([a-zA-Z_]\w*)\s*:=\s*\w+(?:\.Request)?\.URL\.Query\s*\(\s*\)\s*$").first_group(line));
            for (binding, pattern) in wholes() {
                for found in pattern.match_all(line) {
                    add(found.get(1), found.get(1).and_then(|name| locals.get(name)).copied(), binding);
                }
            }
            for (binding, pattern) in values() {
                pattern.match_all(line).for_each(|found| add(found.get(1), None, binding));
            }
        }
        let held = |names: &[&'t str], behind: &str, binding: &'static str, add: &mut dyn FnMut(Option<&'t str>, Option<&'t str>, &'static str)| {
            for name in names.iter().filter(|name| line.contains(**name)) {
                let reads = dynamic(&[r"\b", name, behind].concat(), "g").expect("a name is a pattern");
                reads.match_all(line).for_each(|found| add(found.get(1), None, binding));
            }
        };
        held(&routes, r#"\s*\[\s*"([\w.-]+)""#, "route", &mut add);
        held(&queries, r#"\s*\.\s*Get\s*\(\s*"([\w.-]+)""#, "query", &mut add);
    }
    all
}

fn note<'t>(names: &mut Vec<&'t str>, name: Option<&'t str>) {
    names.extend(name.filter(|name| !names.contains(name)));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_handler_reads_parts_of_a_request() {
        let source = [
            "var club store.Club",
            "c.ShouldBindJSON(&club) // c.Param(\"no\")",
            "json.NewDecoder(r.Body).Decode(&other)",
            "var filter = Filter{}",
            "c.BindQuery(&filter); c.Param(\"id\"); c.Param(\"id\")",
            "page := &Page{}",
            "c.BindUri(page)",
            "head := new(Head)",
            "c.BindHeader(head)",
            "c.ShouldBindWith(&form, binding.Form)",
            "ps.ByName(\"a\"); c.Params.ByName(\"b\"); chi.URLParam(r, \"c\"); mux.Vars(r)[\"d\"]",
            "c.Query(\"e\"); r.URL.Query().Get(\"f\"); r.FormValue(\"g\"); c.GetHeader(\"h\"); r.Header.Get(\"i\"); w.Header().Get(\"j\")",
            "vars := mux.Vars(r)",
            "use(vars[\"k\"])",
            "q := r.URL.Query()",
            "q.Get(\"l\")",
        ];
        let expected =
            "body club store.Club|body other -|query filter Filter|route id -|route page Page|header head Head|form form -|route b -|route c -|route d -|\
            route a -|query e -|query f -|form g -|header h -|header i -|header j -|route k -|query l -";
        with_text(&source.join("\n"), |text| {
            let told =
                access(text, 0..text.count()).iter().map(|of| format!("{} {} {}", of.binding, of.name, of.of.as_deref().unwrap_or("-"))).collect::<Vec<_>>();
            assert_eq!(told.join("|"), expected);
        });
    }
}
