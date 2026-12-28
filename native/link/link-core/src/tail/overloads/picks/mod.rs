//! The visit of a link: which overloads its place, its receiver and its scope leave, and where it rests in the end.
//!
//! `picks` alone moves a link, by [`Picking::rest_at`] for the line and by [`Picking::change`] for all else.

mod climb;
mod close;
mod parts;
mod place;
mod scopes;
mod sight;
#[cfg(test)]
mod tests;
mod visit;

use super::{Group, Line, LinkId, LinkSet, OverloadId, Picking};
use crate::{Link, Res};
use link_api::{Cached, NumberMap, NumberSet, NumberTable, Text};
use model::{Confidence, FileId, Language, Num};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// A name and an argument count that a type of a library is shown to declare, with the types of the library that the class
/// reaches, in the order of their names (`libraryKeys`).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct LibraryKey {
    method: Text,
    count: u32,
    foreign: Box<[Text]>,
}

/// By group of an implementation the lines that an interface declares; None where a call may reach another one.
type Exposed = NumberMap<(FileId, Text), Option<Rc<[Line]>>>;

/// What a link took to the whole class of a part (`chosenWhole`).
#[derive(Clone)]
struct ChosenWhole {
    file: FileId,
    list: Group,
    /// The file and the symbol that the link rested in before.
    part: FileId,
    symbol: Text,
}

/// What the pass says of its links in the end, and what it keeps on the way. All of it is by the link itself.
#[derive(Default)]
pub(super) struct State {
    /// The links whose line tells their overload: what the pass gives.
    pub(super) touched: RefCell<LinkSet>,
    /// The links that reach none: they leave the list.
    pub(super) unfit: RefCell<LinkSet>,
    /// A link climbs to a supertype once.
    climbed: RefCell<NumberSet<LinkId>>,
    /// A link moves to another part of its class once.
    moved_to_part: RefCell<NumberSet<LinkId>>,
    chosen_whole: RefCell<NumberTable<LinkId, ChosenWhole>>,
    /// The redirects onto an implementation that were left on a tie, with its lines.
    tied_redirects: RefCell<NumberTable<LinkId, Vec<Line>>>,
    /// The overloads that each tie left, where somebody asks for them.
    tied_on: RefCell<NumberTable<LinkId, Vec<OverloadId>>>,
    /// The links whose choice no argument confirms. It grows while it is gone through.
    unconfirmed: RefCell<Vec<(LinkId, Vec<LibraryKey>)>>,
    library_declares: RefCell<NumberSet<LibraryKey>>,
    /// How many groups have a method of the name (`groupsNamed`).
    groups_named: OnceCell<NumberMap<Text, u32>>,
    /// By group, whether a supertype has an overload that its class does not write (`overloadsInherited`).
    inherits: Cached<(FileId, Text), bool>,
    /// The files that have a group of the symbol (`groupFiles`).
    group_files: OnceCell<NumberMap<Text, Rc<[FileId]>>>,
    /// By group of an implementation, the lines that an interface declares. None where a call through one may reach another.
    exposed: OnceCell<Exposed>,
    /// The namespaces in which a file of the language declares a type (`typeNamespaces`).
    type_namespaces: Cached<Language, Rc<NumberSet<Text>>>,
    /// What the file sees opened (`usingsSeen`).
    usings: Cached<FileId, Rc<scopes::Usings>>,
}

/// How a link is refused ([`Picking::refuse`]).
#[derive(Clone, Copy, Debug, Default)]
struct Refusal {
    /// One of a library is called, so the name is a library's.
    library: bool,
    /// No property of the name takes the call either.
    no_property: bool,
}

/// A link that is moved is at most inferred.
fn no_longer_sure(link: &mut Link) {
    if link.confidence == Some(Confidence::Extracted) {
        link.confidence = Some(Confidence::Inferred);
    }
}

/// Whether it holds of all of them. It asks no further than the first of which it does not.
fn all_of<T>(items: impl IntoIterator<Item = T>, says: impl Fn(T) -> Res<bool>) -> Res<bool> {
    for item in items {
        if !says(item)? {
            return Ok(false);
        }
    }
    Ok(true)
}

impl Picking<'_, '_, '_> {
    /// The line of the link tells its overload.
    fn touch(&self, link: LinkId) {
        self.picks.touched.borrow_mut().insert(link);
    }

    /// The link reaches none of the overloads, and leaves the list.
    fn drop_link(&self, link: LinkId) {
        self.picks.unfit.borrow_mut().insert(link);
    }

    /// The overloads that the target is one of: of its whole class while the link still rests where that put it, else of its
    /// file.
    fn overloads_at(&self, link: LinkId) -> Option<Group> {
        let at = self.link(link);
        let whole = self.picks.chosen_whole.borrow();
        let whole = whole.get(link).filter(|whole| (whole.file, whole.symbol) == (at.target_file, at.target_symbol));
        whole.map(|whole| whole.list.clone()).or_else(|| self.group(at.target_file, at.target_symbol))
    }

    /// Leaves the link a tie of so many bodies, those of `tied`.
    fn leave_tied(&self, link: LinkId, count: u32, tied: Vec<OverloadId>) {
        self.change(link, |link| {
            link.overloads_fit = Num::new(count);
            link.confidence = Some(Confidence::Ambiguous);
            link.chosen = false;
        });
        if self.keeps_ties {
            self.picks.tied_on.borrow_mut().set(link, tied);
        }
    }

    /// Rests the link on the first of the overloads left to it, unless it names one of them or its scope chose its line.
    fn rest_among(&self, link: LinkId, scoped: bool, left: &[OverloadId]) {
        if !scoped && self.on_line(left, self.line_of(link)).is_none() {
            self.rest_at(link, self.first_line(left));
        }
        self.touch(link);
    }

    /// The least line of the overloads, which are some.
    fn first_line(&self, left: &[OverloadId]) -> Line {
        left.iter().map(|overload| self.overload(*overload).line).min().expect("an overload is left")
    }

    /// Rests the link on the overload that the scope, the labels or a requirement chose, on `line` where that says one.
    fn rest_on(&self, link: LinkId, scoped: bool, line: Option<Line>) {
        if let Some(line) = line.filter(|_| !scoped) {
            self.rest_at(link, line);
        }
        self.change(link, |link| link.chosen = true);
        self.touch(link);
    }
}
