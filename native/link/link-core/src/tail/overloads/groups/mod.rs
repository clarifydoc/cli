//! The groups of overloads, made before the first link is visited, and what is asked of a link and of a type along the way.

mod aliases;
mod classes;
mod closures;
mod keys;
mod sites;
mod type_names;

use super::{Group, Line, OverloadId, Overloads, Picking, Sites};
use crate::{Cx, Res};
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use model::FileId;
use std::cell::{Cell, RefCell};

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

/// The groups are made by [`State::new`] and then only read. What is read on demand (the sites of a file, the keys of types,
/// the names of the project) is kept in fields beside them, each filled by the function that asks for it.
#[derive(Default)]
pub(super) struct State<'m> {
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
    /// How many numbers [`Picking::new_number`] gave out.
    numbers: Cell<u32>,
    /// By file, line and name, for each file whose calls were read (`sitesOf`).
    sites: RefCell<NumberMap<(FileId, u32, Text), Sites<'m>>>,
}

impl<'m> State<'m> {
    /// Reads every file. The overloads go into `overloads`, which nothing asks before.
    pub(super) fn new(cx: Cx<'_, 'm>, overloads: &Overloads<'m>) -> Res<Self> {
        unwritten!("pickOverloads", 2535; cx, overloads)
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
        self.groups.numbers.set(self.groups.numbers.get() + 1);
        self.groups.numbers.get()
    }

    /// The overload of the list that is told by the line.
    pub(super) fn on_line(&self, list: &[OverloadId], line: Line) -> Option<OverloadId> {
        list.iter().copied().find(|overload| self.overload(*overload).line == line)
    }
}
