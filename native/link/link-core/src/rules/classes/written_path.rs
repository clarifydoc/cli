//! The class that a path of names leads to in a file (`League.Club.builder().name(n).build`), where the name of the member alone
//! does not tell whose it is.

use crate::tables::{class_key, Held};
use crate::{Cx, SymbolDef};
use js_regex::js_regex;
use link_api::Text;
use model::{ClassInfo, FileId, Id};

/// Which member of the class that is written answers.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Declarer {
    /// That of the class itself.
    Own,
    /// Without one, that of the class nearest inside it.
    OwnOrInside,
}

impl<'r, 'm> Cx<'r, 'm> {
    fn is_word(self, part: Text) -> bool {
        js_regex!(r"^\w+$").test(self.run.texts.get(part))
    }

    fn member_stated(self, file: FileId, class: Text, leaf: Text) -> Option<&'r SymbolDef> {
        self.tables.symbols.get(file, self.member_name(class, leaf)?)
    }

    /// `parts` without its last, where every one of them is a plain name.
    fn plain_path(self, parts: &[Text]) -> Option<&[Text]> {
        let (_, written) = parts.split_last()?;
        (!written.is_empty() && written.iter().all(|part| self.is_word(*part))).then_some(written)
    }

    /// The definition of `leaf` in the class that is written before the first call of the path, where two or more classes of the
    /// file declare that name. The longest written path that names a class of the file counts. Two classes that are equally near
    /// inside it are none.
    // port: src/core/symbol-linker.ts#declarerUnderWrittenPath@47fb954d37b8
    pub(crate) fn declarer_under_written_path(self, file: FileId, parts: &[Text], leaf: Text, which: Declarer) -> Option<SymbolDef> {
        let (run, symbols) = (self.run, &self.tables.symbols);
        let plain = parts.iter().take_while(|part| self.is_word(**part)).count();
        let written = &parts[..plain - usize::from(plain > 0 && plain == parts.len() && parts[plain - 1] == leaf)];
        for n in (1..=written.len()).rev() {
            if which == Declarer::Own {
                if let Some(own) = (0..n - 1).find_map(|from| self.member_at_nested_path(file, &written[from..n], leaf)) {
                    return Some(own);
                }
            }
            // The last part of the name of a class counts too: an alias of a module shortens it.
            let named = self.tables.class_at.get(file, written[n - 1]).map(|class| class.of(run.model()));
            let Some(head) = named.or_else(|| self.class_named_by_suffix(file, written[n - 1])) else { continue };
            if let Some(exact) = self.member_stated(file, run.class_name(head), leaf) {
                return Some(*exact);
            }
            // The class that is written has no such member of its own, so the call means none of a class around it either.
            if which == Declarer::Own {
                return None;
            }
            let key = (file, run.class_name(head), head.line, leaf);
            let found = self.caches.rules.classes.written_path_declarer.get_or(key, || self.nearest_inside(file, head, leaf));
            return found.map(|number| symbols.numbered(number));
        }
        None
    }

    /// The member of the class that is nested in others along the whole path.
    fn member_at_nested_path(self, file: FileId, path: &[Text], leaf: Text) -> Option<SymbolDef> {
        let (texts, symbols) = (&self.run.texts, &self.tables.symbols);
        let mut spelled = path.iter().map(|part| texts.get(*part)).collect::<Vec<_>>().join(".");
        symbols.table(Held::NestedClass).get((file, texts.find(&spelled)?))?;
        spelled.push('.');
        spelled.push_str(texts.get(leaf));
        symbols.table(Held::Path).get((file, texts.find(&spelled)?)).map(|number| symbols.numbered(*number))
    }

    /// The number of the member that the fewest classes lie around, of the classes inside `head`. None where two are equal.
    fn nearest_inside(self, file: FileId, head: &ClassInfo, leaf: Text) -> Option<u32> {
        let run = self.run;
        let within = |inner: &ClassInfo, outer: &ClassInfo| outer.line <= inner.line && inner.end_line <= outer.end_line;
        let classes = run.analysis(file).classes.of(run.model());
        let inside: Vec<&ClassInfo> = classes.iter().filter(|class| !std::ptr::eq(*class, head) && within(class, head)).collect();
        let mut best: Option<(usize, u32)> = None;
        let mut tied = false;
        for class in &inside {
            let Some(def) = self.member_stated(file, run.class_name(class), leaf) else { continue };
            let depth = inside.iter().filter(|other| !std::ptr::eq(**other, *class) && within(class, other)).count();
            if best.is_none_or(|(least, _)| depth < least) {
                (best, tied) = (Some((depth, def.number)), false);
            } else if best.is_some_and(|(least, _)| depth == least) {
                tied = true;
            }
        }
        best.filter(|_| !tied).map(|(_, number)| number)
    }

    /// The member of one of two classes of a name (`Cup.Club` and `Cup.Kit.Club`), the one that the written path names. That is
    /// the class with the longest path of owners that the written one ends with, else the one that has most of its last parts.
    /// None where two are equal.
    // port: src/core/symbol-linker.ts#twinUnderWrittenPath@67e86485a911
    pub(crate) fn twin_under_written_path(self, file: FileId, parts: &[Text], leaf: Text) -> Option<SymbolDef> {
        let (run, texts) = (self.run, &self.run.texts);
        let written = self.plain_path(parts)?;
        let name = written[written.len() - 1];
        if !self.twins(file).has(name) {
            return None;
        }
        let analysis = run.analysis(file);
        let owners = self.owner_index(analysis);
        let mut best: Option<(usize, SymbolDef)> = None;
        let mut tied = false;
        for class in analysis.classes.of(run.model()) {
            if run.class_name(class) != name || class.synthetic(run.model()).is_some() {
                continue;
            }
            let Some(def) = self.member_stated(file, class_key(run, class), leaf) else { continue };
            let path = texts.get(owners.class_symbol(run, class));
            let same = |(own, stated): &(&str, &Text)| *own == texts.get(**stated);
            let shared = path.rsplit('.').zip(written.iter().rev()).take_while(same).count();
            let length = path.split('.').count();
            // A path that the written one ends with goes before one that it spells in part.
            let score = shared + if shared == length { length + written.len() } else { 0 };
            match &best {
                Some((most, _)) if score == *most => tied = true,
                Some((most, _)) if score < *most => {}
                _ => (best, tied) = (Some((score, *def)), false),
            }
        }
        best.filter(|_| !tied).map(|(_, def)| def)
    }

    /// The one class of the file whose name ends with a namespace mark and `name`.
    // port: src/core/symbol-linker.ts#classNamedBySuffix@563783973821
    fn class_named_by_suffix(self, file: FileId, name: Text) -> Option<&'m ClassInfo> {
        let run = self.run;
        let found = self.caches.rules.classes.class_by_suffix.get_or((file, name), || {
            let ends_so = |class: Id<ClassInfo>| {
                let owner = run.texts.get(run.class_name(class.of(run.model()))).strip_suffix(run.texts.get(name));
                owner.is_some_and(|owner| owner.ends_with('.') || owner.ends_with("::"))
            };
            let mut ending = run.analysis(file).classes.ids().filter(|class| ends_so(*class));
            ending.next().filter(|_| ending.next().is_none())
        });
        found.map(|class| class.of(run.model()))
    }
}
