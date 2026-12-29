//! The visit of single links, each onto a group that the files of the test declare. Where the arguments choose is tested beside
//! the choice.

mod climb;
mod close;
mod parts;
mod place;
mod reach;
mod scopes;
mod settle;

use super::*;
use crate::classes::Hit;
use crate::tail::{Links, ProjectGroups};
use crate::tests::{link_shown, with_run, Given};
use crate::Cx;
use link_api::Hooks;
use model::SymbolLinkStrategy::{self, Direct};

/// A file, a symbol in it and a line.
type At<'a> = (&'a str, &'a str, u32);

/// A link of a call, sure and direct unless it says otherwise.
#[derive(Clone, Copy)]
struct Row<'a> {
    from: At<'a>,
    name: &'a str,
    to: At<'a>,
    strategy: SymbolLinkStrategy,
    change: fn(&mut Link),
}

fn row<'a>(from: At<'a>, name: &'a str, to: At<'a>) -> Row<'a> {
    Row { from, name, to, strategy: Direct, change: |_| () }
}

impl Row<'_> {
    fn by(self, strategy: SymbolLinkStrategy) -> Self {
        Row { strategy, ..self }
    }

    fn with(self, change: fn(&mut Link)) -> Self {
        Row { change, ..self }
    }

    fn made(&self, cx: Cx) -> Link {
        let (file, symbol, line) = self.from;
        let target = Hit { file: cx.file_of(self.to.0), symbol: cx.name(self.to.1), line: self.to.2 };
        let mut link = Link::between((cx.file_of(file), cx.name(symbol), line), cx.name(self.name), target);
        if self.strategy != Direct {
            link = link.by(self.strategy);
        }
        (self.change)(&mut link);
        link
    }
}

fn listed(cx: Cx, rows: &[Row]) -> (Links, Vec<LinkId>) {
    let mut links = Links::default();
    let ids: Vec<LinkId> = rows.iter().map(|row| links.keep(row.made(cx), None)).collect();
    links.replace(ids.clone());
    (links, ids)
}

/// Java files, whose language says this of its calls.
fn java<'a>(calls: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language: "java", loaded: calls, files, ..Given::default() }
}

/// Swift files: a call is held against the labels of the parameters.
fn swift<'a>(files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { language: "swift", hooks: &Hooks::NONE, stated: r#""bindingLabels":true"#, loaded: r#""calls":{}"#, files, ..Given::default() }
}

/// Asks about these links while they are visited.
fn asked<T>(given: Given, rows: &[Row], ask: impl FnOnce(&Picking, &[LinkId]) -> T) -> T {
    with_run(given, |cx| {
        let (mut links, ids) = listed(cx, rows);
        let picking = Picking::new(cx, &mut links, &ProjectGroups::default(), true).unwrap();
        ask(&picking, &ids)
    })
}

/// Where a link rests, by which rule if not directly, and what is known of its overload.
fn rest_of(cx: Cx, link: &Link) -> String {
    let rule = if link.strategy == Direct { String::new() } else { format!(" {:?}", link.strategy) };
    let of = link.overloads_fit.map_or(String::new(), |count| format!(" of {}", count.get()));
    let more = [(link.chosen, " chosen"), (link.navigational, " joined")].map(|(is, name)| if is { name } else { "" }).concat();
    format!("{}{rule}{of}{more}", link_shown(cx.run, link))
}

/// The same of a link that is being visited, with what the pass keeps of it.
fn rest(picking: &Picking, link: LinkId) -> String {
    let marks = [(picking.picks.touched.borrow().contains(link), " touched"), (picking.picks.unfit.borrow().contains(link), " unfit")];
    rest_of(picking.cx, &picking.link(link)) + &marks.map(|(is, name)| if is { name } else { "" }).concat()
}

/// Where the links are after the whole pass; one that left the list is not there.
fn rests(given: Given, rows: &[Row]) -> Vec<String> {
    with_run(given, |cx| {
        let (mut links, _) = listed(cx, rows);
        super::super::pick_overloads(cx, &mut links, &ProjectGroups::default(), None).unwrap();
        links.iter().map(|(_, link)| rest_of(cx, link)).collect()
    })
}

/// The lines of the overloads.
fn lines_of(picking: &Picking, list: &[OverloadId]) -> Vec<u32> {
    list.iter().map(|overload| picking.overload(*overload).line.line).collect()
}

fn group_of(picking: &Picking, link: LinkId) -> Group {
    picking.overloads_at(link).expect("a group of the test")
}
