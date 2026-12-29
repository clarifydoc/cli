//! Which overload a call means (`pickOverloads`).
//!
//! A name that one file defines several times is a group of [`Overload`]s, and a link onto it rests on the line of one of them.
//! [`Picking`] visits every link: it reads the calls that the link stands for ([`CallSite`]), lets their arguments choose
//! ([`Choice`]) and writes into the link what they chose, or takes it out of the list where none of them takes the call.
//!
//! The closures of the TypeScript are methods of [`Picking`], in three folders. `groups` makes the groups before the first
//! link and answers for the calls of a link and the keys of types. `choice` holds the arguments against the overloads and
//! changes no link but in [`Picking::settle`]. `picks` visits the links and moves them. Each folder has a `State` with what
//! only its own functions write.
//!
//! No borrow is held across a question: a link is read as a copy ([`Picking::link`]) and written by [`Picking::change`], and an
//! overload never changes once it is made.

mod choice;
mod chosen;
mod groups;
mod kinds;
mod overload;
mod picks;
mod questions;
mod site;

pub use chosen::{RankedParams, VariadicTail};
pub(super) use kinds::function_arities_differ;
pub use questions::OverloadQuestions;

use super::{LinkId, LinkSet, Links, Tail};
use crate::{Cx, Link, Res};
use chosen::{ArgumentKinds, Choice, Ranked, Taking};
use link_api::{NumberMap, NumberTable};
use model::{CallFacts, CallFactsHas, FileId};
use overload::{Body, Group, Line, Overload, OverloadId, Overloads, Param};
use site::{CallSite, Sites};
use std::cell::RefCell;

/// The lines of the overloads that the arguments of a call left, for each link that rests on such a tie, in the order in which
/// they were left: what the inner pick of the value flow asks for.
#[derive(Default)]
pub struct Ties(pub NumberTable<LinkId, Vec<u32>>);

/// Says of an overload whether it takes what the calls pass. It may ask on.
type Fits<'f> = &'f dyn Fn(OverloadId) -> Res<bool>;

/// One pass over a list of links.
struct Picking<'a, 'r, 'm> {
    cx: Cx<'r, 'm>,
    links: RefCell<&'a mut Links>,
    /// The links that rest on a line past every line, with how often that line is past it. `target_line` is then the rest.
    past: RefCell<NumberMap<LinkId, u32>>,
    overloads: Overloads<'m>,
    /// Somebody asks for the ties (`ties`).
    keeps_ties: bool,
    groups: groups::State<'m>,
    choice: choice::State,
    picks: picks::State,
}

impl<'a, 'r, 'm> Picking<'a, 'r, 'm> {
    /// Makes the groups of the project.
    fn new(cx: Cx<'r, 'm>, links: &'a mut Links, keeps_ties: bool) -> Res<Self> {
        let overloads = Overloads::default();
        let groups = groups::State::new(cx, &overloads)?;
        Ok(Picking {
            cx,
            links: RefCell::new(links),
            past: RefCell::default(),
            overloads,
            keeps_ties,
            groups,
            choice: choice::State::default(),
            picks: picks::State::default(),
        })
    }

    /// The link as it is now. A copy does not follow: take it anew after every question that may move the link.
    fn link(&self, link: LinkId) -> Link {
        *self.links.borrow().get(link)
    }

    /// Writes into the link. The line of its target is changed by [`Picking::rest_at`] alone. The change asks nothing.
    fn change(&self, link: LinkId, change: impl FnOnce(&mut Link)) {
        let mut links = self.links.borrow_mut();
        let written = links.change(link);
        let line = written.target_line;
        change(written);
        debug_assert_eq!(line, written.target_line, "`rest_at` changes the line");
    }

    /// The line that the link rests on (`link.targetLine`), to be held against [`Overload::line`].
    fn line_of(&self, link: LinkId) -> Line {
        Line { past: self.past.borrow().get(&link).copied().unwrap_or(0), line: self.link(link).target_line }
    }

    /// Rests the link on this line of its target: every `link.targetLine = …`.
    fn rest_at(&self, link: LinkId, Line { past, line }: Line) {
        self.links.borrow_mut().change(link).target_line = line;
        self.past.borrow_mut().insert(link, past);
    }

    /// What the language of the file states of its calls (`callFactsOf`).
    fn facts_of(&self, file: FileId) -> Option<&'m CallFacts> {
        self.cx.run.call_facts(self.cx.run.language_of(file))
    }

    /// Whether the language of the file has the hook (`callFactsOf(file)?.has`).
    fn has_hook(&self, file: FileId, hook: CallFactsHas) -> bool {
        self.cx.run.gives_for_calls(self.cx.run.language_of(file), hook)
    }

    fn overload(&self, overload: OverloadId) -> &Overload<'m> {
        self.overloads.get(overload)
    }

    fn overloads_in<'s>(&'s self, list: &'s [OverloadId]) -> impl Iterator<Item = &'s Overload<'m>> + 's {
        let overloads = &self.overloads;
        list.iter().map(|overload| overloads.get(*overload))
    }
}

/// Chooses for every link of the list the overload that its call means, and takes out of the list those that reach none.
/// Gives the links whose line tells which overload they reach; into `ties` goes what the arguments left of the others.
///
/// It works on the list as it is, so whoever asks it of some links alone makes those the list first ([`Links::replace`]).
// port: src/core/symbol-linker.ts#pickOverloads@fe1dc2dce3dc
pub fn pick_overloads(cx: Cx, links: &mut Links, ties: Option<&mut Ties>) -> Res<LinkSet> {
    let picking = Picking::new(cx, links, ties.is_some())?;
    if picking.groups.is_empty() {
        return Ok(LinkSet::default());
    }
    picking.pick(ties)
}

pub(super) fn overloads_picked(tail: &mut Tail) -> Res<()> {
    tail.overloaded = pick_overloads(tail.cx, &mut tail.links, None)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn a_link_rests_past_every_line_without_showing_it() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let mut links = Links::default();
            let link = links.keep(Link::blank(cx.file_of("src/club.ts")), None);
            let picking = Picking {
                cx,
                links: RefCell::new(&mut links),
                past: RefCell::default(),
                overloads: Overloads::default(),
                keeps_ties: false,
                groups: groups::State::default(),
                choice: choice::State::default(),
                picks: picks::State::default(),
            };
            picking.rest_at(link, Line { past: 2, line: 7 });
            picking.change(link, |link| link.chosen = true);
            assert_eq!((picking.line_of(link), picking.link(link).target_line), (Line { past: 2, line: 7 }, 7));
            picking.rest_at(link, Line::of(4));
            assert_eq!(picking.line_of(link), Line::of(4));
        });
    }
}
