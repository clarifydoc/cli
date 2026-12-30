//! What is written of the types of a schema.

use file_core::{Class, Record, RouteMeta, RouteParam};
use model::Writer;

use crate::schema::{Field, SchemaType};

/// A type that holds data.
// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlEntities@ccaf6b2551b9
pub fn entity(of: &SchemaType) -> Class<'_> {
    let fields = of.fields.iter().map(|field| file_core::Field {
        name: &field.name,
        of: Some((&*field.kind).into()),
        required: field.kind.ends_with('!'),
        ..Default::default()
    });
    Class { name: &of.name, markers: &["entity", "graphql"], fields: fields.collect(), line: of.line, end_line: of.line, ..Class::default() }
}

/// A field of a root type: what a client asks for with `POST`, by the name of the field.
pub struct Route<'t> {
    pub of: &'t SchemaType,
    pub field: &'t Field,
}

impl Record for Route<'_> {
    fn write(&self, out: &mut Writer) {
        let Field { name, arguments, directives, line, .. } = self.field;
        // The arguments come in the body of the request.
        let params =
            arguments.iter().map(|(name, kind)| RouteParam { name, kind: Some(kind.into()), binding: Some("body"), ..RouteParam::default() }).collect();
        let meta = RouteMeta { inherited: &self.of.directives.guards, own: &directives.guards, params, ..RouteMeta::default() };
        out.key("path").text(&format!("/graphql/{name}"));
        out.key("httpMethod").text("POST");
        out.key("kind").text("api");
        out.key("handler").text(name);
        out.key("calls").list([(); 0], |_, ()| ());
        out.key("middleware").list(meta.middleware().chain(directives.deprecated.iter().map(|text| &**text)), |out, text| out.text(text));
        out.key("line").whole((*line).into());
        meta.write(out);
    }
}
