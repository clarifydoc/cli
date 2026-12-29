//! What the groups say of small projects.

mod closures;
mod keys;
mod making;
mod sites;
mod type_names;

use super::super::{Line, LinkId, OverloadId, Picking, ProjectGroups};
use crate::tail::links::Links;
use crate::tests::{with_run, Given, TYPE_KEYS};
use crate::{CallRef, Link};
use link_api::Hooks;
use model::recording::Caller;

pub(in crate::tail::overloads) const HOOKS: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };

/// Asks about the groups of the files.
pub(in crate::tail::overloads) fn picking<T>(given: Given, ask: impl FnOnce(&Picking) -> T) -> T {
    with_run(given, |cx| {
        let mut links = Links::default();
        let picking = Picking::new(cx, &mut links, &ProjectGroups::default(), false).unwrap();
        ask(&picking)
    })
}

/// The files of a language whose plugin states this of its calls, in which two types are the same where they are written so.
pub(in crate::tail::overloads) fn stating<'a>(loaded: &'a str, files: &'a [(&'a str, &'a str)]) -> Given<'a> {
    Given { hooks: &HOOKS, loaded, files, ..Given::default() }
}

/// The lines of the group, `+2:7` for one that stands past every line. Empty where there is none.
pub(in crate::tail::overloads) fn group(picking: &Picking, path: &str, symbol: &str) -> Vec<String> {
    let cx = picking.cx;
    let group = picking.group(cx.file_of(path), cx.name(symbol));
    group.iter().flat_map(|group| group.iter()).map(|overload| line_of(picking, *overload)).collect()
}

pub(in crate::tail::overloads) fn line_of(picking: &Picking, overload: OverloadId) -> String {
    match picking.overload(overload).line {
        Line { past: 0, line } => line.to_string(),
        Line { past, line } => format!("+{past}:{line}"),
    }
}

/// The overload of the group on the line.
pub(in crate::tail::overloads) fn overload(picking: &Picking, symbol: &str, line: u32) -> OverloadId {
    let cx = picking.cx;
    let file = cx.run.files()[0].file_path;
    let group = picking.group(file, cx.name(symbol)).expect("a group of the name");
    picking.on_line(&group, Line::of(line)).expect("an overload on the line")
}

/// A link of the first file with the call of its function number `function`, which is the call number `call` of that.
pub(in crate::tail::overloads) fn link_of(picking: &Picking, function: u32, call: u32) -> LinkId {
    let cx = picking.cx;
    let model = cx.run.model();
    let file = &cx.run.files()[0];
    let row = &file.functions.of(model)[function as usize].calls.of(model)[call as usize];
    let link = Link { source_line: row.line, call_name: row.name.into(), ..Link::blank(file.file_path) };
    let made = CallRef { file: file.file_path, caller: Caller::Function(function), number: call };
    picking.links.borrow_mut().keep(link, Some(made))
}

/// A link of the first file that knows no call of its own.
pub(in crate::tail::overloads) fn link_on(picking: &Picking, line: u32, name: &str) -> LinkId {
    let cx = picking.cx;
    let link = Link { source_line: line, call_name: cx.name(name), ..Link::blank(cx.run.files()[0].file_path) };
    picking.links.borrow_mut().keep(link, None)
}
