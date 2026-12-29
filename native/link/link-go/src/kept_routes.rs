use link_api::Run;
use link_shared::dir_of;
use link_shared::written::after_last;
use model::{FileId, FunctionInfo};

/// Whether another repository can call the function that registers the routes: it is exported, and no import of the project
/// names its package, so the package is what a library offers.
// port: src/extractors/plugins/go/router-fn-resolver.ts#goKeepUncalledRoutes@7f9fecab3752
pub(crate) fn keep_uncalled_routes(function: &FunctionInfo, file: FileId, run: &Run) -> bool {
    let name = run.text(function.name);
    let leaf = after_last(name, ".");
    if !leaf.starts_with(|first: char| first.is_ascii_uppercase()) {
        return false;
    }
    let package = dir_of(run.path(file));
    let names_it = |source: &str| source.strip_suffix(package).is_some_and(|before| before.is_empty() || before.ends_with('/'));
    package.is_empty() || !run.files().iter().any(|file| file.imports.of(run.model()).iter().any(|import| names_it(run.text(import.source))))
}
