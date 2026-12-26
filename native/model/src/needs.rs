//! `SymbolLink.handed`: the functions a caller must hand over before a link holds. A need can name other needs and
//! itself, and several links share one, so they lie in a table and a link holds a number. They are never in JSON.

use crate::files::FileId;
use crate::ordered::Ordered;
use crate::strings::Str;
use std::num::NonZeroU32;

/// A need of a [`Needs`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct NeedId(NonZeroU32);

/// What one call hands the owner of a need.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handed {
    /// The function itself.
    Hands,
    /// Something else.
    Other,
    /// A parameter of the caller, which then has a need of its own.
    Needs(NeedId),
}

/// The call a row of a need speaks of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Site {
    pub file: FileId,
    pub line: u32,
    pub call: Str,
}

/// A function that must be handed to `owner` before what `owner` calls through its parameter is that function.
pub struct HandedNeed {
    pub id: i32,
    pub owner_file: FileId,
    pub owner_symbol: Str,
    pub owner_line: u32,
    /// A call that is not in it says nothing.
    pub sites: Ordered<Site, Handed>,
    pub unknown: bool,
}

/// The needs of a run's links.
#[derive(Default)]
pub struct Needs(Vec<HandedNeed>);

impl Needs {
    /// Adds a need before its sites are known: one of them can name it.
    pub fn add(&mut self, need: HandedNeed) -> NeedId {
        self.0.push(need);
        NeedId(u32::try_from(self.0.len()).ok().and_then(NonZeroU32::new).expect("fewer needs than 2^32"))
    }

    pub fn get(&self, need: NeedId) -> &HandedNeed {
        &self.0[need.0.get() as usize - 1]
    }

    pub fn get_mut(&mut self, need: NeedId) -> &mut HandedNeed {
        &mut self.0[need.0.get() as usize - 1]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Model;

    #[test]
    fn a_need_can_name_itself() {
        let mut model = Model::default();
        model.list_files(["src/match.ts"]);
        let file = model.files.find(model.strings.find("src/match.ts").unwrap()).unwrap();
        let call = model.strings.intern("kickOff");
        let need = model.needs.add(HandedNeed { id: 1, owner_file: file, owner_symbol: call, owner_line: 4, sites: Ordered::default(), unknown: false });
        let site = |line| Site { file, line, call };
        model.needs.get_mut(need).sites.set(site(5), Handed::Needs(need));
        model.needs.get_mut(need).sites.set(site(9), Handed::Other);
        model.needs.get_mut(need).sites.set(site(5), Handed::Hands);
        model.needs.get_mut(need).sites.set(site(7), Handed::Needs(need));
        let rows: Vec<(u32, Handed)> = model.needs.get(need).sites.rows().iter().map(|(site, handed)| (site.line, *handed)).collect();
        assert_eq!(rows, [(5, Handed::Hands), (9, Handed::Other), (7, Handed::Needs(need))]);
    }
}
