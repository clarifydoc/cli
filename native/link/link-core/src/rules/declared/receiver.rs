//! The method that a call by a name with a dot runs, by the type that its receiver is declared with (strategy 2).
use crate::basics::limits::MAX_RECEIVER_CHAIN;
use crate::basics::names::{receiver_segment, without_spaces};
use crate::calls::guards::{set, set_then_empty};
use crate::calls::{Chain, ChainSite, Made, Place};
use crate::{Cx, Fit, Link, Literals, Point, Res, Segment, Site};
use link_api::Text;
use model::{CallInfoReceiverFrom, Confidence, Language};

impl<'r, 'm> Cx<'r, 'm> {
    /// The method of the declared type of the receiver, which is everything before the last name of the call. Its first step is
    /// looked up as the language scopes it: a typed local, then a parameter, then a field of the class around (`this.x` goes
    /// straight to the field). Every further step is a member of the class before it. A type that the call itself states goes
    /// before all that.
    ///
    /// The method is always the whole last name. A receiver that cannot be typed to its end has no link here, rather than one
    /// to a type in its middle.
    // port: src/core/symbol-linker.ts#resolveThroughDeclaredType@c0d5d9096436
    pub(crate) fn resolve_through_declared_type(self, site: Site<'m>, parts: &[Text], leaf: Text) -> Res<Option<Link>> {
        let run = self.run;
        let place = Place::of(self.run, site);
        let leaf = self.member_called(run.language_of(site.file), leaf);
        let stated = site.receiver_type.and_then(Text::said);
        let has_qualifier = site.call.receiver_qualifier(run.model()).map(Text::from).and_then(Text::said).is_some();
        match stated.map(|stated| run.texts.get(stated)) {
            Some(several) if several.contains('|') && !has_qualifier => self.through_alternatives(site, place, several, leaf),
            None if !has_qualifier => self.through_chain(site, place, parts, leaf),
            _ => self.through_stated_type(site, place, leaf),
        }
    }

    /// The name of the member that is called. `x?.save()` marks the receiver. Where the name of a method ends in its mark
    /// (`update!`), the mark belongs to it.
    pub(super) fn member_called(self, language: Language, leaf: Text) -> Text {
        let written = self.run.texts.get(leaf);
        let ends_named = self.run.states(language, |stated| stated.marks_end_names);
        let bare = if ends_named { without_spaces(written) } else { receiver_segment(written) };
        if bare == written {
            leaf
        } else {
            self.run.texts.keep(&bare)
        }
    }

    /// The method where the steps of the receiver alone say its type.
    fn through_chain(self, site: Site<'m>, place: Place, parts: &[Text], leaf: Text) -> Res<Option<Link>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let Some(receiver) = self.call_receiver(site, language)? else { return Ok(None) };
        let Some(head) = receiver.first().copied() else { return Ok(None) };
        if receiver.len() > MAX_RECEIVER_CHAIN + 1 || self.receiver_cut_name(site) {
            return Ok(None);
        }
        // A name cut from a longer path whose first name is the method's own receiver: the head is the field of the name that
        // this receiver has, read as a member of the caller's class and never as the binding.
        let tail = &self.caches.calls.tail_head;
        if tail.get() != Some(head.name) && self.cut_head_is_receiver(site, head)? {
            let _tail = set(tail, Some(head.name));
            return self.resolve_through_declared_type(site, parts, leaf);
        }
        let is_name = !head.call && !head.ctor;
        // A name that a binding around the call takes from somewhere: what that says goes before any declaration of the name.
        if let Some(from) = site.call.receiver_from(model).filter(|_| is_name) {
            let link = self.through_binding_around(site, place, &receiver, from.of(model), leaf)?;
            if link.is_some() {
                return Ok(link);
            }
        }
        // The name of a typed local that is bound anew here: the type of the local is not that of the receiver.
        if site.call.receiver_untyped(model).is_some() {
            return Ok(None);
        }
        if site.call.bound_locally(model).is_some() && is_name && self.hidden_by_untyped_binding(site, head.name)? {
            return Ok(None);
        }
        let mut branches = Vec::new();
        let point = {
            let types = site.call.chain_arg_types(model);
            let step = types.and_then(|_| receiver.iter().position(|step| step.call && !step.ctor));
            let literals = types.filter(|_| step.is_some()).map(|types| Literals {
                step,
                types: types.of(model).iter().map(|written| written.map(Text::from)).collect(),
                file: site.file,
                language,
            });
            let _site = set_then_empty(&self.caches.calls.chain_site, ChainSite { file: site.file, symbol: site.symbol, line: site.line });
            self.chain_point(place, &receiver, 0, false, Some(&mut branches), literals.as_ref())?
        };
        if let Some(point) = point {
            return self.link_through_point(site, point, leaf, Some(&Fit::of_call(run, site.call)));
        }
        match branches.len() {
            0 => self.through_library(site, place, &receiver, leaf),
            1 => Ok(None),
            _ => self.through_branches(site, &receiver, &branches, leaf),
        }
    }

