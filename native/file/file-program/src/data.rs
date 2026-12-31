//! A place where a file reads or writes data, and how it stands in the analysis.

use std::borrow::Cow;

use file_core::facts::keys::{flag, names, text, whole};
use file_core::facts::Origin;
use file_core::Record;
use model::Writer;

/// A request, a statement, a message (`DataSourceInfo`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct DataSource<'t> {
    pub kind: &'static str,
    pub name: Cow<'t, str>,
    /// None: it is not known.
    pub target: Option<Cow<'t, str>>,
    /// The name that holds the target, where another file says what that is.
    pub target_ref: Option<Cow<'t, str>>,
    pub entity: Option<Cow<'t, str>>,
    /// `read` or `write`.
    pub access: Option<&'static str>,
    /// What the TypeScript says first of the two.
    pub access_first: bool,
    /// The target is a routine of the database.
    pub routine: bool,
    /// It is read beside what the statement is about.
    pub joined: bool,
    pub handler: Option<Cow<'t, str>>,
    pub topic_syntax: Option<&'static str>,
    /// From 1.
    pub line: u32,
    pub column: Option<u32>,
    /// The object that sends the request.
    pub client: Option<Cow<'t, str>>,
    pub where_fields: Vec<WhereField<'t>>,
    pub where_objects: Vec<WhereObject<'t>>,
    /// The server that a request goes to, where the file says it.
    pub base: Option<BaseRef<'t>>,
}

/// What the address of a server is known by (`CallBaseRef`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseRef<'t> {
    pub kind: &'static str,
    pub key: Cow<'t, str>,
}

impl BaseRef<'_> {
    pub(crate) fn write_to(&self, out: &mut Writer) {
        out.object(|out| {
            out.key("kind").text(self.kind);
            out.key("key").text(&self.key);
        });
    }
}

/// A field that a statement filters on, and where the value for it comes from.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct WhereField<'t> {
    pub field: Cow<'t, str>,
    pub origin: Origin<'t>,
    pub transform: Option<Cow<'t, str>>,
    /// The type that has the field.
    pub field_of: Option<Cow<'t, str>>,
}

/// An object that a statement filters on with all that it holds.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct WhereObject<'t> {
    pub origin: Origin<'t>,
    /// The fields that the function gives a value itself.
    pub except: Vec<Cow<'t, str>>,
}

/// What a statement in SQL touches.
impl<'t> From<file_core::DataSource<'t>> for DataSource<'t> {
    fn from(source: file_core::DataSource<'t>) -> Self {
        DataSource {
            kind: source.kind,
            name: source.name,
            target: Some(source.target),
            entity: source.entity,
            access: source.access,
            access_first: true,
            routine: source.routine,
            joined: source.joined,
            line: source.line,
            column: source.column,
            ..DataSource::default()
        }
    }
}

impl Record for DataSource<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("kind").text(self.kind);
        out.key("name").text(&self.name);
        out.key("target").text_or_null(self.target.as_deref());
        text(out, "targetRef", self.target_ref.as_deref());
        flag(out, "routine", self.routine);
        if self.access_first {
            text(out, "access", self.access);
        }
        text(out, "entity", self.entity.as_deref());
        if !self.access_first {
            text(out, "access", self.access);
        }
        flag(out, "joined", self.joined);
        text(out, "handler", self.handler.as_deref());
        text(out, "topicSyntax", self.topic_syntax);
        out.key("calls").empty_list();
        out.key("line").whole(self.line.into());
        whole(out, "column", self.column);
        text(out, "client", self.client.as_deref());
        out.some_list("whereFields", &self.where_fields, |out, field| {
            out.object(|out| {
                out.key("field").text(&field.field);
                out.key("origin").object(|out| field.origin.write(out));
                text(out, "transform", field.transform.as_deref());
                text(out, "fieldOf", field.field_of.as_deref());
            });
        });
        out.some_list("whereObjects", &self.where_objects, |out, object| {
            out.object(|out| {
                out.key("origin").object(|out| object.origin.write(out));
                names(out, "except", &object.except);
            });
        });
        if let Some(base) = &self.base {
            base.write_to(out.key("baseRef"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::json;

    #[test]
    fn a_statement_says_what_it_filters_on() {
        let origin = || Origin { kind: "param", name: Some("id".into()), index: Some(0), ..Origin::default() };
        let source = DataSource {
            kind: "database",
            name: "Find".into(),
            target: Some("Club".into()),
            entity: Some("Club".into()),
            access: Some("read"),
            line: 3,
            column: Some(2),
            client: Some("league".into()),
            where_fields: vec![WhereField { field: "ID".into(), origin: origin(), transform: Some("Trim".into()), field_of: Some("Club".into()) }],
            where_objects: vec![WhereObject { origin: origin(), except: vec!["Name".into()] }],
            ..DataSource::default()
        };
        assert_eq!(
            json(&source),
            r#"{"kind":"database","name":"Find","target":"Club","entity":"Club","access":"read","calls":[],"line":3,"column":2,"client":"league","whereFields":[{"field":"ID","origin":{"kind":"param","name":"id","index":0},"transform":"Trim","fieldOf":"Club"}],"whereObjects":[{"origin":{"kind":"param","name":"id","index":0},"except":["Name"]}]}"#
        );
    }

    #[test]
    fn a_message_says_who_takes_it() {
        let handler = Some("Referee.Handle".into());
        let source = DataSource { kind: "queue-consume", target_ref: Some("Topic".into()), handler, topic_syntax: Some("mqtt"), ..DataSource::default() };
        assert_eq!(
            json(&source),
            r#"{"kind":"queue-consume","name":"","target":null,"targetRef":"Topic","handler":"Referee.Handle","topicSyntax":"mqtt","calls":[],"line":0}"#
        );
    }

    #[test]
    fn a_statement_in_sql_is_a_source() {
        let hits = file_core::queries::accesses("SELECT name FROM clubs JOIN players ON 1 = 1");
        let sources: Vec<_> = hits.into_iter().map(|hit| json(&DataSource::from(hit.record(7)))).collect();
        assert_eq!(
            sources,
            [
                r#"{"kind":"database","name":"SELECT","target":"clubs","access":"read","entity":"clubs","calls":[],"line":7}"#,
                r#"{"kind":"database","name":"SELECT","target":"players","access":"read","entity":"players","joined":true,"calls":[],"line":7}"#
            ]
        );
    }
}
