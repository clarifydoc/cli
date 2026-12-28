//! What a binding that is nearer than the function's own names says of a receiver.

use crate::body::Asked;
use crate::calls::Place;
use crate::shape::is_plain_name;
use crate::{Cx, Link, Point, Res, Segment, Site};
use link_api::Text;
use model::{trim, Language};

impl<'r, 'm> Cx<'r, 'm> {
    /// The `throughDeclaredType` of the body: the member of the declared type for a name with a dot, and an extension of what a
    /// nearer binding states. Nothing for a bare name.
    pub(crate) fn through_declared_type(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Option<Link>> {
        if !asked.is_qualified {
            return Ok(None);
        }
        let parts = asked.parts(self);
        let leaf = *parts.last().expect("a name has a part");
        match self.resolve_through_declared_type(site, parts, leaf)? {
            Some(link) => Ok(Some(link)),
            None => self.nearer_extension_link(site, leaf),
        }
    }

    /// The member that the project adds to the library's type, or to the collection, that a nearer binding of the receiver
    /// states. The function's own declaration of the name gives what stands in no such binding.
    // port: src/core/symbol-linker.ts#nearerExtensionLink@5ea8623b0c35
    pub(crate) fn nearer_extension_link(self, site: Site<'m>, leaf: Text) -> Res<Option<Link>> {
        let (model, language) = (self.run.model(), self.run.language_of(site.file));
        let states_type = site.receiver_type.is_some_and(|written| written != Text::EMPTY) || site.call.receiver_from(model).is_some();
        if site.call.receiver_untyped(model).is_none() || !states_type || self.receiver_cut_name(site) {
            return Ok(None);
        }
        let Some(receiver) = self.call_receiver(site, language)? else { return Ok(None) };
        if receiver.len() != 1 || receiver[0].call || receiver[0].ctor {
            return Ok(None);
        }
        let Some(stated) = self.nearer_written_type(site, language)?.and_then(Text::said) else { return Ok(None) };
        let place = Place::of(self.run, site);
        let name = self.member_called(language, leaf);
        if let Some(link) = self.collection_extension_link(site, place, &receiver, name, Some(stated))? {
            return Ok(Some(link));
        }
        let library = self.library_receiver_type_of(place, &receiver, Some(stated))?;
        self.library_extension_link(site, library, name)
    }

    /// The type, as it is written, that a nearer binding states of a bare receiver: its own, or that of an element of the type
    /// that it is taken from. A binding that takes the value of another name has the type that name is declared with, or that
    /// of its elements.
    // port: src/core/symbol-linker.ts#nearerWrittenType@9270d3771595
    pub(super) fn nearer_written_type(self, site: Site<'m>, language: Language) -> Res<Option<Text>> {
        let run = self.run;
        let stated = site.receiver_type.and_then(Text::said);
        let Some(from) = site.call.receiver_from(run.model()).filter(|_| stated.is_none()).map(|from| from.of(run.model())) else {
            return Ok(site.receiver_type);
        };
        if let Some(written) = from.r#type.map(Text::from).and_then(Text::said) {
            return match (from.awaited, from.element) {
                (Some(_), _) => Ok(None),
                (None, Some(_)) => Ok(self.declared_element_in(language, written, site.file, None)?.map(|element| element.text)),
                (None, None) => Ok(Some(written)),
            };
        }
        let name = run.text(from.from);
        if from.awaited.is_some() || from.member.is_some() || from.handed.is_some() || from.iterator.is_some() || !is_plain_name(name) {
            return Ok(None);
        }
        let declared = self.argument_declared_type(Place::of(run, site), name)?;
        let Some(declared) = declared.filter(|_| from.element.is_some()) else { return Ok(declared.map(|declared| declared.text)) };
        let written = run.texts.keep(trim(run.texts.get(declared.text)));
        Ok(self.declared_element_in(language, written, declared.file, None)?.map(|element| element.text))
    }

    /// The declared type of the property that a receiver ends in, where a nearer binding types its head (`guard let screen` in
    /// front of `screen.view.kickOff()`): a property of the class that `bound` leads to, or one of the class of a library that
    /// the binding states.
    // port: src/core/symbol-linker.ts#boundPropertyType@7090bbb97286
    pub(super) fn bound_property_type(self, site: Site<'m>, receiver: &[Segment], bound: Option<Point>) -> Res<Option<Text>> {
        let language = self.run.language_of(site.file);
        let last = &receiver[receiver.len() - 1];
        if receiver.len() < 2 || last.call || last.ctor {
            return Ok(None);
        }
        if let Some(bound) = bound.filter(|bound| bound.type_file.is_some()) {
            let owner = match receiver.len() {
                2 => Some(bound),
                len => self.walk_chain(Some(bound), &receiver[1..len - 1], false, None, Some(language))?,
            };
            let Some(owner) = owner.filter(|owner| owner.type_file.is_some()) else { return Ok(None) };
            return Ok(self.field_declared_type((owner.type_name, owner.type_file), last.name, true)?.map(|field| field.text));
        }
        if receiver.len() != 2 || !self.has_library_properties(site.file) {
            return Ok(None);
        }
        let Some(stated) = self.nearer_written_type(site, language)?.and_then(Text::said) else { return Ok(None) };
        let library = self.library_receiver_type_of(Place::of(self.run, site), &receiver[..1], Some(stated))?;
        library.map_or(Ok(None), |library| self.library_property_of(site.file, library, last.name))
    }
}
