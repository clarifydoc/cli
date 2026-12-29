use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Text};
use link_core::{Cx, Link};
use link_shared::cut;
use link_shared::written::after_last;
use model::{trim, FileId, SymbolLinkRelation, SymbolLinkStrategy};

/// What the files define, for the links that only say which symbol an import refers to.
struct Definitions<'r, 'm> {
    cx: Cx<'r, 'm>,
    /// The functions, the classes and `Class.method` of each file.
    symbols: NumberSet<(FileId, Text)>,
    classes: NumberSet<(FileId, Text)>,
    /// The name of a class to that of what it extends; the last class of a name counts.
    parents: NumberMap<Text, Text>,
}

impl<'r, 'm> Definitions<'r, 'm> {
    fn new(cx: Cx<'r, 'm>) -> Self {
        let mut definitions = Definitions { cx, symbols: NumberSet::default(), classes: NumberSet::default(), parents: NumberMap::default() };
        let (run, model) = (cx.run, cx.run.model());
        for file in run.files() {
            let path = file.file_path;
            for function in file.functions.of(model) {
                definitions.symbols.insert((path, function.name.into()));
            }
            for class in file.classes.of(model) {
                let name = run.class_name(class);
                definitions.symbols.insert((path, name));
                definitions.classes.insert((path, name));
                for method in class.methods.of(model) {
                    definitions.symbols.insert((path, run.texts.member(name, method.name)));
                }
                if let Some(base) = model::said(class.extends) {
                    definitions.parents.insert(name, run.texts.keep(bare_type_name(run.text(base))));
                }
            }
        }
        definitions
    }

    /// Whether the file declares a class that the named one derives from, by the names alone.
    fn has_ancestor(&self, class: Text, file: FileId) -> bool {
        let mut seen = NumberSet::default();
        let mut name = class;
        while let Some(parent) = self.parents.get(&name).copied().and_then(Text::said).filter(|parent| seen.insert(*parent)) {
            if self.classes.contains(&(file, parent)) {
                return true;
            }
            name = parent;
        }
        false
    }

    /// Whether the file defines the symbol itself, or what a method of the class overrides.
    fn is_collision(&self, link: &Link, symbol: Text, class: &str) -> bool {
        let texts = &self.cx.run.texts;
        self.symbols.contains(&(link.source_file, symbol))
            || texts.find(class).and_then(Text::said).is_some_and(|class| self.has_ancestor(class, link.source_file))
    }
}

/// The `Class.method` in another file that a link refers to, with the name of the class: only that says enough to be taken
/// for a namesake.
// port: src/core/symbol-dedup.ts#qualifiedReference@a523a002b062
// port: src/core/symbol-dedup.ts#isReferenceLink@895e12d7a38d
fn qualified_reference<'r>(cx: Cx<'r, '_>, link: &Link) -> Option<(Text, &'r str)> {
    let same_file = link.source_file == link.target_file;
    if link.relation != SymbolLinkRelation::Reference || same_file || link.strategy == SymbolLinkStrategy::HeaderPair {
        return None;
    }
    let symbol = link.target_symbol.said().unwrap_or(link.call_name);
    let (class, _) = cx.run.texts.get(symbol).split_once('.')?;
    Some((symbol, class))
}

/// The places of the links that refer to a namesake: several files define one `Class.method`, or a base refers to what
/// overrides it. Either makes a dependency in the wrong direction.
// port: src/core/symbol-dedup.ts#dropNameCollisionReferences@e0144923f571
pub(crate) fn collisions(cx: Cx, links: &[(u32, &Link)]) -> Vec<u32> {
    let mut candidates = links.iter().filter_map(|(at, link)| Some((*at, *link, qualified_reference(cx, link)?))).peekable();
    if candidates.peek().is_none() {
        return Vec::new();
    }
    let definitions = Definitions::new(cx);
    candidates.filter(|(_, link, (symbol, class))| definitions.is_collision(link, *symbol, class)).map(|(at, ..)| at).collect()
}

/// `Foo.Bar<T>` → `Bar`.
// port: src/core/symbol-dedup.ts#bareTypeName@2a8782ba817c
fn bare_type_name(written: &str) -> &str {
    // A list of several lines is only cut where its last line begins one.
    trim(after_last(cut(trim(written), js_regex!(r"<.*$")), "."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_without_what_stands_around_its_name() {
        let types = [" cup.Club<Kit> ", "Club", "Club <Kit>.Shirt", "cup.\nClub", "Map<cup.\n  Kit>", "Map<\n  cup.Kit<Shirt>"];
        assert_eq!(types.map(bare_type_name), ["Club", "Club", "Club", "Club", "Kit>", "Kit"]);
    }
}
