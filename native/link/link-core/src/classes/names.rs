//! Names that are put together of two, or cut in two, to be looked up.

use crate::shape::behind;
use crate::tables::CLASS_LEVEL;
use crate::Cx;
use link_api::Text;

impl Cx<'_, '_> {
    /// The paths that can be the class of a member's name (`Garage.Car.park`): what stands before its last dot, then what
    /// stands before the first one. One that is empty or that the run has not as a text bears no class.
    pub(crate) fn owners_of(self, name: Text) -> impl Iterator<Item = Text> {
        let shape = self.shape(name);
        let first = shape.head.and_then(Text::said).filter(|_| shape.parts > 2);
        shape.owner.into_iter().chain(first)
    }

    /// A name cut at its first dot. `None` where it has none, and where no class or no member of the run is called so.
    pub(crate) fn cut_at_first_dot(self, name: Text) -> Option<(Text, Text)> {
        let shape = self.shape(name);
        let rest = match shape.parts {
            1 => None,
            2 => shape.tail,
            _ => self.run.texts.get(name).split_once('.').and_then(|(_, rest)| self.run.texts.find(rest)),
        };
        shape.head.and_then(Text::said).zip(rest)
    }

    /// The class and the member of a definition's name, cut at its last dot. `None` where it has none.
    pub(crate) fn cut_at_last_dot(self, name: Text) -> Option<(Text, Text)> {
        let (texts, written) = (&self.run.texts, self.run.texts.get(name));
        let (class, member) = written.rsplit_once('.').filter(|(class, _)| !class.is_empty())?;
        Some((texts.keep(class), texts.keep(member)))
    }

    /// `` symbol.startsWith(`${class}.`) ``
    pub(crate) fn is_member_of(self, symbol: Text, class: Text) -> bool {
        behind(self.run.texts.get(symbol), self.run.texts.get(class)).is_some()
    }

    /// `` `${class}.${member}` ``, where the run has that text.
    pub(crate) fn member_name(self, class: Text, member: Text) -> Option<Text> {
        let known = &self.caches.classes.member_names;
        known.known(&(class, member)).or_else(|| {
            let name = self.joined([class, member].map(|name| self.run.texts.get(name)), "")?;
            known.keep((class, member), name);
            Some(name)
        })
    }

    /// The key of a member of the class object beside that of an instance member. `None` where nobody has kept such a text: no
    /// table has it.
    // port: src/core/symbol-linker.ts#classLevelKey@0e63e95daf5c
    pub(crate) fn class_level_key(self, owner: Text, name: Text) -> Option<Text> {
        self.joined([owner, name].map(|name| self.run.texts.get(name)), CLASS_LEVEL)
    }

    fn joined(self, [owner, name]: [&str; 2], level: &str) -> Option<Text> {
        let mut joined = self.caches.classes.joined.borrow_mut();
        joined.clear();
        [owner, level, ".", name].iter().for_each(|part| joined.push_str(part));
        self.run.texts.find(&joined)
    }
}
