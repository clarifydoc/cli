//! What a module gives out that hands on everything of another one (`export * from`).

use crate::imports::bindings::is_wildcard_import;
use crate::imports::Defined;
use crate::{Cx, Res};
use link_api::Text;
use model::{ExportInfoKind, FileId};

/// How many files in a row are followed that take everything of the next one.
const MAX_STAR_CHAIN: u32 = 3;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether `export * from` this module carries the name: one that it exports itself, or any where it exports none.
    // port: src/core/symbol-linker.ts#starForwards@db11bcbe8f16
    pub(crate) fn star_forwards(self, target: Option<FileId>, name: Text) -> Res<bool> {
        let Some(target) = target else { return Ok(true) };
        let mut own = self.run.analysis(target).exports.of(self.run.model()).iter().filter(|export| export.kind != ExportInfoKind::ReExport).peekable();
        Ok(own.peek().is_none() || own.any(|export| export.name == name))
    }
    /// The one definition of the name behind the imports of a file that take everything (`from app.club import *`), followed
    /// from file to file; none where two files declare it. It never comes back to `from`, the file that asks.
    // port: src/core/symbol-linker.ts#starChainDefinition@67da763a7da3
    pub(crate) fn star_chain_definition(self, from: FileId, file: FileId, name: Text) -> Res<Option<Defined>> {
        self.star_chain_from(file, name, 0, &mut vec![from])
    }

    fn star_chain_from(self, file: FileId, name: Text, depth: u32, seen: &mut Vec<FileId>) -> Res<Option<Defined>> {
        let run = self.run;
        if depth >= MAX_STAR_CHAIN || seen.contains(&file) {
            return Ok(None);
        }
        seen.push(file);
        let mut found: Vec<Defined> = Vec::new();
        for import in run.imports_of(file) {
            if !is_wildcard_import(run, import) || import.executes(run.model()).is_some() {
                continue;
            }
            let Some(next) = self.import_path(import.source.into(), file)?.filter(|next| *next != file) else { continue };
            let hit = match self.symbol_in(next, name)? {
                Some(def) if run.texts.get(def.name).contains('.') || !self.star_forwards(Some(next), def.name)? => None,
                Some(def) => Some(Defined::of(next, *def)),
                None => self.star_chain_from(next, name, depth + 1, seen)?,
            };
            // A file that two ways lead to counts once.
            if let Some(hit) = hit {
                match found.iter_mut().find(|known| known.file == hit.file) {
                    Some(known) => *known = hit,
                    None => found.push(hit),
                }
            }
        }
        Ok(if let [one] = found[..] { Some(one) } else { None })
    }
}
