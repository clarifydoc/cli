//! The dispatch resolvers of the plugin, each in a file of its own.

pub mod aiosql;
mod classes;
pub mod django_command;
pub mod django_template_url;
mod drf;
pub mod drf_action;
pub mod drf_serializer;
pub mod pytest_fixture;

use link_api::{Run, Text};
use model::Str;

/// The symbol that a route has as the source of a link.
fn route_symbol(run: &Run, method: Option<Str>, path: Str) -> Text {
    run.texts.keep(&format!("route:{} {}", method.map_or("USE", |method| run.text(method)), run.text(path)))
}
