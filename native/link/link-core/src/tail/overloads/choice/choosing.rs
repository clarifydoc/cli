//! From the calls of a link to the overload that they mean.

use super::super::groups::keys::leaf_of;
use super::super::{CallSite, Choice, Line, LinkId, Overload, OverloadId, Param, Picking};
use crate::basics::arg_fit::Ranking;
use crate::basics::names::before_last;
use crate::rules::resolve::BY_RECEIVER_TYPE;
use crate::Res;
use link_api::{Text, ValueForm};
use model::{Num, SymbolLinkRelation};
use std::collections::BTreeSet;
use std::rc::Rc;

impl Choice {
    /// The same choice, whether or not an argument confirms it.
    fn chooses_like(&self, other: &Choice) -> bool {
        match (self, other) {
            (Choice::One { line, .. }, Choice::One { line: other, .. }) => line == other,
            (Choice::Tie { lines, closest, .. }, Choice::Tie { lines: other, closest: nearer, .. }) => lines == other && closest == nearer,
            _ => self == other,
        }
    }

    fn is_unconfirmed(&self) -> bool {
        matches!(self, Choice::One { unconfirmed: true, .. } | Choice::Tie { unconfirmed: true, .. })
    }

    /// The lines of what is chosen. None where that is no overload.
    fn lines(&self) -> Option<&[Line]> {
        match self {
            Choice::One { line, .. } => Some(std::slice::from_ref(line)),
            Choice::Tie { lines, .. } => Some(lines),
            Choice::None | Choice::ClassOnly { .. } => None,
        }
    }
}

impl<'m> Picking<'_, '_, 'm> {
    /// The overload that every call of the link chooses, or what is left of the list where they do not tell. None where the
    /// arguments say nothing of the target. `class_link`: the target is the class and the list its constructors.
    ///
    /// A link that knows its call chooses for that one alone. Another one stands for every call of the name on its line, so only
    /// a choice that all of them agree on is its own. Whether an argument confirms the choice is no part of it: one call that
    /// confirms it does so for the link (`choose`, symbol-linker.ts:3218).
    pub(in crate::tail::overloads) fn choose(&self, list: &[OverloadId], link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        let sites = self.sites_of_link(link)?;
        let references = self.references_at(link)?;
        let mut results = Vec::with_capacity(sites.len() + references.len());
        for site in sites.iter() {
            results.push(self.choose_at(list, &*self.route_site(site, link)?, link, class_link)?);
        }
        for site in references.iter() {
            results.push(self.choose_referenced(list, &*self.route_site(site, link)?, link, class_link)?);
        }
        let Some(first) = results.first() else { return Ok(None) };
        let is_first = |result: &Option<Choice>| match (first, result) {
            (Some(first), Some(result)) => first.chooses_like(result),
            (first, result) => first.is_none() && result.is_none(),
        };
        if results.iter().all(is_first) {
            let confirmed = results.iter().position(|result| !result.as_ref().is_some_and(Choice::is_unconfirmed));
            return Ok(results.swap_remove(confirmed.unwrap_or(0)));
        }
        // The labels of each of these calls choose one (`Part(latitude: a)` beside `Part(longitude: b)`): the link rests on what
        // the first of them means.
        let chooses_one = |result: &Option<Choice>| matches!(result, Some(Choice::One { .. }));
        if list.first().is_some_and(|first| self.overload(*first).labelled) && results.iter().all(chooses_one) {
            return Ok(results.swap_remove(0));
        }
        // Calls that choose apart while the link rests on an overload that none of them fits are a tie among what they chose.
        // Only the calls of one caller, and an overload of the group: on a line of a minified file the calls of other functions
        // choose for themselves, and a link that a scope put on a local function of the name stays there.
        let rests_on = self.line_of(link);
        let one_caller = sites.windows(2).all(|pair| (pair[0].function, pair[0].reading) == (pair[1].function, pair[1].reading));
        if !one_caller || !list.iter().any(|overload| self.overload(*overload).line == rests_on) {
            return Ok(None);
        }
        let mut lines = BTreeSet::new();
        for result in &results {
            let Some(chosen) = result.as_ref().and_then(Choice::lines) else { return Ok(None) };
            lines.extend(chosen.iter().copied());
        }
        Ok((!lines.contains(&rests_on)).then(|| Choice::tie(lines.into_iter().collect())))
    }

