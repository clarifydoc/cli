//! The names by which files write types that a library declares and the project too.

use crate::languages::{imports_bind_names, package_scoped};
use crate::name_set::NameSet;
use crate::shape::behind;
use crate::tables::LibraryTypes;
use crate::{Cx, Res};
use link_api::{NumberTable, Text};
use model::{said, ExportInfoKind, FileId, ImportInfo, LibraryNameReason};

/// Whether the path that a type is written with can hold the character.
fn in_path(byte: u8) -> bool {
    in_name(byte) || matches!(byte, b'.' | b':' | b'\\')
}

fn in_name(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$')
}

/// How the reference writes its type, each time that it does: bare (`Club` in `Map<string, Club>`) or behind its qualifier
/// (`clubs.Club`). The bare name where what is written does not spell it.
// port: src/core/library-type-names.ts#writtenNames@63c2129122d3
pub(super) fn written_names<'w>(written: &'w str, name: &'w str) -> Vec<&'w str> {
    if written.is_empty() || written == name || name.is_empty() {
        return vec![name];
    }
    let bytes = written.as_bytes();
    let mut found = Vec::new();
    for (at, _) in written.match_indices(name) {
        let end = at + name.len();
        if bytes.get(end).is_some_and(|next| in_name(*next)) || at > 0 && in_name(bytes[at - 1]) {
            continue;
        }
        let mut from = at;
        // One colon ends a name (`{ club:Club }`), a path has two.
        while from > 0 && in_path(bytes[from - 1]) && (bytes[from - 1] != b':' || bytes[from] == b':' || from > 1 && bytes[from - 2] == b':') {
            from -= 1;
        }
        found.push(written[from..end].trim_start_matches('.'));
    }
    if found.is_empty() {
        found.push(name);
    }
    found
}

impl Cx<'_, '_> {
    /// Whether a qualifier that a type is written behind (`clubs.Club`) is what an import takes from a library, or the prefix
    /// of one (Dart `as kit`). Where it may be a package path or the class around the type, it is not judged.
    // port: src/core/symbol-linker.ts#qualifierIsLibrary@291ca5e70f66
    fn qualifier_is_library(self, file: FileId, qualifier: Text, name: Text) -> Res<bool> {
        let language = self.run.language_of(file);
        if package_scoped(self.run, language) {
            return self.head_names_foreign_package(file, qualifier);
        }
        let prefixing = |import: &&ImportInfo| import.is_namespace && import.names_only.is_some() && self.run.specifiers(import).has(qualifier);
        let mut prefixing = self.run.imports_of(file).iter().filter(prefixing).peekable();
        if prefixing.peek().is_some() {
            for import in prefixing {
                if !self.binds_library(file, import.source.into(), qualifier)? {
                    return Ok(false);
                }
            }
            return Ok(true);
        }
        Ok(imports_bind_names(self.run, language) && self.type_taken_from_library(file, name, qualifier)?)
    }

    /// Whether the imports that bind `written` take the type from a library. A file that only extends the type in place (an
    /// `impl` for the library's `Pool`) does not declare it.
    // port: src/core/symbol-linker.ts#typeTakenFromLibrary@8aadf3185e9e
    fn type_taken_from_library(self, file: FileId, name: Text, written: Text) -> Res<bool> {
        let run = self.run;
        let language = run.language_of(file);
        if !imports_bind_names(run, language) && !run.states(language, |stated| stated.imported_types_shadow) {
            return Ok(false);
        }
        let declares =
            |file: &FileId| run.analysis(*file).classes.of(run.model()).iter().any(|class| run.class_name(class) == name && class.extension.is_none());
        let declaring: Vec<FileId> = self.tables.class_files.of(name).iter().copied().filter(declares).collect();
        if declaring.contains(&file) {
            return Ok(false);
        }
        self.bound_by_library_import(file, name, written, &declaring)
    }

    /// Whether the name may be that of a package around the file's: a file sees those bare where its imports are written
    /// relative to them, and the clause of its package does not say so.
    pub(super) fn may_be_enclosing(self, file: FileId, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        if !run.states(run.language_of(file), |stated| stated.imports_relative_to_package) {
            return false;
        }
        let package = |file: FileId| said(run.analysis(file).package_name(model)).map(|package| run.text(package));
        let Some(own) = package(file) else { return false };
        let around = |package: &str| behind(own, package).is_some();
        self.tables.class_files.of(name).iter().any(|file| package(*file).is_some_and(around))
    }

    /// How the file says that the type is a library's, `None` where nothing says that it is one.
    fn library_reason(self, file: FileId, written: Text, name: Text) -> Res<Option<LibraryNameReason>> {
        let run = self.run;
        let bare = written == name;
        let head = run.texts.keep(run.texts.get(written).split('.').next().unwrap_or_default());
        let of_library = match bare {
            true => self.imported_library_class(file, written, None)? || self.type_taken_from_library(file, written, written)?,
            false => self.qualifier_is_library(file, head, name)?,
        };
        if !of_library {
            return Ok(None);
        }
        let mut binding = run.imports_of(file).iter().filter(|import| run.specifiers(import).has(head)).peekable();
        let mut declared = binding.peek().is_some();
        for import in binding {
            declared = declared && self.names_foreign_dependency(file, run.text(import.source))?;
        }
        if declared {
            return Ok(Some(LibraryNameReason::Declared));
        }
        if !bare || self.import_binds_type(file, written) {
            return Ok(Some(LibraryNameReason::Imported));
        }
        Ok((!self.may_be_enclosing(file, written)).then_some(LibraryNameReason::Unseen))
    }
}

/// `libraryTypeNamesOf`: a row for each file that has such a type, of the names that the project declares too.
// port: src/core/symbol-linker.ts#libraryTypeNamesOf@eb659b99e2a6
pub(crate) fn library_types(cx: Cx) -> Res<Vec<LibraryTypes>> {
    let (run, model) = (cx.run, cx.run.model());
    let is_type = |kind| matches!(kind, ExportInfoKind::Interface | ExportInfoKind::Type | ExportInfoKind::Enum);
    let exports = run.files().iter().flat_map(|file| file.exports.of(model));
    let exported: NameSet = exports.filter(|export| is_type(export.kind)).map(|export| export.name.into()).collect();
    let is_declared = |name: Text| cx.tables.class_files.0.contains(name) || exported.contains(name);
    let mut found = Vec::new();
    for file in run.files() {
        let mut asked = NumberTable::default();
        let mut names = Vec::new();
        for reference in file.type_references.unwrap_or_default().of(model).iter().filter(|reference| is_declared(reference.type_name.into())) {
            for written in written_names(run.text(reference.raw_type), run.text(reference.type_name)) {
                let written = run.texts.keep(written);
                if !asked.contains(written) {
                    asked.set(written, ());
                    names.extend(cx.library_reason(file.file_path, written, reference.type_name.into())?.map(|reason| (written, reason)));
                }
            }
        }
        if !names.is_empty() {
            found.push(LibraryTypes { file: file.file_path, names });
        }
    }
    Ok(found)
}
