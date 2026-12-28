//! Which file an import names, and what a file gives out under a name.

mod at_line;
pub(crate) mod bindings;
mod in_scope;

use crate::classes::Hit;
use crate::groups::Groups;
use crate::packages::packages_around;
use crate::shape::{begins_at, behind};
use crate::tables::Rest;
use crate::{Cx, Link, Res, Site, SymbolDef, Told};
pub(crate) use at_line::Imports;
use link_api::{Cached, ForeignImport, ImportedFile, NumberMap, PerFile, Text};
use link_shared::is_below;
use link_shared::written::first_part;
use model::{said, says, Confidence, Dict, ExportInfoKind, FileId, ImportInfo, Language, Str, SymbolLinkStrategy};
use std::cell::OnceCell;
use std::rc::Rc;

/// How many files a re-export is followed through (`src/core/definition-pick.ts`).
pub(crate) const MAX_REEXPORT_DEPTH: u32 = 5;

/// A definition with the file it stands in (`ForwardedDefinition`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Defined {
    pub file: FileId,
    pub def: SymbolDef,
    /// A namespace of the module and no definition of the name (`import * as cups`, `export * as cups`).
    pub namespace: bool,
}

impl Defined {
    pub(crate) fn of(file: FileId, def: SymbolDef) -> Self {
        Defined { file, def, namespace: false }
    }
}

