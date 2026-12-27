//! Which imports of a file bind the name of a type, and which files of a package they reach.

use crate::context::{ClassIndex, ProjectWide};
use crate::{Cx, Res};
use link_api::Text;
use model::{FileId, ImportInfo};

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether every import of the file that binds the type `name`, under the name `written` in the file, takes it from a
    /// library (`boundByLibraryImport`).
    pub(crate) fn bound_by_library_import(self, _file: FileId, _name: Text, _written: Text, _classes: ClassIndex) -> Res<bool> {
        outside!(24146)
    }

    /// The same for the name of a type that anybody asks about (`libraryImportLookup`). The TypeScript keeps the answers by
    /// file, name and written name with the look-up, and `buildMemberTypes` makes one of its own over its own classes. So the
    /// answers of the two may not lie in one memo.
    pub(crate) fn is_library_class(self, _file: FileId, _name: Text, _written: Text, _classes: ClassIndex) -> Res<bool> {
        outside!(24354)
    }

    /// The path that an import names the class of the file by: its package, the classes around it and its name
    /// (`declaredPathOf`). `None` for a class that the file does not declare and for a file without a package.
    pub(crate) fn declared_path_of(self, _holder: FileId, _name: Text) -> Res<Option<Text>> {
        outside!(17495)
    }

    /// Whether an import of the file binds the name itself, as its own or as another name (`importBindsType`).
    pub(crate) fn import_binds_type(self, _file: FileId, _name: Text) -> Res<bool> {
        outside!(24041)
    }

    /// Whether the import lists the name, ends in it or gives it to another one (`importNamesType`).
    pub(crate) fn import_names_type(self, _import: &ImportInfo, _name: Text) -> Res<bool> {
        outside!(17585)
    }

    /// The path that the import spells for the name (`spelledPath`).
    pub(crate) fn spelled_path(self, _import: &ImportInfo, _name: Text) -> Res<Option<Text>> {
        outside!(17578)
    }

    /// The type import that binds `written`, the name the file writes for the type (`typeImportOf`).
    pub(crate) fn type_import_of(self, _file: FileId, _name: Text, _written: Text) -> Res<Option<&'m ImportInfo>> {
        outside!(23889)
    }

    /// The files at the first level of the packages around the file that holds any (`nestedPackageLevel`). `package_of` is
    /// the package of one of `files`, and `own` that of the place that is asked about: the package of the file, unless the
    /// class around the place has another one.
    pub(crate) fn nested_package_level(
        self,
        _file: FileId,
        _files: &[FileId],
        _package_of: impl Fn(FileId) -> &'m str,
        _project_wide: ProjectWide,
        _own: &str,
    ) -> Res<Vec<FileId>> {
        outside!(7907)
    }

    /// Whether the file can name the top-level class of `holder` bare (`packageVisible`). `written` is the name it writes,
    /// where that is known.
    pub(crate) fn package_visible(self, _file: FileId, _holder: FileId, _name: Text, _written: Option<Text>) -> Res<bool> {
        outside!(17665)
    }

    /// Whether the import of a type's members leaves the name to another class (`starYields`).
    pub(crate) fn star_yields(self, _file: FileId, _import: &ImportInfo, _name: Text, _classes: ClassIndex, _project_wide: ProjectWide) -> Res<bool> {
        outside!(17519)
    }

    /// Whether the file declares a class of the name that no other one encloses (`topLevelClass`).
    pub(crate) fn top_level_class(self, _file: FileId, _name: Text) -> Res<bool> {
        outside!(17697)
    }

    /// What every file of the sub-project of this one imports without a line that says it (`projectImportsOf`).
    pub(crate) fn project_imports_of(self, _file: FileId) -> Res<&'r [Text]> {
        outside!(7856)
    }

    /// The file that the path of an import means by the endings a script leaves out (`resolveImportSource`). `name` is what
    /// it binds, where the last part of the path may be a file of that name.
    pub(crate) fn resolve_import_source(self, _file: FileId, _source: &str, _name: Option<&str>) -> Res<Option<FileId>> {
        outside!("import-index", 544)
    }
}