    /// The choice of one call. Where it is a tie of the member with those that an anonymous instance writes inside a method, a
    /// call on a receiver of a declared type chooses once more without the latter: such a call never reaches them. That counts
    /// only where it chooses one (`chooseAt`, symbol-linker.ts:4042).
    pub(super) fn choose_at(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        let first = self.choose_in(list, site, link, class_link)?;
        let is_open = |overload: &OverloadId| !self.overload(*overload).enclosed;
        if !matches!(first, Some(Choice::Tie { .. })) || list.iter().all(is_open) || !list.iter().any(is_open) {
            return Ok(first);
        }
        let by = self.link(link);
        if by.relation != SymbolLinkRelation::Reference && !BY_RECEIVER_TYPE.contains(&by.strategy) {
            return Ok(first);
        }
        let open: Vec<OverloadId> = list.iter().copied().filter(is_open).collect();
        let again = self.choose_in(&open, site, link, class_link)?;
        Ok(if matches!(again, Some(Choice::One { .. })) { again } else { first })
    }

    /// The overload that a reference to the name means (`clubs.map(this::toDto)`): the one that takes what the call it is handed
    /// to runs it with, chosen as for a call that passes those. A reference to a method of an instance through its type is handed
    /// the instance first, and one to a function with a receiver that receiver. It is a tie of all where nothing says what is
    /// handed, where that is unknown and the project declares a method of the name it is handed to, or where none takes it.
    /// Where one argument more may be handed, the overloads of both readings are tied (`chooseReferenced`,
    /// symbol-linker.ts:4057). The list is not empty.
    pub(super) fn choose_referenced(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let Some(handed) = site.call.of(model).handed(model).map(|handed| handed.of(model)) else { outside!(4058) };
        let any = || {
            let mut lines: Vec<Line> = Vec::new();
            for overload in list {
                let line = self.overload(*overload).line;
                if !lines.contains(&line) {
                    lines.push(line);
                }
            }
            Some(if lines.len() > 1 { Choice::tie(lines) } else { Choice::one(lines[0]) })
        };
        let first = self.overload(list[0]);
        let (Some(count), Some(language)) = (handed.count.map(Num::get), first.type_key) else { return Ok(any()) };
        let from = self.link(link);
        let types = if count > 0 { self.handed_types(handed, site, &from)? } else { None };
        let by = handed.by.map(Text::from).and_then(Text::said);
        if types.is_none() && by.is_some_and(|by| self.project_declares_method(by)) {
            return Ok(any());
        }
        let unknown = run.texts.keep("?");
        let calling = run.language_of(from.source_file);
        let form_of = run.ask(calling).calls().map_or(Ok(None), |calls| calls.value_form())?;
        let mut keys = Vec::new();
        for of in types.iter().flatten() {
            keys.push(match of {
                None => unknown,
                // A box is handed as one.
                Some(of) if form_of.is_some_and(|form_of| form_of(run.texts.get(of.text)) == Some(ValueForm::Boxed)) => of.text,
                Some(of) => self.key_in(language, of.file, of.text, first.ranked, None)?,
            });
        }
        if types.is_none() {
            keys.push(unknown);
        }
        let passed = if keys.len() > 1 { keys } else { vec![keys.first().copied().unwrap_or(unknown); count as usize] };
        let mut signatures = vec![passed.clone()];
        if let Some(more) = handed.more.map(Text::from).and_then(Text::said) {
            let is_unknown = more == unknown;
            // What the type of the receiver decides is settled where that is read.
            if !is_unknown || types.is_none() {
                let more = if is_unknown { more } else { self.key_in(language, from.source_file, more, first.ranked, None)? };
                signatures.push(passed.iter().copied().chain([more]).collect());
            }
        }
        let owner = before_last(run.texts.get(from.target_symbol), ".");
        let instance = (handed.through_type.is_some() && !owner.is_empty()).then(|| run.texts.keep(leaf_of(owner)));
        let taking: Vec<OverloadId> = list.iter().map(|overload| self.handed_instance(*overload, instance)).collect();
        let chosen = |among: &[OverloadId], kinds: &[Text]| {
            let mut handed = site.clone();
            handed.number = self.new_number();
            handed.handed = Some(Rc::from(kinds));
            Res::Ok(self.choose_at(among, &handed, link, class_link)?.filter(|choice| choice.lines().is_some()))
        };
        // The count is no certain fact, so one that an argument misfits is never chosen for being the only one of the count.
        let mut choices = Vec::new();
        for kinds in &signatures {
            let unboxed = kinds.iter().map(|kind| cx.unboxed_kind(calling, *kind)).collect::<Res<Vec<Text>>>()?;
            let mut left = Vec::new();
            for overload in &taking {
                if !self.misfit_by(*overload, &unboxed)? {
                    left.push(*overload);
                }
            }
            choices.extend(chosen(&left, kinds)?);
        }
        let lines: BTreeSet<Line> = choices.iter().filter_map(Choice::lines).flatten().copied().collect();
        if choices.len() > 1 && lines.len() > 1 {
            return Ok(Some(Choice::tie(lines.into_iter().collect())));
        }
        if !choices.is_empty() {
            return Ok(Some(choices.swap_remove(0)));
        }
        let refused = chosen(&taking, &passed)?;
        Ok(refused.filter(|refused| matches!(refused, Choice::Tie { .. })).or_else(any))
    }

