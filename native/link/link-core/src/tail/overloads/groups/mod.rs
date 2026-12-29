//! The groups of overloads, made before the first link is visited, and what is asked of a link and of a type along the way.

mod aliases;
mod classes;
mod closures;
mod enclosed;
pub(super) mod keys;
mod making;
mod sites;
mod type_names;

use super::{Group, Line, OverloadId, Overloads, Picking};
use crate::{Cx, Res};
use link_api::{Cached, NumberMap, NumberSet, NumberTable, Text};
use model::{FileId, Language};
use std::cell::{Cell, OnceCell, RefCell};
use std::rc::Rc;

/// A definition of the name that stands in another function and starts on the line (`sameLineNested`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Nested {
    pub min: u32,
    pub max: u32,
    pub receiver: bool,
}

/// The overloads of a class whose bodies several files hold (`wholeClass`): those that `file` declares, and those of the part
/// whose declaration is not known, each of these past every line.
#[derive(Clone)]
pub(super) struct WholeClass {
    pub file: FileId,
    pub list: Group,
}

/// Where a function stands that only one scope sees (`scopeBound`): the three texts that the TypeScript puts into one set.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Bound {
    /// `file, name, line`: the function is one of an anonymous function's body.
    Line,
    /// `file, name, line:column`
    At(u32),
    /// `file, name, line:`: one there states its column.
    SomeColumn,
}

/// The groups of the project and what hangs on its facts alone: no link has a say in it, so all passes of a run share one. The
/// groups are made by [`Groups::new`] and then only read. The keys of types and the names of the project are read on demand and
/// kept in fields beside them, each filled by the function that asks for it.
#[derive(Default)]
pub(in crate::tail) struct Groups<'m> {
    /// The overloads that the groups number, and the copies that a pass makes of them. A copy is in no group, so another pass
    /// never meets it.
    pub(super) arena: Overloads<'m>,
    /// By file and symbol, a group with one overload only where its count or its labels are checked.
    pub(super) overloads: NumberTable<(FileId, Text), Group>,
    pub(super) same_line_nested: NumberMap<(FileId, Text, u32), Vec<Nested>>,
    /// The symbol that the constructors of a class share (`ctorsOf`), by the file and the name of the class.
    pub(super) constructors: NumberTable<(FileId, Text), Text>,
    /// By file, name and line.
    pub(super) scope_bound: NumberSet<(FileId, Text, u32, Bound)>,
    /// By the file and the symbol of the part's own group.
    pub(super) whole_class: NumberTable<(FileId, Text), WholeClass>,
    /// The one constructor of a class, where the language copies a value of the class with none (`loneConstructors`).
    pub(super) lone_constructors: NumberTable<(FileId, Text), Group>,
    /// Each written type as a language compares it (`oncePerType`).
    type_keys: Cached<(Language, Text), Text>,
    closures: closures::Closures,
    names: type_names::Names,
}

/// What one pass reads of the calls of its links.
#[derive(Default)]
pub(super) struct State<'m> {
    /// How many numbers [`Picking::new_number`] gave out.
    numbers: Cell<u32>,
    /// The calls of each file of which one was asked for.
    calls: Cached<FileId, Rc<sites::FileCalls<'m>>>,
    reading: RefCell<sites::Reading<'m>>,
    /// Where the calls of each name start, by file (`columnsOf`).
    columns: Cached<FileId, Rc<sites::Columns>>,
    /// The aliases of all files, read by the first question of [`Picking::key_in`]. They belong to the pass, though no link has a
    /// say in them, because [`Picking::is_alias`] knows none before that question.
    aliases: OnceCell<Option<aliases::Aliases>>,
}

impl Groups<'_> {
    /// The written type as the language compares it, or the text itself where it compares none.
    pub(super) fn type_key(&self, cx: Cx, language: Language, written: Text) -> Res<Text> {
        self.type_keys.get_or_try((language, written), || {
            let key_of = cx.run.call_hook(language, |calls| calls.overload_type_key())?;
            Ok(key_of.map_or(written, |key_of| cx.run.texts.keep(&key_of(cx.run.texts.get(written)))))
        })
    }

    /// Whether no link can be chosen for.
    pub(super) fn is_empty(&self) -> bool {
        self.overloads.is_empty() && self.whole_class.is_empty() && self.lone_constructors.is_empty()
    }
}

impl Picking<'_, '_, '_> {
    /// The group of a file and a symbol (`overloads.get`).
    pub(super) fn group(&self, file: FileId, symbol: Text) -> Option<Group> {
        self.groups.overloads.get((file, symbol)).cloned()
    }

    /// The symbol of the constructors of the class (`ctorsOf.get`).
    pub(super) fn constructors_of(&self, file: FileId, class: Text) -> Option<Text> {
        self.groups.constructors.get((file, class)).copied()
    }

    /// A number that no site and no reading of a caller has yet, for a changed copy of one.
    pub(super) fn new_number(&self) -> u32 {
        self.asked.numbers.set(self.asked.numbers.get() + 1);
        self.asked.numbers.get()
    }

    /// The overload of the list that is told by the line.
    pub(super) fn on_line(&self, list: &[OverloadId], line: Line) -> Option<OverloadId> {
        list.iter().copied().find(|overload| self.overload(*overload).line == line)
    }
}

#[cfg(test)]
pub(super) mod tests;
