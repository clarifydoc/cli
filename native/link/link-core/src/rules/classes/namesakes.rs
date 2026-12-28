//! Whether two classes of one name are one, by what a file sees and how the bases are written.

use crate::catalogs::class_catalog::parts::Declaration;
use crate::context::Told;
use crate::languages::imports_share_scope;
use crate::members::owner_path::in_library_namespace;
use crate::tables::{type_leaf, TypeRef};
use crate::{Cx, Res};
use model::{ClassInfo, FileId, Id, Str};

impl<'m> Cx<'_, 'm> {
    /// Whether `owner`, the class of `file` that a look-up by name from the class `from` ended in, is another class than that
    /// one or a base of it, where imports say what a file sees: no file sees both declarations, they are two of one name, or
    /// each base that leads to it is written as another class. False where one of the declarations is out of sight.
    // port: src/core/symbol-linker.ts#onlyNamesake@96545c177ba3
    pub(crate) fn only_namesake(self, from: TypeRef, owner: Id<ClassInfo>, file: FileId) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let Some(class) = self.class_of(from) else { return Ok(false) };
        if class == owner || !imports_share_scope(run, run.language_of(from.file)) {
            return Ok(false);
        }
        let Some(own) = self.declaration_of_class(class, from.file)? else { return Ok(false) };
        let Some(found) = self.declaration_of_class(owner, file)? else { return Ok(false) };
        if own.class == found.class {
            return Ok(false);
        }
        let [own_class, found_class] = [own.class, found.class].map(|class| class.of(model));
        if run.class_name(found_class) == run.class_name(own_class) || !self.seen_together(own.file, found.file)? {
            return Ok(true);
        }
        let name = type_leaf(run.texts.get(run.class_name(found_class)));
        let mut leads = false;
        for base in own_class.extends.iter().chain(own_class.implements.of(model)).map(|base: &Str| run.text(*base)) {
            if base.is_empty() || !self.leads_to_class(base, name)? {
                continue;
            }
            leads = true;
            if !self.is_another_base(own, type_leaf(base), found)? {
                return Ok(false);
            }
        }
        Ok(leads)
    }

    /// Whether the base of the class is neither `found` nor a class that leads to it, by its path as it is written: that names a
    /// namespace of a library, one in which no class of the name is declared, or another class of `found`'s name. A path
    /// through a class or an alias decides nothing, and no more does a `found` whose namespace was not read.
    // port: src/core/symbol-linker.ts#isAnotherBase@8a2ffa786017
    fn is_another_base(self, own: Declaration, name: &str, found: Declaration) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let (class, target) = (own.class.of(model), found.class.of(model));
        let path = self.own_value(class.base_paths(model), texts.keep(name)).map(|path| texts.get(path));
        let scope = || self.namespace_scope(own.file, texts.keep(&[texts.get(run.class_name(class)), "."].concat()));
        let named = self.namespaced_type_ref(path.unwrap_or(name), own.file, Some(&scope))?;
        if let Told::Is(named) = named {
            let target_name = run.class_name(target);
            return Ok(type_leaf(texts.get(target_name)) == name && named != TypeRef { name: target_name, file: found.file });
        }
        // Empty where one name is written two ways.
        let Some(path) = path.filter(|path| !path.is_empty()) else { return Ok(false) };
        // Of a path without a namespace the TypeScript cuts one letter off each end, and asks for what is left.
        let cut = || {
            let mut left = path.chars();
            left.next_back();
            let qualifier = left.as_str();
            left = path.chars();
            left.next();
            (qualifier, left.as_str())
        };
        let (qualifier, last) = path.rsplit_once("::").unwrap_or_else(cut);
        if texts.find(last).is_some_and(|last| self.declared_under(last, qualifier)) {
            return Ok(false);
        }
        let language = run.language_of(own.file);
        if in_library_namespace(run, language, path) {
            return Ok(true);
        }
        let head = texts.keep(path.split("::").next().unwrap_or(""));
        if named == Told::Unsaid || !self.tables.class_files.of(head).is_empty() || self.is_alias_name(head) {
            return Ok(false);
        }
        Ok(run.class_namespace(target).is_some_and(|space| !texts.get(space).is_empty()) || self.project_namespace_names(language)?.contains(head))
    }
}
