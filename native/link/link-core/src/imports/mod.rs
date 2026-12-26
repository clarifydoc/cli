//! Which file an import names, and what a file gives out under a name.

use crate::{Cx, Res, Site, SymbolDef};
use link_api::{ImportedFile, NumberMap, Run, Text};
use model::{Dict, ExportInfoKind, FileId, ImportInfo, Language, Str};
use std::cell::{OnceCell, RefCell};

/// How many files a re-export is followed through (`src/core/definition-pick.ts`).
const MAX_REEXPORT_DEPTH: u32 = 5;

/// A definition with the file it stands in (`ForwardedDefinition`).
#[derive(Clone, Copy, Debug)]
pub struct Defined<'r> {
    pub file: FileId,
    pub def: &'r SymbolDef,
}

/// What an importer of a name gets.
#[derive(Clone, Copy, Debug)]
pub struct Exported<'r> {
    pub def: Option<&'r SymbolDef>,
    /// The file gives out another symbol of its own under the name.
    pub renamed: bool,
}

/// Where the symbol index has a definition.
type DefinitionKey = (FileId, Text);
/// A name that a file gives out, and the file's own name for it where the clause renames.
type ExportedName = (Text, Option<Text>);

pub(crate) struct Cache {
    /// `memos.importPath`. A miss is an answer too.
    pub(crate) import_path: RefCell<NumberMap<(FileId, Text), Option<FileId>>>,
    /// In front of the import rule of a language: by file, source and the number of the name after 1, or 0 for the module.
    resolved_import: RefCell<NumberMap<(FileId, Text, u32), Option<FileId>>>,
    /// `memos.forwarded`: the place of the definition in the symbol index.
    pub(crate) forwarded: RefCell<NumberMap<(FileId, Text), Option<DefinitionKey>>>,
    /// `ctx.scopeLibraries`: by the file that is a part.
    scope_libraries: OnceCell<NumberMap<FileId, Vec<FileId>>>,
    files: Box<[FileCache]>,
}

#[derive(Default)]
struct FileCache {
    /// `memos.renamedExports`: by the number of the name, the first row of each.
    renamed_exports: OnceCell<Box<[ExportedName]>>,
    /// Whether an import of the file states a scope.
    scoped: OnceCell<bool>,
    /// Whether one puts the members of a module in scope.
    in_scope: OnceCell<bool>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache {
            import_path: RefCell::default(),
            resolved_import: RefCell::default(),
            forwarded: RefCell::default(),
            scope_libraries: OnceCell::new(),
            files: run.files().iter().map(|_| FileCache::default()).collect(),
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
        *self.caches.imports.files[file.index()].scoped.get_or_init(any)
    }

    /// The value of a key that the analyzed source chose. The facts hold no other keys than the written ones.
    // port: src/extractors/shared/own-value.ts#ownValue@73feddd85bf5
    pub(crate) fn own_value(self, map: Option<Dict<Str>>, key: Text) -> Option<Text> {
        map?.get(self.run.model(), self.run.texts.in_model(key)?).map(|value| Text::from(*value))
    }

    // port: src/core/symbol-linker.ts#importPath@d571f97d0dab
    pub(crate) fn import_path(self, source: Text, from: FileId) -> Res<Option<FileId>> {
        let memo = &self.caches.imports.import_path;
        if let Some(known) = memo.borrow().get(&(from, source)) {
            return Ok(*known);
        }
        let found = self.import_path_uncached(source, from)?;
        memo.borrow_mut().insert((from, source), found);
        Ok(found)
    }

    // port: src/core/symbol-linker.ts#importPathUncached@3191c347ea78
    fn import_path_uncached(self, source: Text, from: FileId) -> Res<Option<FileId>> {
        let (written, language) = (self.run.texts.get(source), self.run.analysis(from).language);
        if let Some(rule) = self.run.ask(language).imported_file()? {
            match rule(from, written, self.run.imports()) {
                ImportedFile::Unknown => {}
                ImportedFile::Outside => outside!(8094),
                ImportedFile::NotAnalyzed => outside!(8095),
                ImportedFile::At(file) => {
                    never!(self.paths.get(self.run.path(file)) != Some(file), 8095);
                    return Ok(Some(file));
                }
            }
        }
        self.own_import_file(from)?;
        let target = self.paths.resolve_target(written, from)?;
        if target.is_some() {
            self.within_import_confinement(from)?;
            let facts = self.run.facts_for(language);
            let by_package = facts.is_some_and(|facts| facts.nested_package_lookup == Some(true) || facts.imports_declared_packages == Some(true));
            never!(by_package && written.contains('.'), 8109);
        }
        Ok(target)
    }

