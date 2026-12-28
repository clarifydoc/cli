//! Which overload a call means (`pickOverloads`).
use super::{LinkId, LinkSet, Links, Tail};
use crate::dump::{Answer, Params};
use crate::{Cx, Res};

pub struct Ties(pub Vec<(LinkId, Vec<u32>)>);

pub struct OverloadQuestions<'a, 'r, 'm> {
    cx: Cx<'r, 'm>,
    links: &'a mut Links,
}
impl<'a, 'r, 'm> OverloadQuestions<'a, 'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>, links: &'a mut Links) -> Res<Self> {
        Ok(Self { cx, links })
    }
    pub fn ask(&mut self, _name: &str, _asked: Params<'r, 'm>, _answer: &mut Answer<'r, 'm>) -> Option<Res<()>> {
        None
    }
}
pub fn pick_overloads(cx: Cx, links: &mut Links, ties: Option<&mut Ties>) -> Res<LinkSet> {
    unwritten!("pickOverloads", 2535; cx, links, ties)
}
pub(super) fn overloads_picked(tail: &mut Tail) -> Res<()> {
    tail.overloaded = pick_overloads(tail.cx, &mut tail.links, None)?;
    Ok(())
}
