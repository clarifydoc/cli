//! Which of several files that declare a name is meant (`src/core/definition-pick.ts`).

use crate::tables::{ClassAt, FilesByText};
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, Id};

/// Which files are left beside those that declare a type, for a type that others only add to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Keep {
    /// The declaring files; none where every file only adds to it.
    Declared,
    /// The declaring files, else all of them.
    All,
    /// The declaring files, and the others behind them.
    PartsLast,
}

impl<'r> Cx<'r, '_> {
    /// The file of `files` whose class the file `near` means by the name: the closest one (`pickDefinition`). `reaches` says
    /// whether `near` includes a file, where includes share a scope.
    pub(crate) fn pick_definition(
        self,
        _name: Text,
        _files: &[FileId],
        _near: FileId,
        _class_at: &ClassAt,
        _reaches: Option<&dyn Fn(FileId) -> Res<bool>>,
    ) -> Res<Option<FileId>> {
        outside!("definition-pick", 66)
    }

    /// Which of `files` hold the declaration of the type (`declarationCandidates`).
    pub(crate) fn declaration_candidates(self, _class_at: &ClassAt, _name: Text, _files: &[FileId], _keep: Keep) -> Res<Vec<FileId>> {
        outside!(27316)
    }

    /// The files of `files` whose class has the name at the namespace path `path`, read as in the file at the line; 0 where
    /// the line is not known (`filesByTypePath`).
    pub(crate) fn files_by_type_path(self, _file: FileId, _separator: &str, _path: &str, _files: &[FileId], _line: u32) -> Res<Vec<FileId>> {
        outside!("class-evidence", 36)
    }

    /// Each directory with the `/` at its end and the files directly in it (`filesByDirectory`). Made once.
    pub(crate) fn files_by_directory(self) -> Res<&'r FilesByText> {
        outside!(18321)
    }

    /// Whether the type of the file is kept from `from` by the module it is restricted to (`hiddenTypeLookup`).
    pub(crate) fn hidden_type(self, _file: FileId, _name: Text, _from: FileId) -> Res<bool> {
        outside!(23759)
    }

    /// Whether the code on the line means this class and no namesake of its file (`isHeldTwin`). The line of the class
    /// itself where the question names none.
    pub(crate) fn is_held_twin(self, _file: FileId, _class: Id<ClassInfo>, _line: u32) -> Res<bool> {
        outside!("twin-classes", 231)
    }

    /// Whether an import of the file binds the name while its own classes of it are attributes of others
    /// (`nestedBesideImport`).
    pub(crate) fn nested_beside_import(self, _file: FileId, _name: Text) -> Res<bool> {
        outside!("twin-classes", 336)
    }
}

/// The names of the path in `written` that ends in `name`, that one alone where nothing in it does (`pathTo`).
pub(crate) fn path_to<'w>(_written: Option<&'w str>, _name: &'w str) -> Res<Vec<&'w str>> {
    outside!("twin-classes", 385)
}