    /// The file by the name of the module it declares. No import is one that names such a module so far.
    // port: src/core/symbol-linker.ts#ownImportFile@07dca6fb791b
    fn own_import_file(self, from: FileId) -> Res<()> {
        let language = self.run.analysis(from).language;
        let by_declaration = self.run.facts_for(language).is_some_and(|facts| facts.imports_name_declarations.is_some());
        never!(by_declaration && self.run.ask(language).resolve_import()?.is_some(), 8065);
        Ok(())
    }

    /// Whether a file lies where the path of the import is confined to: it does for a language that confines none.
    // port: src/core/symbol-linker.ts#withinImportConfinement@be2677332fa0
    fn within_import_confinement(self, importing: FileId) -> Res<()> {
        never!(self.run.ask(self.run.analysis(importing).language).import_confinement()?.is_some(), 22391);
        Ok(())
    }

    /// The file that the import rule of the language names, for who has seen that it has one. The same import is asked for
    /// at each call of a name, so what the rule said is kept here, for every language alike.
    pub(crate) fn resolve_import(self, from: FileId, source: Text, name: Option<Text>) -> Res<Option<FileId>> {
        let memo = &self.caches.imports.resolved_import;
        let key = (from, source, name.map_or(0, |name| name.index() as u32 + 1));
        if let Some(known) = memo.borrow().get(&key) {
            return Ok(*known);
        }
        let rule = self.run.ask(self.run.analysis(from).language).resolve_import()?.expect("the language has an import rule");
        let found = rule(from, self.run.texts.get(source), name.map(|name| self.run.texts.get(name)), self.run.imports());
        memo.borrow_mut().insert(key, found);
        Ok(found)
    }

    /// Finds none so far: no import names a member of a type of another language.
    // port: src/core/symbol-linker.ts#foreignImportMember@4ef040f50bad
    pub(crate) fn foreign_import_member(self, file: FileId, source: Text) -> Res<()> {
        let rule = self.run.ask(self.run.analysis(file).language).foreign_import_target()?;
        never!(rule.is_some_and(|rule| rule(self.run.texts.get(source)).is_some()), 13871);
        Ok(())
    }

    // port: src/core/symbol-linker.ts#importedItemNameIn@e6a0bbac43ca
    pub(crate) fn imported_item_name_in(self, file: FileId, source: Text, name: Text, target: FileId) -> Res<Option<Text>> {
        let Some(rule) = self.run.ask(self.run.analysis(file).language).imported_item_name()? else { return Ok(None) };
        let texts = &self.run.texts;
        Ok(rule(file, texts.get(source), texts.get(name), target, self.run.imports()).map(|name| texts.keep(&name)))
    }

