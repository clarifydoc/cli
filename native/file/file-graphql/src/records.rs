//! What is written of the types of a schema.

use file_core::{call_head, Class, Record, RouteHead, RouteMeta, RouteParam};
use file_schema::{Field, Request, SchemaType};
use model::Writer;

/// A type that holds data.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlEntities@16518e1c5633
pub fn entity<'t>(of: &'t SchemaType) -> Class<'t> {
    let fields =
        of.fields.iter().map(|field| file_core::Field { required: field.kind.ends_with('!'), ..file_core::Field::column(field.name, Some(&field.kind)) });
    Class { fields: fields.collect(), line: of.line, end_line: of.line, ..Class::entity(of.name, "graphql") }
}

/// A field of a root type: what a client asks for with `POST`, by the name of the field.
pub struct Route<'t> {
    pub of: &'t SchemaType<'t>,
    pub field: &'t Field<'t>,
}

impl Record for Route<'_> {
    fn write(&self, out: &mut Writer) {
        let Field { name, arguments, directives, line, .. } = self.field;
        // The arguments come in the body of the request.
        let params =
            arguments.iter().map(|(name, kind)| RouteParam { name, kind: Some(kind.into()), binding: Some("body"), ..RouteParam::default() }).collect();
        let meta = RouteMeta { inherited: &self.of.directives.guards, own: &directives.guards, params, ..RouteMeta::default() };
        let head = RouteHead { path: &format!("/graphql/{name}"), method: "POST", handler: Some(name), line: *line };
        head.write(&meta, directives.deprecated.iter().map(|text| &**text), out);
        meta.write(out);
    }
}

/// What a document asks a server for.
pub struct Asked(pub Request);

impl Record for Asked {
    fn write(&self, out: &mut Writer) {
        let Request { field, line, column } = &self.0;
        call_head(out, "api-call", "post", &format!("/graphql/{field}"), *line);
        out.key("column").whole(*column as i64);
    }
}
