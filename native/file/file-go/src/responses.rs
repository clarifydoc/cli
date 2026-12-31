//! What a handler answers with: `c.JSON(http.StatusCreated, club)`, `w.WriteHeader(204)`.

use std::borrow::Cow;
use std::cell::LazyCell;
use std::ops::Range;

use file_program::{add_once, status_code, Param, Response};
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupMap;
use model::{compare, split_top_level, trim, Split};

use crate::text::Text;

/// The answers of a function that is given the context of a framework or a writer, each once. `rows` are the lines behind the
/// one of its declaration.
///
// port: src/extractors/plugins/go/responses.ts#extractGoResponses@9ca7f9d2ed9c
// port: src/extractors/plugins/go/responses.ts#splitArgs@92b78d35743d
pub fn responses<'t>(text: &Text<'t>, rows: Range<usize>, params: &[Param<'t>]) -> Vec<Response<'t>> {
    let param = |is: fn(&str) -> bool| {
        let name = params.iter().find(|param| param.of.as_deref().is_some_and(|of| is(trim(of)))).map(|param| &*param.name);
        name.filter(|name| !name.is_empty())
    };
    // port: src/extractors/plugins/go/responses.ts#CTX_TYPES@4100886208d4
    let context = param(|of| js_regex!(r"^\*?(?:gin\.Context|echo\.Context|fiber\.Ctx|gofr\.Context|iris\.Context|chi\.Context)$").test(of));
    let writer = param(|of| of == "http.ResponseWriter");
    let mut all = Vec::new();
    if context.is_none() && writer.is_none() {
        return all;
    }
    let body = text.forms.rows(text.forms.text, rows.start, rows.end);
    let locals = LazyCell::new(|| locals(body));
    let answer = |status: Option<u32>, value: Option<&'t str>| {
        let (of, keys) = value.map(|value| shape(value, &locals)).unwrap_or_default();
        Response { status, keys, of }
    };
    if let Some(name) = context {
        let methods = r"\.(?:Status\(\s*([^)]+)\)\.)?(JSON|IndentedJSON|PureJSON|SecureJSON|AsciiJSON|JSONPretty|AbortWithStatusJSON|XML|NoContent|AbortWithStatus|SendStatus|Status|String)\(";
        let calls = dynamic(&[r"\b", &escape(name), methods].concat(), "g").expect("a name is a pattern");
        for call in calls.match_all(body) {
            let open = call.end() - 1;
            let given = split_top_level(arguments(body, open), Split { quotes: "\"", trim: true, ..Split::default() });
            let first = given.first().copied();
            let told = match (call.get(2), call.get(1)) {
                (Some("Status" | "NoContent" | "AbortWithStatus" | "SendStatus"), _) => {
                    // `c.Status(201).Send(…)`
                    if js_regex!(r"^\([^)]*\)\s*\.").test(&body[open..]) {
                        continue;
                    }
                    answer(first.and_then(status_code), None)
                }
                (_, Some(status)) => answer(status_code(status), first),
                _ if given.len() >= 2 => answer(status_code(given[0]), Some(given[1])),
                _ => answer(None, first),
            };
            add_once(&mut all, told);
        }
    }
    if let Some(name) = writer {
        let name = escape(name);
        let header = dynamic(&[r"\b", &name, r"\.WriteHeader\(\s*([^)]+)\)"].concat(), "").expect("a name is a pattern").first_group(body);
        let status = header.and_then(status_code);
        let encodes = dynamic(&[r"json\.NewEncoder\(\s*", &name, r"\s*\)\.Encode\("].concat(), "").expect("a name is a pattern");
        if let Some(call) = encodes.exec(body, 0) {
            add_once(&mut all, answer(status, Some(arguments(body, call.end() - 1))));
        } else if header.is_some() {
            add_once(&mut all, answer(status, None));
        }
    }
    all
}

/// The types of the local variables that an answer may be: `var club Club`, `club := &Club{…}`.
fn locals(body: &str) -> LookupMap<&str, &str> {
    let mut all = LookupMap::new();
    let declared = js_regex!(r"\bvar\s+(\w+)\s+\*?([A-Z]\w*(?:\.[A-Z]\w*)?)\b", "g").match_all(body);
    for found in declared.chain(js_regex!(r"\b(\w+)\s*:=\s*&?([A-Z]\w*(?:\.[A-Z]\w*)?)\s*\{", "g").match_all(body)) {
        if let (Some(name), Some(of)) = (found.get(1), found.get(2)) {
            all.insert(name, of);
        }
    }
    all
}

