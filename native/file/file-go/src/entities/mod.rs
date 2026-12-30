//! The types that stand for tables: the part of `src/extractors/plugins/go/entities.ts` that reads one file.
//!
//! The mappers are GORM, Ent, the one of Beego, and xorm. They are known by what a struct holds and by how it is registered,
//! which is read from the lines as they are written.

mod ent;
mod fields;
mod relations;
mod structs;

use std::borrow::Cow;

use file_program::{matching_bracket, statements, Class, Draft, Entities, Field, Layout, Relation};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use self::fields::{ref_type, Member};
use self::structs::{structs, Struct};
use crate::text::Text;

/// The entities of a file and how they belong to each other. A field that stands for the fields of another type is taken out
/// of its own.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.extract@28d39d3a64da
pub fn entities<'t>(text: &Text<'t>, source: &str, path: &str, draft: &mut Draft<'t>) -> Entities<'t> {
    let mut found = Entities::default();
    // port: src/extractors/entities/index.ts#LANGUAGE_MARKERS@99efb6a39295
    if !js_regex!(r#"\bgorm\b|gorm:"|\bent\.Schema\b|\bRegisterModel\s*\(|orm:""#).test(source) {
        return found;
    }
    let structs = structs(text);
    let file = OfFile {
        structs: structs.iter().map(|of| of.name).collect(),
        registered: registered(text),
        tables: table_names(text),
        in_migrations: js_regex!(r"(?:^|\/)migrations?\/").test(path),
    };
    let ent = ent::Schemas::of(text);
    let mut known = LookupSet::new();
    for of in structs.iter().filter(|of| of.is_closed || !of.body.is_empty()) {
        let members = fields::members(text, of);
        let (entity, relations) = if ent.declare(of.name, &members) {
            ent.entity(of)
        } else if let Some(mapper) = file.mapper(of.name, &members) {
            file.entity(of, &members, mapper)
        } else {
            continue;
        };
        drop_embedded_columns(draft, of.name);
        if known.insert(of.name) {
            found.entities.push(entity);
            found.relations.extend(relations);
        }
    }
    found
}

/// A type that stands for the fields of an entity is no column of it.
///
// port: src/extractors/plugins/go/entities.ts#dropEmbeddedColumns@f7d70cbc409b
fn drop_embedded_columns(draft: &mut Draft, name: &str) {
    if let Some(class) = draft.classes.iter_mut().find(|class| class.name == name) {
        class.fields.retain(|field| !field.markers.iter().any(|marker| marker == "embedded"));
    }
}

/// What reads the tags of a struct.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mapper {
    Gorm,
    Xorm,
    Beego,
}

impl Mapper {
    fn name(self) -> &'static str {
        match self {
            Mapper::Gorm => "gorm",
            Mapper::Xorm => "xorm",
            Mapper::Beego => "beego-orm",
        }
    }
}

/// What the structs of a file are read with.
struct OfFile<'t> {
    structs: LookupSet<&'t str>,
    /// The models that are given to a mapper by name.
    registered: LookupSet<&'t str>,
    /// The table that a type names, where it is written out.
    tables: LookupMap<&'t str, Option<&'t str>>,
    /// Each step there declares a part of a table again.
    in_migrations: bool,
}

impl<'t> OfFile<'t> {
    fn mapper(&self, name: &str, members: &[Member]) -> Option<Mapper> {
        let is_tagged = |tag: fn(&Member) -> bool| members.iter().any(tag);
        let has_xorm = is_tagged(|member| member.tags.xorm);
        if is_tagged(|member| member.tags.gorm.is_some() || member.embeds("Model", "gorm.")) {
            Some(Mapper::Gorm)
        } else if self.registered.contains(name) || is_tagged(|member| member.tags.orm.is_some()) || has_xorm && self.names_table(name) {
            Some(if has_xorm { Mapper::Xorm } else { Mapper::Beego })
        } else {
            None
        }
    }

    fn names_table(&self, name: &str) -> bool {
        self.tables.contains_key(name) && !self.in_migrations
    }

    fn entity(&self, of: &Struct<'t>, members: &[Member<'t>], mapper: Mapper) -> (Class<'t>, Vec<Relation<'t>>) {
        // A field of another type of the file, or of any type at all, stands for a relation.
        let is_column = |member: &&Member| {
            let is_polymorphic = || mapper == Mapper::Gorm && js_regex!(r"\bpolymorphic\s*:", "i").test(member.tags.gorm.unwrap_or_default());
            !member.is_function() && !self.structs.contains(member.refers_to) && !is_polymorphic()
        };
        let columns = members.iter().filter(is_column).filter_map(|member| Some(column(member.name?, member.column())));
        let relations = match mapper {
            Mapper::Gorm => relations::of_gorm(of.name, members, &self.structs),
            Mapper::Xorm | Mapper::Beego => relations::of_beego(of.name, members, &self.structs),
        };
        let entity = Class { table: self.table(of.name), ..entity(of, mapper.name(), columns.collect(), &relations) };
        (entity, relations)
    }

    /// A table that has the name of the type but for its case says nothing new.
    fn table(&self, name: &str) -> Option<Cow<'t, str>> {
        self.tables.get(name).copied().flatten().filter(|table| table.to_lowercase() != name.to_lowercase()).map(Cow::Borrowed)
    }
}