    /// The overload as a reference reaches it: its receiver is its first parameter, or else the instance, where the reference
    /// goes through the type (`taking`, symbol-linker.ts:4078).
    pub(super) fn handed_instance(&self, overload: OverloadId, instance: Option<Text>) -> OverloadId {
        let own = self.overload(overload);
        let receiver = own.receiver_param.map(Param::Declared);
        let Some(first) = receiver.or_else(|| instance.filter(|_| !own.on_class).map(Param::Instance)) else { return overload };
        self.choice.handed.get_or((overload, receiver.map_or(instance, |_| None)), || {
            self.overloads.add(Overload {
                params: std::iter::once(first).chain(own.params.iter().copied()).collect(),
                min: own.min + 1,
                max: own.max.saturating_add(1),
                stated: true,
                ..own.clone()
            })
        })
    }

    /// The arguments cannot tell these apart: a tie, without those of a variable count where the language takes them last
    /// (`tied`, symbol-linker.ts:4100).
    pub(super) fn tied(&self, family: &[OverloadId], ranked: Ranking<'m>) -> Option<Choice> {
        let is_fixed = |overload: &OverloadId| !self.overload(*overload).variadic;
        let fixed: Vec<OverloadId> = family.iter().copied().filter(|overload| !ranked.ranks() || is_fixed(overload)).collect();
        let left = if fixed.is_empty() { family } else { &fixed };
        let line = |overload: &OverloadId| self.overload(*overload).line;
        match left {
            [only] if family.len() > 1 => Some(Choice::one(line(only))),
            [_, _, ..] => Some(Choice::tie(left.iter().map(line).collect())),
            _ => None,
        }
    }

    /// Writes into the link that its overload is chosen, and gives its line. Of a tie it writes the number, and gives nothing
    /// (`settle`, symbol-linker.ts:4108).
    pub(in crate::tail::overloads) fn settle(&self, link: LinkId, choice: Option<&Choice>) -> Option<Line> {
        match choice? {
            Choice::One { line, .. } => {
                self.change(link, |link| link.chosen = true);
                Some(*line)
            }
            Choice::Tie { lines, .. } => {
                self.change(link, |link| link.overloads_fit = Num::new(lines.len() as u32));
                None
            }
            Choice::None | Choice::ClassOnly { .. } => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_call_that_confirms_the_choice_does_so_for_the_link() {
        let one = |unconfirmed| Choice::One { line: Line::of(3), unconfirmed };
        let tie = |unconfirmed, closest| Choice::Tie { lines: vec![Line::of(3)], unconfirmed, closest };
        assert!(one(true).chooses_like(&one(false)) && tie(true, None).chooses_like(&tie(false, None)));
        assert!(!tie(true, None).chooses_like(&tie(true, Some(Vec::new()))) && !one(false).chooses_like(&tie(false, None)));
        assert!(Choice::None.chooses_like(&Choice::None) && !Choice::None.chooses_like(&one(true)));
        assert_eq!([one(true), one(false), tie(true, None), Choice::None].map(|choice| choice.is_unconfirmed()), [true, false, true, false]);
    }
}