type Shape<'t> = (Option<Cow<'t, str>>, Option<Vec<Cow<'t, str>>>);

/// The type of an answer, or its keys where it is a map that is written out.
fn shape<'t>(value: &'t str, locals: &LookupMap<&'t str, &'t str>) -> Shape<'t> {
    let value = trim(value);
    if let Some(keys) = keys(value) {
        return (None, Some(keys));
    }
    let written = js_regex!(r"^&?(\[\]\*?)?([A-Z]\w*(?:\.[A-Z]\w*)?)\s*\{").exec(value, 0);
    let of = match written.and_then(|written| Some((written.get(1).is_some(), written.get(2)?))) {
        Some((true, of)) => Some(["[]", of].concat().into()),
        Some((false, of)) => Some(of.into()),
        None => locals.get(value.strip_prefix('&').unwrap_or(value)).map(|of| Cow::Borrowed(*of)),
    };
    (of, None)
}

/// The keys of a map that is written out, in their order as texts, each once.
///
// port: src/extractors/plugins/go/responses.ts#literalKeys@f7c1f3ad5b5a
fn keys(value: &str) -> Option<Vec<Cow<'_, str>>> {
    let entries = js_regex!(r"^(?:gin\.H|fiber\.Map|echo\.Map|map\[string\](?:interface\{\}|any))\s*\{([\s\S]*)\}$").first_group(value)?;
    let mut all: Vec<_> = js_regex!(r#""([^"]+)"\s*:"#, "g").match_all(entries).filter_map(|key| key.get(1)).map(Cow::Borrowed).collect();
    all.sort_by(|a, b| compare(a, b));
    all.dedup();
    Some(all)
}

/// What a call is given: the text between its bracket and the one that closes it.
///
// port: src/extractors/plugins/go/responses.ts#argText@eea8c34f1a87
fn arguments(text: &str, open: usize) -> &str {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, open);
    while at < bytes.len() {
        match bytes[at] {
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return &text[open + 1..at];
                }
            }
            b'"' => at += bytes[at + 1..].iter().position(|byte| *byte == b'"').map_or(0, |end| end + 1),
            _ => {}
        }
        at += 1;
    }
    &text[open + 1..]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_text};

    fn read(of: &'static str, body: &str) -> String {
        with_text(body, |text| {
            let params = [Param { name: "c".into(), of: Some(of.into()), ..Param::default() }];
            responses(text, 0..text.count(), &params).iter().map(record).collect::<Vec<_>>().join(" ")
        })
    }

    #[test]
    fn a_context_answers() {
        for (body, told) in [
            ("c.JSON(http.StatusCreated, gin.H{\"name\": n, \"id\": 1, \"id\": 2})", r#"{"status":201,"keys":["id","name"]}"#),
            ("c.JSON(200, map[string]any{})", r#"{"status":200,"keys":[]}"#),
            ("c.Status(202).JSON(&Club{ID: 1})", r#"{"status":202,"type":"Club"}"#),
            ("c.Status(204)\nc.NoContent(204)\nc.Status(201).Send(x)", r#"{"status":204}"#),
            ("var club *models.Club\nclub := Club{}\nc.JSON(club)\nc.XML(code, &club)", r#"{"status":null,"type":"Club"}"#),
            ("c.JSON(200, []Club{a})\nc.JSON(200, \"a)\")\nd.JSON(1)", r#"{"status":200,"type":"[]Club"} {"status":200}"#),
            ("c.JSON(200, Club{Colors: []string{a}})\nc.JSON(201, &Club{Colors: []string{a}})", r#"{"status":200,"type":"Club"} {"status":201,"type":"Club"}"#),
            ("c.JSON(200, []*Club{a})", r#"{"status":200,"type":"[]Club"}"#),
            ("c.String(404", r#"{"status":null}"#),
        ] {
            assert_eq!(read("*gin.Context", body), told, "{body}");
            assert_eq!(read("context.Context", body), "", "{body}");
        }
    }

    #[test]
    fn a_writer_answers() {
        for (body, told) in [
            ("c.WriteHeader(http.StatusNotFound)\nc.WriteHeader(200)", r#"{"status":404}"#),
            ("c.WriteHeader(201)\njson.NewEncoder(c).Encode(Club{})", r#"{"status":201,"type":"Club"}"#),
            ("json.NewEncoder(c).Encode(club)", r#"{"status":null}"#),
        ] {
            assert_eq!(read("http.ResponseWriter", body), told, "{body}");
        }
    }
}
