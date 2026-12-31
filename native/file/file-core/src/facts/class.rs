//! A type and its members, and how it stands in the analysis.

use std::borrow::Cow;

use model::Writer;

use super::keys::{flag, names, text, text_list, write_keys, Order};
use super::Function;
use crate::records::{write_record, Record};

/// What a type is, where the TypeScript says it (`ClassInfo.kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClassKind {
    Interface,
    /// A name for a type that is written beside it.
    Type,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Class<'t> {
    pub name: Cow<'t, str>,
    pub extends: Option<Cow<'t, str>>,
    pub implements: Vec<Cow<'t, str>>,
    /// The attributes above it.
    pub decorators: Vec<Cow<'t, str>>,
    pub methods: Vec<Function<'t>>,
    pub fields: Vec<Field<'t>>,
    pub is_exported: bool,
    /// Only its members lie in its lines, and no function does.
    pub member_span_only: bool,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
    pub kind: Option<ClassKind>,
    /// It is a part of a type that another place declares.
    pub is_extension: bool,
    /// The part of the project that can name it.
    pub restricted_to: Option<Cow<'t, str>>,
    /// A call of its name makes none of it.
    pub is_not_called: bool,
    pub type_parameters: Vec<Cow<'t, str>>,
    /// It has members that its text does not say.
    pub open_members: bool,
    pub embeds: Vec<Cow<'t, str>>,
    pub structural: bool,
    pub defined_over: Option<Cow<'t, str>>,
    pub markers: Vec<Cow<'t, str>>,
    pub table: Option<Cow<'t, str>>,
    pub doc: Option<String>,
    pub order: Order,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Field<'t> {
    pub name: Cow<'t, str>,
    pub of: Option<Cow<'t, str>>,
    pub is_public: bool,
    pub read_only: bool,
    /// It is never without a value.
    pub required: bool,
    /// The field of another type that it is said to be a copy of.
    pub copy_of: Option<&'t str>,
    pub decorators: Vec<Cow<'t, str>>,
    pub markers: Vec<Cow<'t, str>>,
    /// The part of a request that the framework puts there: what it is, and by what name.
    pub bound_from: Option<(&'static str, Cow<'t, str>)>,
}

impl<'t> Class<'t> {
    /// A type that stands for a table, as a mapper says.
    ///
    // port: src/extractors/entities/base.ts#EntityExtractor.entity@f3bebeb5e80e
    pub fn entity(name: &'t str, mapper: &'static str) -> Self {
        let order = vec![("tableName", "name"), ("markers", "decorators")];
        Class { name: name.into(), is_exported: true, markers: vec!["entity".into(), mapper.into()], order, ..Class::default() }
    }
}

impl<'t> Field<'t> {
    // port: src/extractors/entities/base.ts#EntityExtractor.column@2ed491053ebd
    pub fn column(name: impl Into<Cow<'t, str>>, of: Option<&'t str>) -> Self {
        Field { name: name.into(), of: of.map(Cow::Borrowed), is_public: true, ..Field::default() }
    }
}

impl Record for Field<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("type").text_or_null(self.of.as_deref());
        out.key("visibility").text(if self.is_public { "public" } else { "private" });
        out.key("isStatic").boolean(false);
        out.key("isReadonly").boolean(self.read_only);
        flag(out, "isRequired", self.required);
        text(out, "ref", self.copy_of);
        names(out, "decorators", &self.decorators);
        names(out, "markers", &self.markers);
        if let Some((kind, name)) = &self.bound_from {
            out.key("boundFrom").object(|out| {
                out.key("kind").text(kind);
                out.key("name").text(name);
            });
        }
    }
}

impl Record for Class<'_> {
    fn write(&self, out: &mut Writer) {
        write_keys(
            self,
            &[
                ("name", |of, key, out| out.key(key).text(&of.name)),
                ("extends", |of, key, out| out.key(key).text_or_null(of.extends.as_deref())),
                ("implements", |of, key, out| text_list(out.key(key), &of.implements)),
                ("decorators", |of, key, out| text_list(out.key(key), &of.decorators)),
                ("methods", |of, key, out| out.key(key).list(&of.methods, write_record)),
                ("properties", |of, key, out| out.key(key).list(&of.fields, write_record)),
                ("isExported", |of, key, out| out.key(key).boolean(of.is_exported)),
                ("memberSpanOnly", |of, key, out| flag(out, key, of.member_span_only)),
                ("line", |of, key, out| out.key(key).whole(of.line.into())),
                ("endLine", |of, key, out| out.key(key).whole(of.end_line.into())),
                ("extension", |of, key, out| flag(out, key, of.is_extension)),
                ("restrictedTo", |of, key, out| text(out, key, of.restricted_to.as_deref())),
                ("callBuilds", |of, key, out| {
                    if of.is_not_called {
                        out.key(key).boolean(false);
                    }
                }),
                ("typeParameterNames", |of, key, out| names(out, key, &of.type_parameters)),
                ("openMembers", |of, key, out| flag(out, key, of.open_members)),
                ("kind", |of, key, out| text(out, key, of.kind.map(|kind| if kind == ClassKind::Interface { "interface" } else { "type" }))),
                ("embeds", |of, key, out| names(out, key, &of.embeds)),
                ("structural", |of, key, out| flag(out, key, of.structural)),
                ("definedOver", |of, key, out| text(out, key, of.defined_over.as_deref())),
                ("markers", |of, key, out| names(out, key, &of.markers)),
                ("tableName", |of, key, out| text(out, key, of.table.as_deref())),
                ("doc", |of, key, out| text(out, key, of.doc.as_deref())),
            ],
            &self.order,
            out,
        );
    }
}
