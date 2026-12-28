//! What the GDScript plugin gives the linker.

use link_api::{Hooks, ImportCx, ImportedFile};
use link_shared::{ancestor_dirs, dir_of, posix};
use model::FileId;

pub static HOOKS: Hooks = Hooks { resolve_import_by_files: Some(resolve_import_by_files), ..Hooks::NONE };

/// The script of a path. `res://` is the folder of the project, which no file states: the path is tried from the folder of the
/// importing file up, the innermost first, so that of two projects in one repository each has its own. A scene or a resource is
/// no module, and what no file answers belongs to the engine or to an addon.
// port: src/extractors/plugins/gdscript/resolve.ts#resolveGdscriptImport@4a4e0e4a4a6c
fn resolve_import_by_files(importing: FileId, source: &str, _specifier: Option<&str>, cx: ImportCx) -> ImportedFile {
    let found = if !source.ends_with(".gd") {
        None
    } else if let Some(path) = source.strip_prefix("res://") {
        let path = path.trim_start_matches('/');
        ancestor_dirs(cx.path(importing)).find_map(|dir| if dir.is_empty() { cx.file(path) } else { cx.file(&[dir, "/", path].concat()) })
    } else {
        // A `..` above the root is dropped, as the walk over the folders stops there.
        cx.file(posix::join(dir_of(cx.path(importing)), source).trim_start_matches("../"))
    };
    found.map_or(ImportedFile::Outside, ImportedFile::At)
}
