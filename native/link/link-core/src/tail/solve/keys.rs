//! The names of the cells and of the calls, which the TypeScript joins to texts: a number for each.

use crate::Cx;
use link_api::{NumberTable, Text};
use model::FileId;

/// A place that holds functions, by the order in which the places were met.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Cell(u32);

impl Cell {
    pub(super) const fn at(index: usize) -> Self {
        Cell(index as u32)
    }

    pub(super) fn index(self) -> usize {
        self.0 as usize
    }
}

/// What a place is. A member of what a place holds has the name of that place with its own behind a point: the member `kick` of
/// the local `club` is the local `club.kick`, and the elements of `clubs` are `clubs.[]`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum CellKey {
    /// `L`: a local or a parameter. `owner` is the function by the symbol under which its cells go: with its line where the file
    /// has several of the symbol.
    Local { file: FileId, owner: Text, name: Text },
    /// `F`: a field of a class.
    Field { file: FileId, class: Text, member: Text },
    /// `M`: a name of a module.
    Module { file: FileId, name: Text },
    /// `R`: what a function gives back.
    Result { file: FileId, owner: Text },
}

impl CellKey {
    /// The place of a member of what this one holds.
    pub(super) fn member(self, cx: Cx, member: Text) -> CellKey {
        let of = |name: Text| cx.run.texts.member(name, member);
        match self {
            CellKey::Local { file, owner, name } => CellKey::Local { file, owner, name: of(name) },
            CellKey::Field { file, class, member } => CellKey::Field { file, class, member: of(member) },
            CellKey::Module { file, name } => CellKey::Module { file, name: of(name) },
            CellKey::Result { file, owner } => CellKey::Result { file, owner: of(owner) },
        }
    }

    pub(super) fn file(self) -> FileId {
        match self {
            CellKey::Local { file, .. } | CellKey::Field { file, .. } | CellKey::Module { file, .. } | CellKey::Result { file, .. } => file,
        }
    }

    /// The function whose local, parameter or result the place is. `None` for what any call may have written.
    pub(super) fn owner(self) -> Option<(FileId, Text)> {
        match self {
            CellKey::Local { file, owner, .. } | CellKey::Result { file, owner } => Some((file, owner)),
            CellKey::Field { .. } | CellKey::Module { .. } => None,
        }
    }

    /// The text of the TypeScript.
    pub(super) fn spelled(self, cx: Cx) -> String {
        let (path, text) = (|file| cx.run.path(file), |text| cx.run.texts.get(text));
        match self {
            CellKey::Local { file, owner, name } => ["L", path(file), text(owner), text(name)].join("\0"),
            CellKey::Field { file, class, member } => ["F", path(file), text(class), text(member)].join("\0"),
            CellKey::Module { file, name } => ["M", path(file), text(name)].join("\0"),
            CellKey::Result { file, owner } => ["R", path(file), text(owner)].join("\0"),
        }
    }
}

/// The places that were met.
#[derive(Default)]
pub(super) struct Cells(NumberTable<CellKey, Cell>);

impl Cells {
    /// The place of the name, a new one where it was not met.
    pub(super) fn of(&mut self, key: CellKey) -> Cell {
        if let Some(cell) = self.0.get(key) {
            return *cell;
        }
        let cell = Cell(self.0.len() as u32);
        self.0.set(key, cell);
        cell
    }

    pub(super) fn known(&self, key: CellKey) -> Option<Cell> {
        self.0.get(key).copied()
    }

    pub(super) fn key(&self, cell: Cell) -> CellKey {
        self.0.rows()[cell.index()].0
    }

    pub(super) fn keys(&self) -> impl ExactSizeIterator<Item = CellKey> + '_ {
        self.0.rows().iter().map(|(key, _)| *key)
    }
}

/// A call inside a function, by the order in which the calls were met.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct SiteId(pub(super) u32);

impl SiteId {
    pub(super) fn index(self) -> usize {
        self.0 as usize
    }
}

/// The place of a call inside a function (`callSiteKey`), where the need of a [`CallSiteKey`](crate::tail::CallSiteKey) does not
/// say who calls.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct FlowSite {
    pub(super) file: FileId,
    /// The function by its id among those that share its line (`LineTwins.idOf`): its symbol where it shares it with none.
    pub(super) caller: Text,
    pub(super) line: u32,
    /// The call as it is written.
    pub(super) call: Text,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn a_member_of_a_local_is_a_local_of_the_longer_name() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let file = cx.file_of("src/club.ts");
            let local = |name| CellKey::Local { file, owner: cx.name("play"), name: cx.name(name) };
            let mut cells = Cells::default();
            let club = cells.of(local("club"));
            let kick = cells.of(cells.key(club).member(cx, cx.name("kick")));
            assert_eq!((cells.known(local("club.kick")), cells.of(local("club"))), (Some(kick), club));
            assert_eq!(cells.key(kick).spelled(cx), "L\0src/club.ts\0play\0club.kick");
            assert_eq!(cells.keys().len(), 2);
        });
    }
}
