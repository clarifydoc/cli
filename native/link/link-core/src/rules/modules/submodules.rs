//! A dotted name that walks through modules (`league.cup.draw.pick()`), and what a module gives under a name.

use crate::basics::names::{after_last, before_last};
use crate::imports::{Defined, Imports};
use crate::type_files::{names_module, without_ending};
use crate::{Cx, Res, Site, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{FileId, ImportInfo, ManifestFactsHas, Str};

impl<'r, 'm> Cx<'r, 'm> {
    /// What a call through the import of a whole module reaches where its name walks through further modules: the called name
    /// as the last module defines it, renames it or hands it on. None where the path is not modules down to one name.
    /// `entry` is the file that the import leads to.
    // port: src/core/symbol-linker.ts#dottedModuleMember@0fe4bc966c70
    pub(crate) fn dotted_module_member(self, site: Site<'m>, parts: &[Text], entry: Option<FileId>) -> Res<Option<Defined>> {
        let (run, texts, Site { file, symbol, .. }) = (self.run, &self.run.texts, site);
        let name = texts.get(site.name);
        let whole =
            run.imports_of(file).iter().filter(|import| site.target.is_some_and(|target| import.source == target) && import.is_namespace && !import.is_type);
        let bound = whole.flat_map(|import| run.specifiers(import).iter().collect::<Vec<_>>()).map(|bound| texts.get(bound));
        let bound = bound.filter(|bound| name.strip_prefix(bound).is_some_and(|rest| rest.starts_with('.')));
        let (Some(bound), Some(target)) = (bound.max_by_key(|bound| bound.len()), site.target) else {
            return self.package_submodule_member(site, parts);
        };
        if self.shadowed_locally(file, symbol, texts.keep(bound.split('.').next().unwrap_or("")))? {
            return Ok(None);
        }
        let rest = parts.get(bound.split('.').count()..).unwrap_or_default();
        let Some((leaf, path)) = rest.split_last().filter(|(leaf, _)| **leaf != Text::EMPTY) else { return Ok(None) };
        let mut module = entry;
        if let Some(last) = path.last() {
            let target = texts.get(target);
            let path: Vec<&str> = path.iter().map(|step| texts.get(*step)).collect();
            let source = [target, if target.ends_with('.') { "" } else { "." }, &path.join(".")].concat();
            let inner = if run.gives(run.language_of(file), ManifestFactsHas::ResolveImport) {
                self.resolve_import(file, texts.keep(&source), Some(*leaf))?
            } else {
                self.paths.resolve_target(&source, file)?
            };
            // Only a file that is that module: it is called so, or it is the entry of a directory that is.
            module = inner.filter(|inner| names_module(run.path(*inner), texts.get(*last)));
        }
        let Some(module) = module.filter(|module| *module != file) else { return Ok(None) };
        Ok(self.definition_in(module, *leaf)?.filter(|hit| !hit.namespace))
    }

    /// `tables.standings.sort()` behind `from . import tables`: the called name as the module defines it or hands it on that the
    /// path walks to.
    // port: src/core/symbol-linker.ts#packageSubmoduleMember@0084e80f5d18
    fn package_submodule_member(self, site: Site<'m>, parts: &[Text]) -> Res<Option<Defined>> {
        let Some((leaf, path)) = parts.split_last() else { return Ok(None) };
        let Some(module) = self.package_submodule(site.file, path)? else { return Ok(None) };
        if self.held_by_value(site.file, site.symbol, parts[0])? {
            return Ok(None);
        }
        Ok(self.definition_in(module, *leaf)?.filter(|hit| !hit.namespace))
    }

    /// The file of the module that the path names (`cup.draw`): its first name is a package that a `from` import binds, and each next
    /// one a module inside of the one before it. None where the file itself assigns the first name, or where the index file of the
    /// package that a name is read from binds it to something else: the name is that, never the file that is called so.
    // port: src/core/symbol-linker.ts#packageSubmodule@6d9aaa1f510b
    pub(crate) fn package_submodule(self, file: FileId, path: &[Text]) -> Res<Option<FileId>> {
        let (run, texts) = (self.run, &self.run.texts);
        let [head, inner @ ..] = path else { return Ok(None) };
        let Some(stems) = self.member_module_stems(run.language_of(file)).filter(|_| !inner.is_empty()) else { return Ok(None) };
        let written = path.iter().map(|step| texts.get(*step)).collect::<Vec<_>>().join(".");
        self.caches.rules.modules.package_submodules.get_or_try((file, texts.keep(&written)), || self.package_submodule_uncached(file, stems, *head, inner))
    }

    // port: src/core/symbol-linker.ts#packageSubmoduleUncached@9910d9707d32
    fn package_submodule_uncached(self, file: FileId, stems: &[Str], head: Text, inner: &[Text]) -> Res<Option<FileId>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        if !run.gives(run.language_of(file), ManifestFactsHas::ResolveImport) || self.module_assigns(file, head) {
            return Ok(None);
        }
        // Every import that binds the name leads to one package, for a function may import it again.
        let mut bound: Option<(Text, String, FileId)> = None;
        for import in run.imports_of(file).iter().filter(|import| !import.is_type && run.specifiers(import).has(head)) {
            let name = self.own_value(import.aliases(model), head).unwrap_or(head);
            let package = run.text(import.source);
            let dotted = [package, if package.ends_with('.') { "" } else { "." }, texts.get(name)].concat();
            let module = if import.is_namespace { None } else { self.resolve_import(file, texts.keep(&dotted), None)? };
            let Some(module) = module.filter(|module| bound.as_ref().is_none_or(|(_, _, first)| first == module)) else { return Ok(None) };
            bound.get_or_insert((name, dotted, module));
        }
        let Some((mut name, mut dotted, mut module)) = bound else { return Ok(None) };
        if self.package_binds_other(stems, name, module)? {
            return Ok(None);
        }
        for next in inner {
            // The module so far is the index file of the directory that has its name.
            let Some((directory, index)) = run.path(module).rsplit_once('/') else { return Ok(None) };
            let is_index = stems.iter().any(|stem| run.text(*stem) == without_ending(index));
            if module == file || !is_index || after_last(directory, "/") != texts.get(name) {
                return Ok(None);
            }
            dotted = [&dotted, ".", texts.get(*next)].concat();
            let Some(found) = self.resolve_import(file, texts.keep(&dotted), None)? else { return Ok(None) };
            // The next one is a file beside it, or the index file of a directory beside it.
            let beside = run.path(found).strip_prefix(directory).and_then(|rest| rest.strip_prefix('/')?.strip_prefix(texts.get(*next)));
            if !beside.is_some_and(|rest| js_regex!(r"^(?:\.\w+|\/[^/]+)$").test(rest)) || self.binds_other_than_module(module, *next, found)? {
                return Ok(None);
            }
            (module, name) = (found, *next);
        }
        Ok(Some(module).filter(|module| *module != file))
    }

    /// Whether the index file of the package that holds the module (`league/__init__.py` of `league/draw.py`) binds the name to anything
    /// else.
    // port: src/core/symbol-linker.ts#packageBindsOther@2116e987d485
    pub(crate) fn package_binds_other(self, stems: &[Str], name: Text, module: FileId) -> Res<bool> {
        let run = self.run;
        let path = run.path(module);
        let mut package = before_last(path, "/");
        if stems.iter().any(|stem| run.text(*stem) == without_ending(after_last(path, "/"))) {
            package = before_last(package, "/");
        }
        let ending = &path[path.rfind('.').unwrap_or(path.len())..];
        for stem in stems {
            let slash = if package.is_empty() { "" } else { "/" };
            let index = run.file(&[package, slash, run.text(*stem), ending].concat());
            if let Some(index) = index.filter(|index| *index != module) {
                if self.binds_other_than_module(index, name, module)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether the index file itself declares, assigns, imports or hands on the name as anything but the module.
    // port: src/core/symbol-linker.ts#bindsOtherThanModule@f4c8b2d57fc5
    fn binds_other_than_module(self, file: FileId, name: Text, module: FileId) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if self.symbol_in(file, name)?.is_some_and(|own| own.name == name && !own.reexport()) {
            return Ok(true);
        }
        if self.forwarded_definition(file, name)?.is_some_and(|forwarded| !forwarded.namespace) {
            return Ok(true);
        }
        let binds =
            |import: &&ImportInfo| !import.is_type && import.scope(model).is_none() && run.specifiers(import).has(name) && !self.lists_original(import, name);
        let mut imports = run.imports_of(file).iter().filter(binds).peekable();
        if imports.peek().is_none() {
            return Ok(self.module_assigns(file, name));
        }
        if !run.gives(run.language_of(file), ManifestFactsHas::ResolveImport) {
            return Ok(true);
        }
        for import in imports {
            let original = self.own_value(import.aliases(model), name).unwrap_or(name);
            let is_module = self.resolve_import(file, import.source.into(), Some(original))? == Some(module);
            // `from .draw import draw` binds what the module declares and not the module.
            if !is_module || !import.is_namespace && self.resolve_import(file, import.source.into(), None)? == Some(module) {
                return Ok(true);
            }
        }
        // `try: from . import draw` with `draw = None` for where that fails: the module, where there is one.
        Ok(run.analysis(file).module_names.unwrap_or_default().of(model).iter().any(|assigned| assigned.name == name))
    }

    /// What `head.name` reads in the file, where the index answers `def`: where the head stands for the module itself, what the
    /// module exports under the name, and none where that is a value without a definition.
    // port: src/core/symbol-linker.ts#exportedByModule@8f64606dad60
    pub(crate) fn exported_by_module(self, imports: &Imports, head: Text, (file, name): (FileId, Text), def: &'r SymbolDef) -> Res<Option<&'r SymbolDef>> {
        if !self.binds_whole_module(imports, head, file) {
            return Ok(Some(def));
        }
        Ok(self.exported_symbol(file, name, Some(def))?.def)
    }

    /// The name that the file declares the class under which it exports as `name` (`export { Inner as Warmup }`).
    // port: src/core/symbol-linker.ts#exportedClassName@985e7ff7b050
    pub(crate) fn exported_class_name(self, file: FileId, name: Text) -> Res<Text> {
        Ok(self.renamed_export(file, name).unwrap_or(name))
    }
}
