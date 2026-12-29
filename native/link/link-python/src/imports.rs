use crate::standard_library::standard_import;
use js_regex::js_regex;
use link_api::{ImportCx, ImportedFile};
use link_shared::{ancestor_dirs, dir_of, join_dir, normalize_join, relative_module_path};
use lookup::LookupMap;
use model::FileId;

/// The file that an import names: `clubs/models.py` for `from clubs.models import Club`, `league/base.py` for
/// `from league import base`, the module beside the importer for `from .sub import fixtures`. The standard library and a
/// package name none.
// port: src/extractors/plugins/python/module-resolver.ts#resolvePythonImport@2b696140d5ac
pub(crate) fn resolve_import(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    if source.is_empty() {
        return None;
    }
    let (path, specifier) = (cx.path(importing), specifier.filter(|name| !name.is_empty()));
    if !source.starts_with('.') {
        if standard_import(path, source, &|path| cx.file(path).is_some()) {
            return None;
        }
        return resolve_module(importing, source, specifier, cx).or_else(|| under_another_root(importing, source, specifier, cx));
    }
    let joined = normalize_join(dir_of(path), &relative_module_path(source));
    let own = [format!("{joined}.py"), format!("{joined}/__init__.py"), format!("{joined}.pyw")];
    let found = below(&joined, specifier).chain(own).find_map(|path| cx.file(&path));
    found
}

/// What the paths of the files say of an import: the file of a dotted path, or that it names none, and the module that a
/// relative import lists. A relative import of a name in a module (`from .club import Match`) is left to the general rules.
// port: src/extractors/plugins/python/module-resolver.ts#resolvePythonImportByFiles@715a4fbd820d
pub(crate) fn resolve_import_by_files(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx) -> ImportedFile {
    let (path, specifier) = (cx.path(importing), specifier.filter(|name| !name.is_empty()));
    if !path.ends_with(".py") {
        return ImportedFile::Unknown;
    }
    if !source.starts_with(['.', '/']) {
        return resolve_module(importing, source, specifier, cx).map_or(ImportedFile::Outside, ImportedFile::At);
    }
    let joined = normalize_join(dir_of(path), &relative_module_path(source));
    let listed = below(&joined, specifier).find_map(|path| cx.file(&path));
    listed.map_or(ImportedFile::Unknown, ImportedFile::At)
}

/// The two files that a module below a directory may be: what an import lists may be such a module.
fn below<'a>(dir: &'a str, name: Option<&'a str>) -> impl Iterator<Item = String> + 'a {
    name.into_iter().flat_map(move |name| [format!("{dir}/{name}.py"), format!("{dir}/{name}/__init__.py")])
}

/// The files that a dotted path may be, the module that an import lists before the one of the path itself.
fn files_of<'a>(base: &'a str, specifier: Option<&'a str>) -> impl Iterator<Item = String> + 'a {
    below(base, specifier).chain([format!("{base}.py"), format!("{base}/__init__.py")])
}

/// The file of a dotted path. The analysis does not know from which directory Python reads it, so each directory around the
/// importing file may be the one, the nearest first.
// port: src/extractors/plugins/python/module-resolver.ts#resolvePythonModule@170775f6c5c3
fn resolve_module(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    if !is_module_text(source) {
        return None;
    }
    let module = source.replace('.', "/");
    ancestor_dirs(cx.path(importing)).find_map(|root| {
        let base = join_dir(root, &module);
        let mut found = files_of(&base, specifier).filter_map(|path| cx.file(&path));
        found.find(|file| *file != importing)
    })
}

/// Whether a text is a path of names. A part after the first may start with a digit in one that is imported at run time.
// port: src/extractors/plugins/python/identifiers.ts#isModuleText@b99ebf59c274
fn is_module_text(text: &str) -> bool {
    js_regex!(r"^[\p{XID_Start}_]\p{XID_Continue}*(?:\.\p{XID_Continue}+)*$", "u").test(text)
}

/// Whether a text is one name.
// port: src/extractors/plugins/python/identifiers.ts#isName@51fb80c72e67
pub(crate) fn is_name(text: &str) -> bool {
    js_regex!(r"^[\p{XID_Start}_]\p{XID_Continue}*$", "u").test(text)
}

// port: src/extractors/plugins/python/identifiers.ts#isDottedName@9cecdeb6a0bd
fn is_dotted_name(text: &str) -> bool {
    js_regex!(r"^[\p{XID_Start}_]\p{XID_Continue}*(?:\.[\p{XID_Start}_]\p{XID_Continue}*)*$", "u").test(text)
}

/// The Python files by the last two parts of their path: `models.py` and `__init__.py` alone are the names of hundreds.
struct FilesByEnd(LookupMap<String, Vec<FileId>>);

// port: src/extractors/plugins/python/module-resolver.ts#endOf@ea32940b0437
fn end_of(path: &str) -> &str {
    path.rmatch_indices('/').nth(1).map_or(path, |(at, _)| &path[at + 1..])
}

/// The one file that ends with the path of the import, where no directory around the importer holds it: the code of the
/// project lies below another one (`e2e/seed.py` imports `league.models` of `src/league/models.py`). A path of one name
/// says too little, and of two files neither is chosen.
// port: src/extractors/plugins/python/module-resolver.ts#underAnotherRoot@38264a6c1c74
fn under_another_root(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    if !source.contains('.') || !is_dotted_name(source) {
        return None;
    }
    let by_end = cx.memo(|| {
        let mut by_end = FilesByEnd(LookupMap::new());
        for file in cx.files() {
            let path = cx.path(file.file_path);
            if path.ends_with(".py") {
                by_end.0.entry(end_of(path).to_string()).or_default().push(file.file_path);
            }
        }
        by_end
    });
    let module = source.replace('.', "/");
    for path in files_of(&module, specifier) {
        let ends = |file: &&FileId| cx.path(**file).strip_suffix(path.as_str()).is_some_and(|root| root.ends_with('/'));
        let mut hits = by_end.0.get(end_of(&path)).into_iter().flatten().filter(|file| **file != importing).filter(ends);
        if let Some(first) = hits.next() {
            return hits.next().is_none().then_some(*first);
        }
    }
    None
}
