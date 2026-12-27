//! Which of several classes of one name a file means by the base that one of its classes writes.

use super::class_nesting::lines;
use super::twin_classes::written;
use super::{class_key, Twins};
use link_api::{Run, Text};

impl Twins {
    /// Of the classes called `name`, the one that the class `from` sees: that of the narrowest function around `from`, else one
    /// that no function holds. Never `from` itself, nor one that its own scope declares behind it: a class has its name behind
    /// its body alone, so that `class Club(Club)` extends an earlier one. None where no function holds any of them (two builds
    /// of one class), and where two are as near.
    // port: src/core/symbol-linker.ts#lexicalTwin@d182ae4ebfce
    pub(crate) fn lexical_twin(&self, run: &Run, name: Text, from: u32) -> Option<Text> {
        let (classes, holders) = (self.classes(run), &self.nesting(run).holders);
        let (own, around) = (&classes[from as usize], holders[from as usize]);
        // The narrowest one with the lines of its function, and whether another one is as near.
        let mut best: Option<(i64, u32, bool)> = None;
        for class in self.called(run, name) {
            let holder = holders[class as usize];
            if class == from || (holder == around && classes[class as usize].line >= own.line) {
                continue;
            }
            if holder.is_some_and(|holder| holder.block.0 > own.line || holder.block.1 < own.end_line) {
                continue;
            }
            let span = holder.map_or(i64::MAX, |holder| lines(holder.block.0, holder.block.1));
            match &mut best {
                Some((nearest, _, tie)) if span == *nearest => *tie = true,
                Some((nearest, ..)) if span > *nearest => {}
                _ => best = Some((span, class, false)),
            }
        }
        let some_held = self.called(run, name).any(|class| holders[class as usize].is_some());
        best.filter(|(.., tie)| some_held && !tie).map(|(_, class, _)| class_key(run, &classes[class as usize]))
    }

    /// The one class called `name` whose lines a class called `owner` holds (`Outer.Ground`).
    // port: src/core/symbol-linker.ts#ownedTwin@cf4a4c216e11
    pub(crate) fn owned_twin(&self, run: &Run, name: Text, owner: Text) -> Option<Text> {
        let classes = self.classes(run);
        let holds = |outer: u32, inner: u32| {
            let [outer_class, inner_class] = [outer, inner].map(|class| &classes[class as usize]);
            outer != inner && outer_class.line <= inner_class.line && outer_class.end_line >= inner_class.end_line
        };
        let mut owned = self.called(run, name).filter(|class| self.called(run, owner).any(|outer| holds(outer, *class)));
        let class = owned.next()?;
        owned.next().is_none().then(|| class_key(run, &classes[class as usize]))
    }

    /// The key that `league.Club` reaches the class by in the file of the module: its name where the file has one of it, else
    /// the key of the one that no function holds, since such a class is no member of the module. None where none or two are.
    // port: src/core/symbol-linker.ts#moduleMemberKey@b7625ba3393b
    pub(crate) fn module_member_key(&self, run: &Run, name: Text) -> Option<Text> {
        if !self.has(name) {
            return Some(name);
        }
        let classes = self.classes(run);
        let mut members = self.called(run, name).filter(|class| written(run, classes, *class) && !self.is_held(run, *class));
        let class = members.next()?;
        members.next().is_none().then(|| class_key(run, &classes[class as usize]))
    }

    /// Whether every class called `name` is one that a function holds.
    pub(crate) fn all_held(&self, run: &Run, name: Text) -> bool {
        self.called(run, name).all(|class| self.is_held(run, class))
    }

    fn is_held(&self, run: &Run, class: u32) -> bool {
        self.nesting(run).holders[class as usize].is_some()
    }
}