    /// The method where a binding around the call says what the head of the receiver is.
    fn through_binding_around(self, site: Site<'m>, place: Place, receiver: &[Segment], from: &CallInfoReceiverFrom, leaf: Text) -> Res<Option<Link>> {
        let (run, language) = (self.run, self.run.language_of(site.file));
        let bound = self.receiver_from_point(place, from)?;
        let end = match bound {
            Some(bound) => self.walk_chain(Some(bound), &receiver[1..], false, None, Some(language))?,
            None => None,
        };
        if let Some(end) = end {
            let link = self.link_through_point(site, end, leaf, Some(&Fit::of_call(run, site.call)))?;
            if link.is_some() {
                return Ok(link);
            }
        }
        // The member that the project adds to the library type of a property (`screen.view.kickOff()`).
        let Some(property) = self.bound_property_type(site, receiver, bound)?.and_then(Text::said) else { return Ok(None) };
        let library = self.library_receiver_type_of(place, receiver, Some(property))?;
        self.library_extension_link(site, library, leaf)
    }

    /// Whether a declaration without a type in a block around the call hides the parameter of the name. The type of the
    /// parameter is not the receiver's then; that of a typed name in the block is.
    fn hidden_by_untyped_binding(self, site: Site<'m>, head: Text) -> Res<bool> {
        let model = self.run.model();
        let Some(caller) = self.find_enclosing_callable(site, site.symbol)? else { return Ok(false) };
        if !caller.of(model).params.of(model).iter().any(|param| param.name == head) {
            return Ok(false);
        }
        let is_said = |text: Option<Text>| text.and_then(Text::said).is_some();
        Ok(!self.caller_locals(site, caller).any(|local| {
            local.name == head
                && (Text::from(local.r#type).said().is_some() || is_said(local.from.map(Text::from)) || is_said(local.qualifier(model).map(Text::from)))
        }))
    }

    /// The member that the project adds to a collection or to the type of a library (`text: String`, a field `title: String`).
    fn through_library(self, site: Site<'m>, place: Place, receiver: &Chain, leaf: Text) -> Res<Option<Link>> {
        if let Some(link) = self.collection_extension_link(site, place, receiver, leaf, None)? {
            return Ok(Some(link));
        }
        // The head of a name that is cut from a longer path is no binding of the caller's.
        let is_cut = site.receiver_cut(self.run.model()).is_some();
        let library = if is_cut { None } else { self.library_receiver_type_of(place, receiver, None)? };
        self.library_extension_link(site, library, leaf)
    }

    /// The method where the head has several types: a local that is typed otherwise in each branch, or a parameter that is
    /// declared `Club | Player`. Of a choice each class that declares the member is linked, and one that does not is passed
    /// over. Several declarations are no choice: they all lead to one method, or the local stays untyped.
    ///
    /// Classes that lead to one method, for they inherit it, give one link for each class. Classes that lead to different ones
    /// give links that are unsure, because nothing says which of them runs.
    fn through_branches(self, site: Site<'m>, receiver: &Chain, branches: &[Point], leaf: Text) -> Res<Option<Link>> {
        let (run, language) = (self.run, self.run.language_of(site.file));
        let is_choice = branches.iter().all(|branch| branch.choice);
        let target = |link: &Link| (link.target_file, link.target_symbol);
        let mut links: Vec<Link> = Vec::new();
        for branch in branches {
            let link = match self.walk_chain(Some(*branch), &receiver[1..], false, None, Some(language))? {
                Some(point) => self.link_through_point(site, point, leaf, Some(&Fit::of_call(run, site.call)))?,
                None => None,
            };
            let Some(link) = link else {
                if is_choice {
                    continue;
                }
                return Ok(None);
            };
            if !is_choice && links.first().is_some_and(|first| target(first) != target(&link)) {
                return Ok(None);
            }
            let same = |other: &Link| target(other) == target(&link) && (other.via_type, other.via_type_file) == (link.via_type, link.via_type_file);
            if !links.iter().any(same) {
                links.push(link);
            }
        }
        let Some(first) = links.first().map(target) else { return Ok(None) };
        if links.iter().any(|link| target(link) != first) {
            links.iter_mut().for_each(|link| link.confidence = Some(Confidence::Ambiguous));
        }
        let beside = links[1..].iter().map(|link| Made { link: *link, call: None });
        self.caches.calls.extra.borrow_mut().extend(beside);
        Ok(Some(links[0]))
    }
}
