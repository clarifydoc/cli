//! The class that a class extends, for who looks a member up along the bases.

use crate::basics::names::{before_brackets, before_generics};
use crate::context::Told;
use crate::languages::same_type_space;
use crate::shape::begins_at;
use crate::tables::{bare_class_name, TypeRef};
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::only;
use link_shared::written::ends_with_part;
use model::{ClassInfoKind, FileId, ImportInfo};

impl Cx<'_, '_> {
    /// Whether a base that is written behind a qualifier can be the class of the file. Where the file states its package, the
    /// qualifier is that package, the end of it, one inside it or a class of the file. A module alias is not judged.
    // port: src/core/symbol-linker.ts#qualifierFits@5ec916163050
    pub(crate) fn qualifier_fits(self, written: &str, file: FileId) -> bool {
        let path = model::trim(before_generics(written)).replace("::", ".");
        let Some((qualifier, _)) = path.rsplit_once('.') else { return true };
        let package = self.package_of(file);
        let first = || qualifier.split('.').next().and_then(|first| self.run.texts.find(first));
        package.is_empty()
            || ends_with_part(package, qualifier, ".")
            || begins_at(qualifier, package, ".")
            || first().is_some_and(|first| self.tables.class_at.has(file, first))
    }

    /// The one file near `near` that declares the name as anything but an interface. The base of an interface may be an
    /// interface, so for it there is none. `elsewhere`: the file itself does not count.
    // port: src/core/symbol-linker.ts#onlyConcrete@03ff993197b9
    pub(crate) fn only_concrete(self, name: Text, from_interface: bool, near: FileId, elsewhere: bool) -> Res<Option<FileId>> {
        if from_interface || self.imported_externally(near, name)? {
            return Ok(None);
        }
        let is_interface = |file| self.class_info(TypeRef { name, file }).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
        let files = self.tables.class_files.of(name).iter().copied();
        Ok(only(files.filter(|file| !(elsewhere && *file == near) && !is_interface(*file) && same_type_space(self.run, near, *file))))
    }

    /// The class that the class extends, found as any type is that its file names: by the import, in the sub-project, then the
    /// one of its name.
    pub(crate) fn parent_class_of(self, class: TypeRef) -> Res<Option<TypeRef>> {
        self.caches.flow.parents.get_or_try(class, || self.stated_parent(class))
    }

