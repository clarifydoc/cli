//! What the project adds to the collections of its own types (`extension on List<Club> { … }`).

use super::library_types::SELF_HEADS;
use super::memo::{CollectionExtension, Extension};
use crate::languages::same_type_space;
use crate::{Cx, Link, Place, Res, Segment, Site, TypeRef};
use link_api::{NumberMap, Text};
use model::{trim, Confidence, FunctionInfo, Language, ManifestFactsHas, SymbolLinkStrategy};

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
        let known = &self.caches.rules.declared.collection_extensions;
        if let Some(known) = known.get() {
            return Ok(known);
        }
        let (run, model) = (self.run, self.run.model());
        let mut index: NumberMap<Text, Vec<CollectionExtension>> = NumberMap::default();
        for file in run.files().iter().filter(|file| run.gives(file.language, ManifestFactsHas::CollectionElementOf)) {
            let mut add = |function: &FunctionInfo, class: Option<Text>| -> Res<()> {
                let Some(receiver) = function.params.of(model).iter().find(|param| param.is_receiver(model) == Some(true)) else { return Ok(()) };
                let written = receiver.r#type.map(Text::from);
                let text = written.map(|written| run.texts.get(written));
                let Some(element) = self.collection_element_name(text, file.language)? else { return Ok(()) };
                let name = Text::from(function.name);
                let symbol = class.map_or(name, |class| run.texts.keep(&[run.texts.get(class), ".", run.text(function.name)].concat()));
                let collection = run.texts.keep(collection_name(text.unwrap_or("")));
                let extension = Extension { file: file.file_path, symbol, line: function.line, receiver: Text::EMPTY, written, language: file.language };
                index.entry(name).or_default().push(CollectionExtension { extension, element, collection });
                Ok(())
            };
            for function in file.functions.of(model) {
                add(function, None)?;
            }
            for class in file.classes.of(model) {
                for method in class.methods.of(model) {
                    add(method, Some(run.class_name(class)))?;
                }
            }
        }
        Ok(known.get_or_init(|| index))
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
        let mut fitting: Vec<&CollectionExtension> = all.iter().filter(|one| same_type_space(run, place.file, one.extension.file)).collect();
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
        let Extension { file, symbol, line, .. } = one.extension;
        self.make_link(site, (file, symbol, line), Confidence::Inferred, SymbolLinkStrategy::Injection).map(Some)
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
