//! Which file an import names, and what a file gives out under a name.

pub(crate) mod bindings;

use crate::groups::Groups;
use crate::{Cx, Res, Site, SymbolDef};
use link_api::{Cached, ImportedFile, NumberMap, PerFile, Run, Text};
use model::{said, says, Dict, ExportInfoKind, FileId, ImportInfo, Language, Str};
use std::cell::OnceCell;

/// How many files a re-export is followed through (`src/core/definition-pick.ts`).
pub(crate) const MAX_REEXPORT_DEPTH: u32 = 5;

/// A definition with the file it stands in (`ForwardedDefinition`).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Defined<'r> {
    pub file: FileId,
    pub def: &'r SymbolDef,
}

/// What an importer of a name gets.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Exported<'r> {
    pub def: Option<&'r SymbolDef>,
    /// The file gives out another symbol of its own under the name.
    pub renamed: bool,
}

/// Where the symbol index has a definition.
type DefinitionKey = (FileId, Text);

pub(crate) struct Cache {
    /// `memos.importPath`. A miss is an answer too.
    pub(crate) import_path: Cached<(FileId, Text), Option<FileId>>,
    /// In front of the import rule of a language: by file, source and the number of the name after 1, or 0 for the module.
    resolved_import: Cached<(FileId, Text, u32), Option<FileId>>,
    /// `memos.forwarded`: the place of the definition in the symbol index.
    pub(crate) forwarded: Cached<(FileId, Text), Option<DefinitionKey>>,
    /// `ctx.scopeLibraries`: by the file that is a part.
    scope_libraries: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    /// `memos.renamedExports`: by the number of the name, the first row of each.
    renamed_exports: PerFile<Groups<Option<Str>>>,
    /// Whether an import of the file states a scope.
    scoped: PerFile<bool>,
    /// Whether one puts the members of a module in scope.
    in_scope: PerFile<bool>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        let files = run.files().len();
        Cache {
            import_path: Cached::default(),
            resolved_import: Cached::default(),
            forwarded: Cached::default(),
            scope_libraries: OnceCell::new(),
            renamed_exports: PerFile::new(files),
            scoped: PerFile::new(files),
            in_scope: PerFile::new(files),
        }
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The imports that a line sees, in the order of the file.
    // port: src/core/import-scope.ts#importsAtLine@e26ecf444c3e
    pub(crate) fn imports_at_line(self, file: FileId, line: Option<u32>) -> Res<&'m [ImportInfo]> {
        never!(self.scoped_imports_of(file) && line.is_some_and(|line| line > 0), "import-scope", 107);
        Ok(self.run.imports_of(file))
    }

    /// Whether a function of the file imports something for itself.
    // port: src/core/import-scope.ts#scopedImportsOf@3ec358dd0f1d
    // port: src/core/import-scope.ts#scopedRows@87d00d4729c3
    fn scoped_imports_of(self, file: FileId) -> bool {
        let any = || self.run.imports_of(file).iter().any(|import| import.scope(self.run.model()).is_some());
        *self.caches.imports.scoped.of(file, any)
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
    fn own_import_file(self, source: Text, from: FileId) -> Res<Option<FileId>> {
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
    fn imports_other_package(self, source: &str, target: FileId, relative_to: &str) -> bool {
        let analysis = self.run.analysis(target);
        let declared = self.run.text(analysis.package_name(self.run.model()).unwrap_or(Str::EMPTY));
        let below = |path: &str| path.strip_prefix(declared).is_some_and(|rest| rest.starts_with('.'));
        if declared.is_empty() || source == declared || below(source) {
            return false;
        }
        let around = relative_to.match_indices('.').map(|(at, _)| at).chain((!relative_to.is_empty()).then_some(relative_to.len()));
        !around.into_iter().any(|end| {
            let path = format!("{}.{source}", &relative_to[..end]);
            let member = |name: &str| analysis.classes.of(self.run.model()).iter().any(|class| self.run.text(class.name) == name);
            path == declared || below(&path) && member(path[declared.len() + 1..].split('.').next().unwrap_or(""))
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
        let inside = || self.run.path(file).strip_prefix(directory.as_str()).is_some_and(|rest| rest.starts_with('/'));
        if directory.is_empty() || inside() {
            return Ok(true);
        }
        let Some(name) = name.filter(|name| *name != Text::EMPTY) else { return Ok(false) };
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

    /// Finds none so far: no import names a member of a type of another language.
    // port: src/core/symbol-linker.ts#foreignImportMember@4ef040f50bad
    pub(crate) fn foreign_import_member(self, file: FileId, source: Text) -> Res<()> {
        let rule = self.run.ask(self.run.language_of(file)).foreign_import_target()?;
        never!(rule.is_some_and(|rule| rule(self.run.texts.get(source)).is_some()), 13871);
        Ok(())
    }

    // port: src/core/symbol-linker.ts#importedItemNameIn@e6a0bbac43ca
    pub(crate) fn imported_item_name_in(self, file: FileId, source: Text, name: Text, target: FileId) -> Res<Option<Text>> {
        let Some(rule) = self.run.ask(self.run.language_of(file)).imported_item_name()? else { return Ok(None) };
        let texts = &self.run.texts;
        Ok(rule(file, texts.get(source), texts.get(name), target, self.run.imports()).map(|name| texts.keep(&name)))
    }

    /// The names of the index file of a package whose modules are members of it. No language of so far has any.
    // port: src/core/symbol-linker.ts#memberModuleStems@deb56e5bf193
    #[cfg_attr(not(test), expect(dead_code, reason = "asked only by code that is not ported"))]
    pub(crate) fn member_module_stems(self, language: Language) -> Res<()> {
        never!(self.run.states(language, |facts| facts.submodules_are_members), 16335);
        Ok(())
    }

    // port: src/core/symbol-linker.ts#exportedSymbol@4a864826310a
    pub(crate) fn exported_symbol(self, file: FileId, name: Text, def: Option<&'r SymbolDef>) -> Res<Exported<'r>> {
        let declared = def.is_some_and(|def| !def.reexport() && def.name == name);
        never!(declared && self.renamed_export(file, name).is_some(), 16473);
        Ok(Exported { def, renamed: false })
    }

    /// The symbol that a clause of the file gives out under the name (`export { signPlayer as sp }`), by the first row of the
    /// name: nothing where that one does not rename.
    // port: src/core/symbol-linker.ts#renamedExportsOf@74903620404d
    fn renamed_export(self, file: FileId, name: Text) -> Option<Text> {
        let rows = || {
            let exports = self.run.analysis(file).exports.of(self.run.model()).iter();
            let own = exports.filter(|export| export.kind == ExportInfoKind::ReExport && !says(export.source));
            Groups::new(own.map(|export| (export.name.into(), export.source_name)).collect())
        };
        let first = self.caches.imports.renamed_exports.of(file, rows).of(name).next()?;
        said(first).map(Text::from)
    }

    /// The definition that a name leads to through the re-exports of a file, further files included.
    // port: src/core/symbol-linker.ts#forwardedDefinition@6edd88d17102
    pub(crate) fn forwarded_definition(self, file: FileId, name: Text) -> Res<Option<Defined<'r>>> {
        self.forwarded_from(file, name, 0, &mut Vec::new())
    }

    /// Only an answer that began here, with no file seen, hangs on the file and the name alone. It is kept as the place of the
    /// definition: every one that is found was asked for under its own name.
    fn forwarded_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined<'r>>> {
        if depth != 0 || !seen.is_empty() {
            return self.forwarded_definition_uncached(file, name, depth, seen);
        }
        let place = self.caches.imports.forwarded.get_or_try((file, name), || {
            let found = self.forwarded_definition_uncached(file, name, depth, seen)?;
            Res::Ok(found.map(|found| (found.file, found.def.name)))
        })?;
        let Some((file, name)) = place else { return Ok(None) };
        Ok(self.symbol_in(file, name)?.map(|def| Defined { file, def }))
    }

    // port: src/core/symbol-linker.ts#forwardedDefinitionUncached@4845d8cb3360
    fn forwarded_definition_uncached(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined<'r>>> {
        never!(depth > MAX_REEXPORT_DEPTH || seen.contains(&file), 16409);
        seen.push(file);
        let aliased = self.aliased_from(file, name, depth, seen)?;
        if aliased.is_some() {
            return Ok(aliased);
        }
        let mut found: Option<Defined> = None;
        for export in self.run.analysis(file).exports.of(self.run.model()) {
            if export.kind != ExportInfoKind::ReExport {
                continue;
            }
            // `export * from`: what it hands on of a module, and what it leaves out.
            never!(self.run.text(export.name) == "*", 16417);
            if export.name != name {
                continue;
            }
            let hit = if says(export.source) {
                let target = self.paths.resolve_target(self.run.text(export.source.unwrap_or(Str::EMPTY)), file)?;
                let Some(target) = target.filter(|target| *target != file) else { continue };
                let inner = export.source_name.map_or(name, Text::from);
                never!(self.run.texts.get(inner) == "*", 16430);
                self.definition_in(target, inner, depth + 1, seen)?
            } else {
                // `import { fitPads } from "./pads"; export { fitPads };`: the name is that of the import.
                never!(says(export.source_name), 16424);
                self.imported_from(file, export.source_name.map_or(name, Text::from), depth + 1, seen)?
            };
            if hit.is_some() {
                never!(found.is_some(), 16437);
                found = hit;
            }
        }
        Ok(found)
    }

    /// What a module-level alias names (`s = attributes = attrs`): the definition in its own file, or the one it imports. Two
    /// bindings of the name to different targets decide nothing.
    // port: src/core/symbol-linker.ts#aliasedDefinition@7bf176c16490
    pub(crate) fn aliased_definition(self, file: FileId, name: Text) -> Res<Option<Defined<'r>>> {
        self.aliased_from(file, name, 0, &mut Vec::new())
    }

    fn aliased_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined<'r>>> {
        never!(depth > MAX_REEXPORT_DEPTH, 16449);
        let aliases = self.run.analysis(file).name_aliases(self.run.model()).unwrap_or_default().of(self.run.model());
        let mut targets = aliases.iter().filter(|alias| alias.name == name).map(|alias| Text::from(alias.target));
        let Some(target) = targets.next() else { return Ok(None) };
        if targets.any(|other| other != target) {
            return Ok(None);
        }
        never!(target == name, 16453);
        let own = self.symbol_in(file, target)?.filter(|own| own.name == target && !own.reexport());
        let found = match own {
            Some(def) => Defined { file, def },
            None => match self.imported_from(file, target, depth + 1, seen)? {
                Some(imported) => imported,
                None => outside!(16456),
            },
        };
        // An alias of a value stays the value's own name.
        Ok(self.callable_at(found.file, found.def.name).then_some(found))
    }

    /// The name as the file defines or forwards it: its own definition, else where its re-exports lead, else, when they lead
    /// nowhere in the project, its own row of a re-export.
    // port: src/core/symbol-linker.ts#definitionIn@5bb1cad6e63b
    fn definition_in(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined<'r>>> {
        never!(self.run.texts.get(name) == "default", 16504);
        let own = self.symbol_in(file, name)?.filter(|own| own.name == name).map(|def| Defined { file, def });
        if own.is_some_and(|own| !own.def.reexport()) {
            return Ok(own);
        }
        let forwarded = self.forwarded_from(file, name, depth, seen)?;
        never!(forwarded.is_none() && own.is_none(), 16507);
        Ok(forwarded.or(own))
    }

    /// The definition that a name stands for which the file imports.
    // port: src/core/symbol-linker.ts#importedDefinition@8729d7272ef1
    pub(crate) fn imported_definition(self, file: FileId, name: Text) -> Res<Option<Defined<'r>>> {
        self.imported_from(file, name, 0, &mut Vec::new())
    }

    fn imported_from(self, file: FileId, local: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined<'r>>> {
        never!(depth > MAX_REEXPORT_DEPTH, 16537);
        let model = self.run.model();
        // What a function of the file imports for itself is no name of the module.
        let binds = |import: &&ImportInfo| !import.is_type && self.run.specifiers(import).has(local) && import.scope(model).is_none();
        let Some(import) = self.run.imports_of(file).iter().find(binds) else { return Ok(None) };
        let target = self.paths.resolve_target(self.run.text(import.source), file)?;
        let Some(target) = target.filter(|target| *target != file) else { return Ok(None) };
        never!(import.is_namespace, 16543);
        never!(self.default_binding(import, local), 16544);
        self.definition_in(target, self.own_value(import.aliases(model), local).unwrap_or(local), depth, seen)
    }

    /// Finds none so far: no import names a function by its namespace.
    // port: src/core/symbol-linker.ts#importedNamespacedFunction@60c177992c54
    pub(crate) fn imported_namespaced_function(self, source: Text) -> Res<()> {
        never!(self.run.texts.get(source).contains('\\'), 16653);
        Ok(())
    }

    /// Finds none so far: no file has an import that puts the members of a module in scope, by itself or as a part.
    // port: src/core/symbol-linker.ts#inScopeMember@73ad3d8f5df3
    pub(crate) fn in_scope_member(self, site: Site<'m>) -> Res<()> {
        let file = site.file;
        let any = || self.run.imports_of(file).iter().any(|import| import.in_scope.is_some());
        never!(*self.caches.imports.in_scope.of(file, any), 17333);
        never!(!self.scope_libraries(file)?.is_empty(), 17336);
        self.project_static_scopes(self.run.language_of(file))
    }

    /// The types whose static members every file of a sub-project has in scope.
    // port: src/core/symbol-linker.ts#projectStaticScopes@333c92edcbc3
    fn project_static_scopes(self, language: Language) -> Res<()> {
        never!(self.run.states(language, |facts| facts.nested_package_lookup), 17408);
        Ok(())
    }

    /// The files that take the file in as a part of their own scope (a library and its `part`s), in the order of the files.
    // port: src/core/symbol-linker.ts#scopeLibraries@bdaa0893f7cd
    fn scope_libraries(self, file: FileId) -> Res<&'r [FileId]> {
        let kept = &self.caches.imports.scope_libraries;
        let libraries = match kept.get() {
            Some(libraries) => libraries,
            None => {
                let mut libraries: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
                for library in self.run.files() {
                    let from = library.file_path;
                    for in_scope in self.run.imports_of(from).iter().filter_map(|import| import.in_scope) {
                        let in_scope = in_scope.of(self.run.model());
                        if in_scope.shared.is_none() {
                            continue;
                        }
                        if let Some(part) = self.import_path(in_scope.module.into(), from)?.filter(|part| *part != from) {
                            libraries.entry(part).or_default().push(from);
                        }
                    }
                }
                kept.get_or_init(|| libraries)
            }
        };
        Ok(libraries.get(&file).map_or(&[], Vec::as_slice))
    }

    /// Whether the name is the default binding of an import (`import pump, { x } from "./tyre"`, `import { default as pump }`).
    // port: src/core/symbol-linker.ts#defaultBinding@2d17ca002325
    pub(crate) fn default_binding(self, import: &ImportInfo, local: Text) -> bool {
        let model = self.run.model();
        import.is_default && self.run.specifiers(import).first() == Some(local)
            || self.own_value(import.aliases(model), local).is_some_and(|name| self.run.texts.get(name) == "default")
    }
}

#[cfg(test)]
mod tests;
