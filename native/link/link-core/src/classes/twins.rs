//! Which of the classes of one name in one file a call means.

use crate::tables::{twins_known_by_owner, TwinAsked};
use crate::{Cx, Res, Site, SymbolDef, Twins};
use link_api::Text;
use model::{FileId, ManifestFactsHas};
use std::borrow::Cow;

impl<'r, 'm> Cx<'r, 'm> {
    /// The twins of a file, made when they are first asked for.
    pub(crate) fn twins(self, file: FileId) -> &'r Twins {
        self.caches.classes.twins[file.index()].get_or_init(|| Twins::of(self.run, file))
    }

    /// Whether the call writes the name of a class that `file` declares twice and says which one it means. So far it does not:
    /// `Ok` is "no key", and a key is a stop.
    // port: src/core/symbol-linker.ts#lexicalTwinKey@d38d2d73c96a
    pub(crate) fn lexical_twin_key(self, site: Site<'m>, written: Text, file: FileId, class: Text) -> Res<()> {
        let (language, line) = (self.run.analysis(site.file).language, site.call.line);
        let bare = line != 0 && written == class;
        if twins_known_by_owner(self.run, language) {
            never!(bare && self.twin_as_written(site.file, line, written, file, class)?.is_some(), 8341);
            return Ok(());
        }
        never!(bare && file == site.file && self.twins(file).function_twin(self.run, line, class, false).is_some(), 8344);
        let stated = self.run.facts_for(language);
        never!(stated.is_some_and(|stated| stated.has.get(self.run.model(), ManifestFactsHas::LexicalConstants).is_some()), 8347);
        never!(stated.is_some_and(|stated| stated.enclosing_types_first == Some(true)), 8346);
        Ok(())
    }

    /// The class `name` of `target` that `written` means at the line of `source`. What the line imports is read only where
    /// there are two to choose from. The names a class inherits decide only there too, where [`Twins::named_twin`] stops.
    // port: src/core/symbol-linker.ts#twinAsWritten@aed6807626e0
    fn twin_as_written(self, source: FileId, line: u32, written: Text, target: FileId, name: Text) -> Res<Option<u32>> {
        let target = self.twins(target);
        let imports = if target.has(name) { self.imports_at_line(source, Some(line))? } else { &[] };
        let asked = TwinAsked { imports, line: Some(line), written: &[written], name };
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
        let mut classes = self.run.analysis(file).classes.of(model).iter().filter(|class| Text::from(class.name) == owner);
        classes.any(|class| class.methods.of(model).iter().any(|method| method.line == def.line))
    }
}

/// A symbol as the links spell it, without the keys of twins: `symbol.replace(/@L\d+(?=\.|$)/g, "")`.
// port: src/core/symbol-linker.ts#plainSymbol@dc96e47a8ff1
pub(super) fn plain_symbol(symbol: &str) -> Cow<'_, str> {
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
