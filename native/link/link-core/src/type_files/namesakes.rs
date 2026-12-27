//! Which files declare a type of the name, and which of them a file can name.

use crate::classes::declaration::is_type_part;
use crate::tables::{class_holders, TypeRef, CLASS_FILES_CAP};
use crate::{Cx, Res};
use link_api::Text;
use model::{says, FileId, ImportInfo, InlineModuleSpan, ManifestFactsHas};
use std::ops::Deref;
use std::rc::Rc;

/// The files that declare a name.
pub(crate) enum Namesakes<'r> {
    OfTable(&'r [FileId]),
    /// More than the table keeps.
    All(Rc<[FileId]>),
}

impl Deref for Namesakes<'_> {
    type Target = [FileId];

    fn deref(&self) -> &[FileId] {
        match self {
            Namesakes::OfTable(files) => files,
            Namesakes::All(files) => files,
        }
    }
}

/// A type that is restricted to a module, an inline module, or lines of either: whether the first holds the second.
pub(super) fn holds(module: &InlineModuleSpan, line: u32, end_line: u32) -> bool {
    line >= module.line && end_line <= module.end_line
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the file declares the type itself, neither inside a function nor in an inline module: what the bare name means
    /// anywhere in the file.
    // port: src/core/symbol-linker.ts#declaresAtFileLevel@cd7000c434bf
    pub(crate) fn declares_at_file_level(self, file: FileId, name: Text) -> bool {
        let names = self.caches.type_files.file_level_types.of(self.run, file, || {
            let (run, model, analysis) = (self.run, self.run.model(), self.run.analysis(file));
            let modules = analysis.inline_modules.unwrap_or_default().of(model);
            let open = analysis.classes.of(model).iter().zip(class_holders(model, analysis)).filter(|(class, holder)| {
                holder.is_none() && !is_type_part(run, class) && !modules.iter().any(|module| holds(module, class.line, class.end_line))
            });
            open.map(|(class, _)| run.class_name(class)).collect()
        });
        names.contains(name)
    }

    /// Whether the types of the language can be restricted to a module.
    fn restricts_types(self, file: FileId) -> bool {
        self.run.gives(self.run.language_of(file), ManifestFactsHas::SeesRestrictedMember)
    }

    /// Whether some declaration of the name is kept from the file.
    // port: src/core/symbol-linker.ts#hasHiddenNamesake@27f6a8ebd540
    pub(crate) fn has_hidden_namesake(self, name: Text, file: FileId) -> Res<bool> {
        if !self.restricts_types(file) {
            return Ok(false);
        }
        self.caches.type_files.hidden_namesakes.get_or_try((file, name), || {
            for other in self.namesake_files(name, file).iter() {
                if self.hidden_type(*other, name, file)? {
                    return Ok(true);
                }
            }
            Ok(false)
        })
    }

    /// The files that declare the name and that the file can name: a class inside an anonymous namespace is its own file's
    /// alone, but in a header that is each includer's.
    // port: src/core/symbol-linker.ts#nameableClassFiles@d638683ac10b
    pub(crate) fn nameable_class_files(self, name: Text, file: FileId) -> Res<Vec<FileId>> {
        let mut nameable = Vec::new();
        for other in self.namesake_files(name, file).iter() {
            if self.is_nameable_from(*other, name, file)? {
                nameable.push(*other);
            }
        }
        Ok(nameable)
    }

    /// The files that declare the name. The table keeps only the first of them; where a declaration keeps its type from other
    /// files all are read, or those that a file cannot name would crowd out the one it means.
    // port: src/core/symbol-linker.ts#namesakeFiles@8c1081d290e0
    pub(crate) fn namesake_files(self, name: Text, file: FileId) -> Namesakes<'r> {
        let files = self.tables.class_files.of(name);
        if files.len() < CLASS_FILES_CAP || !self.restricts_types(file) {
            return Namesakes::OfTable(files);
        }
        Namesakes::All(self.caches.type_files.all_namesakes.get_or(name, || {
            let model = self.run.model();
            let imports = self.run.imports();
            let declared = imports.declared_by(self.run.texts.get(name)).iter().copied();
            let declared: Vec<FileId> = declared.filter(|file| self.tables.class_at.has(*file, name)).collect();
            let restricts = |file: &FileId| {
                let mut classes = self.run.analysis(*file).classes.of(model).iter();
                classes.any(|class| self.run.class_name(class) == name && says(class.restricted_to))
            };
            if declared.iter().any(restricts) {
                declared.into()
            } else {
                files.into()
            }
        }))
    }

    // port: src/core/symbol-linker.ts#isNameableFrom@29b096473b68
    pub(crate) fn is_nameable_from(self, file: FileId, name: Text, from: FileId) -> Res<bool> {
        if file == from {
            return Ok(true);
        }
        let local = self.class_info(TypeRef { name, file }).is_some_and(|class| class.file_local(self.run.model()).is_some());
        if local && !self.include_closure(from)?.contains(file) {
            return Ok(false);
        }
        Ok(!self.hidden_type(file, name, from)?)
    }

    /// The imports that name the class under its own name, with the files they stand in. Made once for all names.
    // port: src/core/symbol-linker.ts#importersOfName@5533d54542bb
    pub(super) fn importers_of_name(self, name: Text) -> impl Iterator<Item = (FileId, &'m ImportInfo)> + 'r {
        let model = self.run.model();
        let importers = self.caches.type_files.importers_by_name.get_or_init(|| {
            let mut rows = Vec::new();
            for file in self.run.files() {
                for (at, import) in self.run.imports_of(file.file_path).iter().enumerate() {
                    let own = |name: &Text| self.own_value(import.aliases(model), *name).is_none();
                    rows.extend(self.run.specifiers(import).iter().filter(own).map(|name| (name, (file.file_path, at as u32))));
                }
            }
            crate::groups::Groups::new(rows)
        });
        importers.of(name).map(move |(file, at)| (file, &self.run.imports_of(file)[at as usize]))
    }
}

/// The name of the module that a file is: its stem, or its directory where the stem is that of the file of a directory.
// port: src/core/symbol-linker.ts#moduleNameOf@fb68242c8d2b
pub(super) fn module_name_of(path: &str, is_index: impl Fn(&str) -> bool) -> Option<&str> {
    let mut segments = path.rsplit('/');
    let stem = super::imported::without_ending(segments.next()?);
    if is_index(stem) {
        segments.next()
    } else {
        Some(stem)
    }
}
