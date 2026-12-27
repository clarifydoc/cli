use link_api::ImportCx;
use model::FileId;

/// The file that declares the module of an `alias`, `import`, `use` or `require`, by its whole name: a module is tied to no
/// path, so neither the path nor the last part of the name decides. A module in the body of another one is in the file that
/// declares both.
///
/// Of several files, the one that shares the most directories with the importer. No file for a tie, and none for a module
/// that the project does not declare (`Ecto.Query`).
// port: src/extractors/plugins/elixir/module-imports.ts#resolveElixirModule@0a3436901f9c
pub(crate) fn resolve_import(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    if !source.split('.').all(is_module_part) {
        return None;
    }
    let whole = cx.declared_by(source);
    if !whole.is_empty() {
        return closest(whole.iter().copied(), importing, cx);
    }
    // The longest name around the module first.
    source.rmatch_indices('.').find_map(|(dot, _)| {
        let inner = &source[dot + 1..];
        let both: Vec<FileId> = cx.declared_by(&source[..dot]).iter().copied().filter(|file| cx.declares(*file, inner)).collect();
        (!both.is_empty()).then(|| closest(both.into_iter(), importing, cx))
    })?
}

/// `Clubs`, `MatchReport2`: a capital of ASCII, then letters, digits and `_`.
fn is_module_part(part: &str) -> bool {
    part.starts_with(|first: char| first.is_ascii_uppercase()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// The Elixir file, not the importer itself, that shares the most directories with the importer; `None` where two share as
/// many.
// port: src/extractors/plugins/elixir/module-imports.ts#closest@5ae0d317bc67
fn closest(files: impl Iterator<Item = FileId>, importing: FileId, cx: ImportCx) -> Option<FileId> {
    let from = cx.path(importing);
    let (mut best, mut most) = (None, None);
    for file in files {
        let path = cx.path(file);
        if file == importing || !(path.ends_with(".ex") || path.ends_with(".exs")) {
            continue;
        }
        let shared = Some(shared_directories(path, from));
        if shared > most {
            (best, most) = (Some(file), shared);
        } else if shared == most {
            best = None;
        }
    }
    best
}

/// How many directories the two paths begin with alike.
// port: src/extractors/plugins/elixir/module-imports.ts#sharedDirectories@d230d1ce8dbe
fn shared_directories(a: &str, b: &str) -> usize {
    let directories = |path: &str| path.matches('/').count();
    let both = a.split('/').zip(b.split('/')).take(directories(a).min(directories(b)));
    both.take_while(|(a, b)| a == b).count()
}
