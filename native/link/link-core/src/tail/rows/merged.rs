//! The links that differ only in how a name is spelled (`dedupSymbolLinks` of `src/core/symbol-dedup.ts`).

use super::call_columns::columns;
use super::folded::{fold_into, rank_of, same_overload, CallNames, LinkKey};
use crate::calls::Usage;
use crate::tail::{LinkId, Links, Tail};
use crate::{Calls, Link, Res};
use link_api::{is_said, NumberMap};

/// Folds the links that differ only in how a name is spelled, those of [`Tail::pending`] behind the ones of the list. A row
/// keeps the place where it was seen first.
// port: src/core/symbol-dedup.ts#dedupSymbolLinks@185422dab8a7
// port: src/core/symbol-dedup.ts#dedupSymbolLinksAppend@11074e97d68c
// port: src/core/symbol-dedup.ts#remembered@322067d2d3d3
// port: src/core/symbol-dedup.ts#dedupInto@01fc8920effb
pub(in crate::tail) fn merged(tail: &mut Tail) -> Res<()> {
    let pending = std::mem::take(&mut tail.pending);
    let pending = tail.list(pending);
    let (texts, calls) = (&tail.cx.run.texts, &tail.cx.caches.calls);
    let links = &mut tail.links;
    let mut names = CallNames::default();
    let mut seen: NumberMap<LinkKey, u32> = NumberMap::default();
    let mut rows: Vec<LinkId> = Vec::with_capacity(links.len());
    for link in links.replace(Vec::new()).into_iter().chain(pending) {
        let next = rows.len() as u32;
        let row = *seen.entry(LinkKey::of(texts, &mut names, links.get(link))).or_insert(next);
        if row == next {
            rows.push(link);
        } else {
            let row = &mut rows[row as usize];
            *row = joined(links, calls, *row, link);
        }
    }
    links.replace(rows);
    Ok(())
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
