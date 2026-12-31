//! The links that differ only in how a name is spelled (`dedupSymbolLinks` of `src/core/symbol-dedup.ts`).

use super::call_columns::columns;
use super::folded::{fold_into, rank_of, same_overload, CallNames, LinkKey};
use crate::calls::Usage;
use crate::tail::{LinkId, Links, Tail};
use crate::{Calls, Cx, Link, Res};
use link_api::{is_said, NumberMap};

/// Folds the links that differ only in how a name is spelled, the pending ones behind those of the list.
pub(in crate::tail) fn merged(tail: &mut Tail) -> Res<()> {
    tail.pending_ids = folded_behind(tail);
    Ok(())
}

/// The same for the links that the dispatch resolvers found.
pub(in crate::tail) fn appended(tail: &mut Tail) -> Res<()> {
    folded_behind(tail);
    Ok(())
}

/// The same for links that come behind the linker.
pub fn folded_links(cx: Cx, made: impl Iterator<Item = Link>) -> Vec<Link> {
    let mut links = Links::default();
    let ids: Vec<LinkId> = made.map(|link| links.keep(link, None)).collect();
    fold(cx, &mut links, ids).into_iter().map(|link| *links.get(link)).collect()
}

/// Folds the links of the list and, behind them, those of [`Tail::pending`], and says which links those are now.
fn folded_behind(tail: &mut Tail) -> Vec<LinkId> {
    let pending = std::mem::take(&mut tail.pending);
    let pending = tail.list(pending);
    let list = tail.links.replace(Vec::new());
    let rows = fold(tail.cx, &mut tail.links, list.into_iter().chain(pending.iter().copied()));
    tail.links.replace(rows);
    pending
}

/// One link for those that are one row, at the place where the first of them was seen.
// port: src/core/symbol-dedup.ts#dedupSymbolLinks@185422dab8a7
// port: src/core/symbol-dedup.ts#dedupSymbolLinksAppend@11074e97d68c
// port: src/core/symbol-dedup.ts#remembered@322067d2d3d3
// port: src/core/symbol-dedup.ts#dedupInto@01fc8920effb
fn fold(cx: Cx, links: &mut Links, list: impl IntoIterator<Item = LinkId>) -> Vec<LinkId> {
    let (texts, calls) = (&cx.run.texts, &cx.caches.calls);
    let list = list.into_iter();
    let mut names = CallNames::default();
    let mut seen: NumberMap<LinkKey, u32> = NumberMap::default();
    let mut rows: Vec<LinkId> = Vec::with_capacity(list.size_hint().0);
    for link in list {
        let next = rows.len() as u32;
        let row = *seen.entry(LinkKey::of(texts, &mut names, links.get(link))).or_insert(next);
        if row == next {
            rows.push(link);
        } else {
            let row = &mut rows[row as usize];
            *row = joined(links, calls, *row, link);
        }
    }
    rows
}

/// The link that stands for both.
fn joined(links: &mut Links, calls: &Calls, existing: LinkId, link: LinkId) -> LinkId {
    let (known, new) = (*links.get(existing), *links.get(link));
    let mut kept = if is_better(&known, &new) { link } else { existing };
    let folded = if kept == link { existing } else { link };
    let copy = |links: &mut Links, kept: LinkId, change: &dyn Fn(Link) -> Link| links.keep(change(*links.get(kept)), None);
    // One line's calls stand in the one row left (`v!!.note(kit)` and `v?.note(kit)`).
    if let (Some(one), Some(other), Some(own)) = (known.call_columns, new.call_columns, links.get(kept).call_columns) {
        let both = columns([one, other].iter().flat_map(|columns| calls.columns_of(*columns).to_vec()));
        if known.source_line == new.source_line && both.len() > calls.columns_of(own).len() {
            let both = calls.keep_columns(&both);
            kept = copy(links, kept, &|kept| Link { call_columns: Some(both), ..kept });
        }
    }
    // The edge returns to the binding sites of both, and to any entry where one of them states none.
    if known.via_usage.is_some() || new.via_usage.is_some() {
        let both = known.via_usage.zip(new.via_usage);
        let via_usage = both.map(|(one, other)| calls.keep_usages(merge_usages(&calls.usages_of(one), &calls.usages_of(other)).into()));
        kept = copy(links, kept, &|kept| Link { via_usage, ..kept });
    }
    fold_into(links, calls, kept, folded);
    if links.get(kept).chosen && !same_overload(&known, &new) {
        kept = copy(links, kept, &|kept| Link { chosen: false, ..kept });
    }
    kept
}

