//! The schema of an API and the documents that clients send to it, wherever they stand: in files of their own or in a text of
//! code (`plugins/shared/graphql-sdl.ts`, `graphql-operations.ts`). `types` are those that a schema declares, `requests` and
//! `asked_fields` what a document asks for.

mod directives;
mod document;
mod schema;
mod text;
mod tokens;

pub use directives::Directives;
pub use document::{asked_fields, requests, Request};
pub use schema::{types, Field, SchemaType, BUILTIN};
pub use text::without_descriptions;
