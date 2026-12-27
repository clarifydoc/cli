//! Which of the classes of one name in one file a call means.

use crate::tables::{twins_known_by_owner, TwinAsked, TwinSide, TypeRef};
use crate::{Cx, Res, Site, SymbolDef, Twins};
use link_api::Text;
use model::{FileId, ManifestFactsHas};
use std::borrow::Cow;

impl<'r, 'm> Cx<'r, 'm> {
    pub(crate) fn twins(self, file: FileId) -> &'r Twins {
        &self.tables.twins[file.index()]
    }

    /// Whether the call writes the name of a class that `file` declares twice and says which one it means. So far it does not:
    /// `Ok` is "no key", and a key is a stop.
    // port: src/core/symbol-linker.ts#lexicalTwinKey@d38d2d73c96a
    pub(crate) fn lexical_twin_key(self, site: Site<'m>, written: Text, file: FileId, class: Text) -> Res<()> {
        let (language, line) = (self.run.language_of(site.file), site.call.line);
        let bare = line != 0 && written == class;
        if twins_known_by_owner(self.run, language) {
            never!(bare && self.twin_as_written((site.file, Some(line)), &[written], TypeRef { name: class, file }, None)?.is_some(), 8341);
            return Ok(());
        }
        never!(bare && file == site.file && self.twins(file).function_twin(self.run, line, class, false).is_some(), 8344);
        let stated = self.run.facts_for(language);
        never!(stated.is_some_and(|stated| stated.has.get(self.run.model(), ManifestFactsHas::LexicalConstants).is_some()), 8347);
        never!(self.run.states(language, |stated| stated.enclosing_types_first), 8346);
        Ok(())
    }

    /// The class `name` of `target` that `written` means at the line of `source`. What the line imports is read only where
    /// there are two to choose from, and only there do the names that a class inherits decide.
    // port: src/core/symbol-linker.ts#twinAsWritten@aed6807626e0
    pub(crate) fn twin_as_written(self, at: (FileId, Option<u32>), written: &[Text], class: TypeRef, header: Option<u32>) -> Res<Option<u32>> {
        let ((source, line), TypeRef { name, file }) = (at, class);
        let target = self.twins(file);
        let imports = if target.has(name) { self.imports_at_line(source, line)? } else { &[] };
        let inherited = |file, class| self.inherited_names(file, class);
        let asked = TwinAsked { imports, line, written, name, side: TwinSide::Class, inherited: Some(&inherited), header };
        self.twins(source).named_twin(self.run, asked, target)
    }

    /// Whether a definition is a method of one of several classes of a name. [`Cx::member_class_of`] knows only the one that
    /// has the name in the table.
    // port: src/core/symbol-linker.ts#memberOfTwin@91cc53dcdc93
    pub(crate) fn member_of_twin(self, file: FileId, def: &SymbolDef) -> bool {
        let (model, twins) = (self.run.model(), self.twins(file));
        if twins.names.is_none() {
            return false;
        }
        let owner = self.run.texts.get(def.name).rsplit_once('.').map_or("", |(owner, _)| owner);
        let Some(owner) = self.run.texts.find(&plain_symbol(owner)).filter(|owner| *owner != Text::EMPTY && twins.has(*owner)) else { return false };
        let mut classes = self.run.analysis(file).classes.of(model).iter().filter(|class| self.run.class_name(class) == owner);
        classes.any(|class| class.methods.of(model).iter().any(|method| method.line == def.line))
    }
}

/// A symbol as the links spell it, without the keys of twins: `symbol.replace(/@L\d+(?=\.|$)/g, "")`.
// port: src/core/symbol-linker.ts#plainSymbol@dc96e47a8ff1
pub(crate) fn plain_symbol(symbol: &str) -> Cow<'_, str> {
    let mut rest = symbol;
    let mut plain = String::new();
    while let Some((before, after)) = rest.split_once("@L") {
        plain.push_str(before);
        let name = after.trim_start_matches(|digit: char| digit.is_ascii_digit());
        rest = after;
        if name.len() < after.len() && (name.is_empty() || name.starts_with('.')) {
            rest = name;
        } else {
            plain.push_str("@L");
        }
    }
    if plain.is_empty() && rest.len() == symbol.len() {
        return Cow::Borrowed(symbol);
    }
    plain.push_str(rest);
    Cow::Owned(plain)
}
