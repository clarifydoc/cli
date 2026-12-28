//! One row for each caller, callee and name: the end of `linkFiles` (`src/core/symbol-linker.ts`, from line 957 on).

use super::call_columns::{state_call_columns, CallOfRow};
use super::callers::{CallKey, Callers, Held, Row};
use super::folded::{fold_into, rank_of, same_overload};
use crate::tail::{LinkId, Tail};
use crate::{Link, Res};
use link_api::{is_said, NumberMap, NumberSet, Text};
use model::SymbolLinkStrategy;

/// A link of the list and what the dedupe asks of it.
struct Asked {
    link: LinkId,
    /// The line of its target is part of what it is.
    pinned: bool,
    call: CallKey,
    held: Option<Held>,
}

/// Leaves one link for each caller, target and name, the one that is held for the surest: what is read from the source wins over
/// a rule that happened to answer first. It closes the type parameters of the targets that stay.
pub(in crate::tail) fn rows(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let callers = Callers::new(cx, &tail.links);
    let (asked, own) = asked_rows(tail, &callers)?;
    let mut folding = Folding { tail, callers, seen: NumberMap::default(), rows: Vec::new(), settled: NumberMap::default(), calls: Vec::new() };
    let mut repeats: Vec<(LinkId, CallKey)> = Vec::new();
    for row in &asked {
        match row.held {
            Some(Held { row: Row::Repeat, .. }) if own.contains(&(row.call, None)) => repeats.push((row.link, row.call)),
            Some(Held { row: Row::Guess, id }) if own.contains(&(row.call, Some(id))) => {}
            _ => folding.fold(row),
        }
    }
    let Folding { tail, rows, settled, calls, .. } = folding;
    for (link, call) in repeats {
        // A settled row of the call is there: who holds it was asked before the rows were folded.
        let Some(at) = settled.get(&call) else { continue };
        fold_into(&mut tail.links, &cx.caches.calls, rows[*at as usize], link);
    }
    tail.links.replace(rows);
    state_call_columns(cx, &mut tail.links, &calls);
    super::type_arguments::annotate_type_arguments(cx, &mut tail.links)
}

/// The rows of the settled calls, of each the call alone and with the overload that makes it.
type OwnRows = NumberSet<(CallKey, Option<Text>)>;

/// Which overload holds each link is known before the rows are folded: a row of its own stands for the links that repeat it.
fn asked_rows(tail: &mut Tail, callers: &Callers) -> Res<(Vec<Asked>, OwnRows)> {
    let cx = tail.cx;
    let texts = &cx.run.texts;
    let mut asked = Vec::with_capacity(tail.links.len());
    let mut own = OwnRows::default();
    for at in tail.links.order().to_vec() {
        let link = *tail.links.get(at);
        if cx.delegates_to_itself(&link) {
            continue;
        }
        let twin = callers.caller_twin(&link);
        // A column says which function of the name on the line; it is no part of the key where the line starts only one.
        if link.target_column.is_some() && link.target_file == link.source_file && !callers.shares_target_line(&link) {
            tail.links.change(at).target_column = None;
        }
        let link = tail.links.get(at);
        // The method of a trait and the member of an instance that its companion builds spell one name: the fan-out between them
        // is no recursion.
        let onto_namesake = link.strategy == SymbolLinkStrategy::InterfaceFanout
            && link.declared
            && (link.source_file, link.source_symbol) == (link.target_file, link.target_symbol);
        let held = match twin {
            Some(id) => Some(Held { id, row: Row::Own }),
            None if onto_namesake => Some(Held { id: texts.keep(&format!("{}@{}", texts.get(link.source_symbol), link.source_line)), row: Row::Own }),
            None => callers.overload_caller(&tail.links, &tail.overloaded, at)?,
        };
        let pinned = tail.overloaded.contains(at)
            || link.overload
            || callers.reaches_twin(link)
            || callers.counted_class(link.target_file, link.target_symbol, link.target_line).is_some();
        let call = callers.call_key(link, pinned);
        if let Some(held) = held.filter(|held| twin.is_none() && !onto_namesake && held.row == Row::Own) {
            own.insert((call, None));
            own.insert((call, Some(held.id)));
        }
        asked.push(Asked { link: at, pinned, call, held });
    }
    Ok((asked, own))
}

