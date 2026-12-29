//! What several resolvers read of the facts of one file.

use link_api::Run;
use model::{ContextValue, ContextValueKind, FileAnalysis, FileId, StoreWatch};

/// What the file writes to and watches of a store.
pub fn store_watch<'m>(run: &Run<'m>, file: FileId) -> Option<&'m StoreWatch> {
    run.analysis(file).store_watch(run.model()).map(|facts| facts.of(run.model()))
}

/// What the file provides to the components below it, or takes from those above it, in one of the ways.
pub fn context_values<'m>(run: &Run<'m>, file: &FileAnalysis, kind: ContextValueKind) -> impl Iterator<Item = &'m ContextValue> + use<'m> {
    let values = file.context_values(run.model()).unwrap_or_default().of(run.model());
    values.iter().filter(move |value| value.kind == kind)
}

/// The path of a read without the star that stands for everything below it: `filters.` for `filters.*`.
pub fn without_star(path: &str) -> &str {
    path.strip_suffix('*').unwrap_or(path)
}
