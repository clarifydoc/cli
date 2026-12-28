//! What a file sees together with the files that include it.

use crate::basics::names::file_stem;
use crate::classes::Hit;
use crate::imports::Defined;
use crate::languages::{imports_share_scope, textual_include};
use crate::tables::{FileSet, SymbolDef, TypeRef};
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::{once_or_try, NumberMap, Text};
use link_shared::{dir_of, family_name, file_name};
use model::{FileId, Str};
use std::rc::Rc;

impl<'r> Cx<'r, '_> {
    /// Whether code that sees `file` may see `other` too: `file` imports it, directly or not, or some file imports both. Also where
    /// an import on the way names a file as `other` is named and leads to none.
    // port: src/core/symbol-linker.ts#seenTogether@bcb6b6fe2596
    pub(crate) fn seen_together(self, file: FileId, other: FileId) -> Res<bool> {
        if file == other || self.include_closure(file)?.contains(other) {
            return Ok(true);
        }
        self.caches.rules.owners.seen_together.get_or_try((file, other), || {
            let above = self.importers_above(file)?;
            if self.importers_above(other)?.rows().iter().any(|(by, ())| above.contains(*by)) {
                return Ok(true);
            }
            let name = file_name(self.run.path(other));
            for (by, ()) in self.include_closure(file)?.rows().iter().chain(above.rows()) {
                for import in self.run.imports_of(*by) {
                    if file_name(self.run.text(import.source)) == name && self.import_path(import.source.into(), *by)?.is_none() {
                        return Ok(true);
                    }
                }
            }
            Ok(false)
        })
    }

    /// The file and those that import it, directly or not.
    // port: src/core/symbol-linker.ts#importersAbove@bf487c0d5cae
    fn importers_above(self, file: FileId) -> Res<FileSet> {
        let importers = once_or_try(&self.caches.rules.owners.direct_importers, || {
            let mut importers: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
            for by in self.run.files().iter().filter(|by| imports_share_scope(self.run, by.language)) {
                for imported in self.imported_files(by.file_path)? {
                    importers.entry(*imported).or_default().push(by.file_path);
                }
            }
            Res::Ok(importers)
        })?;
        let mut above = FileSet::default();
        above.set(file, ());
        let mut at = 0;
        while let Some((next, ())) = above.rows().get(at).copied() {
            importers.get(&next).into_iter().flatten().for_each(|by| above.set(*by, ()));
            at += 1;
        }
        Ok(above)
    }

    /// The one definition of a bare name in the texts that the file copies, directly or not. None where two have it. A dotted
    /// name is a member and no paragraph.
    // port: src/core/symbol-linker.ts#includedDefinition@859936d5ca7e
    pub(crate) fn included_definition(self, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.caches.rules.owners.included_definition.get_or_try((file, name), || {
            let mut found = None;
            for (copied, ()) in self.include_closure(file)?.rows().iter().filter(|(copied, ())| *copied != file) {
                let Some(def) = self.undotted(*copied, name)? else { continue };
                if found.is_some() {
                    return Ok(None);
                }
                found = Some(Defined::of(*copied, *def));
            }
            Ok(found)
        })
    }

    /// The definition that the file has under the name, where it is no member.
    fn undotted(self, file: FileId, name: Text) -> Res<Option<&'r SymbolDef>> {
        Ok(self.symbol_in(file, name)?.filter(|def| !self.run.texts.get(def.name).contains('.')))
    }

    /// What the name means in each file that copies this one and defines it.
    pub(crate) fn defined_by_includers(self, file: FileId, name: Text) -> Res<Rc<[Hit]>> {
        self.caches.rules.owners.included_by.get_or_try((file, name), || {
            let mut found = Vec::new();
            for includer in self.includers_of(file)? {
                found.extend(self.undotted(*includer, name)?.map(|def| Hit::of(*includer, def)));
            }
            Ok(found.into())
        })
    }

    /// The files that copy this one, directly or not.
    // port: src/core/symbol-linker.ts#includersOf@0f76982a625f
    fn includers_of(self, file: FileId) -> Res<&'r [FileId]> {
        let includers = once_or_try(&self.caches.rules.owners.includers, || {
            let mut includers: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
            for by in self.run.files().iter().filter(|by| textual_include(self.run, by.language)) {
                for (copied, ()) in self.include_closure(by.file_path)?.rows().iter().filter(|(copied, ())| *copied != by.file_path) {
                    includers.entry(*copied).or_default().push(by.file_path);
                }
            }
            Res::Ok(includers)
        })?;
        Ok(includers.get(&file).map_or(&[], Vec::as_slice))
    }

    /// The functions of the name that the files with the name of a header define (`include/helpers.h`: `src/helpers.cc`): files of
    /// its family and its sub-project that are no headers and no tests. `declarations` are the endings of headers. What a file
    /// keeps to itself (a C `static`) is hidden from who includes the header.
    // port: src/core/symbol-linker.ts#definitionsBeside@3352801f3658
    pub(crate) fn definitions_beside(self, header: FileId, declarations: &[Str], name: Text) -> Res<Vec<Defined>> {
        let (run, model) = (self.run, self.run.model());
        let by_stem = self.caches.rules.owners.files_by_stem.get_or_init(|| {
            let mut by_stem: NumberMap<Text, Vec<FileId>> = NumberMap::default();
            for file in run.files() {
                by_stem.entry(run.texts.keep(&file_stem(run.path(file.file_path)))).or_default().push(file.file_path);
            }
            by_stem
        });
        let beside = run.texts.find(&file_stem(run.path(header))).and_then(|stem| by_stem.get(&stem)).map_or(&[][..], Vec::as_slice);
        let declares = |file: FileId| declarations.iter().any(|end| run.path(file).ends_with(run.text(*end)));
        let dir = |file: FileId| dir_of(run.path(file));
        let mut found = Vec::new();
        for file in beside.iter().copied() {
            if file == header || declares(file) || family_name(run, file) != family_name(run, header) {
                continue;
            }
            // A body with a header of its own beside it (`other/club.c` and `other/club.h`) defines the names of that one, not
            // those of a header of the same name elsewhere.
            if dir(file) != dir(header) && beside.iter().any(|other| dir(*other) == dir(file) && declares(*other)) {
                continue;
            }
            if project_of(run, file) != project_of(run, header) || self.package_test(file) {
                continue;
            }
            let Some(def) = self.undotted(file, name)? else { continue };
            // What only adds to a class that is declared elsewhere (its constructor, out of line) defines no type.
            let adds_only = self.class_info(TypeRef { name: def.name, file }).is_some_and(|class| class.extension.is_some());
            if !adds_only && !self.function_at(file, *def).is_some_and(|function| !function.of(model).is_exported) {
                found.push(Defined::of(file, *def));
            }
        }
        Ok(found)
    }
}
