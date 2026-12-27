//! A dotted name that walks through modules (`league.cup.draw.pick()`), and what a module gives under a name.

use crate::imports::Defined;
use crate::imports::Imports;
use crate::type_files::names_module;
use crate::{Cx, Res, Site, SymbolDef};
use link_api::Text;
use model::{FileId, ManifestFactsHas};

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

    /// The file of the module that the path names, from a package that the file imports down. No language of so far has modules
    /// that are members of their package.
    // port: src/core/symbol-linker.ts#packageSubmodule@6d9aaa1f510b
    pub(crate) fn package_submodule(self, file: FileId, path: &[Text]) -> Res<Option<FileId>> {
        if path.len() >= 2 {
            self.member_module_stems(self.run.language_of(file))?;
        }
        Ok(None)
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