    /// The names of the index file of a package whose modules are members of it. No language of so far has any.
    // port: src/core/symbol-linker.ts#memberModuleStems@deb56e5bf193
    #[cfg_attr(not(test), expect(dead_code, reason = "asked only by code that is not ported"))]
    pub(crate) fn member_module_stems(self, language: Language) -> Res<()> {
        never!(self.run.facts_for(language).is_some_and(|facts| facts.submodules_are_members == Some(true)), 16335);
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
        let first_rows = || {
            let exports = self.run.analysis(file).exports.of(self.run.model()).iter();
            let own = exports.filter(|export| export.kind == ExportInfoKind::ReExport && !self.stated(export.source));
            let mut rows: Vec<ExportedName> = own.map(|export| (export.name.into(), export.source_name.map(Text::from))).collect();
            rows.sort_by_key(|(name, _)| name.index());
            rows.dedup_by_key(|(name, _)| *name);
            rows.into()
        };
        let rows = self.caches.imports.files[file.index()].renamed_exports.get_or_init(first_rows);
        let row = rows.binary_search_by_key(&name.index(), |(own, _)| own.index()).ok()?;
        rows[row].1.filter(|own| *own != Text::EMPTY)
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
        let memo = &self.caches.imports.forwarded;
        let known = memo.borrow().get(&(file, name)).copied();
        if let Some(known) = known {
            let Some((file, name)) = known else { return Ok(None) };
            return Ok(self.symbol_in(file, name)?.map(|def| Defined { file, def }));
        }
        let found = self.forwarded_definition_uncached(file, name, depth, seen)?;
        memo.borrow_mut().insert((file, name), found.map(|found| (found.file, found.def.name)));
        Ok(found)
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
            if Text::from(export.name) != name {
                continue;
            }
            let hit = if self.stated(export.source) {
                let target = self.paths.resolve_target(self.run.text(export.source.unwrap_or(Str::EMPTY)), file)?;
                let Some(target) = target.filter(|target| *target != file) else { continue };
                let inner = export.source_name.map_or(name, Text::from);
                never!(self.run.texts.get(inner) == "*", 16430);
                self.definition_in(target, inner, depth + 1, seen)?
            } else {
                // `import { fitPads } from "./pads"; export { fitPads };`: the name is that of the import.
                never!(self.stated(export.source_name), 16424);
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
        let aliases = self.run.analysis(file).name_aliases(self.run.model()).map_or(&[][..], |aliases| aliases.of(self.run.model()));
        let mut targets = aliases.iter().filter(|alias| Text::from(alias.name) == name).map(|alias| Text::from(alias.target));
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
        let (model, Some(written)) = (self.run.model(), self.run.texts.in_model(local)) else { return Ok(None) };
        // What a function of the file imports for itself is no name of the module.
        let binds = |import: &&ImportInfo| !import.is_type && import.specifiers.of(model).contains(&written) && import.scope(model).is_none();
        let Some(import) = self.run.imports_of(file).iter().find(binds) else { return Ok(None) };
        let target = self.paths.resolve_target(self.run.text(import.source), file)?;
        let Some(target) = target.filter(|target| *target != file) else { return Ok(None) };
        never!(import.is_namespace, 16543);
        never!(self.default_binding(import, local), 16544);
        self.definition_in(target, self.own_value(import.aliases(model), local).unwrap_or(local), depth, seen)
    }

    /// Finds none so far: no import names a function by its namespace.
    // port: src/core/symbol-linker.ts#importedNamespacedFunction@60c177992c54
    pub(crate) fn imported_namespaced_function(self, _: FileId, source: Text, _: Option<FileId>) -> Res<()> {
        never!(self.run.texts.get(source).contains('\\'), 16653);
        Ok(())
    }

    /// Finds none so far: no file has an import that puts the members of a module in scope, by itself or as a part.
    // port: src/core/symbol-linker.ts#inScopeMember@73ad3d8f5df3
    pub(crate) fn in_scope_member(self, site: Site<'m>, _: Text) -> Res<()> {
        let file = site.file;
        let any = || self.run.imports_of(file).iter().any(|import| import.in_scope.is_some());
        never!(*self.caches.imports.files[file.index()].in_scope.get_or_init(any), 17333);
        never!(!self.scope_libraries(file)?.is_empty(), 17336);
        self.project_static_scopes(self.run.analysis(file).language)
    }

    /// The types whose static members every file of a sub-project has in scope.
    // port: src/core/symbol-linker.ts#projectStaticScopes@333c92edcbc3
    fn project_static_scopes(self, language: Language) -> Res<()> {
        never!(self.run.facts_for(language).is_some_and(|facts| facts.nested_package_lookup == Some(true)), 17408);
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
        import.is_default && import.specifiers.of(model).first().is_some_and(|first| Text::from(*first) == local)
            || self.own_value(import.aliases(model), local).is_some_and(|name| self.run.texts.get(name) == "default")
    }

    /// Whether an optional text is there and says something (`!!text`).
    fn stated(self, text: Option<Str>) -> bool {
        text.is_some_and(|text| text != Str::EMPTY)
    }
}

/// Whether an import puts what the imported file declares at its top level in scope.
// port: src/core/definition-pick.ts#importsShareScope@578cf1d3f940
#[cfg_attr(not(test), expect(dead_code, reason = "asked only by code that is not ported"))]
pub(crate) fn imports_share_scope(run: &Run, language: Language) -> bool {
    run.facts_for(language).is_some_and(|facts| facts.imports_share_scope == Some(true))
}

#[cfg(test)]
mod tests;
