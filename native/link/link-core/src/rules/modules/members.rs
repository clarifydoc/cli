//! What a module holds under a name, as an import that names the module sees it.

use super::memo::MembersOf;
use crate::classes::MemberSide;
use crate::imports::Defined;
use crate::languages::same_type_space;
use crate::{Cx, Res, SymbolDef};
use link_api::Text;
use link_shared::extension_family;
use model::{ClassInfo, FileId};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// The definitions of the name among the members of the module, as an import in `from` names it.
    pub(crate) fn module_members(self, file: FileId, module: Text, from: Text, name: Text) -> Res<Rc<[Defined]>> {
        let from = self.run.file(self.run.texts.get(from)).expect("an import stands in a file of the run");
        self.members_of_module(MembersOf { file, from, module, name })
    }

    /// The same with the importing file as one.
    // port: src/core/symbol-linker.ts#moduleMembers@8876652731dc
    pub(crate) fn members_of_module(self, asked: MembersOf) -> Res<Rc<[Defined]>> {
        self.caches.rules.modules.module_members.get_or_try(asked, || self.module_members_uncached(asked).map(Rc::from))
    }

    /// The file that the module names: a function at its top, or a member of the type that the module is. Else the type of
    /// that name, else the directory of that package.
    // port: src/core/symbol-linker.ts#moduleMembersUncached@dce396bb2c93
    fn module_members_uncached(self, asked: MembersOf) -> Res<Vec<Defined>> {
        let MembersOf { file, from, module, name } = asked;
        let (run, texts) = (self.run, &self.run.texts);
        // Where an import names a directory, the directory is what it loads.
        if run.states(run.language_of(file), |facts| facts.imports_name_directories) {
            return self.members_in_directory(asked);
        }
        let written = texts.get(module);
        let type_name = texts.keep(written.rsplit(['.', '/', '\\', ':']).next().unwrap_or(written));
        if let Some(named) = self.import_path(module, from)? {
            let hit = self.member_of_file(named, [module, type_name], name)?;
            if let Some(hit) = hit {
                return Ok(vec![hit]);
            }
        }
        // A module that is declared under this name, or a type of the package that the name gives.
        let holders = self.tables.class_files.of(module);
        never!(!holders.is_empty() && run.language_of(from) != run.language_of(file), 17758);
        let declared: Vec<FileId> = holders.iter().copied().filter(|holder| same_type_space(run, from, *holder)).collect();
        let typed = if declared.is_empty() { self.packaged_type_files(file, written).map(|of| (of.type_name, of.files)) } else { Some((module, declared)) };
        if let Some((class, [holder])) = typed.as_ref().map(|(class, files)| (*class, &files[..])) {
            if let Some(member) = self.member_of_class(class, *holder, name)? {
                return Ok(vec![member]);
            }
        }
        // A type nested in another one (`import static a.Club.Status.active`), in the one file that declares the outer type.
        let outer = written.rfind('.').filter(|dot| *dot > 0).and_then(|dot| self.packaged_type_files(file, &written[..dot]));
        if let Some(&[outer]) = outer.as_ref().map(|outer| &outer.files[..]) {
            if self.tables.class_at.has(outer, type_name) {
                if let Some(member) = self.member_of_class(type_name, outer, name)? {
                    return Ok(vec![member]);
                }
                // A class directly in the nested type (`import a.Fixtures.Attr._`: the `Match` of `Attr`).
                let nested = self.symbol_in(outer, name)?.filter(|def| def.name == name && self.tables.class_at.has(outer, name));
                if let Some(nested) = nested.filter(|def| self.declared_directly_in(outer, type_name, def)) {
                    return Ok(vec![Defined::of(outer, *nested)]);
                }
            }
        }
        self.members_in_directory(asked)
    }

    /// The member of the file that an import names: one of the module or of the type that the file holds, else what stands at
    /// its top, else what the file hands on of another one.
    fn member_of_file(self, file: FileId, types: [Text; 2], name: Text) -> Res<Option<Defined>> {
        let texts = &self.run.texts;
        for owner in types {
            let member = texts.keep(&[texts.get(owner), ".", texts.get(name)].concat());
            if let Some(def) = self.symbol_in(file, member)? {
                return Ok(Some(Defined::of(file, *def)));
            }
        }
        if let Some(def) = self.symbol_in(file, name)?.filter(|def| def.name == name && self.declared_directly_in(file, types[1], def)) {
            return Ok(Some(Defined::of(file, *def)));
        }
        Ok(self.definition_in(file, name)?.filter(|forwarded| !forwarded.namespace && forwarded.file != file))
    }

    fn member_of_class(self, class: Text, file: FileId, name: Text) -> Res<Option<Defined>> {
        let Some(hit) = self.find_method_in_class(class, file, name, None, MemberSide::Instance, false)? else { return Ok(None) };
        Ok(self.definition_of(hit)?.map(|def| Defined::of(hit.file, *def)))
    }

    /// What the files of the directory that the module names declare, one for a file.
    fn members_in_directory(self, MembersOf { from, module, name, .. }: MembersOf) -> Res<Vec<Defined>> {
        let run = self.run;
        let directory = self.tables.import_directory.of(self, run.texts.get(module), from)?;
        let Some(directory) = directory.and_then(Text::said) else { return Ok(Vec::new()) };
        let family = |file| extension_family(run.path(file), run);
        let own = family(from);
        // The table keeps the texts of the folders, so it has to be there before one is looked for.
        let by_directory = self.files_by_directory();
        let folder = run.texts.find(&[run.texts.get(directory), "/"].concat());
        let files = folder.and_then(|folder| by_directory.get(folder)).map_or(&[][..], Vec::as_slice);
        let mut found = Vec::new();
        for file in files.iter().copied().filter(|file| family(*file) == own && !self.is_test_file(*file)) {
            found.extend(self.symbol_in(file, name)?.filter(|def| def.name == name).map(|def| Defined::of(file, *def)));
        }
        Ok(found)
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
