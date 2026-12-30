//! The schemas of Ent: their columns and their edges are what two methods return.

use file_program::{Class, Relation, Said};
use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;

use super::fields::{on_one_line, ref_type, Member};
use super::structs::{open_braces, Struct};
use super::{column, entity};
use crate::text::Text;

/// The bodies of the methods `Fields()` and `Edges()`, by the type that they belong to.
pub struct Schemas<'t> {
    fields: LookupMap<&'t str, Vec<&'t str>>,
    edges: LookupMap<&'t str, Vec<&'t str>>,
}

impl<'t> Schemas<'t> {
    // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.collectEntMethod@8a49bafe3a5d
    pub fn of(text: &Text<'t>) -> Self {
        let fields = js_regex!(r"^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)\s*\)\s*Fields\s*\(");
        let edges = js_regex!(r"^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)\s*\)\s*Edges\s*\(");
        Schemas { fields: bodies(text, "Fields", fields), edges: bodies(text, "Edges", edges) }
    }

    /// Whether a struct is a schema: it holds `ent.Schema`, or it has one of the two methods.
    pub fn declare(&self, name: &str, members: &[Member]) -> bool {
        members.iter().any(|member| member.embeds("Schema", "ent.")) || self.fields.contains_key(name) || self.edges.contains_key(name)
    }

    pub fn entity(&self, of: &Struct<'t>) -> (Class<'t>, Vec<Relation<'t>>) {
        let bodies = |of: Option<&Vec<&'t str>>| of.cloned().unwrap_or_default();
        // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.parseEntFields@3f18ab845981
        let head = js_regex!(r#"^field\.([A-Za-z_]\w*)\s*\(\s*"([^"]+)""#);
        let fields = bodies(self.fields.get(of.name)).into_iter().flat_map(|body| calls(body, js_regex!(r"\bfield\.", "g")));
        let columns = fields.filter_map(|call| head.exec(call, 0)).filter_map(|field| Some(column(on_one_line(field.get(2)?), field.get(1))));
        let columns = columns.collect();
        let edges = bodies(self.edges.get(of.name)).into_iter().flat_map(|body| calls(body, js_regex!(r"\bedge\.", "g")));
        let edges: Vec<_> = edges.filter_map(|call| edge(of.name, call)).collect();
        (entity(of, "ent", columns, &edges), edges)
    }
}

/// The bodies of a method, each from behind its first brace to the end of the line that closes it. One that opens none on
/// its line has the next block of the file for a body.
fn bodies<'t>(text: &Text<'t>, name: &str, head: &JsRegex) -> LookupMap<&'t str, Vec<&'t str>> {
    let mut all: LookupMap<&str, Vec<&str>> = LookupMap::new();
    let count = text.count();
    let mut next = 0;
    while next < count {
        let row = next;
        next += 1;
        let line = text.raw(row);
        let Some(of) = Some(line).filter(|line| line.contains(name)).and_then(|line| head.first_group(line)) else { continue };
        let mut depth = 0;
        let mut begin = None;
        let mut end = text.forms.text.len();
        for at in row..count {
            let line = text.raw(at);
            let (more, _) = open_braces(line, None);
            depth += more;
            if begin.is_none() && more > 0 {
                let brace = if at == row { line.find('{').map_or(0, |brace| brace + 1) } else { 0 };
                begin = Some(text.forms.start_of(at) + brace);
            }
            next = at + 1;
            if begin.is_some() && depth <= 0 {
                end = text.forms.start_of(at) + line.len();
                break;
            }
        }
        all.entry(of).or_default().push(begin.map_or("", |begin| &text.forms.text[begin..end]));
    }
    all
}

/// Each call of a body, with all that is called on it: up to where the next one begins.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.splitEntCalls@e11a3c746abd
fn calls<'t>(body: &'t str, begin: &JsRegex) -> Vec<&'t str> {
    let begins: Vec<usize> = begin.match_all(body).map(|call| call.start()).collect();
    let ends = begins.iter().skip(1).copied().chain([body.len()]);
    begins.iter().zip(ends).map(|(&begin, end)| &body[begin..end]).collect()
}

/// `edge.To("players", Player.Type)` and `edge.From("club", Club.Type).Ref("players").Unique()`.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.parseEntEdges@4f48b8c646a4
fn edge<'t>(of: &'t str, call: &'t str) -> Option<Relation<'t>> {
    let head = js_regex!(r#"^edge\.(To|From)\s*\(\s*"([^"]+)"\s*,\s*\(?\s*\*?\s*([A-Za-z_][\w.]*)\s*\)?\s*\.\s*Type"#).exec(call, 0)?;
    let is_unique = js_regex!(r"\.\s*Unique\s*\(").test(call);
    Some(Relation {
        from_entity: of.into(),
        from_field: on_one_line(head.get(2)?),
        to_entity: ref_type(head.get(3)?).into(),
        cardinality: match (head.get(1)?, is_unique) {
            ("To", true) => "one-to-one",
            ("To", false) => "one-to-many",
            (_, true) => "many-to-one",
            (_, false) => "many-to-many",
        },
        inverse_field: Said::of(js_regex!(r#"\.\s*Inverse\s*\(\s*"([^"]+)""#).first_group(call).map(on_one_line)),
        orm: "ent",
        confidence: "EXTRACTED",
        ..Relation::default()
    })
}
