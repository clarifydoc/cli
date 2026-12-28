//! The way through all links and the end of the pass: the links that are refused, the redirects, and the bodies of declarations.

use super::super::groups::keys::leaf_of;
use super::super::{Body, Line, LinkId, LinkSet, OverloadId, Picking, Sites, Ties};
use super::climb::Taken;
use super::{all_of, Refusal};
use crate::{Fit, Link, Res};
use link_api::{NumberTable, Text};
use model::{Confidence, FileId, SymbolLinkStrategy};
use std::rc::Rc;

/// The caller, the line and the name of a call.
type CallKey = (FileId, Text, u32, Text);

fn call_key(of: &Link) -> CallKey {
    (of.source_file, of.source_symbol, of.source_line, of.call_name)
}

impl<'m> Picking<'_, '_, 'm> {
    /// Visits every link of the list and closes the pass: the links that no argument confirms, the redirects, the bodies of
    /// declarations, the ties, and the list without the links that reach none.
    pub(in crate::tail::overloads) fn pick(&self, ties: Option<&mut Ties>) -> Res<LinkSet> {
        let order = self.links.borrow().order().to_vec();
        for link in order {
            self.visit(link)?;
        }
        self.drop_unconfirmed()?;
        self.rest_redirects_with_their_call()?;
        self.rest_on_bodies()?;
        // A line past every line stands for an overload and is none of a file. No link of the list may keep one.
        let is_left_past = |link: &LinkId| self.line_of(*link).past > 0 && !self.picks.unfit.borrow().contains(*link);
        never!(self.links.borrow().order().iter().any(is_left_past), 5107);
        if let Some(ties) = ties {
            for (link, tied) in self.picks.tied_on.borrow().rows() {
                let of = self.link(*link);
                if of.overloads_fit.is_none() {
                    continue;
                }
                let mut lines: Vec<u32> = Vec::new();
                for overload in tied.iter().filter(|overload| !self.overload(**overload).bodyless) {
                    lines.extend(self.bodies_of(*overload)?.iter().filter(|body| body.file == of.target_file).map(|body| body.line));
                }
                ties.0.push((*link, lines));
            }
        }
        let unfit = self.picks.unfit.borrow();
        if !unfit.is_empty() {
            self.links.borrow_mut().retain(|link, _| !unfit.contains(link));
        }
        Ok(self.picks.touched.take())
    }

    /// No overload takes the calls: moves the link to another part of the type or to a supertype that takes them, else it is
    /// unfit. The method of a supertype has to take every count, or, where the labels bind and a count is not known, the labels
    /// of every call.
    pub(super) fn refuse(&self, link: LinkId, sites: &Sites<'m>, how: Refusal) -> Res<()> {
        let model = self.cx.run.model();
        let of = self.link(link);
        let own = self.group(of.target_file, of.target_symbol);
        let own: &[OverloadId] = own.as_deref().unwrap_or_default();
        let is_labelled = own.first().is_some_and(|first| self.overload(*first).labelled) && of.strategy != SymbolLinkStrategy::ValueFlow;
        let labels = if is_labelled {
            let labels = sites.iter().map(|site| self.labels_of(site, own, link)).collect::<Res<Vec<Fit>>>()?;
            Some(labels).filter(|labels| labels.iter().all(|call| call.bound))
        } else {
            None
        };
        if let Some(labels) = &labels {
            if self.part_elsewhere(link, labels)? {
                return self.visit(link);
            }
            if self.implicit_initializer(link, labels)? {
                return Ok(());
            }
        }
        let counts = self.exact_counts(sites);
        let fits_kinds = |overload: OverloadId| -> Res<bool> {
            let is_taken = |site| Ok(!self.value_misfit(overload, &self.arguments_of(&*self.route_site(site, link)?, link, overload)?.kinds)?);
            Ok(self.overload(overload).type_key.is_none() || all_of(sites.iter(), is_taken)?)
        };
        let taken = Taken { labels: labels.as_deref(), past_own: how.no_property, ..Taken::default() };
        let is_climbed = match counts.as_deref() {
            Some([]) => false,
            Some(counts) => self.climb_to_supertype(link, Taken { counts, fits_kinds: Some(&fits_kinds), ..taken })?,
            None => labels.is_some() && self.climb_to_supertype(link, taken)?,
        };
        if is_climbed {
            return self.visit(link);
        }
        let mut properties = own.iter().copied().filter(|overload| self.overload(*overload).function.property(model).is_some()).peekable();
        if let Some(first) = properties.peek().copied().filter(|_| !how.no_property && !of.is_guess()) {
            // The call hands its arguments to the value of the property.
            let at = self.line_of(link);
            if !properties.any(|overload| self.overload(overload).line == at) {
                self.rest_at(link, self.overload(first).line);
            }
            return Ok(());
        }
        self.drop_link(link);
        if how.library {
            for key in self.library_keys(link)?.unwrap_or_default() {
                self.picks.library_declares.borrow_mut().insert(key);
            }
        }
        Ok(())
    }

