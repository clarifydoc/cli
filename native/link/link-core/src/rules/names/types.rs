//! The class that a type means which a file writes.

use crate::calls::guards::set;
use crate::calls::{CallAt, NestedType, ResolvedType};
use crate::imports::bindings::is_wildcard_import;
use crate::lookup::pick::{path_to, Keep};
use crate::members::owner_of;
use crate::members::owner_path::owner_qualifier;
use crate::type_files::namespaced::ScopeOf;
use crate::visible::project_of;
use crate::{Cx, Res, Told, TypeRef};
use link_api::Text;
use link_shared::written::{is_capitalized, is_name};
use model::{trim, FileId};
use std::cell::Cell;

use super::memo::TypeRefKey;

/// As many files are gone through at most where the package of an alias has only an alias of the name itself.
const MOST_PACKAGES: u32 = 4;

impl<'m> Cx<'_, 'm> {
    /// The class that a type means which the file writes: the one that a barrel exports under this name, under its own name,
    /// before one of the project that only happens to be called so. `scope` gives the namespaces around the reader; `written`
    /// is the type as it is declared, where that says more than the name.
    // port: src/core/symbol-linker.ts#typeRefFor@51db10ef1617
    pub(crate) fn type_ref_for(self, type_name: Text, file: FileId, project: Text, scope: ScopeOf, written: Told<Text>) -> Res<Option<ResolvedType>> {
        let run = self.run;
        let name = self.unowned_path_leaf(type_name, file, Some(project))?;
        let written = written.known().or_else(|| (name != type_name).then_some(type_name));
        let written = written.filter(|written| *written != Text::EMPTY);
        let as_written = written.map(|written| run.texts.get(written));
        let found = |class: TypeRef| Some(ResolvedType { class, by_owner: false });
        // What a function imports for itself answers for its own lines only: it is never kept for the file.
        if let Some((name, file)) = self.scoped_type_ref(name, file)? {
            return Ok(file.and_then(|file| found(TypeRef { name, file })));
        }
        let line = self.caches.calls.line_in(file);
        if let Some(constant) = self.constant_ref_at(name, file, line)? {
            return Ok(found(constant));
        }
        if let Some(aliased) = self.nested_class_alias(name, file, as_written)? {
            return Ok(found(aliased));
        }
        if self.nested_beside_import(file, name) {
            match self.beside_imported(name, file, as_written)? {
                Told::Is(class) => return Ok(found(class)),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
        }
        // A path out of an inline module (`super::Kit` in `mod tests`) starts one level deeper than the same text beside it.
        let depth = as_written.map_or(Some(0), |written| self.path_depth(written, file, line));
        let depth = depth.map_or(u32::MAX, |depth| depth as u32);
        let key = TypeRefKey { type_name: name, file, project, written: written.unwrap_or(Text::EMPTY), depth };
        let caches = &self.caches.rules.names.type_refs;
        // The twin is told by the line that the name is written on, so it is found behind the memo.
        let on_line = |answer: Option<ResolvedType>| answer.map(|answer| self.onto_twin_of_type(answer, name, file, as_written)).transpose();
        if let Some(known) = caches.known(&key) {
            return on_line(known);
        }
        // The answer hangs on who asks only where the namespaces around the asker are looked at. Any other one is kept.
        let scope_asked = Cell::new(false);
        let watch = |of: &dyn Fn() -> Res<_>| {
            scope_asked.set(true);
            of()
        };
        let watched = scope.map(|of| move || watch(of));
        let watched: ScopeOf = watched.as_ref().map(|of| of as _);
        let answer = self.type_ref_anew(name, file, project, watched, as_written)?;
        // A type that is written through a namespace is no class that the file keeps to itself in another one.
        let elsewhere = |found: &ResolvedType, written: &str| {
            self.declared_in_other_namespace(self.class_info(found.class), written, run.texts.get(name), run.language_of(file), |name| {
                self.declares_class(name)
            })
        };
        let answer = answer.filter(|found| !as_written.is_some_and(|written| elsewhere(found, written)));
        if !scope_asked.get() {
            caches.keep(key, answer);
        }
        on_line(answer)
    }

    /// The nested class that a type still means by its path (`Club.Kit`) where the file imports the bare name. Nothing where
    /// that import names no file of the project; `Unsaid` where it names one, for the rules of imports find its class.
    // port: src/core/symbol-linker.ts#besideImported@94c98e172ad5
    fn beside_imported(self, name: Text, file: FileId, written: Option<&str>) -> Res<Told<TypeRef>> {
        let (run, model) = (self.run, self.run.model());
        let path = path_to(written, run.texts.get(name));
        if path.len() > 1 {
            return Ok(self.class_at_path(&path, file, None)?.map_or(Told::Unsaid, Told::Is));
        }
        for import in run.imports_of(file) {
            let binds = import.scope(model).is_none() && (run.specifiers(import).has(name) || is_wildcard_import(run, import));
            if binds && self.import_path(import.source.into(), file)?.is_some() {
                return Ok(Told::Unsaid);
            }
        }
        Ok(Told::Nothing)
    }

    /// The same class by the key of the twin that the written type means.
    // port: src/core/symbol-linker.ts#ontoWrittenTwinRef@cafca144c523
    fn onto_twin_of_type(self, found: ResolvedType, name: Text, file: FileId, written: Option<&str>) -> Res<ResolvedType> {
        let class = self.class_as_written((file, self.caches.calls.line_in(file)), written, found.class, name, None)?;
        Ok(ResolvedType { class, ..found })
    }

    /// `typeRefFor` without what is kept and without what the line says. `written` is never empty.
    // port: src/core/symbol-linker.ts#typeRefForInner@bbf954ed44d0
    pub(super) fn type_ref_anew(self, name: Text, file: FileId, project: Text, scope: ScopeOf, written: Option<&str>) -> Res<Option<ResolvedType>> {
        let (run, language) = (self.run, self.run.language_of(file));
        let found = |class: Option<TypeRef>| Ok(class.map(|class| ResolvedType { class, by_owner: false }));
        let text = run.texts.get(name);
        // Where a path of constants is looked up in the scopes around, it names one class and never a namesake of its last name.
        match self.lexical_path(text, file, project, &self.tables.class_at)? {
            Told::Is(class) => return found(Some(class)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        if self.written_through_owner(language, text) {
            // The class at that path goes by the name that its file gives it, so that a member of a value of it is found.
            if let Some(class) = self.owner_path_type(text, file, Some(project), written)? {
                return Ok(Some(ResolvedType { class, by_owner: true }));
            }
            // The package that it is written with holds it, or nothing does.
            if !owner_qualifier(written, text).is_empty() {
                return Ok(None);
            }
        }
        if let Some(written) = written {
            match self.path_type_ref(written, name, file, self.caches.calls.line_in(file))? {
                Told::Is(at) => return found(Some(TypeRef { name, file: at })),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
            if let Some(class) = self.class_in_package(written, name, file, 0)? {
                return found(Some(class));
            }
            if written.contains('.') {
                if let Some(class) = self.module_qualified_type(written, name, file)? {
                    return found(Some(class));
                }
            }
        }
        let asked = name;
        if let Some((name, at)) = self.imported_type_ref(name, file, project)? {
            return found(match at {
                Some(file) => Some(TypeRef { name, file }),
                None => self.held_namesake(asked, written.unwrap_or(""), file)?,
            });
        }
        match self.resolved_behind_alias(name, file, project, scope)? {
            Told::Is(class) => return Ok(Some(class)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        let name = self.dealias(name, file, None)?;
        let text = run.texts.get(name);
        if let Some(class) = self.reexported_type(name, file)? {
            return found(Some(class));
        }
        let path = self.written_type_path(written, text, language);
        match self.namespaced_type_ref(path.as_deref().unwrap_or(text), file, scope)? {
            Told::Is(class) => return found(Some(class)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        if let Some(written) = written {
            match self.package_qualified_file(written, name, &|name| self.nameable_class_files(name, file), file)? {
                Told::Is(at) => return found(Some(TypeRef { name, file: at })),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
        }
        if let Some(at) = self.type_file_for(name, file, project, name)? {
            return found(Some(TypeRef { name, file: at }));
        }
        // A path that no nested class goes by (`Engine::Car`, where `Engine` is a namespace) loses its first name, one at a time.
        match text.split_once("::") {
            Some((head, rest)) if !head.is_empty() && self.tables.class_files.of(name).is_empty() => {
                self.type_ref_for(run.texts.keep(rest), file, project, None, Told::Unsaid)
            }
            _ => Ok(None),
        }
    }

    /// The class of a type that is written through the package an import binds (`*hub.Config`): the one that the folder of the
    /// import declares, read from its files, so that a name which more files declare than are kept for one is found too. None
    /// where the type is written otherwise, or where that package has no such type.
    pub(crate) fn package_type_ref(self, written: Text, type_name: Text, file: FileId, hops: u32) -> Res<Option<TypeRef>> {
        self.class_in_package(self.run.texts.get(written), type_name, file, hops)
    }

    // port: src/core/symbol-linker.ts#packageTypeRef@7bd08068b880
    fn class_in_package(self, written: &str, name: Text, file: FileId, hops: u32) -> Res<Option<TypeRef>> {
        let (run, model, class_at) = (self.run, self.run.model(), &self.tables.class_at);
        if let Some(files) = self.package_qualified_type(file, written, name, |holder| class_at.has(holder, name))? {
            let declaring = self.declaration_candidates(class_at, name, &files, Keep::All);
            let reaches = |holder: FileId| Ok(self.include_closure(file)?.contains(holder));
            let picked = self.pick_definition(name, &declaring, file, class_at, Some(&reaches))?;
            return Ok(picked.map(|file| TypeRef { name, file }));
        }
        // The package has no such class but an alias of the name for that of another package (`type Club = squad.Club`): the
        // class that the file of the alias names.
        if hops >= MOST_PACKAGES {
            return Ok(None);
        }
        let alias_of = |holder: FileId| {
            let aliases = run.analysis(holder).type_aliases(model).unwrap_or_default().of(model);
            aliases.iter().find(|alias| Text::from(alias.name) == name).map(|alias| run.text(alias.r#type))
        };
        let Some(files) = self.package_qualified_type(file, written, name, |holder| alias_of(holder).is_some())? else { return Ok(None) };
        let mut found: Option<TypeRef> = None;
        for holder in files {
            let Some(target) = alias_of(holder).map(trim).filter(|target| is_behind_package(target, run.texts.get(name))) else { return Ok(None) };
            let Some(class) = self.class_in_package(target, name, holder, hops + 1)? else { return Ok(None) };
            if found.is_some_and(|found| found.file != class.file) {
                return Ok(None);
            }
            found = Some(class);
        }
        Ok(found)
    }

    /// The class that the name is at the line that is asked for, in a file whose functions import it for themselves: that of
    /// the module bound there. No file where another function alone binds the name. None where the line decides nothing: no
    /// function binds the name, the line is of another file, every import of it names one module and one of them reaches the
    /// line, or the file has the name in another way (a class of its own, an import of everything).
    // port: src/core/symbol-linker.ts#scopedTypeRef@c388303efe33
    pub(crate) fn scoped_type_ref(self, type_name: Text, file: FileId) -> Res<Option<(Text, Option<FileId>)>> {
        let (run, model) = (self.run, self.run.model());
        let Some(line) = self.caches.calls.line_in(file).filter(|_| self.scoped_imports_of(file)) else { return Ok(None) };
        let binders = self.scoped_binders(file, type_name);
        if binders.is_empty() {
            return Ok(None);
        }
        let here = self.imports_at_line(file, Some(line)).iter().find(|import| binders.iter().any(|binder| std::ptr::eq(*binder, *import)));
        let Some(here) = here else {
            let local = || run.analysis(file).local_types(model).is_some_and(|names| names.of(model).iter().any(|local| Text::from(*local) == type_name));
            let otherwise = self.tables.class_at.has(file, type_name) || local() || run.imports_of(file).iter().any(|import| is_wildcard_import(run, import));
            return Ok((!otherwise).then_some((type_name, None)));
        };
        let alias = |import: &model::ImportInfo| self.own_value(import.aliases(model), type_name);
        if binders.iter().all(|binder| binder.source == here.source && alias(binder) == alias(here)) {
            return Ok(None);
        }
        let Some(target) = self.import_path(here.source.into(), file)? else { return Ok(Some((type_name, None))) };
        let exported = if self.default_binding(here, type_name) { self.default_export_name(target) } else { alias(here) };
        let exported = exported.unwrap_or(type_name);
        let class = self.class_or_forwarded(target, exported)?;
        Ok(Some(class.map_or((exported, None), |class| (class.name, Some(class.file)))))
    }

    /// The answer of `read` with the row that is asked for on another line of its file: a type is named where its variable is
    /// declared and not where that is used, and what an import binds is asked there.
    // port: src/core/symbol-linker.ts#typedAtLine@14025ad764ce
    pub(crate) fn typed_at_line<T>(self, file: FileId, line: Option<u32>, read: impl FnOnce() -> Res<T>) -> Res<T> {
        let asked = &self.caches.calls.call_at;
        match (asked.get(), line) {
            (Some(outer), Some(line)) if line > 0 && outer.file == file && outer.line != line => {
                let _at = set(asked, Some(CallAt { line, ..outer }));
                read()
            }
            _ => read(),
        }
    }

    /// The class that is declared inside the consumer or around it (`Handler` in `TeamSheet::Iterate`, where `TeamSheet` nests
    /// one): the compiler looks in the class first and then in each one around it. Only where nested classes go by their path.
    /// The scope is the class around the consumer, or itself, that has the type. `declared` is a declared type: the plugin has
    /// already named one so that is nested in the same file, where the text means it.
    // port: src/core/symbol-linker.ts#nestedTypeRef@331cb6468c0f
    pub(crate) fn nested_type_ref(self, consumer: Text, type_name: Text, file: FileId, declared: bool) -> Res<Option<NestedType>> {
        let run = self.run;
        let leaf = run.texts.get(type_name);
        if leaf.contains("::") || !is_capitalized(leaf) {
            return Ok(None);
        }
        let bare = run.states_loaded(run.language_of(file), |facts| facts.nested_types_scope_bare);
        if bare && !self.nested_type_leaves().contains(type_name) {
            return Ok(None);
        }
        let mut scope = consumer;
        while scope != Text::EMPTY {
            let path = run.texts.find(&[run.texts.get(scope), "::", leaf].concat());
            let named = |name: &Text| !self.tables.class_files.of(*name).is_empty() && !(declared && !bare && self.tables.class_at.has(file, *name));
            if let Some(name) = path.filter(named) {
                if let Some(at) = self.type_file_for(name, file, project_of(run, file), name)? {
                    return Ok(Some(NestedType { class: TypeRef { name, file: at }, scope }));
                }
            }
            if let Some(inherited) = if bare { self.inherited_nested_type(scope, type_name, file)? } else { None } {
                return Ok(inherited.map(|class| NestedType { class, scope }));
            }
            scope = if bare { self.scope_around(scope, file, type_name) } else { run.texts.keep(owner_of(run.texts.get(scope))) };
        }
        Ok(None)
    }
}

/// Whether the target of an alias is the type of the name behind its package, with type arguments or without:
/// `/^\*?[A-Za-z_]\w*\.NAME(?:\[.*\])?$/s`.
pub(super) fn is_behind_package(target: &str, name: &str) -> bool {
    let Some((package, of_package)) = target.strip_prefix('*').unwrap_or(target).split_once('.') else { return false };
    let arguments = of_package.strip_prefix(name).filter(|_| is_name(package));
    arguments.is_some_and(|rest| rest.is_empty() || (rest.starts_with('[') && rest.ends_with(']')))
}
