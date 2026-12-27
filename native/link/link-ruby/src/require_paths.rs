use link_api::ImportCx;
use link_shared::ancestor_dirs;
use lookup::LookupMap;
use model::FileId;
use std::rc::Rc;

/// The file that a `require "league/club"` loads: `league/club.rb`, never a directory. Ruby looks for it on its load path,
/// which the analysis does not know, so each directory around the importer and its `lib/` may hold it, the nearest first.
/// Where none does, it is the one file whose path ends that way. No file for a gem or the standard library.
///
/// A path with `./` is read from the working directory, which is one of those directories; one with `../` is read from the
/// directory of the importer alone.
// port: src/extractors/plugins/ruby/require-paths.ts#resolveRubyRequire@d6db68e26658
pub(crate) fn resolve_import(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    let in_path = |byte: u8| byte.is_ascii_alphanumeric() || b"_./-".contains(&byte);
    if source.is_empty() || source.starts_with('/') || !source.bytes().all(in_path) {
        return None;
    }
    let bare = source.strip_suffix(".rb").unwrap_or(source);
    let path = format!("{}.rb", bare.strip_prefix("./").unwrap_or(bare));
    let other = |path: &str| cx.file(path).filter(|file| *file != importing);
    if path.starts_with("../") {
        return from_parent(cx.path(importing), &path).and_then(|path| other(&path));
    }
    let relative = source.starts_with('.');
    let around = ancestor_dirs(cx.path(importing)).find_map(|dir| {
        let dir = if dir.is_empty() { String::new() } else { format!("{dir}/") };
        other(&format!("{dir}{path}")).or_else(|| if relative { None } else { other(&format!("{dir}lib/{path}")) })
    });
    if around.is_some() || relative {
        return around;
    }
    let ends = |file: &FileId| *file != importing && cx.path(*file).strip_suffix(path.as_str()).is_some_and(|dir| dir.ends_with('/'));
    let by_name = files_by_name(cx);
    let mut hits = by_name.0.get(file_name(&path)).into_iter().flatten().copied().filter(ends);
    let first = hits.next()?;
    hits.next().is_none().then_some(first)
}

/// The path that `../support/kit.rb` names from the directory of a file; `None` where it leaves the project.
// port: src/extractors/plugins/ruby/require-paths.ts#parentFile@55499a7da636
fn from_parent(importing: &str, path: &str) -> Option<String> {
    let mut dirs: Vec<&str> = importing.split('/').collect();
    dirs.pop();
    let mut rest = path;
    while let Some(behind) = rest.strip_prefix("../") {
        dirs.pop()?;
        rest = behind;
    }
    dirs.push(rest);
    Some(dirs.join("/"))
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The files by the last part of their path: a `require` that no directory answers (`rails_helper` in every spec) would
/// otherwise go through all of them each time.
struct FilesByName(LookupMap<String, Vec<FileId>>);

// port: src/extractors/plugins/ruby/require-paths.ts#filesNamed@05f1943c18fb
fn files_by_name(cx: ImportCx) -> Rc<FilesByName> {
    cx.memo(|| {
        let mut by_name = FilesByName(LookupMap::new());
        for file in cx.files() {
            by_name.0.entry(file_name(cx.path(file.file_path)).to_string()).or_default().push(file.file_path);
        }
        by_name
    })
}
