use js_regex::js_regex;
use link_api::ImportCx;
use link_shared::{ancestor_dirs, only};
use model::FileId;

/// What an import names. `` `include "axi/assign.svh" `` is looked for from the folder of the file upwards, in each folder and
/// in the `include/` beside it, and then by the end of its path, which one file alone may have: where a tool searches is
/// said in its options and in no file. `import door_pkg::*;` is the one file that declares the package.
// port: src/extractors/plugins/systemverilog/resolve.ts#resolveSystemVerilogImport@4e8f618fbd91
pub(crate) fn resolve_import(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    if !source.contains('/') && !js_regex!(r"\.(?:svh|vh|sv|v)$").test(source) {
        return only(cx.declared_by(source)).copied();
    }
    let clean = source.strip_prefix("./").unwrap_or(source);
    for dir in ancestor_dirs(cx.path(importing)) {
        let beside = if dir.is_empty() { [String::new(), "include/".to_owned()] } else { [format!("{dir}/"), format!("{dir}/include/")] };
        if let Some(file) = beside.iter().find_map(|base| cx.file(&[base, clean].concat())) {
            return Some(file);
        }
    }
    let ends = |path: &str| path.strip_suffix(clean).is_some_and(|before| before.is_empty() || before.ends_with('/'));
    only(cx.files().iter().map(|file| file.file_path).filter(|file| ends(cx.path(*file))))
}
