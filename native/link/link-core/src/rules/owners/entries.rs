//! The programs that a call starts by their name, whichever file they are in.

use super::memo::Programs;
use crate::languages::textual_include;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfoEntry, Confidence, EntryPartEntry, FileId, SymbolLinkStrategy};
use std::rc::Rc;

impl<'m> Cx<'_, 'm> {
    /// The program that the call starts (`CALL "MATCH-DAY"`): the one of the caller's family that others may start by the name.
    /// Two of the name leave it open, and a paragraph or a function of the name is none. A call through a data item means the
    /// one value that the item is given.
    // port: src/core/symbol-linker.ts#resolveEntryCall@e16149cbabbf
    pub(crate) fn resolve_entry_call(self, site: Site<'m>, entry: CallInfoEntry) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(site.file);
        let stated = run.facts_for(language);
        let Some(family) = stated.and_then(|stated| stated.family).map(Text::from).and_then(Text::said) else { return Ok(None) };
        let qualifiers = site.call.entry_qualifiers(model).unwrap_or_default().of(model);
        let parts = qualifiers.iter().map(|part| (part.name.into(), part.entry == EntryPartEntry::DataName));
        let (mut name, mut confidence) = (Vec::new(), Confidence::Extracted);
        for (written, of_item) in parts.chain([(site.name, entry == CallInfoEntry::DataName)]) {
            let value = if of_item { self.value_of_item(site.file, written)? } else { Some(written) };
            let Some(value) = value else { return Ok(None) };
            name.push(run.texts.get(value));
            if of_item {
                confidence = Confidence::Inferred;
            }
        }
        let join = stated.and_then(|stated| stated.entry_qualifier_join).map_or("", |join| run.text(join));
        let name = name.join(join);
        let folded = if self.callables_fold_case(language) { name.to_lowercase() } else { name };
        let programs = self.entry_programs(family);
        let Some([(file, program)]) = run.texts.find(&folded).and_then(|name| programs.get(&name)).map(Vec::as_slice) else { return Ok(None) };
        let program = program.of(model);
        let target = (*file, Text::from(program.name), program.line);
        Ok(Some(Link { entry: true, ..self.call_link(site, target, confidence, SymbolLinkStrategy::Direct) }))
    }

    /// The one value that a data item is given in the file and in the texts that it copies. None where two differ.
    fn value_of_item(self, file: FileId, written: Text) -> Res<Option<Text>> {
        let (run, model) = (self.run, self.run.model());
        let copied = if textual_include(run, run.language_of(file)) { Some(self.include_closure(file)?.rows()) } else { None };
        let mut found = None;
        for file in copied.map_or_else(|| vec![file], |rows| rows.iter().map(|(file, ())| *file).collect()) {
            let file = run.analysis(file);
            if file.ambiguous_module_values(model).unwrap_or_default().of(model).iter().any(|name| *name == written) {
                return Ok(None);
            }
            let Some(value) = self.own_value(file.module_values(model), written) else { continue };
            if *found.get_or_insert(value) != value {
                return Ok(None);
            }
        }
        Ok(found)
    }

    // port: src/core/symbol-linker.ts#entryPrograms@284d2b5f4bda
    fn entry_programs(self, family: Text) -> Rc<Programs> {
        self.caches.rules.owners.entry_programs.get_or(family, || {
            let (run, model) = (self.run, self.run.model());
            let mut programs = Programs::default();
            let of_family = |language| run.facts_for(language).and_then(|stated| stated.family).map(Text::from) == Some(family);
            for file in run.files().iter().filter(|file| of_family(file.language)) {
                let folds = self.callables_fold_case(file.language);
                for (id, function) in file.functions.ids().zip(file.functions.of(model)) {
                    let name = run.text(function.name);
                    if !function.is_exported || name.contains('.') || name.starts_with('<') {
                        continue;
                    }
                    let key = if folds { run.texts.keep(&name.to_lowercase()) } else { function.name.into() };
                    programs.entry(key).or_default().push((file.file_path, id));
                }
            }
            programs.into()
        })
    }
}
