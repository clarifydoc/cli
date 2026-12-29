//! The names of PHP with their namespaces, `League\Events\MatchPlayed`.

use link_api::Run;
use model::FileAnalysis;

/// A name without the `\` before it that says that it is a whole one.
pub(crate) fn without_root(name: &str) -> &str {
    name.strip_prefix('\\').unwrap_or(name)
}

/// The namespace of a file, empty for none.
// port: src/extractors/plugins/php/laravel-events.ts#nsOf@dcb49931b8bc
pub(crate) fn namespace_of<'m>(run: &Run<'m>, file: &FileAnalysis) -> &'m str {
    without_root(file.declared_namespace.map_or("", |name| run.text(name)))
}
