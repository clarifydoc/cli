//! What the project adds to the collections of its own types (`extension on List<Club> { … }`).
use super::memo::CollectionExtension;
use crate::basics::limits::SELF_HEADS;
use crate::classes::Hit;
use crate::languages::same_type_space;
use crate::{Cx, Link, Place, Res, Segment, Site, TypeRef};
use link_api::{once_or_try, NumberMap, Text};
use model::{trim, Confidence, Language, ManifestFactsHas, SymbolLinkStrategy};

/// The collection's own name: `List` of `List<Club>?`.
fn collection_name(written: &str) -> &str {
    trim(written.split(['<', '?']).next().unwrap_or(written))
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The type that a declared collection holds, as a receiver is read (`List<Club>` → `Club`).
    // port: src/core/symbol-linker.ts#collectionElementName@5568c9155052
    fn collection_element_name(self, written: Option<&str>, language: Language) -> Res<Option<Text>> {
        let Some(element_of) = self.run.ask(language).collection_element_of()? else { return Ok(None) };
        let element = element_of(trim(written.unwrap_or("")), None);
        Ok(element.filter(|element| !element.is_empty()).and_then(|element| self.receiver_type_name(Some(&element), language, false)))
    }

    /// The extensions on collections by their name.
    // port: src/core/symbol-linker.ts#buildCollectionExtensionIndex@d172ef456567
    fn collection_extensions(self) -> Res<&'r NumberMap<Text, Vec<CollectionExtension>>> {
        once_or_try(&self.caches.rules.declared.collection_extensions, || {
            let run = self.run;
            let mut index: NumberMap<Text, Vec<CollectionExtension>> = NumberMap::default();
            for file in run.files().iter().filter(|file| run.gives(file.language, ManifestFactsHas::CollectionElementOf)) {
                for (class, function, receiver) in self.with_a_receiver(file) {
                    let written = receiver.r#type.map(|written| run.text(written));
                    let Some(element) = self.collection_element_name(written, file.language)? else { continue };
                    let name = Text::from(function.name);
                    let symbol = class.map_or(name, |class| run.texts.member(run.class_name(class), function.name));
                    let collection = run.texts.keep(collection_name(written.unwrap_or("")));
                    let hit = Hit { file: file.file_path, symbol, line: function.line };
                    index.entry(name).or_default().push(CollectionExtension { hit, element, collection });
                }
            }
            Ok(index)
        })
    }

    /// The one extension on a collection of the element that the receiver is declared to hold: a parameter, a local, or a field
    /// of the caller's class. Of several it is that on the receiver's own collection, since an extension on `Iterable<Club>`
    /// answers a `List<Club>` too. `stated` is what a nearer binding of the receiver says, read instead of the names of the
    /// function.
    // port: src/core/symbol-linker.ts#collectionExtensionLink@6c1c0c379138
    pub(crate) fn collection_extension_link(self, site: Site<'m>, place: Place, receiver: &[Segment], method: Text, stated: Option<Text>) -> Res<Option<Link>> {
        if !(1..=2).contains(&receiver.len()) || receiver.iter().any(|step| step.call || step.ctor) {
            return Ok(None);
        }
        let (run, language) = (self.run, self.run.language_of(place.file));
        let all = self.collection_extensions()?.get(&method).map_or(&[][..], Vec::as_slice);
        let mut fitting: Vec<&CollectionExtension> = all.iter().filter(|one| same_type_space(run, place.file, one.hit.file)).collect();
        if fitting.is_empty() {
            return Ok(None);
        }
        let written = match (stated, receiver) {
            (Some(stated), _) => Some(stated),
            (None, [name]) => self.type_of_name(place, name.name)?,
            (None, [head, field]) if SELF_HEADS.contains(&run.texts.get(head.name)) => self.field_type(place, field.name),
            _ => return Ok(None),
        };
        let written = written.map(|written| run.texts.get(written));
        let Some(element) = self.collection_element_name(written, language)? else { return Ok(None) };
        fitting.retain(|one| one.element == element);
        if fitting.len() > 1 {
            let own = run.texts.find(collection_name(written.unwrap_or("")));
            fitting.retain(|one| Some(one.collection) == own);
        }
        let [one] = fitting[..] else { return Ok(None) };
        self.make_link(site, one.hit, Confidence::Inferred, SymbolLinkStrategy::Injection).map(Some)
    }

    /// The type of the one local of the name, else of the parameter, else of the field of the caller's class.
    fn type_of_name(self, place: Place, name: Text) -> Res<Option<Text>> {
        let (model, language) = (self.run.model(), self.run.language_of(place.file));
        if let Some(caller) = self.enclosing_callable(place.file, place.symbol)? {
            let mut locals = self.locals_in_sight(place.symbol, caller).filter(|local| self.same_name(language, local.name.into(), name));
            if let Some(local) = locals.next() {
                return Ok(locals.next().is_none().then(|| local.r#type.into()));
            }
            let param = caller.of(model).params.of(model).iter().find(|param| self.same_name(language, param.name.into(), name));
            if let Some(written) = param.and_then(|param| param.r#type) {
                return Ok(Some(written.into()));
            }
        }
        Ok(self.field_type(place, name))
    }

    /// The type of the field as the caller's class declares it.
    fn field_type(self, place: Place, name: Text) -> Option<Text> {
        let class = self.class_info(TypeRef { file: place.file, name: place.consumer.said()? })?;
        let language = self.run.language_of(place.file);
        let field = class.properties.of(self.run.model()).iter().find(|field| self.same_name(language, field.name.into(), name))?;
        field.r#type.map(Text::from)
    }
}
