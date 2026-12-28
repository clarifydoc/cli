//! The visit of one link: what its place leaves of the group, what the arguments choose of that, and where the link then rests.

use super::super::groups::{keys::leaf_of, Bound};
use super::super::overload::Applied;
use super::super::{Choice, Group, Line, LinkId, Overload, OverloadId, Picking};
use super::climb::Taken;
use super::{all_of, ChosenWhole, Refusal};
use crate::rules::BY_RECEIVER_TYPE;
use crate::{Link, Res};
use js_regex::js_regex;
use link_api::Text;
use model::{ClassInfo, Confidence, SymbolLinkRelation, SymbolLinkStrategy};

/// Those of the lines that are preferred, or all of them where none is.
fn preferring(lines: Vec<Line>, preferred: impl Fn(&Line) -> bool) -> Vec<Line> {
    let kept: Vec<Line> = lines.iter().copied().filter(preferred).collect();
    if kept.is_empty() {
        lines
    } else {
        kept
    }
}

/// Whether a call of so many arguments fits. An extension method that is called as a plain function (`total(club, 3)`) passes
/// its receiver as the first one.
fn accepts(count: u32, min: u32, max: u32, receiver: bool) -> bool {
    let fits = |count: u32| (min..=max).contains(&count);
    fits(count) || (receiver && count.checked_sub(1).is_some_and(fits))
}

impl<'m> Picking<'_, '_, 'm> {
    /// Chooses for one link. It asks itself again for a link that it moved to another group, which a link is once to a supertype
    /// and once to another part of its class.
    pub(in crate::tail::overloads) fn visit(&self, link: LinkId) -> Res<()> {
        let of = self.link(link);
        if of.declared {
            if self.group(of.target_file, of.target_symbol).is_some() {
                self.touch(link);
            }
            self.change(link, |link| link.chosen = true);
            return Ok(());
        }
        // The scope chose the line of a link onto the function of one, and no pick of an overload moves it.
        let (is_exact, scoped) = self.is_bound_to_scope(link, &of);
        if !scoped {
            self.rest_in_whole_class(link, &of);
        }
        let list = self.overloads_at(link);
        // The nesting answered a bare call for certain: its namesakes of other scopes tie with nothing.
        let is_sure = of.strategy == SymbolLinkStrategy::Direct && of.confidence == Some(Confidence::Extracted);
        if is_exact && is_sure && of.source_file == of.target_file && of.call_name == of.target_symbol {
            if list.is_some() {
                self.touch(link);
            }
            self.change(link, |link| link.chosen = true);
            return Ok(());
        }
        let Some(list) = list else {
            return match self.groups.lone_constructors.get((of.target_file, of.target_symbol)).cloned() {
                Some(only) => self.copy_with_lone_constructor(link, &only),
                None => self.build(link),
            };
        };
        let Some((list, off_hidden)) = self.left_by_place(link, scoped, list)? else { return Ok(()) };
        // The place of the call, its receiver or its scope chose the one that is left, before any argument is read.
        if list.len() == 1 && self.picks.touched.borrow().contains(link) {
            self.change(link, |link| link.chosen = true);
        }
        if list.is_empty() {
            self.build(link)
        } else {
            self.choose_among(link, scoped, list, off_hidden)
        }
    }

    /// Whether the link names the function of one scope, and whether a function of one stands on its line. A link without a
    /// column onto a function that states one came by the name.
    fn is_bound_to_scope(&self, link: LinkId, of: &Link) -> (bool, bool) {
        let is_plain = self.line_of(link).past == 0;
        let is = |bound: Bound| is_plain && self.groups.scope_bound.contains(&(of.target_file, of.target_symbol, of.target_line, bound));
        let is_exact = match of.target_column {
            Some(column) => is(Bound::At(column.get())),
            None => is(Bound::Line) && !is(Bound::SomeColumn),
        };
        (is_exact, is_exact || is(Bound::Line))
    }

