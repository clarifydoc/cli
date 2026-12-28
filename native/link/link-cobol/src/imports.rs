use js_regex::js_regex;
use link_api::{ImportCx, Run};
use link_shared::{stem_index, unique_other};
use lookup::LookupMap;
use model::FileId;

/// The COBOL files of the run by their names in capitals.
struct ByStem(LookupMap<String, Vec<FileId>>);

/// What a `COPY` brings in.
// port: src/extractors/plugins/cobol/manifest.ts#cobolManifest.resolveImport@d1fae43f24ca
pub(crate) fn resolve_import(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    resolve_copybook(importing, source, &cx)
}

/// The one COBOL file whose name is that of the `COPY`, in any case and whatever its ending: `COPY KIT.` and
/// `COPY 'copy/KIT.CPY'.` are `kit.cpy`. Of two files neither is chosen: one may be the copybook of another environment.
// port: src/extractors/plugins/cobol/resolve.ts#resolveCopybook@03612ce9ca6b
fn resolve_copybook(importing: FileId, source: &str, run: &Run) -> Option<FileId> {
    let written = source.rsplit(['/', '\\']).next().unwrap_or(source);
    let name = js_regex!(r"\.(?:cpy|cbl|cob|dcl|copy)$", "i").replace(written, "").to_uppercase();
    if name.is_empty() {
        return None;
    }
    let files = run.memo(|| ByStem(stem_index(run, js_regex!(r"\.(?:cpy|cbl|cob|dcl)$", "i"))));
    unique_other(files.0.get(&name)?, importing)
}
