//! The links as the steps after the loop have them: objects that several lists hold, each known by its number.

use crate::{CallRef, Cx, Link, Made};
use link_api::NumberTable;
use model::{CallInfo, Id};
use std::num::NonZeroU32;

/// Which link: the object of the TypeScript, whatever is written into it. Two links that say the same are two of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct LinkId(NonZeroU32);

impl LinkId {
    /// The number of the link among all that were made, from 0.
    pub fn number(self) -> u32 {
        self.0.get() - 1
    }
}

/// Links in the order in which they came, each once (`Set<SymbolLink>`).
#[derive(Clone, Default)]
pub struct LinkSet(NumberTable<LinkId, ()>);

impl LinkSet {
    /// A link that is in the set already keeps its place.
    pub fn insert(&mut self, link: LinkId) {
        self.0.set(link, ());
    }

    pub fn contains(&self, link: LinkId) -> bool {
        self.0.contains(link)
    }

    pub fn iter(&self) -> impl ExactSizeIterator<Item = LinkId> + '_ {
        self.0.rows().iter().map(|(link, ())| *link)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Every link that was made, and the list that the steps work on (`links`).
///
/// A list of links is a list of [`LinkId`]: the one here, the fan-outs beside it, the few that one step chooses overloads
/// for. All of them name links of this one value, so what a step writes into a link stands in every list that holds it.
/// `{ ...link }` makes another one: [`Links::keep`] or [`Links::add`] of the changed copy, which knows no call of its own
/// unless it is told one, as with `madeBy`. No link is ever taken out; a list only stops to name it.
#[derive(Debug, Default)]
pub struct Links {
    made: Vec<Made>,
    order: Vec<LinkId>,
}

impl Links {
    /// The list of these links, in this order. It copies none of them.
    pub fn from_made(made: Vec<Made>) -> Self {
        let order = (0..made.len()).map(id).collect();
        Links { made, order }
    }

    /// The list as it is now.
    pub fn order(&self) -> &[LinkId] {
        &self.order
    }

    /// How long the list is.
    pub fn len(&self) -> usize {
        self.order.len()
    }

    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// The link with the call it was made for, of whichever list.
    pub fn made(&self, link: LinkId) -> Made {
        self.made[link.number() as usize]
    }

    /// The link as it is now. Take it anew after every question that may change it: a copy does not follow.
    #[inline]
    pub fn get(&self, link: LinkId) -> &Link {
        &self.made[link.number() as usize].link
    }

    /// The link to write into.
    #[inline]
    pub fn change(&mut self, link: LinkId) -> &mut Link {
        &mut self.made[link.number() as usize].link
    }

    /// The links of the list, each as it is now.
    pub fn iter(&self) -> impl ExactSizeIterator<Item = (LinkId, &Link)> + '_ {
        self.order.iter().map(|&link| (link, self.get(link)))
    }

    /// The links that were made from this number on, in the order in which they were made, whatever list names them.
    pub fn made_from(&self, number: usize) -> impl ExactSizeIterator<Item = LinkId> {
        (number..self.made.len()).map(id)
    }

    /// Makes a link that is in no list yet.
    pub fn keep(&mut self, link: Link, call: Option<CallRef>) -> LinkId {
        self.made.push(Made { link, call });
        id(self.made.len() - 1)
    }

    /// Makes a link that no row stands behind, at the end of the list.
    pub fn add(&mut self, link: Link) -> LinkId {
        self.add_made(Made { link, call: None })
    }

    /// Makes a link for a call, at the end of the list (`links.push(madeBy(…))`).
    pub fn add_made(&mut self, Made { link, call }: Made) -> LinkId {
        let link = self.keep(link, call);
        self.order.push(link);
        link
    }

    /// Puts a link that is made at the end of the list.
    pub fn push(&mut self, link: LinkId) {
        self.order.push(link);
    }

    /// Puts a link that is made in the place of another one (`links[at] = …`).
    pub fn put(&mut self, at: usize, link: LinkId) {
        self.order[at] = link;
    }

    /// Leaves out of the list what the test does not keep.
    pub fn retain(&mut self, mut keeps: impl FnMut(LinkId, &Link) -> bool) {
        let made = &self.made;
        self.order.retain(|&link| keeps(link, &made[link.number() as usize].link));
    }

    /// Makes this the list, and gives the one before it: for a step that works on some of the links alone, and for one that
    /// makes a new list of them. Who only borrows it puts the old one back.
    pub fn replace(&mut self, order: Vec<LinkId>) -> Vec<LinkId> {
        std::mem::replace(&mut self.order, order)
    }

    /// The row of the call that a link was made for. None where another step made it, and for a link that the call added for
    /// another one (the `store.find` of `store.find(club).ifPresent(…)`), whose name or line is not the call's.
    // port: src/core/symbol-linker.ts#callMadeFor@4c86e2a029cc
    pub(crate) fn call_made_for(&self, cx: Cx, link: LinkId) -> Option<Id<CallInfo>> {
        let Made { link, call } = self.made(link);
        let row = call?.of(cx.run)?;
        let call = row.of(cx.run.model());
        (call.line == link.source_line && link.call_name == call.name.into()).then_some(row)
    }
}

fn id(number: usize) -> LinkId {
    let number = u32::try_from(number + 1).ok().and_then(NonZeroU32::new);
    LinkId(number.expect("fewer links than numbers"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, function, functions, list, with_run, Given};
    use model::recording::Caller;

    #[test]
    fn what_is_written_into_a_link_stands_in_every_list_and_not_in_a_copy() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let made = |line| Made { link: Link { source_line: line, ..Link::blank(cx.file_of("src/club.ts")) }, call: None };
            let mut links = Links::from_made(vec![made(1), made(2)]);
            let [first, second] = links.order()[..] else { panic!("two links") };
            let copy = links.keep(*links.get(second), None);
            let all = links.replace(vec![second, copy]);
            links.change(second).overload = true;
            assert_eq!((links.get(second).overload, links.get(copy).overload), (true, false));
            links.replace(all);
            assert_eq!(links.made_from(1).collect::<Vec<_>>(), [second, copy]);
            links.put(0, copy);
            links.retain(|link, _| link != second);
            links.push(first);
            assert_eq!(links.iter().map(|(link, of)| (link.number(), of.source_line)).collect::<Vec<_>>(), [(2, 2), (0, 1)]);
        });
    }

    #[test]
    fn a_set_keeps_the_order_of_what_came() {
        let mut set = LinkSet::default();
        [2, 0, 2, 1].into_iter().for_each(|number| set.insert(id(number)));
        assert_eq!(set.iter().map(LinkId::number).collect::<Vec<_>>(), [2, 0, 1]);
        assert!(set.contains(id(1)) && !set.contains(id(3)));
    }

    #[test]
    fn a_link_that_a_call_adds_for_another_one_has_no_call() {
        let play = functions(&[function("play", [1, 9], &list("calls", &[call("wash", 2, "")]))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let file = cx.file_of("src/club.ts");
            let row = Some(CallRef { file, caller: Caller::Function(0), number: 0 });
            let own = Link { source_line: 2, call_name: cx.name("wash"), ..Link::blank(file) };
            let beside = Link { call_name: cx.name("rest"), ..own };
            let mut links = Links::default();
            let of = [(own, row), (beside, row), (Link { source_line: 3, ..own }, row), (own, None)].map(|(link, call)| links.add_made(Made { link, call }));
            assert_eq!(of.map(|link| links.call_made_for(cx, link).is_some()), [true, false, false, false]);
        });
    }
}
