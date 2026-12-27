//! The class that a class extends, for who looks a member up along the bases.

use crate::context::Told;
use crate::languages::same_type_space;
use crate::shape::{begins_at, ends_at};
use crate::tables::{bare_class_name, TypeRef};
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::only;
use model::{ClassInfoKind, FileId};

impl Cx<'_, '_> {
    /// Whether a base that is written behind a qualifier can be the class of the file. Where the file states its package, the
    /// qualifier is that package, the end of it, one inside it or a class of the file. A module alias is not judged.
    // port: src/core/symbol-linker.ts#qualifierFits@5ec916163050
    pub(super) fn qualifier_fits(self, written: &str, file: FileId) -> bool {
        let path = model::trim(written.split('<').next().unwrap_or_default()).replace("::", ".");
        let Some((qualifier, _)) = path.rsplit_once('.') else { return true };
        let package = self.run.analysis(file).package_name(self.run.model()).map_or("", |package| self.run.text(package));
        let first = || qualifier.split('.').next().and_then(|first| self.run.texts.find(first));
        package.is_empty()
            || ends_at(package, qualifier, ".")
            || begins_at(qualifier, package, ".")
            || first().is_some_and(|first| self.tables.class_at.has(file, first))
    }

    /// The one file near `near` that declares the name as anything but an interface. The base of an interface may be an
    /// interface, so for it there is none.
    // port: src/core/symbol-linker.ts#onlyConcrete@03ff993197b9
    pub(super) fn only_concrete(self, name: Text, from_interface: bool, near: FileId) -> Res<Option<FileId>> {
        if from_interface || self.imported_externally(near, name)? {
            return Ok(None);
        }
        let is_interface = |file| self.class_info(TypeRef { name, file }).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
        let files = self.tables.class_files.of(name).iter().copied();
        Ok(only(files.filter(|file| !is_interface(*file) && same_type_space(self.run, near, *file))))
    }

    /// The class that the class extends, found as any type is that its file names: by the import, in the sub-project, then the
    /// one of its name.
    pub(super) fn parent_class_of(self, class: TypeRef) -> Res<Option<TypeRef>> {
        self.caches.flow.parents.get_or_try(class, || self.stated_parent(class))
    }

    // port: src/core/symbol-linker.ts#parentClassOf@3041a0a13250
    fn stated_parent(self, class: TypeRef) -> Res<Option<TypeRef>> {
        let Told::Is(written) = self.stated_base(class.name, class.file)? else { return Ok(None) };
        let written = self.run.texts.get(written);
        if written.is_empty() {
            return Ok(None);
        }
        match self.class_by_path(written, class.file, Some(class.name))? {
            Told::Is(nested) => return Ok(Some(nested)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        let parent = self.run.texts.keep(bare_class_name(written));
        let declared = self.class_info(class);
        if let Some(declared) = declared.filter(|declared| self.run.class_name(declared) == parent) {
            // `class Outcome<T> : Outcome` extends the one of its name with another number of type parameters, never itself.
            let twin = self.arity_twin(class.file, Some(declared.line), Some(written), class.file, parent)?;
            if twin.is_some() {
                return Ok(twin);
            }
        }
        if parent == Text::EMPTY || parent == class.name {
            never!(declared.is_some() && self.twins(class.file).has(parent), 10306);
            return Ok(None);
        }
        let located = match self.locate_class(parent, class.file, project_of(self.run, class.file))? {
            Some(file) => Some(file),
            None => {
                let from_interface = declared.is_some_and(|declared| declared.kind == Some(ClassInfoKind::Interface));
                self.only_concrete(parent, from_interface, class.file)?
            }
        };
        never!(declared.is_some() && self.twins(class.file).has(parent), 10306);
        let Some(file) = located.filter(|file| self.qualifier_fits(written, *file)) else { return Ok(None) };
        let header = declared.and_then(|declared| declared.extends).map(|base| self.run.text(base));
        self.base_as_written(class.file, class.name, header, TypeRef { name: parent, file }).map(Some)
    }
}
