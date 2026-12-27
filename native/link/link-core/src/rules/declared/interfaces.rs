//! The method that a class has from an interface it implements.

use crate::classes::Hit;
use crate::groups::add_once;
use crate::languages::same_type_space;
use crate::tables::bare_class_name;
use crate::type_files::bases::MAX_BASE_DEPTH;
use crate::{Cx, Res, TypeRef};
use link_api::Text;
use link_shared::only;
use model::{ClassInfo, ClassInfoKind, FileId};

impl<'r, 'm> Cx<'r, 'm> {
    /// The classes that the file declares under the name, one with another number of type parameters and an extension too.
    fn declarations(self, class: TypeRef) -> impl Iterator<Item = (model::Id<ClassInfo>, &'m ClassInfo)> + use<'r, 'm> {
        let model = self.run.model();
        self.class_parts_named(class.file).of(class.name).map(move |id| (id, id.of(model)))
    }

    /// The method that none of the classes defines and an interface that they implement declares: the default method of a
    /// trait, or what a class has through a base outside of the project. Every part of a class says what it implements. Where
    /// none of those interfaces declares it, the ones that they extend are asked, level by level. One such method on the
    /// nearest level that has any, or none.
    ///
    /// `from` is the caller, who sees not every part of an interface. `requirements_own`: the type is a library's, so what the
    /// interface requires is a method of its own.
    // port: src/core/symbol-linker.ts#implementedMethod@f77a425e07f9
    pub(super) fn implemented_method(self, classes: &[TypeRef], method: Text, from: Option<FileId>, requirements_own: bool) -> Res<Option<Hit>> {
        let mut seen = Vec::new();
        let mut level = Vec::new();
        for class in classes {
            self.add_interfaces(*class, false, &mut seen, &mut level)?;
        }
        // A property that the type declares itself is what a read of the name means, whatever its interface reads it by.
        let model = self.run.model();
        let has_property =
            |class: TypeRef| self.declarations(class).any(|(_, class)| class.properties.of(model).iter().any(|property| property.name == method));
        for _ in 0..MAX_BASE_DEPTH {
            if level.is_empty() {
                break;
            }
            let mut hits: Vec<Hit> = Vec::new();
            for interface in &level {
                if requirements_own && self.interface_requires(*interface, method) {
                    return Ok(None);
                }
                if has_property(*interface) && classes.iter().any(|class| has_property(*class)) {
                    return Ok(None);
                }
                if let Some(hit) = self.interface_member(*interface, method, from)? {
                    add_once(&mut hits, hit);
                }
            }
            if !hits.is_empty() {
                return Ok(only(hits));
            }
            let mut next = Vec::new();
            for interface in &level {
                self.add_interfaces(*interface, true, &mut seen, &mut next)?;
            }
            level = next;
        }
        Ok(None)
    }

    /// Adds the interfaces that the parts of the type state, each once on the whole way. `refines`: also what it extends, as
    /// an interface does.
    fn add_interfaces(self, class: TypeRef, refines: bool, seen: &mut Vec<TypeRef>, found: &mut Vec<TypeRef>) -> Res<()> {
        let (run, model) = (self.run, self.run.model());
        let is_part = |file: &FileId| {
            let part = self.class_info(TypeRef { file: *file, ..class });
            *file != class.file && part.is_some_and(|part| part.extension.is_some()) && same_type_space(run, class.file, *file)
        };
        let others = self.tables.class_files.of(class.name).iter().copied().filter(is_part);
        for file in std::iter::once(class.file).chain(others) {
            for (id, part) in self.declarations(TypeRef { file, ..class }) {
                for written in part.extends.filter(|_| refines).iter().chain(part.implements.of(model)) {
                    let written = run.text(*written);
                    let name = bare_class_name(written);
                    if name.is_empty() {
                        continue;
                    }
                    let Some(file) = self.file_of_supertype(written, file, Some(id), None)? else { continue };
                    let interface = TypeRef { name: run.texts.keep(name), file };
                    // An interface and its extension may stand in one file: any declaration of the name says what it is.
                    let is_interface = || self.declarations(interface).any(|(_, class)| class.kind == Some(ClassInfoKind::Interface));
                    if !seen.contains(&interface) && is_interface() {
                        seen.push(interface);
                        found.push(interface);
                    }
                }
            }
        }
        Ok(())
    }

    /// Whether the interface requires the method: its own declaration has it and gives no body that a type could leave as it is.
    // port: src/core/symbol-linker.ts#interfaceRequires@10ed8ff66132
    fn interface_requires(self, interface: TypeRef, method: Text) -> bool {
        let model = self.run.model();
        let requires = |class: &ClassInfo| class.methods.of(model).iter().any(|own| own.name == method && own.default_body(model).is_none());
        self.declarations(interface).any(|(_, class)| class.kind == Some(ClassInfoKind::Interface) && class.extension.is_none() && requires(class))
    }

    /// The method as the interface declares it in its own file, else in the one extension of it that the caller sees.
    // port: src/core/symbol-linker.ts#interfaceMember@e7d3ac32586a
    fn interface_member(self, interface: TypeRef, method: Text, from: Option<FileId>) -> Res<Option<Hit>> {
        let run = self.run;
        if let Some(def) = self.member_symbol(interface, method)? {
            return Ok(Some(Hit { file: interface.file, symbol: def.name, line: def.line }));
        }
        let Some(name) = self.member_text(interface, method) else { return Ok(None) };
        let named = self.tables.qualified_defs.get(self.name_key(run.language_of(interface.file), name)).map_or(&[][..], Vec::as_slice);
        let mut parts = Vec::new();
        for file in named {
            let part = TypeRef { file: *file, ..interface };
            if *file != interface.file
                && self.class_info(part).is_some_and(|class| class.extension.is_some())
                && same_type_space(run, interface.file, *file)
                && from.map_or(Ok(true), |from| self.part_visible(from, *file))?
            {
                parts.push(part);
            }
        }
        let Some(part) = only(parts) else { return Ok(None) };
        Ok(self.member_symbol(part, method)?.map(|def| Hit { file: part.file, symbol: def.name, line: def.line }))
    }
}