/// Whether the new one of two links is kept. On a tie a line that spells the call beats the use of a macro whose body makes
/// it, for the line of a row is read as the place of its call; then the earliest line, so that a report shows the first one.
fn is_better(known: &Link, new: &Link) -> bool {
    if rank_of(known) != rank_of(new) {
        return rank_of(new) > rank_of(known);
    }
    let by_macro = is_said(new.via_macro);
    if is_said(known.via_macro) == by_macro {
        new.source_line < known.source_line
    } else {
        !by_macro
    }
}

/// Both lists of binding sites, each once, in order. Two are one where they are the same tag, reached through the same sites.
// port: src/core/symbol-dedup.ts#mergeUsages@b319def9e6f0
// port: src/core/symbol-dedup.ts#sameUsage@425f26cdeda3
fn merge_usages(one: &[Usage], other: &[Usage]) -> Vec<Usage> {
    let mut all = one.to_vec();
    for usage in other {
        crate::groups::add_once(&mut all, usage.clone());
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Made;
    use crate::tests::{with_run, Given};
    use crate::Cx;
    use model::{Confidence, Num};

    const ONE_FILE: &[(&str, &str)] = &[("club.go", "")];

    /// The rows that stay of these links, the pending ones behind them.
    fn rows_of<T>(make: impl FnOnce(Cx, Link) -> [Vec<Link>; 2], show: impl Fn(Cx, &Link) -> T) -> Vec<T> {
        with_run(Given { files: ONE_FILE, ..Given::default() }, |cx| {
            let made = |links: Vec<Link>| links.into_iter().map(|link| Made { link, call: None }).collect::<Vec<_>>();
            let [links, pending] = make(cx, Link { source_line: 5, call_name: cx.name("kit.wash"), ..Link::blank(cx.file_of("club.go")) });
            let mut tail = Tail::new(cx, Links::from_made(made(links)));
            tail.pending = made(pending);
            merged(&mut tail).unwrap();
            assert!(tail.pending.is_empty());
            tail.links.iter().map(|(_, link)| show(cx, link)).collect()
        })
    }

    fn sure(confidence: Confidence, link: Link) -> Link {
        Link { confidence: Some(confidence), ..link }
    }

    #[test]
    fn a_row_stays_where_it_was_seen_first() {
        let make = |cx: Cx, link: Link| {
            let spelled = |name: &str, line| Link { call_name: cx.name(name), source_line: line, ..link };
            [vec![spelled("kit.wash", 5), spelled("kit.dry", 6)], vec![spelled("kit?.wash", 3), spelled("rest", 9), spelled("kit.DRY", 7)]]
        };
        assert_eq!(
            rows_of(make, |cx, link| (cx.run.texts.get(link.call_name).to_string(), link.source_line)),
            [("kit?.wash".to_string(), 3), ("kit.dry".to_string(), 6), ("rest".to_string(), 9)]
        );
    }

    #[test]
    fn the_surer_one_is_kept_then_the_one_that_spells_the_call_then_the_first() {
        with_run(Given { files: ONE_FILE, ..Given::default() }, |cx| {
            let plain = sure(Confidence::Extracted, Link { source_line: 5, ..Link::blank(cx.file_of("club.go")) });
            let by_macro = Link { via_macro: Some(cx.name("WASH")), ..plain };
            let unsure = Link { source_line: 1, ..sure(Confidence::Inferred, plain) };
            assert!(is_better(&unsure, &plain) && !is_better(&plain, &unsure));
            assert!(is_better(&Link { source_line: 1, ..by_macro }, &plain) && !is_better(&plain, &Link { source_line: 1, ..by_macro }));
            for kind in [plain, by_macro] {
                assert!(is_better(&kind, &Link { source_line: 4, ..kind }) && !is_better(&kind, &kind));
            }
        });
    }

    #[test]
    fn the_columns_of_one_line_stand_in_the_row_that_is_left() {
        let columns = |lines: [u32; 2], columns: [&[u32]; 2]| {
            let make = |cx: Cx, link: Link| {
                let row = |at: usize| Link {
                    source_line: lines[at],
                    call_columns: (!columns[at].is_empty()).then(|| cx.caches.calls.keep_columns(columns[at])),
                    ..link
                };
                [vec![row(0), row(1)], vec![]]
            };
            rows_of(make, |cx, link| link.call_columns.map(|of| cx.caches.calls.columns_of(of).to_vec())).pop().unwrap()
        };
        assert_eq!(columns([5, 5], [&[20], &[7, 20]]), Some(vec![7, 20]));
        assert_eq!(columns([5, 6], [&[20], &[7]]), Some(vec![20]), "of another line");
        assert_eq!(columns([5, 5], [&[20], &[]]), Some(vec![20]));
        assert_eq!(columns([5, 5], [&[], &[7]]), None);
    }

    #[test]
    fn the_row_goes_back_to_the_places_of_both() {
        let places = |one: &[u32], other: &[u32]| {
            let make = |cx: Cx, link: Link| {
                let usage = |line: &u32| Usage { file: link.source_file, line: *line, through: vec![(link.source_file, 1)] };
                let row =
                    |lines: &[u32]| Link { via_usage: (!lines.is_empty()).then(|| cx.caches.calls.keep_usages(lines.iter().map(usage).collect())), ..link };
                [vec![row(one)], vec![row(other)]]
            };
            let shown = rows_of(make, |cx, link| Some(cx.caches.calls.usages_of(link.via_usage?).iter().map(|usage| usage.line).collect::<Vec<_>>()));
            shown.into_iter().next().unwrap()
        };
        assert_eq!(places(&[4, 2], &[3, 2]), Some(vec![4, 2, 3]));
        assert_eq!([places(&[4], &[]), places(&[], &[4])], [None, None], "one of them comes from any place");
    }

    #[test]
    fn two_usages_are_one_by_their_whole_way() {
        with_run(Given { files: ONE_FILE, ..Given::default() }, |cx| {
            let usage =
                |through: &[u32]| Usage { file: cx.file_of("club.go"), line: 1, through: through.iter().map(|line| (cx.file_of("club.go"), *line)).collect() };
            assert_eq!(merge_usages(&[usage(&[1, 2])], &[usage(&[1]), usage(&[1, 2]), usage(&[1, 3])]).len(), 3);
        });
    }

    #[test]
    fn a_folded_link_leaves_its_place_and_an_unsure_overload_its_mark() {
        let chosen = |mark: fn(Link) -> Link| {
            rows_of(
                |_, link| [vec![Link { chosen: true, ..link }], vec![mark(Link { source_line: 8, ..link })]],
                |cx, link| (link.chosen, cx.caches.calls.also_at_of(link.also_at.unwrap()).iter().map(|also| also.line).collect::<Vec<_>>()),
            )
        };
        assert_eq!(chosen(|link| link), [(false, vec![8])]);
        assert_eq!(chosen(|link| Link { chosen: true, ..link }), [(true, vec![8])]);
        assert_eq!(chosen(|link| Link { overloads_fit: Num::new(2), ..link }), [(true, vec![8])]);
    }
}