// port: src/extractors/entities/base.ts#EntityExtractor.entity@f3bebeb5e80e
fn entity<'t>(of: &Struct<'t>, mapper: &'static str, columns: Vec<Field<'t>>, relations: &[Relation<'t>]) -> Class<'t> {
    let mut related: Vec<Cow<str>> = Vec::new();
    // port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.uniq@b850425294f9
    for to in relations.iter().map(|relation| &relation.to_entity) {
        if !to.is_empty() && !related.contains(to) {
            related.push(to.clone());
        }
    }
    Class {
        name: of.name.into(),
        implements: related,
        fields: columns,
        is_exported: true,
        line: of.line,
        end_line: of.end_line,
        layout: Layout::Entity,
        markers: vec!["entity".into(), mapper.into()],
        ..Class::default()
    }
}

// port: src/extractors/entities/base.ts#EntityExtractor.column@2ed491053ebd
fn column<'t>(name: impl Into<Cow<'t, str>>, of: Option<&'t str>) -> Field<'t> {
    Field { name: name.into(), of: of.map(Cow::Borrowed), is_public: true, ..Field::default() }
}

/// The table that a type names with a method `TableName() string`: the text that it returns, if it does nothing else.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.findTableNames@cd217246d353
fn table_names<'t>(text: &Text<'t>) -> LookupMap<&'t str, Option<&'t str>> {
    let mut tables = LookupMap::new();
    for row in 0..text.count() {
        let line = text.raw(row);
        if !line.contains("TableName") {
            continue;
        }
        let method = js_regex!(r"^func\s*\(\s*(?:\w+\s+)?\*?\s*([A-Za-z_]\w*)\s*\)\s*TableName\s*\(\s*\)\s*string\s*\{(.*)$").exec(line, 0);
        let Some((of, rest)) = method.and_then(|method| Some((method.get(1)?, method.span(2)?))) else { continue };
        // Its body ends on one of the next three lines.
        let begin = text.forms.start_of(row) + rest.start;
        let body_to = |last: usize| &text.forms.text[begin..text.forms.start_of(last) + text.raw(last).len()];
        let last = (row..text.count().min(row + 4)).find(|&last| body_to(last).contains('}')).unwrap_or(text.count().min(row + 4) - 1);
        let body = match body_to(last) {
            body if body.contains("//") => text.forms.hold(row, js_regex!(r"\/\/.*$", "gm").replace(body, "")),
            body => body,
        };
        tables.insert(of, js_regex!(r#"^\s*return\s+"([^"\\]+)"\s*\}"#).first_group(body));
    }
    tables
}

/// The models that a file registers: `orm.RegisterModel(new(Club), &Player{})`.
///
// port: src/extractors/plugins/go/entities.ts#GoEntityExtractor.findBeegoRegistered@6ac7770441e6
fn registered<'t>(text: &Text<'t>) -> LookupSet<&'t str> {
    let mut models = LookupSet::new();
    let whole = text.forms.text;
    // A comment can stand within the name.
    if !whole.contains("RegisterModel") && !whole.contains("/*") {
        return models;
    }
    for statement in statements(text.forms.raw.iter().map(|line| line.text), structs::COMMENTS) {
        let Some(call) = js_regex!(r"RegisterModel(?:WithPrefix|WithSuffix)?\s*\(").exec(&*statement.text, 0) else { continue };
        let call = call.range();
        let statement = structs::held(text, statement.row, statement.text);
        let end = matching_bracket(statement, call.end - 1).unwrap_or(statement.len());
        let mut read = |arguments: &'t str| {
            let model = js_regex!(r"(?:new\(\s*&?([A-Za-z_][\w.]*)\s*\)|&\s*([A-Za-z_][\w.]*)\s*\{|\b([A-Za-z_][\w.]*)\s*\{\s*\})", "g");
            for model in model.match_all(arguments).filter_map(|model| model.first_of(1..=3)) {
                models.insert(ref_type(model));
            }
        };
        read(&statement[call.end..end]);
        // Up to the last bracket of the statement.
        if let Some(arguments) = js_regex!(r"RegisterModel(?:WithPrefix|WithSuffix)?\s*\(([\s\S]*?)\)\s*$").first_group(statement) {
            read(arguments);
        }
    }
    models
}

#[cfg(test)]
mod tests;
