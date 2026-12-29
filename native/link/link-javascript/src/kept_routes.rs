use link_api::Run;
use link_shared::written::after_last;
use model::{ExportInfoKind, FileId, FunctionInfo};

/// Whether the function is what the module gives as a whole: `require("./routes/clubs")(app)` runs it and never names it.
// port: src/extractors/plugins/javascript/keep-uncalled-routes.ts#jsKeepUncalledRoutes@01364cbb6e6d
pub(crate) fn keep_uncalled_routes(function: &FunctionInfo, file: FileId, run: &Run) -> bool {
    let name = run.text(function.name);
    let leaf = after_last(name, ".");
    let mut whole = run.analysis(file).exports.of(run.model()).iter().filter(|export| export.kind == ExportInfoKind::Default);
    whole.any(|export| leaf == "default" || export.source_name.is_some_and(|source| [leaf, name].contains(&run.text(source))))
}
