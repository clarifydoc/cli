//! The columns of the calls that a row stands for, where its line holds a call of the name to another target.

use super::folded::{CallNames, LinkKey};
use crate::tail::{LinkId, Links};
use crate::Cx;
use link_api::{NumberTable, Text};
use model::FileId;

/// A call that a row stands for.
#[derive(Clone, Copy)]
pub(super) struct CallOfRow {
    /// Which row of the list.
    pub(super) row: u32,
    pub(super) line: u32,
    pub(super) column: u32,
}

/// States the columns on each row whose line holds a call of its caller and name that a row of another target stands for.
/// Names and rows are compared as the dedupe behind this one does (`v?.note` is `v!!.note`), which joins the columns of the
/// rows that it merges.
// port: src/core/symbol-linker.ts#stateCallColumns@be14c103c43e
pub(super) fn state_call_columns(cx: Cx, links: &mut Links, calls: &[CallOfRow]) {
    let texts = &cx.run.texts;
    let mut names = CallNames::default();
    // The calls of one caller and name on one line; only two of them can stand in rows of two targets.
    let mut lines: NumberTable<(FileId, Text, Text, u32), Vec<(LinkId, u32)>> = NumberTable::default();
    for call in calls {
        let id = links.order()[call.row as usize];
        let link = links.get(id);
        let key = (link.source_file, link.source_symbol, names.compared(texts, link.call_name), call.line);
        lines.get_or_set(key, Vec::new).push((id, call.column));
    }
    for ((_, _, _, line), calls) in lines.rows() {
        let every = columns(calls.iter().map(|(_, column)| *column));
        if every.len() < 2 {
            continue;
        }
        let keys: Vec<LinkKey> = calls.iter().map(|(link, _)| LinkKey::of(texts, &mut names, links.get(*link))).collect();
        for (at, (link, _)) in calls.iter().enumerate() {
            let is_first = calls[..at].iter().all(|(other, _)| other != link);
            if !is_first || links.get(*link).source_line != *line {
                continue;
            }
            let of_target = columns(calls.iter().zip(&keys).filter(|(_, key)| **key == keys[at]).map(|((_, column), _)| *column));
            if of_target.len() != every.len() {
                let own = columns(calls.iter().filter(|(other, _)| other == link).map(|(_, column)| *column));
                links.change(*link).call_columns = Some(cx.caches.calls.keep_columns(&own));
            }
        }
    }
}

/// Each column once, in their order.
pub(super) fn columns(of: impl Iterator<Item = u32>) -> Vec<u32> {
    let mut all: Vec<u32> = of.collect();
    all.sort_unstable();
    all.dedup();
    all
}
