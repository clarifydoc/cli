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

/// A line with calls: the file and the function that make them, their name as it is compared, and the line.
type LineOfName = (FileId, Text, Text, u32);

/// States the columns on each row whose line holds a call of its caller and name that a row of another target stands for.
/// Names and rows are compared as the dedupe behind this one does (`v?.note` is `v!!.note`), which joins the columns of the
/// rows that it merges.
// port: src/core/symbol-linker.ts#stateCallColumns@be14c103c43e
pub(super) fn state_call_columns(cx: Cx, links: &mut Links, calls: &[CallOfRow]) {
    let texts = &cx.run.texts;
    let mut names = CallNames::default();
    // The calls of one caller and name on one line; only two of them can stand in rows of two targets.
    let mut lines: NumberTable<LineOfName, Vec<(LinkId, u32)>> = NumberTable::default();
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Made;
    use crate::tests::{with_run, Given};
    use crate::Link;

    /// The columns that each row states. A row is its caller, its name, its line and the line of its target; a call the number of
    /// its row, its line and its column.
    fn stated(rows: &[(&str, &str, u32, u32)], calls: &[(u32, u32, u32)]) -> Vec<Option<Vec<u32>>> {
        with_run(Given { files: &[("club.go", "")], ..Given::default() }, |cx| {
            let made = rows.iter().map(|(caller, name, line, target_line)| Link {
                source_symbol: cx.name(caller),
                call_name: cx.name(name),
                source_line: *line,
                target_line: *target_line,
                overload: true,
                ..Link::blank(cx.file_of("club.go"))
            });
            let mut links = Links::from_made(made.map(|link| Made { link, call: None }).collect());
            let calls: Vec<CallOfRow> = calls.iter().map(|&(row, line, column)| CallOfRow { row, line, column }).collect();
            state_call_columns(cx, &mut links, &calls);
            links.iter().map(|(_, link)| link.call_columns.map(|of| cx.caches.calls.columns_of(of).to_vec())).collect()
        })
    }

    #[test]
    fn two_targets_of_one_line_state_the_columns_of_their_calls() {
        let rows = [("play", "kit.wash", 5, 1), ("play", "kit?.wash", 5, 2)];
        assert_eq!(stated(&rows, &[(0, 5, 30), (1, 5, 20), (0, 5, 10), (0, 5, 30)]), [Some(vec![10, 30]), Some(vec![20])]);
        assert_eq!(stated(&rows, &[(0, 5, 10), (1, 5, 10)]), [None, None], "one place");
        assert_eq!(stated(&rows, &[(0, 5, 10), (1, 6, 20)]), [None, None], "two lines");
    }

    #[test]
    fn another_caller_or_name_is_no_call_of_the_line() {
        assert_eq!(stated(&[("play", "wash", 5, 1), ("rest", "wash", 5, 2)], &[(0, 5, 10), (1, 5, 20)]), [None, None]);
        assert_eq!(stated(&[("play", "wash", 5, 1), ("play", "dry", 5, 2)], &[(0, 5, 10), (1, 5, 20)]), [None, None]);
    }

    #[test]
    fn a_row_that_every_call_reaches_states_nothing() {
        let rows = [("play", "kit.wash", 5, 1), ("play", "kit?.wash", 5, 1)];
        assert_eq!(stated(&rows, &[(0, 5, 10), (1, 5, 20)]), [None, None], "two spellings of one target");
        assert_eq!(stated(&rows, &[(0, 5, 10), (0, 5, 20)]), [None, None]);
    }

    #[test]
    fn a_row_states_no_column_of_another_line() {
        let rows = [("play", "kit.wash", 4, 1), ("play", "kit.wash", 5, 2)];
        assert_eq!(stated(&rows, &[(0, 5, 10), (1, 5, 20)]), [None, Some(vec![20])]);
    }
}