    // port: src/core/symbol-linker.ts#parentClassOf@b60e6c2af3ae
    fn stated_parent(self, class: TypeRef) -> Res<Option<TypeRef>> {
        let Told::Is(written) = self.stated_base(class.name, class.file)? else { return Ok(None) };
        let written = self.run.texts.get(written);
        if written.is_empty() {
            return Ok(None);
        }
        match self.class_by_path(written, class.file, Some(class.name))? {
            Told::Is(nested) => return self.base_in_module(written, class.file, nested),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        let parent = self.run.texts.keep(bare_class_name(written));
        let declared = self.class_info(class);
        if let Some(declared) = declared.filter(|declared| self.run.class_name(declared) == parent) {
            // `class Outcome<T> : Outcome` extends the one of its name with another number of type parameters, never itself.
            let twin = self.arity_twin(class.file, Some(declared.line), Some(written), class.file, parent);
            if twin.is_some() {
                return Ok(twin);
            }
        }
        let from_interface = declared.is_some_and(|declared| declared.kind == Some(ClassInfoKind::Interface));
        let located = if parent == Text::EMPTY || parent == class.name {
            None
        } else {
            match self.locate_class(parent, class.file, project_of(self.run, class.file))? {
                Some(file) => Some(file),
                None => self.only_concrete(parent, from_interface, class.file, false)?,
            }
        };
        let base = located.filter(|file| self.qualifier_fits(written, *file)).map(|file| TypeRef { name: parent, file });
        let base = if parent != Text::EMPTY && self.twins(class.file).has(parent) { self.base_of_twins(class, written, parent, base)? } else { base };
        let Some(base) = base else { return Ok(None) };
        let header = declared.and_then(|declared| declared.extends).map(|base| self.run.text(base));
        self.base_as_written(class.file, class.name, header, base).map(Some)
    }

    /// The class `base` that the path `written` leads to from `file`. Through a whole module (`league.Ground`) it is the one
    /// that no function holds, and none where functions hold them all. A language whose nested classes are members of their
    /// owner has that read by the path already.
    // port: src/core/symbol-linker.ts#baseInModule@55be8a7480ce
    fn base_in_module(self, written: &str, file: FileId, base: TypeRef) -> Res<Option<TypeRef>> {
        if base.file == file || self.nested_are_members(file) {
            return Ok(Some(base));
        }
        let (Some(qualifier), _) = qualifier_of(model::trim(before_brackets(written))) else { return Ok(Some(base)) };
        if self.module_declaring(file, self.run.texts.keep(qualifier), base.name)? != Told::Is(base.file) {
            return Ok(Some(base));
        }
        Ok(self.twins(base.file).module_member_key(self.run, base.name).map(|name| TypeRef { name, file: base.file }))
    }

    /// The base where the file declares its name in several places (`home() { class Ground … }` and `away() { class Ground … }`):
    /// for a bare name the class that the scope of the heir sees, which binds the name over an import, and for one written
    /// through a class of the file (`Outer.Ground`) the one that class holds. Through anything else it is no class of a
    /// function: the module that an import binds to the qualifier has it, or the one other file that declares it. `found` is
    /// what the name alone says. A class with the name of its base that sees no earlier one has no base in the file.
    fn base_of_twins(self, class: TypeRef, written: &str, parent: Text, found: Option<TypeRef>) -> Res<Option<TypeRef>> {
        let (run, file, twins) = (self.run, class.file, self.twins(class.file));
        let Some(id) = self.class_of(class) else { return Ok(found) };
        let bare = before_brackets(written);
        let (qualifier, first) = qualifier_of(model::trim(bare));
        let head = first.and_then(|first| run.texts.find(first));
        let owner = qualifier.map(|owner| run.texts.keep(owner));
        let through_class = owner.is_some() && head.is_some_and(|head| twins.called(run, head).len() > 0);
        let twin = match owner {
            None => run.analysis(file).classes.place_of(id).and_then(|from| twins.lexical_twin(run, parent, from)),
            Some(owner) if through_class => twins.owned_twin(run, parent, owner),
            Some(owner) => match self.module_declaring(file, owner, parent)? {
                Told::Is(module) => return Ok(self.twins(module).module_member_key(run, parent).map(|name| TypeRef { name, file: module })),
                Told::Nothing => return Ok(None),
                Told::Unsaid => None,
            },
        };
        if let Some(name) = twin {
            return Ok(Some(TypeRef { name, file }));
        }
        if found.is_none_or(|found| found.file != file) {
            return Ok(found);
        }
        let own = id.of(run.model());
        if owner.is_some() && !through_class && twins.all_held(run, parent) {
            // A qualifier that an import binds is of that import and not of another file of the project.
            if head.is_some_and(|head| run.imports_of(file).iter().any(|import| run.specifiers(import).has(head))) {
                return Ok(None);
            }
            let elsewhere = self.only_concrete(parent, own.kind == Some(ClassInfoKind::Interface), file, true)?;
            return Ok(elsewhere.map(|file| TypeRef { name: parent, file }));
        }
        Ok(found.filter(|_| parent != run.class_name(own)))
    }

    /// The file of the project that an import of the file binds whole to `binding` (`import * as league`, `import league`), where
    /// it declares the class. [`Told::Nothing`]: the module is of a package. [`Told::Unsaid`]: no such import binds it, or its
    /// file does not declare the class itself.
    // port: src/core/symbol-linker.ts#moduleDeclaring@c63444056e0a
    fn module_declaring(self, file: FileId, binding: Text, name: Text) -> Res<Told<FileId>> {
        let (run, model) = (self.run, self.run.model());
        let binds = |import: &&ImportInfo| {
            let names = run.specifiers(import);
            (import.is_namespace || import.is_default) && import.scope(model).is_none() && names.len() == 1 && names.has(binding)
        };
        let Some(import) = run.imports_of(file).iter().find(binds) else { return Ok(Told::Unsaid) };
        let Some(module) = self.import_path(import.source.into(), file)? else { return Ok(Told::Nothing) };
        Ok(if module != file && self.tables.class_at.has(module, name) { Told::Is(module) } else { Told::Unsaid })
    }
}

/// What stands before the last name of a path, `Outer` of `league.Outer.Club`, and its first name.
fn qualifier_of(path: &str) -> (Option<&str>, Option<&str>) {
    let mut names: Vec<&str> = path.split("::").flat_map(|part| part.split(['.', '\\'])).collect();
    names.pop();
    (names.last().copied(), names.first().copied())
}