    /// Takes out the links whose choice no argument confirms, on a class over a type of a library that is shown to declare the
    /// name for the count: that one may be called. A supertype of the project with an overload that the arguments confirm takes
    /// the link instead. It is read after all links are visited, so their order decides nothing. A link that moved and is still
    /// not confirmed is queued again.
    fn drop_unconfirmed(&self) -> Res<()> {
        let mut at = 0;
        loop {
            let Some((link, keys)) = self.picks.unconfirmed.borrow().get(at).cloned() else { return Ok(()) };
            at += 1;
            if !keys.iter().any(|key| self.picks.library_declares.borrow().contains(key)) {
                continue;
            }
            let sites = self.sites_of_link(link)?;
            let confirms = |overload: OverloadId| -> Res<bool> {
                let is_confirmed = |site| self.confirmed_by(overload, &self.arguments_of(&*self.route_site(site, link)?, link, overload)?.kinds);
                Ok(self.overload(overload).type_key.is_some() && all_of(sites.iter(), is_confirmed)?)
            };
            let counts = self.exact_counts(&sites).filter(|counts| !counts.is_empty());
            let is_climbed = match &counts {
                Some(counts) => self.climb_to_supertype(link, Taken { counts, fits_kinds: Some(&confirms), ..Taken::default() })?,
                None => false,
            };
            if !is_climbed {
                self.drop_link(link);
                continue;
            }
            // The tie that it rested on was one of the subclass.
            self.change(link, |link| {
                link.overloads_fit = None;
                link.confidence = Some(Confidence::Inferred);
            });
            self.visit(link)?;
        }
    }

    /// Rests each redirect onto an implementation that is left on a tie on the overload that the call's own link to the interface
    /// rests on, where one of the tied has the same parameters. That link is the one other link of the call to a method of the
    /// name.
    fn rest_redirects_with_their_call(&self) -> Res<()> {
        if self.picks.tied_redirects.borrow().is_empty() {
            return Ok(());
        }
        let is_unfit = |link: LinkId| self.picks.unfit.borrow().contains(link);
        let mut by_call: NumberTable<CallKey, Vec<LinkId>> = NumberTable::default();
        for link in self.picks.touched.borrow().iter() {
            let of = self.link(link);
            if of.strategy != SymbolLinkStrategy::InterfaceRedirect && !is_unfit(link) {
                by_call.get_or_set(call_key(&of), Vec::new).push(link);
            }
        }
        let texts = &self.cx.run.texts;
        for (redirect, lines) in self.picks.tied_redirects.borrow().rows() {
            if is_unfit(*redirect) {
                continue;
            }
            let of = self.link(*redirect);
            let call = self.own_call(*redirect);
            let is_declared = |link: &LinkId| {
                let is_named = leaf_of(texts.get(self.link(*link).target_symbol)) == leaf_of(texts.get(of.target_symbol));
                is_named && self.own_call(*link).zip(call).is_none_or(|(one, other)| one == other)
            };
            let links = by_call.get(call_key(&of)).into_iter().flatten().copied();
            let declared: Vec<LinkId> = links.filter(is_declared).collect();
            let [declared] = declared[..] else { continue };
            let to = self.link(declared);
            let chosen = self.group(to.target_file, to.target_symbol).and_then(|list| self.on_line(&list, self.line_of(declared)));
            let (Some(chosen), Some(own)) = (chosen, self.group(of.target_file, of.target_symbol)) else { continue };
            let signature = self.signature(chosen)?;
            let mut same: Vec<Line> = Vec::new();
            for overload in own.iter() {
                let line = self.overload(*overload).line;
                if lines.contains(&line) && self.signature(*overload)? == signature {
                    same.push(line);
                }
            }
            if let [only] = same[..] {
                self.rest_at(*redirect, only);
            }
        }
        Ok(())
    }

    fn signature(&self, overload: OverloadId) -> Res<Vec<Text>> {
        let of = self.overload(overload);
        self.signature_of(of.file, &of.params, of.type_key, of.ranked)
    }

    /// Where the bodies of an overload stand: in its own place, or in those of the definitions that its declaration has.
    fn bodies_of(&self, overload: OverloadId) -> Res<Rc<[Body]>> {
        let of = self.overload(overload);
        never!(of.defined.is_none() && of.line.past > 0, 5091);
        let first = of.defined.unwrap_or(Body { file: of.file, line: of.line.line, symbol: None });
        Ok([first].into_iter().chain(of.twins.iter().copied()).collect())
    }

    /// Moves each link that rests on a declaration to its body: of several to the one in the caller's own file, else to that in
    /// the part that the link came from, else it is a tie of them. A link on an overload without a body names the class where
    /// that is a constructor, and else reaches nothing, for every body of the name is that of another overload.
    fn rest_on_bodies(&self) -> Res<()> {
        let mut links: Vec<LinkId> = self.picks.touched.borrow().iter().collect();
        let whole = self.picks.chosen_whole.borrow().rows().iter().map(|(link, _)| *link).collect::<Vec<LinkId>>();
        links.extend(whole.into_iter().filter(|link| !self.picks.touched.borrow().contains(*link)));
        for link in links {
            if self.picks.unfit.borrow().contains(link) {
                continue;
            }
            let part = self.picks.chosen_whole.borrow().get(link).map(|whole| whole.part);
            let Some(at) = self.overloads_at(link).and_then(|list| self.on_line(&list, self.line_of(link))) else { continue };
            let overload = self.overload(at);
            if overload.bodyless {
                if !self.rest_on_class(link, None)? {
                    self.drop_link(link);
                }
                continue;
            }
            let of = self.link(link);
            let bodies = self.bodies_of(at)?;
            let in_file = |file: FileId| bodies.iter().find(|body| body.file == file);
            let own = in_file(of.source_file).or_else(|| part.and_then(in_file));
            if own.is_none() && bodies.len() > 1 && of.overloads_fit.is_none() {
                self.leave_tied(link, bodies.len() as u32, vec![at]);
            }
            let body = own.unwrap_or(&bodies[0]);
            self.change(link, |link| {
                // From the file that declares it, the link joins the declaration to its definition. The defining file includes the
                // declaring one, so as a dependency it would close a circle.
                if part.is_none() && overload.defined.is_some() && link.source_file == link.target_file {
                    link.navigational = true;
                }
                link.target_file = body.file;
                link.target_symbol = body.symbol.unwrap_or(link.target_symbol);
            });
            self.rest_at(link, Line::of(body.line));
        }
        Ok(())
    }
}
