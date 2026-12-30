use js_regex::js_regex;
use link_api::{ImportCx, Run};
use link_shared::written::ends_with_part;
use link_shared::{dir_of, file_name, normalize_join, only};
use lookup::LookupMap;
use model::FileId;

/// The files of the run by their names in small letters.
struct ByName(LookupMap<String, Vec<FileId>>);

/// What an `include` pastes in.
// port: src/extractors/plugins/asm/includes.ts#resolveAsmImport@4bf2d40d8751
pub(crate) fn resolve_import(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    resolve_include(importing, source, &cx)
}

/// The file at that path from the folder of the including one, in any case; else, of the files whose path ends with it, the one
/// that shares the most folders with the including file. Of two equally near neither is chosen.
// port: src/extractors/plugins/asm/includes.ts#resolveAsmInclude@324ef57d6e2e
fn resolve_include(importing: FileId, source: &str, run: &Run) -> Option<FileId> {
    if source.starts_with('/') || js_regex!(r"^[A-Za-z]:").test(source) {
        return None;
    }
    let from = dir_of(run.path(importing));
    // The folders that a `..` climbs are those of the build; the rest is the path.
    let tail = normalize_join("", source).to_lowercase();
    let by_name = run.memo(|| files_by_name(run));
    let named = || by_name.0.get(file_name(&tail)).into_iter().flatten().copied().filter(|file| *file != importing);
    let beside = normalize_join(from, source).to_lowercase();
    let mut exact = named().filter(|file| run.path(*file).to_lowercase() == beside).peekable();
    if exact.peek().is_some() {
        return only(exact);
    }
    let ending = || named().filter(|file| ends_with_part(&run.path(*file).to_lowercase(), &tail, "/"));
    let shared = |file: FileId| shared_folders(from, dir_of(run.path(file)));
    let most = ending().map(shared).max()?;
    only(ending().filter(|file| shared(*file) == most))
}

// port: src/extractors/plugins/asm/includes.ts#filesNamed@d01f9bd7e370
fn files_by_name(run: &Run) -> ByName {
    let mut index: LookupMap<String, Vec<FileId>> = LookupMap::new();
    for file in run.files() {
        index.entry(file_name(run.path(file.file_path)).to_lowercase()).or_default().push(file.file_path);
    }
    ByName(index)
}

/// How many leading folders two folders share.
// port: src/extractors/plugins/shared/path-utils.ts#sharedFolders@5fade1bdfd1a
fn shared_folders(a: &str, b: &str) -> usize {
    a.split('/').zip(b.split('/')).take_while(|(a, b)| a == b).count()
}
