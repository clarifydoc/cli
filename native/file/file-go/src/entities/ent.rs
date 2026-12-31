//! The schemas of Ent: their columns and their edges are what two methods return.

use file_program::{Class, Field, Relation, Said};
use js_regex::js_regex;
use lookup::LookupMap;

use super::entity;
use super::fields::{on_one_line, ref_type, Member};
use super::structs::{Place, Struct};
use crate::text::Text;

/// The bodies of the methods `Fields()` and `Edges()`, by the type that they belong to.
pub struct Schemas<'t> {
    fields: LookupMap<&'t str, Vec<&'t str>>,
    edges: LookupMap<&'t str, Vec<&'t str>>,
}

impl<'t> Schemas<'t> {
    // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.collectEntMethod@6f52e5a87fb1
    pub fn of(text: &Text<'t>) -> Self {
        Schemas { fields: bodies(text, "Fields"), edges: bodies(text, "Edges") }
    }

    /// Whether a struct is a schema: it holds `ent.Schema`, or it has one of the two methods.
    pub fn declare(&self, name: &str, members: &[Member]) -> bool {
        members.iter().any(|member| member.embeds("Schema", "ent.")) || self.fields.contains_key(name) || self.edges.contains_key(name)
    }

    pub fn entity(&self, of: &Struct<'t>) -> (Class<'t>, Vec<Relation<'t>>) {
        let bodies = |of: Option<&Vec<&'t str>>| of.cloned().unwrap_or_default();
        // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.parseEntFields@3f18ab845981
        let head = js_regex!(r#"^field\.([A-Za-z_]\w*)\s*\(\s*"([^"]+)""#);
        let fields = bodies(self.fields.get(of.name)).into_iter().flat_map(|body| calls(body, "field"));
        let columns = fields.filter_map(|call| head.exec(call, 0)).filter_map(|field| Some(Field::column(on_one_line(field.get(2)?), field.get(1))));
        let columns = columns.collect();
        let edges = bodies(self.edges.get(of.name)).into_iter().flat_map(|body| calls(body, "edge"));
        let edges: Vec<_> = edges.filter_map(|call| edge(of.name, call)).collect();
        (entity(of, "ent", columns, &edges), edges)
    }
}

/// The bodies of a method, each without its comments, from behind its first brace up to the one that closes it. One that
/// opens none on its line has the next block of the file for a body.
fn bodies<'t>(text: &Text<'t>, name: &str) -> LookupMap<&'t str, Vec<&'t str>> {
    let head = format!(r"^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)\s*\)\s*{name}\s*\(");
    let head = js_regex::dynamic(&head, "").expect("a name is a pattern");
    let mut all: LookupMap<&str, Vec<&str>> = LookupMap::new();
    let count = text.count();
    let mut row = 0;
    while row < count {
        let line = text.raw(row);
        let Some(of) = Some(line).filter(|line| line.contains(name)).and_then(|line| head.first_group(line)) else {
            row += 1;
            continue;
        };
        let mut place = Place::default();
        let mut body = Vec::new();
        while row < count && !place.is_closed {
            let is_open = place.depth > 0;
            let code = place.read(text.raw(row));
            let from = if is_open { Some(0) } else { code.find('{').map(|brace| brace + 1) };
            body.extend(from.map(|from| code[from..].to_string()));
            row += 1;
        }
        all.entry(of).or_default().push(text.forms.hold(body.join("\n")));
    }
    all
}

/// Each call of a body, with all that is called on it: up to where the next one begins.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.splitEntCalls@a243c5404e4b
fn calls<'t>(body: &'t str, name: &str) -> Vec<&'t str> {
    // A string is passed over: what it holds calls nothing.
    let begin = js_regex::dynamic(&format!(r#""(?:[^"\\]|\\.)*"|`[^`]*`|\b{name}\."#), "g").expect("a name is a pattern");
    let begins: Vec<usize> = begin.match_all(body).filter(|call| call.as_str().starts_with(name)).map(|call| call.start()).collect();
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