    /// Rests a link onto a body of a class that several files hold on the overload that the class declares for it.
    fn rest_in_whole_class(&self, link: LinkId, of: &Link) {
        let Some(whole) = self.groups.whole_class.get((of.target_file, of.target_symbol)) else { return };
        if self.picks.chosen_whole.borrow().contains(link) || self.line_of(link).past > 0 {
            return;
        }
        let is_here =
            |overload: &Overload| overload.defined.iter().chain(&overload.twins).any(|body| (body.file, body.line) == (of.target_file, of.target_line));
        let Some(at) = whole.list.iter().map(|overload| self.overload(*overload)).find(|overload| is_here(overload)) else { return };
        let chosen = ChosenWhole { file: whole.file, list: whole.list.clone(), part: of.target_file, symbol: of.target_symbol };
        self.picks.chosen_whole.borrow_mut().set(link, chosen);
        self.change(link, |link| link.target_file = whole.file);
        self.rest_at(link, at.line);
    }

    /// A link onto the one constructor of a class that a value of the class is copied with: where every call copies one, it is
    /// the class. That stands where the constructor is declared, which a body in another file is paired with.
    fn copy_with_lone_constructor(&self, link: LinkId, only: &Group) -> Res<()> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let first = self.overload(only[0]);
        let declaring = if first.defined.is_some() {
            Some(first.file)
        } else {
            let mut methods = run.analysis(of.target_file).classes.of(model).iter().flat_map(|class| class.methods.of(model));
            match methods.find(|method| Line::of(method.line) == first.line).and_then(|method| method.paired_with(model)) {
                Some(pair) => {
                    let Some(file) = run.file(run.text(pair.of(model).file)) else { outside!(4886) };
                    Some(file)
                }
                None => None,
            }
        };
        let sites = self.sites_at(of.source_file, of.source_line, of.call_name)?;
        if !sites.is_empty() && all_of(sites.iter(), |site| self.copies_implicitly(only, site, link, false))? {
            self.rest_on_class(link, declaring)?;
        }
        Ok(())
    }

    /// A link onto the class itself (`Club(3)` beside `class Club`): moves it onto the constructor that the arguments choose. A
    /// reference builds none, and a lone constructor that is kept for its labels is no overload to move to. One of no body that
    /// was read leaves the link on the class.
    fn build(&self, link: LinkId) -> Res<()> {
        let (cx, run) = (self.cx, self.cx.run);
        let of = self.link(link);
        let is_named = leaf_of(run.texts.get(of.call_name)) == leaf_of(run.texts.get(of.target_symbol));
        if of.relation == SymbolLinkRelation::Reference || !is_named || cx.converts_by_name(run.language_of(of.source_file), of.call_name) {
            return Ok(());
        }
        let Some(constructor) = self.constructors_of(of.target_file, of.target_symbol) else { return Ok(()) };
        let Some(list) = self.group(of.target_file, constructor).filter(|list| list.len() > 1 || self.overload(list[0]).strict) else {
            return Ok(());
        };
        let choice = self.choose(&list, link, true)?;
        let Some(line) = self.settle(link, choice.as_ref()) else { return Ok(()) };
        if list.iter().map(|overload| self.overload(*overload)).any(|overload| overload.line == line && overload.bodyless) {
            return Ok(());
        }
        self.change(link, |link| {
            link.target_symbol = constructor;
            *link = link.by(SymbolLinkStrategy::Constructor);
        });
        self.rest_at(link, line);
        self.touch(link);
        Ok(())
    }

    /// Whether the call names the class whose constructors the target is one of (`Club(3)` onto `Club.constructor`).
    fn is_constructor_of_called(&self, of: &Link) -> bool {
        let texts = &self.cx.run.texts;
        let Some((class, _)) = self.cx.cut_at_last_dot(of.target_symbol) else { return false };
        self.constructors_of(of.target_file, class) == Some(of.target_symbol) && leaf_of(texts.get(class)) == leaf_of(texts.get(of.call_name))
    }

    /// Chooses among the overloads that the place of the call left, which are some.
    fn choose_among(&self, link: LinkId, scoped: bool, list: Group, off_hidden: bool) -> Res<()> {
        let texts = &self.cx.run.texts;
        let of = self.link(link);
        let class_link = self.is_constructor_of_called(&of);
        if !class_link && !self.names_target(link, leaf_of(texts.get(of.call_name)))? {
            return Ok(());
        }
        // An implementation that is fanned out from an interface onto a method written inside another one is no member of the
        // class either: the instance there implements a type of its own.
        let is_bare = || js_regex!(r"^[A-Za-z_$][\w$]*$", "").test(texts.get(of.call_name));
        let is_local = list.iter().any(|overload| self.overload(*overload).within.is_some()) && is_bare();
        let list = if is_local {
            let Some(list) = self.in_reach_of_scope(link, scoped, &list)? else { return Ok(()) };
            list
        } else {
            list
        };
        let first = self.overload(list[0]);
        // A lone definition that is kept only for its span groups nothing for a call through a path (`gate.close`).
        if !is_local && list.len() < 2 && !first.strict && first.within.is_some() {
            return Ok(());
        }
        if !scoped && first.labelled && self.chosen_elsewhere(link, &list, class_link)? {
            self.rest_on(link, scoped, None);
            return Ok(());
        }
        let is_counted = first.strict || list.iter().any(|overload| self.overload(*overload).stated);
        if is_counted && self.is_settled_by_count(link, scoped, &list, class_link)? {
            return Ok(());
        }
        if list.len() < 2 {
            // The labels of a call decide only whether the lone definition is the one that it means.
            let sites = self.sites_of_link(link)?;
            let fits_none = |labels| Ok(self.labels_fit(&list, &labels)?.is_empty());
            if !sites.is_empty() && all_of(sites.iter(), |site| self.labels_of(site, &list, link).and_then(fits_none))? {
                self.refuse(link, &sites, Refusal::default())?;
            }
            return Ok(());
        }
        self.touch(link);
        let choice = match self.choose(&list, link, class_link)? {
            None => self.uncounted_tie(&list, link)?,
            choice => choice,
        };
        match &choice {
            Some(Choice::ClassOnly { constructor }) => return self.rest_on_declaring_class(link, scoped, *constructor),
            Some(Choice::None) => {
                if self.inherited_empty_init(link, &list)? {
                    return Ok(());
                }
                let sites = self.sites_of_link(link)?;
                return self.refuse(link, &sites, Refusal { library: true, no_property: false });
            }
            Some(Choice::One { unconfirmed: true, .. } | Choice::Tie { unconfirmed: true, .. }) => {
                if let Some(keys) = self.library_keys(link)? {
                    self.picks.unconfirmed.borrow_mut().push((link, keys));
                }
            }
            _ => {}
        }
        if let Some(line) = self.settle(link, choice.as_ref()) {
            if !scoped {
                self.rest_at(link, line);
            }
        } else if let Some(Choice::Tie { lines, closest, .. }) = choice {
            self.rest_on_tie(link, scoped, &list, lines, &closest.unwrap_or_default())?;
        } else if off_hidden {
            self.leave_tied(link, list.len() as u32, list.to_vec());
        }
        Ok(())
    }

    /// The overloads that a bare call reaches, where the language keeps a method that is written inside another one to that. Such
    /// a method is reached only from inside, and there the innermost comes first: `convert(kit)` in the `validate` of one
    /// anonymous instance is the `convert` of that instance, and never that of another one or of the class. Where none is in
    /// reach, the call is that of a supertype's method, else of no member. None where the link is done with.
    fn in_reach_of_scope(&self, link: LinkId, scoped: bool, list: &Group) -> Res<Option<Group>> {
        let of = self.link(link);
        let mut reach: Vec<OverloadId> = Vec::new();
        for overload in list.iter() {
            if self.overload(*overload).within.is_none() || self.is_held_by(&of, self.overload(*overload))? {
                reach.push(*overload);
            }
        }
        let start = |overload: &OverloadId| self.overload(*overload).within.map(|within| within.line);
        if let Some(deepest) = reach.iter().filter_map(start).max() {
            reach.retain(|overload| start(overload) == Some(deepest));
        }
        if reach.is_empty() {
            // The class inherits the name (`blow(4)` beside a `def blow` that is local to another method).
            let model = self.cx.run.model();
            let sites = self.sites_of_link(link)?;
            let exact = sites.iter().filter(|site| site.call.of(model).arg_count_approximate.is_none());
            let counts: Vec<u32> = exact.filter_map(|site| site.arg_count(model)).collect();
            if self.climb_to_supertype(link, Taken { counts: &counts, past_own: true, ..Taken::default() })? {
                self.visit(link)?;
            } else {
                self.drop_link(link);
            }
            return Ok(None);
        }
        // The link names the line of the one that is left, which keeps it apart from a call of the caller onto a namesake.
        if let [only] = reach[..] {
            self.rest_on(link, scoped, Some(self.overload(only).line));
        }
        Ok((list.len() > 1).then(|| reach.into()))
    }

    /// Whether the call stands in what holds the overload. On the first and the last line of that the columns decide:
    /// `new Post(open(key)) {` calls `open` before the body opens.
    fn is_held_by(&self, of: &Link, overload: &Overload) -> Res<bool> {
        let Some(within) = overload.within else { return Ok(false) };
        let at = of.source_line;
        if overload.file != of.source_file || !(within.line..=within.end_line).contains(&at) {
            return Ok(false);
        }
        let (Some(start), Some(end)) = (within.column, within.end_column) else { return Ok(true) };
        if at != within.line && at != within.end_line {
            return Ok(true);
        }
        let is_inside = |column: u32| !(at == within.line && column < start) && !(at == within.end_line && column >= end);
        if let Some(column) = of.source_column {
            return Ok(is_inside(column.get()));
        }
        let columns = self.columns_at(of.source_file, at, of.call_name)?;
        Ok(columns.is_empty() || columns.iter().copied().any(is_inside))
    }

    /// Whether the counts of the calls say what becomes of the link, for a group whose counts are checked. Where no definition
    /// takes any of them, the name is one of a supertype, of a type that an argument list is handed on to, or of a library.
    fn is_settled_by_count(&self, link: LinkId, scoped: bool, list: &Group, class_link: bool) -> Res<bool> {
        let of = self.link(link);
        let counts = self.exact_counts(&self.sites_of_link(link)?).filter(|counts| !counts.is_empty());
        // The link names a line and no column: a namesake inside another function that starts there may be meant too.
        let nested = self.groups.same_line_nested.get(&(of.target_file, of.target_symbol, of.target_line)).filter(|_| self.line_of(link).past == 0);
        let is_taken = |count: u32| {
            let mut overloads = list.iter().map(|overload| self.overload(*overload));
            overloads.any(|overload| accepts(count, overload.min, overload.max, overload.receiver))
                || nested.is_some_and(|nested| nested.iter().any(|nested| accepts(count, nested.min, nested.max, nested.receiver)))
        };
        if let Some(counts) = counts.filter(|counts| !counts.iter().copied().any(is_taken)) {
            let taken = Taken { counts: &counts, ..Taken::default() };
            // A call through an interface leaves out what the declaration there gives a default, though the implementation states
            // none: it runs the overload with the same parameters.
            if of.strategy == SymbolLinkStrategy::InterfaceRedirect {
                let declared = self.supertype_taking(link, taken)?.map(|hit| (hit.file, hit.symbol));
                if let Some(implemented) = self.implementation_of(list, declared, &counts)? {
                    self.rest_on(link, scoped, Some(self.overload(implemented).line));
                    return Ok(true);
                }
            }
            if self.climb_to_supertype(link, taken)? {
                self.visit(link)?;
                return Ok(true);
            }
            if !self.hands_on(list)? {
                self.build_or_drop(link, list, class_link)?;
                return Ok(true);
            }
        }
        if !scoped && self.climb_to_better_overload(link, list)? {
            self.change(link, |link| link.overloads_fit = None);
            self.touch(link);
            self.visit(link)?;
            return Ok(true);
        }
        Ok(list.len() < 2 && !self.overload(list[0]).labelled)
    }

    /// Whether one of them is a getter to whose result the first argument list may be handed (`def guard: Guard`, called as
    /// `guard { … }`): it takes any count (`handsOn`).
    fn hands_on(&self, list: &[OverloadId]) -> Res<bool> {
        for overload in list {
            let of = self.overload(*overload);
            if of.lists == Some(0) && of.result != Applied::Never && self.result_applies(*overload)? != Some(false) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The link of a construction with a count that no constructor takes: it is one to the class where that is built all the
    /// same, and else none. Built through a member (`Club.create(kit)`), the class may run a constructor that it inherits. A
    /// braced list (`Lineup{4, 4, 2}`) is passed whole to a constructor that takes one, and in a member of the class itself
    /// (`Club copy(*this)`) an implicit constructor takes the value. Any other count builds a namesake.
    fn build_or_drop(&self, link: LinkId, list: &Group, class_link: bool) -> Res<()> {
        let run = self.cx.run;
        let of = self.link(link);
        if of.strategy == SymbolLinkStrategy::Constructor && !class_link {
            let built = self.cx.on_built_class(of);
            if built.target_symbol != of.target_symbol {
                self.change(link, |link| link.target_symbol = built.target_symbol);
                self.rest_at(link, Line::of(built.target_line));
            }
            return Ok(());
        }
        let is_list = match run.ask(run.language_of(of.target_file)).calls() {
            Some(calls) => calls.braced_list_type()?,
            None => None,
        };
        let owner = self.cx.cut_at_last_dot(of.target_symbol).map(|(owner, _)| owner);
        let in_class = of.source_file == of.target_file && owner.is_some_and(|owner| self.cx.is_member_of(of.source_symbol, owner));
        let takes_list = |overload: &Overload| {
            let Some((first, is_list)) = overload.params.first().zip(is_list) else { return false };
            let as_written = first.declared().and_then(|param| param.type_as_written).map(Text::from);
            overload.min <= 1 && is_list(run.texts.get(as_written.or_else(|| first.written()).unwrap_or(Text::EMPTY)))
        };
        let mut overloads = list.iter().map(|overload| self.overload(*overload));
        let is_implicit = overloads.any(|overload| (in_class && overload.bodyless) || takes_list(overload));
        if !is_implicit || !self.rest_on_class(link, None)? {
            self.drop_link(link);
        }
        Ok(())
    }

    /// A construction that the constructors of its count cannot take: rests the link on the class that it builds, the one that
    /// declares them. Namesakes that are nested in other classes share the simple name.
    fn rest_on_declaring_class(&self, link: LinkId, scoped: bool, constructor: Line) -> Res<()> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let Some((owner, _)) = self.cx.cut_at_last_dot(of.target_symbol) else { outside!(4984) };
        let classes = run.analysis(of.target_file).classes.of(model).iter();
        let named: Vec<&ClassInfo> = classes.filter(|class| run.class_name(class) == owner && class.extension.is_none()).collect();
        let declares = |class: &&ClassInfo| class.methods.of(model).iter().any(|method| Line::of(method.line) == constructor);
        let declaring: Vec<&ClassInfo> = named.iter().copied().filter(declares).collect();
        let class = match (&declaring[..], &named[..]) {
            ([class], _) | ([], [class]) => Some(*class),
            _ => None,
        };
        if let Some(class) = class.filter(|_| !scoped) {
            self.change(link, |link| link.target_symbol = owner);
            self.rest_at(link, Line::of(class.line));
        }
        Ok(())
    }

    /// Rests the link on one of the overloads that tie: on that where it is already, else on the first that is declared, and
    /// never on a body outside of them.
    fn rest_on_tie(&self, link: LinkId, scoped: bool, list: &Group, tied: Vec<Line>, closest: &[Line]) -> Res<()> {
        let of = self.link(link);
        let is = |line: &Line, says: &dyn Fn(&Overload) -> bool| {
            let mut overloads = list.iter().map(|overload| self.overload(*overload));
            overloads.any(|overload| overload.line == *line && says(overload))
        };
        // On a receiver of a declared type a member of that is meant, and never a method that is written inside another one, while
        // a member is among them. A bare call may well mean a helper of its caller's scope.
        let is_typed = of.relation == SymbolLinkRelation::Reference || BY_RECEIVER_TYPE.contains(&of.strategy);
        let mut lines = if is_typed { preferring(tied, |line| !is(line, &|overload| overload.enclosed)) } else { tied };
        // An overload that hands a parameter, converted, on to a namesake ties with none of its siblings: it holds the call.
        if let Some(holder) = self.converting_holder(link, &lines, list)? {
            lines.retain(|line| *line != holder);
        }
        let Some(first) = lines.first().copied() else { outside!(5032) };
        let held: Vec<Line> = lines.iter().copied().filter(|line| !is(line, &|overload| overload.bodyless)).collect();
        if held.is_empty() {
            // Only overloads without a body: the class is all that the call reaches here.
            self.rest_at(link, first);
            self.change(link, |link| link.overloads_fit = None);
            return Ok(());
        }
        let around = self.overloads_around(link, scoped)?;
        let apart = preferring(held, |line| !around.contains(line));
        // A closure rests on a function type sooner than on a type that nothing declares.
        let rests = preferring(apart, |line| closest.contains(line));
        if !scoped && !rests.contains(&self.line_of(link)) {
            // It keeps to a body of the group's own file where that holds one: that of a prototype is elsewhere.
            let part = self.picks.chosen_whole.borrow().get(link).map(|whole| whole.part);
            let is_in_part = |line: &Line| part.is_some_and(|part| is(line, &|overload| overload.defined.is_some_and(|body| body.file == part)));
            let in_part: Vec<Line> = rests.iter().copied().filter(is_in_part).collect();
            let left = if in_part.is_empty() { preferring(rests, |line| !is(line, &|overload| overload.defined.is_some())) } else { in_part };
            let Some(line) = left.into_iter().min() else { outside!(5055) };
            self.rest_at(link, line);
        }
        if lines.len() == 1 {
            self.change(link, |link| {
                link.overloads_fit = None;
                link.chosen = true;
            });
            return Ok(());
        }
        let tied = list.iter().copied().filter(|overload| lines.contains(&self.overload(*overload).line)).collect();
        self.leave_tied(link, lines.len() as u32, tied);
        if !scoped && of.strategy == SymbolLinkStrategy::InterfaceRedirect {
            self.picks.tied_redirects.borrow_mut().set(link, lines);
        }
        Ok(())
    }

    /// Where the callers start that a tie does not rest on, for a link onto a namesake of its own caller. A reference inside an
    /// overload (`clubs.map(this::describe)` in `describe(List)`) hands the elements on to a sibling far more often than to
    /// itself, and so does a call where the overloads of the language forward to each other.
    fn overloads_around(&self, link: LinkId, scoped: bool) -> Res<Vec<Line>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        if scoped || (of.source_file, of.source_symbol) != (of.target_file, of.target_symbol) {
            return Ok(Vec::new());
        }
        let starts = |sites: &super::super::Sites<'m>| sites.iter().map(|site| Line::of(site.function.of(model).line)).collect::<Vec<Line>>();
        let mut around = starts(&self.references_at(link)?);
        if run.states(run.language_of(of.source_file), |stated| stated.overloads_delegate) {
            around.extend(starts(&self.sites_of_link(link)?));
        }
        Ok(around)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_receiver_is_an_argument_of_a_plain_call() {
        assert!(accepts(3, 2, 2, true) && !accepts(3, 2, 2, false));
        assert!(!accepts(0, 1, u32::MAX, true) && accepts(0, 0, 0, true));
    }

    #[test]
    fn the_preferred_lines_stay_or_all_do() {
        let lines = || vec![Line::of(3), Line::of(7)];
        assert_eq!(preferring(lines(), |line| *line == Line::of(7)), [Line::of(7)]);
        assert_eq!(preferring(lines(), |_| false), lines());
    }
}