/// What an importer of a name gets.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Exported<'r> {
    pub def: Option<&'r SymbolDef>,
    /// The file gives out another symbol of its own under the name.
    pub renamed: bool,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `memos.importPath`. A miss is an answer too.
    pub(crate) import_path: Cached<(FileId, Text), Option<FileId>>,
    /// In front of the import rule of a language: by file, source and the number of the name after 1, or 0 for the module.
    resolved_import: Cached<(FileId, Text, u32), Option<FileId>>,
    /// `memos.forwarded`
    pub(crate) forwarded: Cached<(FileId, Text), Option<Defined>>,
    /// `ctx.scopeLibraries`: by the file that is a part.
    scope_libraries: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    /// The modules whose members the file has in scope.
    scopes: PerFile<Box<[in_scope::Scope]>>,
    /// The definition that stands for a whole module, by the line of the import or the export that says so.
    whole_modules: Cached<u32, SymbolDef>,
    /// `memos.renamedExports`: by the number of the name, the first row of each.
    renamed_exports: PerFile<Groups<Option<Str>>>,
    hands_on: PerFile<bool>,
    /// Whether an import of the file states a scope.
    scoped: PerFile<bool>,
    /// `ScopedImports.lists`: by the line, in a file where that is so.
    at_line: Cached<(FileId, u32), Rc<[u32]>>,
    /// `memos.projectStatic`: by the sub-project, the language, and whether a test asks.
    project_static: Cached<(Text, Language, bool), Rc<[Text]>>,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether a function of the file imports something for itself.
    // port: src/core/import-scope.ts#scopedImportsOf@3ec358dd0f1d
    // port: src/core/import-scope.ts#hasScopedImports@6d5f319181c5
    pub(crate) fn scoped_imports_of(self, file: FileId) -> bool {
        let any = || self.run.imports_of(file).iter().any(|import| import.scope(self.run.model()).is_some());
        *self.caches.imports.scoped.of(self.run, file, any)
    }

    /// The value of a key that the analyzed source chose. The facts hold no other keys than the written ones.
    // port: src/extractors/shared/own-value.ts#ownValue@73feddd85bf5
    pub(crate) fn own_value(self, map: Option<Dict<Str>>, key: Text) -> Option<Text> {
        map?.get(self.run.model(), self.run.texts.in_model(key)?).map(|value| Text::from(*value))
    }

    // port: src/core/symbol-linker.ts#importPath@d571f97d0dab
    pub(crate) fn import_path(self, source: Text, from: FileId) -> Res<Option<FileId>> {
        self.caches.imports.import_path.get_or_try((from, source), || self.import_path_uncached(source, from))
    }

    // port: src/core/symbol-linker.ts#importPathUncached@3191c347ea78
    fn import_path_uncached(self, source: Text, from: FileId) -> Res<Option<FileId>> {
        let (written, language) = (self.run.texts.get(source), self.run.language_of(from));
        if let Some(rule) = self.run.ask(language).imported_file()? {
            match rule(from, written, self.run.imports()) {
                ImportedFile::Unknown => {}
                ImportedFile::Outside | ImportedFile::NotAnalyzed => return Ok(None),
                ImportedFile::At(file) => return Ok(self.itself(file)),
            }
        }
        let own = self.own_import_file(source, from)?;
        if own.is_some() {
            return Ok(own);
        }
        let Some(target) = self.paths.resolve_target(written, from)? else { return Ok(None) };
        if !self.within_import_confinement(source, from, target, None)? {
            return Ok(None);
        }
        // Where the path spells the declared package, a file found by the name of its type is the one of the import only when it
        // declares that package.
        let by_package = self.run.states(language, |facts| facts.nested_package_lookup) || self.run.states(language, |facts| facts.imports_declared_packages);
        let other = by_package && written.contains('.') && self.imports_other_package(written, target, "");
        Ok((!other).then_some(target))
    }

    /// The file, where its own path leads to it: a file of the same path without the ending may have taken it.
    pub(crate) fn itself(self, file: FileId) -> Option<FileId> {
        (self.paths.get(self.run.path(file)) == Some(file)).then_some(file)
    }

    /// The file that an import means by the name of a module that some file declares. Nothing for a language whose imports
    /// spell paths: the general rules read those.
    // port: src/core/symbol-linker.ts#ownImportFile@07dca6fb791b
    pub(crate) fn own_import_file(self, source: Text, from: FileId) -> Res<Option<FileId>> {
        let language = self.run.language_of(from);
        let by_declaration = self.run.facts_for(language).is_some_and(|facts| facts.imports_name_declarations.is_some());
        if !by_declaration || self.run.ask(language).resolve_import()?.is_none() {
            return Ok(None);
        }
        Ok(self.resolve_import(from, source, None)?.and_then(|file| self.itself(file)))
    }

    /// Whether the file that was found by the name of an import declares a package that the source does not spell.
    /// `relative_to` is the package of the importer where the source may also be read from one of the packages around it,
    /// and empty where not. Read so, it leaves the declared package at a type of the file, never into a package of the same
    /// name below it.
    // port: src/core/symbol-linker.ts#importsOtherPackage@6a3a53d9de19
    pub(crate) fn imports_other_package(self, source: &str, target: FileId, relative_to: &str) -> bool {
        let declared = self.package_of(target);
        if declared.is_empty() || begins_at(source, declared, ".") {
            return false;
        }
        let member = |name: &str| self.run.analysis(target).classes.of(self.run.model()).iter().any(|class| self.run.text(class.name) == name);
        !packages_around(relative_to).any(|package| {
            let path = format!("{package}.{source}");
            path == declared || behind(&path, declared).is_some_and(|rest| member(first_part(rest, '.')))
        })
    }

    /// Whether a file lies in the directory that the path of the import is confined to: it does where the language confines
    /// it to none. With a name, also a file outside of it that the language itself finds for the name: a module of the
    /// directory may hand it on from elsewhere.
    // port: src/core/symbol-linker.ts#withinImportConfinement@be2677332fa0
    pub(crate) fn within_import_confinement(self, source: Text, importing: FileId, file: FileId, name: Option<Text>) -> Res<bool> {
        let hooks = self.run.ask(self.run.language_of(importing));
        let Some(rule) = hooks.import_confinement()? else { return Ok(true) };
        let directory = rule(importing, self.run.texts.get(source), self.run.imports()).unwrap_or_default();
        if directory.is_empty() || is_below(self.run.path(file), &directory) {
            return Ok(true);
        }
        let Some(name) = name.and_then(Text::said) else { return Ok(false) };
        Ok(hooks.resolve_import()?.is_some() && self.resolve_import(importing, source, Some(name))? == Some(file))
    }

    /// The file that the import rule of the language names, for who has seen that it has one. The same import is asked for
    /// at each call of a name, so what the rule said is kept here, for every language alike.
    pub(crate) fn resolve_import(self, from: FileId, source: Text, name: Option<Text>) -> Res<Option<FileId>> {
        let key = (from, source, name.map_or(0, |name| name.index() as u32 + 1));
        self.caches.imports.resolved_import.get_or_try(key, || {
            let rule = self.run.ask(self.run.language_of(from)).resolve_import()?.expect("the language has an import rule");
            Ok(rule(from, self.run.texts.get(source), name.map(|name| self.run.texts.get(name)), self.run.imports()))
        })
    }

    /// What an import that names a member of a type of another language leads to (`foreignImportTarget`): the member, where
    /// one file of that language declares the type. Such an import names no file, so a type that is missing or declared twice
    /// leaves the call without a link. `Unsaid` for any other import.
    // port: src/core/symbol-linker.ts#foreignImportMember@4ef040f50bad
    pub(crate) fn foreign_import_member(self, site: Site<'m>, source: Text) -> Res<Told<Link>> {
        let Some(rule) = self.run.ask(self.run.language_of(site.file)).foreign_import_target()? else { return Ok(Told::Unsaid) };
        let Some(target) = rule(self.run.texts.get(source)) else { return Ok(Told::Unsaid) };
        Ok(Told::or_nothing(self.foreign_member_link(site, &target)))
    }

    // port: src/core/symbol-linker.ts#foreignMemberLink@61f917a397a8
    fn foreign_member_link(self, site: Site<'m>, target: &ForeignImport) -> Option<Link> {
        let (texts, language) = (&self.run.texts, target.language);
        let [wanted, member] = [target.type_name, target.member].map(|name| texts.keep(name));
        let index = &self.tables.class_name_index;
        let exact = index.get(wanted).filter(|_| !self.case_insensitive(language));
        let of_name = |name: Text| index.get(name).into_iter().flatten().map(move |file| (*file, name));
        let named: Vec<Text> = match exact {
            Some(_) => vec![wanted],
            None => index.rows().iter().map(|(name, _)| *name).filter(|name| self.same_name(language, *name, wanted)).collect(),
        };
        let mut declaring = named.into_iter().flat_map(of_name).filter(|(file, _)| self.run.language_of(*file) == language);
        let (Some((file, class)), None) = (declaring.next(), declaring.next()) else { return None };
        let is_meant = |name: Text| {
            let own = texts.get(name).strip_prefix(texts.get(class)).and_then(|rest| rest.strip_prefix('.'));
            own.is_some_and(|own| self.same_name(language, texts.keep(own), member))
        };
        let symbols = &self.tables.symbols;
        let found = symbols.definitions.own.rows().iter().find(|((holder, name), _)| *holder == file && is_meant(*name));
        let ((_, name), made) = found?;
        let hit = Hit { file, symbol: *name, line: symbols.numbered(*made).line };
        Some(self.make_link(site, hit, Confidence::Extracted, SymbolLinkStrategy::ImportFile))
    }

    // port: src/core/symbol-linker.ts#importedItemNameIn@e6a0bbac43ca
    pub(crate) fn imported_item_name_in(self, file: FileId, source: Text, name: Text, target: FileId) -> Res<Option<Text>> {
        let Some(rule) = self.run.ask(self.run.language_of(file)).imported_item_name()? else { return Ok(None) };
        let texts = &self.run.texts;
        Ok(rule(file, texts.get(source), texts.get(name), target, self.run.imports()).map(|name| texts.keep(&name)))
    }

    /// The names of the index file of a package (`__init__`), where a module inside a package is a member of it. None for any other
    /// language.
    // port: src/core/symbol-linker.ts#memberModuleStems@deb56e5bf193
    pub(crate) fn member_module_stems(self, language: Language) -> Option<&'m [Str]> {
        let stated = self.run.facts_for(language).filter(|facts| facts.submodules_are_members == Some(true))?;
        stated.directory_index_stems.map(|stems| stems.of(self.run.model()))
    }

    // port: src/core/symbol-linker.ts#exportedSymbol@4a864826310a
    pub(crate) fn exported_symbol(self, file: FileId, name: Text, def: Option<&'r SymbolDef>) -> Res<Exported<'r>> {
        let declared = def.is_some_and(|def| !def.reexport() && def.name == name);
        Ok(match declared.then(|| self.renamed_export(file, name)).flatten() {
            Some(own) => Exported { def: self.member_symbol_in(file, own, true)?, renamed: true },
            None => Exported { def, renamed: false },
        })
    }

    /// The symbol that a clause of the file gives out under the name (`export { signPlayer as sp }`), by the first row of the
    /// name: nothing where that one does not rename.
    // port: src/core/symbol-linker.ts#renamedExportsOf@74903620404d
    pub(crate) fn renamed_export(self, file: FileId, name: Text) -> Option<Text> {
        let rows = || {
            let exports = self.run.analysis(file).exports.of(self.run.model()).iter();
            let own = exports.filter(|export| export.kind == ExportInfoKind::ReExport && !says(export.source));
            Groups::new(own.map(|export| (export.name.into(), export.source_name)).collect())
        };
        let first = self.caches.imports.renamed_exports.of(self.run, file, rows).of(name).next()?;
        said(first).map(Text::from)
    }

    /// The definition that a name leads to through the re-exports of a file, further files included.
    // port: src/core/symbol-linker.ts#forwardedDefinition@6edd88d17102
    pub(crate) fn forwarded_definition(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.forwarded_from(file, name, 0, &mut Vec::new())
    }

    /// Only an answer that began here, with no file seen, hangs on the file and the name alone.
    fn forwarded_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        if !self.hands_on(file) {
            return Ok(None);
        }
        if depth != 0 || !seen.is_empty() {
            return self.forwarded_definition_uncached(file, name, depth, seen);
        }
        self.caches.imports.forwarded.get_or_try((file, name), || self.forwarded_definition_uncached(file, name, depth, seen))
    }

    /// Whether the file has a re-export or another name for something: all that [`Cx::forwarded_definition_uncached`] reads.
    fn hands_on(self, file: FileId) -> bool {
        *self.caches.imports.hands_on.of(self.run, file, || {
            let (model, analysis) = (self.run.model(), self.run.analysis(file));
            analysis.name_aliases(model).is_some() || analysis.exports.of(model).iter().any(|export| export.kind == ExportInfoKind::ReExport)
        })
    }

    // port: src/core/symbol-linker.ts#forwardedDefinitionUncached@4845d8cb3360
    fn forwarded_definition_uncached(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        if depth > MAX_REEXPORT_DEPTH || seen.contains(&file) {
            return Ok(None);
        }
        seen.push(file);
        let aliased = self.aliased_from(file, name, depth, seen)?;
        if aliased.is_some() {
            return Ok(aliased);
        }
        let texts = &self.run.texts;
        let is_default = texts.get(name) == "default";
        let mut found: Option<Defined> = None;
        for export in self.run.analysis(file).exports.of(self.run.model()) {
            // `export *` never carries the default export of a module.
            let everything = self.run.text(export.name) == "*";
            if export.kind != ExportInfoKind::ReExport || export.name != name && !everything || everything && is_default {
                continue;
            }
            let inner = if everything { name } else { export.source_name.map_or(name, Text::from) };
            let hit = if says(export.source) {
                let target = self.paths.resolve_target(self.run.text(export.source.unwrap_or(Str::EMPTY)), file)?;
                let Some(target) = target.filter(|target| *target != file) else { continue };
                if texts.get(inner) == "*" {
                    // `export * as paintShop from "./spray"`: the name stands for the whole module.
                    Some(self.whole_module(target, export.line))
                } else {
                    // `export * from` hands on what the other file exports, and no name that it keeps to itself.
                    let forwards = !everything || self.star_forwards(Some(target), inner);
                    self.definition_from(target, inner, depth + 1, seen, forwards)?
                }
            } else if everything {
                continue;
            } else {
                // `export { Club as Squad }`: the declaration of the file and not the row that renames it. Else the name is that of
                // an import: `import { fitPads } from "./pads"; export { fitPads };`.
                let own = if says(export.source_name) { self.own_declaration(file, inner) } else { None };
                match own {
                    Some(own) => Some(own),
                    None => self.imported_from(file, inner, depth + 1, seen)?,
                }
            };
            let Some(hit) = hit else { continue };
            if found.is_some_and(|found| found.file != hit.file || found.def.name != hit.def.name) {
                return Ok(None);
            }
            found = Some(hit);
        }
        Ok(found)
    }

    /// What the file declares under exactly this name, no row of a re-export.
    fn own_declaration(self, file: FileId, name: Text) -> Option<Defined> {
        self.symbol_in(file, name).filter(|own| own.name == name && !own.reexport()).map(|own| Defined::of(file, *own))
    }

    /// What stands for a module as a whole, by the line that names it.
    fn whole_module(self, file: FileId, line: u32) -> Defined {
        let made = || self.changed_definition((self.run.texts.keep("*"), line, 0), Rest { end_line: line, ..Rest::default() });
        Defined { file, def: self.caches.imports.whole_modules.get_or(line, made), namespace: true }
    }

    /// What a module-level alias names (`s = attributes = attrs`): the definition in its own file, or the one it imports. Two
    /// bindings of the name to different targets decide nothing.
    // port: src/core/symbol-linker.ts#aliasedDefinition@7bf176c16490
    pub(crate) fn aliased_definition(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.aliased_from(file, name, 0, &mut Vec::new())
    }

    fn aliased_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        if depth > MAX_REEXPORT_DEPTH {
            return Ok(None);
        }
        let aliases = self.run.analysis(file).name_aliases(self.run.model()).unwrap_or_default().of(self.run.model());
        let mut targets = aliases.iter().filter(|alias| alias.name == name).map(|alias| Text::from(alias.target));
        let Some(target) = targets.next() else { return Ok(None) };
        if target == name || targets.any(|other| other != target) {
            return Ok(None);
        }
        let own = self.own_declaration(file, target);
        let mut found = own;
        if found.is_none() {
            found = self.imported_from(file, target, depth + 1, seen)?;
        }
        if found.is_none() {
            found = self.aliased_from(file, target, depth + 1, seen)?;
        }
        // An alias of a value stays the value's own name.
        Ok(found.filter(|found| found.namespace || self.callable_at(found.file, found.def.name)))
    }

    /// The name as the file defines or forwards it: its own definition, else where its re-exports lead, else, when they lead
    /// nowhere in the project, its own row of a re-export. `default` is what the module exports by default.
    // port: src/core/symbol-linker.ts#definitionIn@5bb1cad6e63b
    pub(crate) fn definition_in(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.definition_from(file, name, 0, &mut Vec::new(), true)
    }

    /// `forwards`: whether what the file has under the name itself reaches who asks. Where not, only what it hands on does.
    fn definition_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>, forwards: bool) -> Res<Option<Defined>> {
        if self.run.texts.get(name) == "default" {
            return if forwards { self.default_from(file, depth, seen) } else { Ok(None) };
        }
        let own = self.symbol_in(file, name).filter(|own| forwards && own.name == name).map(|def| Defined::of(file, *def));
        if own.is_some_and(|own| !own.def.reexport()) {
            return Ok(own);
        }
        Ok(self.forwarded_from(file, name, depth, seen)?.or(own))
    }

    /// What the module exports by default: the definition that the export names (`export default inflate`), its own or an
    /// imported one, or where a re-export leads (`export { default } from "./x"`). Else the row of the export itself, which is a
    /// value without a name.
    // port: src/core/symbol-linker.ts#defaultDefinition@9af1a2c9a986
    pub(crate) fn default_definition(self, file: FileId) -> Res<Option<Defined>> {
        self.default_from(file, 0, &mut Vec::new())
    }

    fn default_from(self, file: FileId, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        if depth > MAX_REEXPORT_DEPTH {
            return Ok(None);
        }
        let default = self.run.texts.keep("default");
        let exports = self.run.analysis(file).exports.of(self.run.model());
        let Some(row) = exports.iter().find(|export| export.kind == ExportInfoKind::Default) else { return self.forwarded_from(file, default, depth, seen) };
        if let Some(name) = said(row.source_name).map(Text::from) {
            let own = self.own_declaration(file, name);
            if own.is_some() {
                return Ok(own);
            }
            let imported = self.imported_from(file, name, depth + 1, seen)?;
            if imported.is_some() {
                return Ok(imported);
            }
        }
        Ok(self.symbol_in(file, default).map(|row| Defined::of(file, *row)))
    }

    /// The definition that a name stands for which the file imports.
    // port: src/core/symbol-linker.ts#importedDefinition@8729d7272ef1
    pub(crate) fn imported_definition(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.imported_from(file, name, 0, &mut Vec::new())
    }

    fn imported_from(self, file: FileId, local: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        if depth > MAX_REEXPORT_DEPTH {
            return Ok(None);
        }
        let model = self.run.model();
        // What a function of the file imports for itself is no name of the module.
        let binds = |import: &&ImportInfo| !import.is_type && self.run.specifiers(import).has(local) && import.scope(model).is_none();
        let Some(import) = self.run.imports_of(file).iter().find(binds) else { return Ok(None) };
        let target = self.paths.resolve_target(self.run.text(import.source), file)?;
        let Some(target) = target.filter(|target| *target != file) else { return Ok(None) };
        if import.is_namespace {
            return Ok(Some(self.whole_module(target, import.line)));
        }
        let name =
            if self.default_binding(import, local) { self.run.texts.keep("default") } else { self.own_value(import.aliases(model), local).unwrap_or(local) };
        self.definition_from(target, name, depth, seen, true)
    }

    /// Whether the name is the default binding of an import (`import pump, { x } from "./tyre"`, `import { default as pump }`).
    /// The first name is read as the import lists it, also where [`Imports::lists`](at_line::Imports::lists) denies it.
    // port: src/core/symbol-linker.ts#defaultBinding@2d17ca002325
    pub(crate) fn default_binding(self, import: &ImportInfo, local: Text) -> bool {
        let model = self.run.model();
        import.is_default && self.run.specifiers(import).first() == Some(local)
            || self.own_value(import.aliases(model), local).is_some_and(|name| self.run.texts.get(name) == "default")
    }
}

#[cfg(test)]
mod tests;
