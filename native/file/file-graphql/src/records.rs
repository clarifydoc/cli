//! What is written of the types of a schema.

use file_core::{is_column, Class, Record, RouteMeta, RouteParam};
use model::{Kind, Writer};

use crate::schema::{Field, SchemaType};

/// A type that holds data.
pub struct Entity<'t>(pub &'t SchemaType);

impl<'t> Entity<'t> {
    fn columns(&self) -> impl Iterator<Item = &'t Field> {
        self.0.fields.iter().filter(|field| is_column(&field.name))
    }
}

// port: src/extractors/plugins/shared/graphql-sdl.ts#extractGraphqlEntities@ccaf6b2551b9
impl Record for Entity<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.0.name);
        out.key("extends").null();
        out.key("implements").list([(); 0], |_, ()| ());
        out.key("decorators").list([(); 0], |_, ()| ());
        out.key("markers").list(["entity", "graphql"], |out, marker| out.text(marker));
        out.key("methods").list([(); 0], |_, ()| ());
        out.key("properties").list(self.columns(), |out, field| {
            out.open(Kind::Object);
            out.key("name").text(&field.name);
            out.key("type").text(&field.kind);
            out.key("visibility").text("public");
            out.key("isStatic").boolean(false);
            out.key("isReadonly").boolean(false);
            if field.kind.ends_with('!') {
                out.key("isRequired").boolean(true);
            }
            out.close(Kind::Object);
        });
        out.key("isExported").boolean(true);
        out.key("line").whole(self.0.line.into());
        out.key("endLine").whole(self.0.line.into());
    }
}

impl Class for Entity<'_> {
    fn name(&self) -> &str {
        &self.0.name
    }

    fn line(&self) -> u32 {
        self.0.line
    }

    fn fields(&self) -> impl Iterator<Item = (&str, &str)> {
        self.columns().map(|field| (&*field.name, &*field.kind))
    }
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
        let params = arguments.iter().map(|(name, kind)| RouteParam { name, kind, binding: "body" }).collect();
        let meta = RouteMeta { inherited: &self.of.directives.guards, own: &directives.guards, params };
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
