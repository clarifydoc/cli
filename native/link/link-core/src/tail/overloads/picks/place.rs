//! What the place, the receiver and the scope of a call leave of the group, before the overload is chosen by its arguments.

use super::super::kinds::is_type_argument_kind;
use super::super::{Group, Line, LinkId, Overload, OverloadId, Picking};
use super::Refusal;
use crate::calls::TwinKey;
use crate::tables::enclosing_twin;
use crate::Res;
use model::{CallFactsHas, SymbolLinkStrategy};

impl Picking<'_, '_, '_> {
    /// Those of the list of which the test holds, in their order.
    fn keep(&self, list: &Group, keeps: impl Fn(&Overload) -> bool) -> Group {
        list.iter().copied().filter(|overload| keeps(self.overload(*overload))).collect()
    }

    /// The overloads that the place of the call leaves, and whether the link was moved from one that its caller does not see to
    /// one of several that it does: it is then a tie of these where no argument chooses. None where they were refused.
    pub(super) fn left_by_place(&self, link: LinkId, scoped: bool, list: Group) -> Res<Option<(Group, bool)>> {
        let list = self.of_reached_twin(link, list)?;
        let list = self.of_namespace_called(link, scoped, list)?;
        let list = self.of_side_called(link, scoped, list)?;
        let (list, off_hidden) = self.seen_by_caller(link, scoped, list);
        let Some(list) = self.taking_the_call(link, scoped, list)? else { return Ok(None) };
        Ok(Some((self.declared_by_interface(link, scoped, list)?, off_hidden)))
    }

    /// Of two classes of one name in a file, whose methods are one group: the overloads of the one that the link means. A path
    /// of owners (`Right.Builder.build`) says which, a class that a function holds is seen from inside that alone, and in some
    /// languages the owners of the caller say it. A link that is written otherwise may have named the wrong one: then both stay.
    fn of_reached_twin(&self, link: LinkId, list: Group) -> Res<Group> {
        if list.iter().all(|overload| self.overload(*overload).span.is_none()) {
            return Ok(list);
        }
        let (cx, run) = (self.cx, self.cx.run);
        let (of, at) = (self.link(link), self.line_of(link));
        let holds_target = |(start, end): (u32, u32)| Line::of(start) <= at && at <= Line::of(end);
        if of.strategy == SymbolLinkStrategy::ClassName && run.texts.get(of.call_name).matches('.').count() >= 2 {
            return Ok(self.keep(&list, |overload| overload.span.is_none_or(holds_target)));
        }
        let reached = list.iter().map(|overload| self.overload(*overload)).find_map(|overload| {
            let span = overload.span.filter(|span| holds_target(*span))?;
            Some((span, overload.local))
        });
        let Some((reached, scope)) = reached else { return Ok(list) };
        let sees = |(start, end): (u32, u32)| of.source_file == of.target_file && (start..=end).contains(&of.source_line);
        let twins = cx.twins(of.target_file);
        let lines_of = |class: u32| {
            let class = &run.analysis(of.target_file).classes.of(run.model())[class as usize];
            (class.line, class.end_line)
        };
        // Whether the name means the class from outside of any function.
        let is_by_name = |span: (u32, u32)| twins.classes_by_name(run).iter().any(|class| lines_of(*class) == span);
        let is_settled = || {
            let key = TwinKey { call: (of.source_file, of.source_line), class: (of.target_file, of.target_line) };
            cx.caches.calls.settled_twins.borrow().contains_key(&key)
        };
        let of_reached = |list: &Group| self.keep(list, |overload| overload.span.is_none_or(|span| span == reached));
        if scope.is_some_and(|scope| sees(scope) || !is_by_name(reached)) || is_settled() {
            return Ok(of_reached(&list));
        }
        let is_open = |overload: &Overload| overload.local.is_none_or(sees) || overload.span.is_some_and(is_by_name);
        let list = if scope.is_none() { self.keep(&list, is_open) } else { list };
        if !run.states(run.language_of(of.source_file), |stated| stated.enclosing_types_first) {
            return Ok(list);
        }
        let Some((owner, _)) = cx.cut_at_last_dot(of.target_symbol) else { return Ok(list) };
        let meant = enclosing_twin(cx, (run.analysis(of.source_file), of.source_line), owner, twins);
        Ok(if meant.map(lines_of) == Some(reached) { of_reached(&list) } else { list })
    }

    /// Functions of two namespaces are no overloads of each other for a call that writes the scope that it means, nor for a bare
    /// one that the nearer of them answers.
    fn of_namespace_called(&self, link: LinkId, scoped: bool, list: Group) -> Res<Group> {
        if list.len() < 2 {
            return Ok(list);
        }
        let (kept, rests) = match self.through_written_namespace(link, &list)? {
            Some(written) => (written.clone(), written),
            None => match self.nearest_namespace(link, &list)? {
                Some(named) => (named.kept, named.rests),
                None => return Ok(list),
            },
        };
        self.rest_among(link, scoped, &rests);
        Ok(kept.into())
    }

    /// A member of the class object and one of an instance that share a name (the `create` of a companion beside that of the
    /// class) are no overloads of each other: the side of the call leaves its own. The link then names a line of the pair, which
    /// keeps it apart from a call of the caller onto the other one.
    fn of_side_called(&self, link: LinkId, scoped: bool, list: Group) -> Res<Group> {
        let is_class_level = |overload: &OverloadId| self.overload(*overload).class_level;
        if !list.iter().any(is_class_level) || list.iter().all(is_class_level) {
            return Ok(list);
        }
        let cx = self.cx;
        let on_class = self.is_on_class(link, &list)?;
        let list = self.keep(&list, |overload| overload.class_level == on_class);
        if !scoped && self.on_line(&list, self.line_of(link)).is_none() {
            // A call that is written on the class rests where its member is found under that name, and so does a tie among them.
            let of = self.link(link);
            let twin = if on_class {
                let Some((owner, method)) = cx.cut_at_last_dot(of.target_symbol) else { outside!(4814) };
                let key = cx.class_level_key(owner, method);
                key.and_then(|key| cx.tables.symbols.get(of.target_file, key)).map(|twin| Line::of(twin.line))
            } else {
                None
            };
            let twin = twin.filter(|twin| self.on_line(&list, *twin).is_some());
            self.rest_at(link, twin.unwrap_or_else(|| self.first_line(&list)));
        }
        self.touch(link);
        Ok(list)
    }

    /// A private overload is no candidate for a caller outside of its class. One that is left is that of the call, and a link that
    /// rests on a hidden one moves to the first that its caller sees.
    fn seen_by_caller(&self, link: LinkId, scoped: bool, list: Group) -> (Group, bool) {
        let has_private = list.iter().any(|overload| self.overload(*overload).private);
        if list.len() < 2 || !has_private || !self.is_hidden_from(&self.link(link)) {
            return (list, false);
        }
        let seen = self.keep(&list, |overload| !overload.private);
        if seen.is_empty() {
            return (list, false);
        }
        let is_moved = !scoped && self.on_line(&seen, self.line_of(link)).is_none();
        if is_moved {
            self.rest_at(link, self.first_line(&seen));
        }
        if let [only] = seen[..] {
            if !scoped {
                self.rest_at(link, self.overload(only).line);
            }
            self.touch(link);
        }
        let off_hidden = is_moved && seen.len() > 1;
        (seen, off_hidden)
    }

    /// Without the properties whose value takes no call (`var name: String`), and without the overloads that the language refuses
    /// a type that the call passes (`String.self` for `Array<Any>.Type`). Where none is left, a supertype's method takes the
    /// call or none does.
    fn taking_the_call(&self, link: LinkId, scoped: bool, list: Group) -> Res<Option<Group>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        if of.strategy == SymbolLinkStrategy::ValueFlow {
            return Ok(Some(list));
        }
        let language = run.language_of(of.target_file);
        let is_property = |overload: OverloadId| self.overload(overload).function.property(model).is_some();
        let applies = run.call_facts(language).is_some_and(|calls| calls.result_application.is_some());
        let has_property = applies && list.iter().any(|overload| is_property(*overload));
        if !has_property && !run.gives_for_calls(language, CallFactsHas::RefusesArgument) {
            return Ok(Some(list));
        }
        let sites = self.sites_of_link(link)?;
        // A call that was read without its arguments still hands some over.
        let is_unread = has_property && sites.is_empty() && self.calls_language(of.target_file) == self.calls_language(of.source_file);
        let unread = if is_unread { self.own_call(link).map(|call| call.of(model)) } else { None };
        let is_uncounted = unread.is_some_and(|call| call.read.is_none() && call.handed(model).is_none());
        let passes_type = || {
            let mut kinds = sites.iter().filter_map(|site| site.arg_kinds(model));
            kinds.any(|kinds| kinds.iter().any(|kind| is_type_argument_kind(run.texts.get(*kind))))
        };
        if !is_uncounted && (sites.is_empty() || !(has_property || passes_type())) {
            return Ok(Some(list));
        }
        let mut taking: Vec<OverloadId> = Vec::new();
        for overload in list.iter().copied() {
            let takes = if is_uncounted {
                !is_property(overload) || self.result_applies(overload)? != Some(false)
            } else {
                let mut takes = false;
                for site in sites.iter() {
                    let is_called = !has_property || !is_property(overload) || self.property_takes_call(overload, site)?;
                    takes = is_called && !self.refuses_type_argument(overload, site, &list, link)?;
                    if takes {
                        break;
                    }
                }
                takes
            };
            if takes {
                taking.push(overload);
            }
        }
        if taking.is_empty() {
            self.refuse(link, &sites, Refusal { library: false, no_property: true })?;
            return Ok(None);
        }
        if taking.len() == list.len() {
            return Ok(Some(list));
        }
        self.rest_among(link, scoped, &taking);
        Ok(Some(taking.into()))
    }

    /// A call through an interface means an overload that the interface declares: `shelf.put(kit)` on a `Shelf` that has only
    /// `put(Fabric)` runs the implementation of that, however close a `put(Kit)` is that the class adds. It is so where the
    /// language chooses by the declared types.
    fn declared_by_interface(&self, link: LinkId, scoped: bool, list: Group) -> Res<Group> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        if list.len() < 2 || of.strategy != SymbolLinkStrategy::InterfaceRedirect {
            return Ok(list);
        }
        if run.call_facts(run.language_of(of.target_file)).is_some_and(|calls| calls.overloads_chosen_at_runtime == Some(true)) {
            return Ok(list);
        }
        let Some(lines) = self.exposed_lines(of.target_file, of.target_symbol)? else { return Ok(list) };
        let declared = self.keep(&list, |overload| lines.contains(&overload.line));
        if declared.is_empty() || declared.len() == list.len() {
            return Ok(list);
        }
        let takes = |count: u32| declared.iter().map(|overload| self.overload(*overload)).any(|overload| (overload.min..=overload.max).contains(&count));
        if !self.sites_of_link(link)?.iter().all(|site| site.arg_count(model).is_none_or(takes)) {
            return Ok(list);
        }
        self.rest_among(link, scoped, &declared);
        Ok(declared)
    }
}
