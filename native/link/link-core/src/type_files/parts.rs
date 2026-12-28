//! The declarations that are one type: a class beside its object, a type and the extensions of it.

use super::Classes;
use crate::catalogs::class_catalog::parts::Declaration;
use crate::classes::{declaration::is_type_part, plain_symbol};
use crate::languages::imports_share_scope;
use crate::members::types::enclosing_class_line;
use crate::tables::{TypeRef, CLASS_FILES_CAP};
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, FileId, Id};

impl Cx<'_, '_> {
    /// The declarations of the name in the file that are one type: the class that the table holds and its companions, which
    /// are the namesakes the file declares inside the same class around them. `name` may be the key of a twin.
    // port: src/core/symbol-linker.ts#companionClasses@1e9baa377851
    pub(crate) fn companion_classes(self, file: FileId, name: Text) -> Res<Classes> {
        self.caches.type_files.companions.get_or_try(TypeRef { name, file }, || self.companion_classes_of(file, name))
    }

    // port: src/core/symbol-linker.ts#companionClassesOf@c36005fe6d5e
    fn companion_classes_of(self, file: FileId, name: Text) -> Res<Classes> {
        let Some(primary) = self.class_of(TypeRef { name, file }) else { return Ok(Classes::default()) };
        let bare = self.run.texts.find(&plain_symbol(self.run.texts.get(name)));
        let Some(bare) = bare.filter(|bare| self.twins(file).has(*bare)) else { return Ok([primary].into()) };
        let (model, classes) = (self.run.model(), self.run.analysis(file).classes);
        let owner = enclosing_class_line(self, classes, primary);
        let mut found = Vec::new();
        for class in classes.ids() {
            let declared = class.of(model);
            if self.run.class_name(declared) == bare && declared.synthetic(model).is_none() && enclosing_class_line(self, classes, class) == owner {
                found.push(class);
            }
        }
        Ok(found.into())
    }

    /// The parts of the type that the file holds: its declaration and the extensions beside it, of which the table keeps the
    /// last. Only the class itself where the companions are no parts of one type.
    // port: src/core/symbol-linker.ts#typePartsHere@e83ae2710318
    pub(crate) fn type_parts_here(self, file: FileId, name: Text) -> Res<Classes> {
        let parts = self.companion_classes(file, name)?;
        let whole = parts.iter().filter(|part| part.of(self.run.model()).extension.is_none()).count();
        match self.class_of(TypeRef { name, file }) {
            Some(class) if parts.len() > 1 && whole > 1 => Ok([class].into()),
            _ => Ok(parts),
        }
    }

    /// The declaration and the extensions of the type that a class of the file is a part of, in its file and in the others of
    /// its sub-project. A type that another file keeps to itself is not it. The class alone where several declarations share
    /// the name: nothing says whose an extension is.
    // port: src/core/symbol-linker.ts#typePartsOf@13092f5a6c02
    pub(crate) fn type_parts_of(self, class: Id<ClassInfo>, file: FileId) -> Res<Classes> {
        self.caches.type_files.type_parts.get_or_try(class, || {
            let (run, model) = (self.run, self.run.model());
            if imports_share_scope(run, run.language_of(file)) {
                let declared = self.declaration_of_class(class, file)?.filter(|declared| declared.class != class);
                return Ok(declared.map_or_else(|| [class].into(), |declared| [declared.class, class].into()));
            }
            let name = run.class_name(class.of(model));
            let files = self.tables.class_files.of(name);
            if files.len() >= CLASS_FILES_CAP {
                return Ok([class].into());
            }
            let kept = self.private_class_in(file, name);
            let mut parts = Vec::new();
            for other in files {
                let near = !kept && run.language_of(*other) == run.language_of(file) && project_of(run, *other) == project_of(run, file);
                if *other == file || (near && !self.private_class_in(*other, name)) {
                    parts.extend(self.class_parts_named(*other).of(name));
                }
            }
            let whole = parts.iter().filter(|part| !is_type_part(run, part.of(model))).count();
            Ok(if whole > 1 { [class].into() } else { parts.into() })
        })
    }

    /// The declaration of the class of the file: itself, or for a part the one that the file declares, that the definitions of the
    /// part pair with, or that the file includes.
    // port: src/core/symbol-linker.ts#declarationOfClass@52abdad87fbd
    pub(crate) fn declaration_of_class(self, class: Id<ClassInfo>, file: FileId) -> Res<Option<Declaration>> {
        let part = class.of(self.run.model());
        if !is_type_part(self.run, part) {
            return Ok(Some(Declaration { file, class, stated: true }));
        }
        let name = self.run.class_name(part);
        if let Some(near) = self.declaration_in(file, name)? {
            return Ok(Some(near));
        }
        if let Some(header) = self.paired_declaration(class, name)? {
            return Ok(Some(header));
        }
        self.included_declaration(class, file)
    }
}
