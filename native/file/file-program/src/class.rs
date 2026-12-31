//! A type and its members, and how it stands in the analysis.

use std::borrow::Cow;

use file_core::facts::keys::{flag, names, text, text_list};
use file_core::facts::Function;
use file_core::{write_record, Record};
use model::Writer;

/// What a type is, where the TypeScript says it (`ClassInfo.kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClassKind {
    Interface,
    /// A name for a type that is written beside it.
    Type,
}

/// The place of what only some classes have: the TypeScript makes the record in several ways, and each has its own order.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Layout {
    #[default]
    KindLast,
    KindBeforeTheLine,
    /// Right behind its last line, with what else is known of it at once.
    KindBehindTheEnd,
    /// The type is known by what a mapper says of it alone.
    Entity,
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
    pub layout: Layout,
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
    /// The markers were there before the members were.
    pub markers_first: bool,
    pub table: Option<Cow<'t, str>>,
    pub doc: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Field<'t> {
    pub name: Cow<'t, str>,
    pub of: Option<Cow<'t, str>>,
    pub is_public: bool,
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
        Class { name: name.into(), is_exported: true, layout: Layout::Entity, markers: vec!["entity".into(), mapper.into()], ..Class::default() }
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
        out.key("isReadonly").boolean(false);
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
        out.key("name").text(&self.name);
        let is_entity = self.layout == Layout::Entity;
        if is_entity {
            text(out, "tableName", self.table.as_deref());
        }
        out.key("extends").text_or_null(self.extends.as_deref());
        text_list(out.key("implements"), &self.implements);
        text_list(out.key("decorators"), &self.decorators);
        let markers_first = is_entity || self.markers_first;
        if markers_first {
            names(out, "markers", &self.markers);
        }
        out.key("methods").list(&self.methods, write_record);
        out.key("properties").list(&self.fields, write_record);
        out.key("isExported").boolean(self.is_exported);
        flag(out, "memberSpanOnly", self.member_span_only);
        let kind = self.kind.map(|kind| if kind == ClassKind::Interface { "interface" } else { "type" });
        if self.layout == Layout::KindBeforeTheLine {
            text(out, "kind", kind);
        }
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
        if self.layout == Layout::KindBehindTheEnd {
            text(out, "kind", kind);
        }
        flag(out, "extension", self.is_extension);
        text(out, "restrictedTo", self.restricted_to.as_deref());
        if self.is_not_called {
            out.key("callBuilds").boolean(false);
        }
        names(out, "typeParameterNames", &self.type_parameters);
        flag(out, "openMembers", self.open_members);
        if self.layout == Layout::KindLast {
            text(out, "kind", kind);
        }
        names(out, "embeds", &self.embeds);
        flag(out, "structural", self.structural);
        text(out, "definedOver", self.defined_over.as_deref());
        if !markers_first {
            names(out, "markers", &self.markers);
        }
        if !is_entity {
            text(out, "tableName", self.table.as_deref());
        }
        text(out, "doc", self.doc.as_deref());
    }
}