/// The rows as they are made.
struct Folding<'t, 'r, 'm> {
    tail: &'t mut Tail<'r, 'm>,
    callers: Callers<'r, 'm>,
    /// The row of a call and the overload that makes it.
    seen: NumberMap<(CallKey, Option<Text>), u32>,
    rows: Vec<LinkId>,
    /// The first row of its own that a call has.
    settled: NumberMap<CallKey, u32>,
    /// The calls that the rows stand for, where the pass over the overloads read the call of a row.
    calls: Vec<CallOfRow>,
}

impl Folding<'_, '_, '_> {
    fn fold(&mut self, &Asked { link: at, pinned, call, held }: &Asked) {
        let cx = self.tail.cx;
        let twin = held.filter(|held| held.row == Row::Own).map(|held| held.id);
        if pinned {
            self.tail.links.change(at).mark_overload();
        }
        let next = self.rows.len() as u32;
        let row = *self.seen.entry((call, twin)).or_insert(next);
        let made = if self.tail.overloaded.contains(at) { self.tail.links.call_made_for(cx, at) } else { None };
        if let Some(column) = made.and_then(|made| made.of(cx.run.model()).column) {
            self.calls.push(CallOfRow { row, line: self.tail.links.get(at).source_line, column: column.get() });
        }
        if row == next {
            if twin.is_some() {
                self.settled.entry(call).or_insert(row);
            }
            self.rows.push(at);
            // The analyzer dedupes again after later passes: the links carry their twin caller to those keys.
            self.mark_twin(at, twin);
            return;
        }
        let existing = self.rows[row as usize];
        let kept = self.kept_of(existing, at);
        if kept != existing {
            let own = if kept == at { None } else { self.callers.caller_twin(self.tail.links.get(kept)) };
            self.mark_twin(kept, own.or(twin));
        }
        if held.is_some() {
            for folded in [existing, at] {
                fold_into(&mut self.tail.links, &cx.caches.calls, kept, folded);
            }
        }
        if !same_overload(self.tail.links.get(existing), self.tail.links.get(at)) {
            self.tail.links.change(kept).chosen = false;
        }
        self.rows[row as usize] = kept;
    }

    /// Marks a link whose caller is one of several functions of a name in its file, or a member of one of several classes of a
    /// name, by the final id of the one and the key of the other.
    // port: src/core/symbol-dedup.ts#markTwinCaller@eac96a56effa
    fn mark_twin(&mut self, at: LinkId, twin: Option<Text>) {
        let texts = &self.tail.cx.run.texts;
        let link = self.tail.links.get(at);
        let counted = self.callers.counted_class(link.source_file, link.source_symbol, link.source_line);
        let counted = counted.map(|key| texts.keep(&format!("{}^{}", twin.map_or("", |twin| texts.get(twin)), texts.get(key))));
        if let Some(caller) = counted.or(twin) {
            self.tail.links.change(at).twin = Some(caller);
        }
    }

    /// The link that stands for both: the surer one, at the earliest line that either gave it.
    fn kept_of(&mut self, existing: LinkId, at: LinkId) -> LinkId {
        let (known, link) = (self.tail.links.get(existing), self.tail.links.get(at));
        let by_macro = |link: &Link| is_said(link.via_macro);
        // On a tie, a line that spells the call beats the use of a macro whose body makes it.
        let same_kind = by_macro(known) == by_macro(link);
        let is_surer = if rank_of(link) == rank_of(known) && !same_kind { !by_macro(link) } else { rank_of(link) > rank_of(known) };
        let winner = if is_surer { at } else { existing };
        // One link for each caller and name. Two passes list one name in no fixed order, so the line is the earliest of both,
        // whichever is kept, but never one of the other kind: the use of a macro does not spell the call.
        let earliest = known.source_line.min(link.source_line);
        let copied = *self.tail.links.get(winner);
        if !same_kind || copied.source_line == earliest {
            return winner;
        }
        self.tail.links.keep(Link { source_line: earliest, ..copied }, None)
    }
}
