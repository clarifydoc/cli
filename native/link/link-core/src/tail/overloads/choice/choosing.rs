//! From the arguments of the calls to the overload.

use super::super::{CallSite, Choice, Line, LinkId, OverloadId, Picking};
use crate::basics::arg_fit::Ranking;
use crate::Res;
use model::Num;

impl<'m> Picking<'_, '_, 'm> {
    /// The overload that every call of the link chooses, or what is left of the list where they do not tell. None where the
    /// arguments say nothing of the target. `class_link`: the target is the class and the list its constructors.
    pub(in crate::tail::overloads) fn choose(&self, list: &[OverloadId], link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        unwritten!("choose", 3218; list, link, class_link)
    }

    /// The same for one call.
    pub(super) fn choose_in(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        unwritten!("chooseIn", 3755; list, site, link, class_link)
    }

    /// [`Picking::choose_in`], and where it leaves a tie of members with methods written inside others, once more without those.
    pub(super) fn choose_at(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        unwritten!("chooseAt", 4042; list, site, link, class_link)
    }

    /// The overload that a reference to the name means, by what it is known to be run with.
    pub(super) fn choose_referenced(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        unwritten!("chooseReferenced", 4057; list, site, link, class_link)
    }

    /// The arguments cannot tell these apart: a tie, without those of a variable count where the language takes them last.
    pub(super) fn tied(&self, family: &[OverloadId], ranked: Ranking<'m>) -> Option<Choice> {
        let is_fixed = |overload: &OverloadId| !self.overload(*overload).variadic;
        let fixed: Vec<OverloadId> = family.iter().copied().filter(|overload| !ranked.ranks() || is_fixed(overload)).collect();
        let left = if fixed.is_empty() { family } else { &fixed };
        let line = |overload: &OverloadId| self.overload(*overload).line;
        match left {
            [only] if family.len() > 1 => Some(Choice::one(line(only))),
            [_, _, ..] => Some(Choice::tie(left.iter().map(line).collect())),
            _ => None,
        }
    }

    /// Writes into the link that its overload is chosen, and gives its line. Of a tie it writes the number, and gives nothing.
    pub(in crate::tail::overloads) fn settle(&self, link: LinkId, choice: Option<&Choice>) -> Option<Line> {
        match choice? {
            Choice::One { line, .. } => {
                self.change(link, |link| link.chosen = true);
                Some(*line)
            }
            Choice::Tie { lines, .. } => {
                self.change(link, |link| link.overloads_fit = Num::new(lines.len() as u32));
                None
            }
            Choice::None | Choice::ClassOnly { .. } => None,
        }
    }
}
