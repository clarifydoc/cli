//! What a module holds under a name, as an import that names the module sees it.

use super::memo::{MembersOf, ModulePlaces};
use crate::imports::Defined;
use crate::languages::of_type_space;
use crate::{Cx, Res, SymbolDef, TypeRef};
use link_api::{once_or_try, Text};
use link_shared::{family_name, only};
use model::{ClassInfo, FileId};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// The definitions of the name among the members of the module, as an import in `from` names it. `None` for none: nearly every
    /// name that is asked has none, and that answer takes no memory of its own.
    // port: src/core/symbol-linker.ts#moduleMembers@8876652731dc
    pub(crate) fn members_of_module(self, asked: MembersOf) -> Res<Option<Rc<[Defined]>>> {
        let made = || self.module_members_uncached(asked).map(|found| (!found.is_empty()).then(|| found.into()));
        self.caches.rules.modules.module_members.get_or_try(asked, made)
    }

    /// The file that the module names: a function at its top, or a member of the type that the module is. Else the type of
    /// that name, else the directory of that package.
    // port: src/core/symbol-linker.ts#moduleMembersUncached@dce396bb2c93
    fn module_members_uncached(self, asked: MembersOf) -> Res<Vec<Defined>> {
        let MembersOf { file, from, module, name } = asked;
        let (run, written) = (self.run, self.run.texts.get(module));
        let places = self.caches.rules.modules.module_places.get_or((file, from, module), Rc::default);
        // Where an import names a directory, the directory is what it loads.
        if run.states(run.language_of(file), |facts| facts.imports_name_directories) {
            return self.members_in_directory(asked, &places);
        }
        let type_name = *places.type_name.get_or_init(|| run.texts.keep(written.rsplit(['.', '/', '\\', ':']).next().unwrap_or(written)));
        if let Some(named) = *once_or_try(&places.named, || self.import_path(module, from))? {
            let hit = self.member_of_file(named, [module, type_name], name)?;
            if let Some(hit) = hit {
                return Ok(vec![hit]);
            }
        }
        // A module that is declared under this name, or a type of the package that the name gives.
        let typed = once_or_try(&places.typed, || {
            let holders = self.tables.class_files.of(module);
            never!(!holders.is_empty() && run.language_of(from) != run.language_of(file), 17758);
            let declared = of_type_space(run, from, holders);
            let typed = if declared.is_empty() { self.packaged_type_files(file, written).map(|of| (of.type_name, of.files)) } else { Some((module, declared)) };
            Ok(typed.and_then(|(name, files)| Some(TypeRef { name, file: only(files)? })))
        })?;
        if let Some(class) = *typed {
            if let Some(member) = self.member_of_class(class, name)? {
                return Ok(vec![member]);
            }
        }
        // A type nested in another one (`import static a.Club.Status.active`), in the one file that declares the outer type.
        let outer = places.outer.get_or_init(|| {
            let outer = written.rfind('.').filter(|dot| *dot > 0).and_then(|dot| self.packaged_type_files(file, &written[..dot]))?;
            only(outer.files).filter(|outer| self.tables.class_at.has(*outer, type_name))
        });
        if let Some(outer) = *outer {
            if let Some(member) = self.member_of_class(TypeRef { name: type_name, file: outer }, name)? {
                return Ok(vec![member]);
            }
            // A class directly in the nested type (`import a.Fixtures.Attr._`: the `Match` of `Attr`).
            let nested = self.symbol_in(outer, name)?.filter(|def| def.name == name && self.tables.class_at.has(outer, name));
            if let Some(nested) = nested.filter(|def| self.declared_directly_in(outer, type_name, def)) {
                return Ok(vec![Defined::of(outer, *nested)]);
            }
        }
        self.members_in_directory(asked, &places)
    }

    /// The member of the file that an import names: one of the module or of the type that the file holds, else what stands at
    /// its top, else what the file hands on of another one.
    fn member_of_file(self, file: FileId, types: [Text; 2], name: Text) -> Res<Option<Defined>> {
        for owner in types {
            if let Some(def) = self.member_symbol(TypeRef { name: owner, file }, name)? {
                return Ok(Some(Defined::of(file, *def)));
            }
        }
        if let Some(def) = self.symbol_in(file, name)?.filter(|def| def.name == name && self.declared_directly_in(file, types[1], def)) {
            return Ok(Some(Defined::of(file, *def)));
        }
        Ok(self.definition_in(file, name)?.filter(|forwarded| !forwarded.namespace && forwarded.file != file))
    }

    fn member_of_class(self, class: TypeRef, name: Text) -> Res<Option<Defined>> {
        let Some(hit) = self.instance_member(class, name, None)? else { return Ok(None) };
        Ok(self.definition_of(hit)?.map(|def| Defined::of(hit.file, *def)))
    }

    /// What the files of the directory that the module names declare, one for a file.
    fn members_in_directory(self, MembersOf { from, module, name, .. }: MembersOf, places: &ModulePlaces) -> Res<Vec<Defined>> {
        let mut found = Vec::new();
        for file in once_or_try(&places.directory, || self.directory_of_module(module, from))? {
            found.extend(self.symbol_in(*file, name)?.filter(|def| def.name == name).map(|def| Defined::of(*file, *def)));
        }
        Ok(found)
    }

    /// The files of that directory that can declare it for `from`: those of its family that are no tests.
    fn directory_of_module(self, module: Text, from: FileId) -> Res<Box<[FileId]>> {
        let run = self.run;
        let directory = self.tables.import_directory.of(self, run.texts.get(module), from)?;
        let Some(directory) = directory.and_then(Text::said) else { return Ok(Box::default()) };
        let own = family_name(run, from);
        // The table keeps the texts of the folders, so it has to be there before one is looked for.
        let by_directory = self.files_by_directory();
        let folder = run.texts.find(&[run.texts.get(directory), "/"].concat());
        let files = folder.and_then(|folder| by_directory.get(folder)).map_or(&[][..], Vec::as_slice);
        Ok(files.iter().copied().filter(|file| family_name(run, *file) == own && !self.is_test_file(*file)).collect())
    }

    /// Whether the class that the file declares there is a member of its module of this name, or no such module is there to
    /// say: a class that stands one level further down, or beside the module, is not what an import of the module brings.
    // port: src/core/symbol-linker.ts#declaredDirectlyIn@8d0bcc880ba8
    pub(super) fn declared_directly_in(self, file: FileId, module: Text, def: &SymbolDef) -> bool {
        let classes = self.run.analysis(file).classes.of(self.run.model());
        let named = |class: &ClassInfo, name| self.run.class_name(class) == name;
        // A type and its companion share the name (`trait Club`, `object Club`): each of them may be the module.
        let is_module = |class: &ClassInfo| class.end_line > class.line && named(class, module);
        let Some(member) = classes.iter().find(|class| class.line == def.line && named(class, def.name)) else { return true };
        if is_module(member) || !classes.iter().any(is_module) {
            return true;
        }
        let is_in = |inner: &ClassInfo, outer: &ClassInfo| outer.line <= inner.line && inner.end_line <= outer.end_line;
        let holds = |outer: &ClassInfo| !std::ptr::eq(outer, member) && is_in(member, outer);
        let between = |class: &ClassInfo, module: &ClassInfo| holds(class) && is_in(class, module) && !is_in(module, class);
        classes.iter().any(|module| is_module(module) && holds(module) && !classes.iter().any(|class| between(class, module)))
    }
}
