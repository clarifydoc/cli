//! A member that is read without a call, in a language where nothing has to declare an attribute.

use crate::basics::limits::MAX_RECEIVER_CHAIN;
use crate::basics::names::{after_last, before_last_point};
use crate::calls::Place;
use crate::classes::MemberSide;
use crate::lookup::constants::lexical_path_of;
use crate::tables::classes_open_at;
use crate::{Cx, Res, Site, TypeRef};
use js_regex::js_regex;
use link_api::{LexicalPath, Text};
use model::{ClassInfo, FileId, ManifestFactsHas};

impl<'m> Cx<'_, 'm> {
    /// Whether the member that a name with a dot reads (`transfer.name`) may be the method that was found. It may be an
    /// attribute that no method stands behind, a column above all. Once the receiver is of a class of the project, only that
    /// class, one it descends from or one it mixes in answers: false where none has the member, and where the one that was
    /// found is a namesake of one of them at another path (`Pages::Transfer#name` for a `Transfer`). True for every other name,
    /// and where the class of the receiver is not known here.
    // port: src/core/symbol-linker.ts#readByItsType@7485332e08d7
    pub(super) fn read_by_its_type(self, site: Site<'m>) -> Res<bool> {
        let (run, texts, language) = (self.run, &self.run.texts, self.run.language_of(site.file));
        let member = after_last(texts.get(site.name), ".");
        if !run.gives(language, ManifestFactsHas::LexicalConstants) || !js_regex!(r"^[A-Za-z_]\w*[?!]?$").test(member) {
            return Ok(true);
        }
        let place = Place::of(run, site);
        let point = if let Some(stated) = site.receiver_type.and_then(Text::said) {
            self.instance_point(stated, site.file, place.consumer, false)?
        } else {
            let receiver = self.call_receiver(site, language)?;
            let Some(receiver) = receiver.filter(|receiver| !receiver.is_empty() && receiver.len() <= MAX_RECEIVER_CHAIN + 1) else { return Ok(true) };
            if self.receiver_cut_name(site) {
                return Ok(true);
            }
            self.chain_point(place, &receiver, 0, false, None, None)?
        };
        let Some(class) = point.and_then(|point| point.class()).filter(|class| class.name != Text::EMPTY) else { return Ok(true) };
        let Some(own) = self.class_info(TypeRef { name: self.declared_type_name(class.file, class.name)?, ..class }) else { return Ok(true) };
        let Some(hit) = self.find_method_in_class(class.name, class.file, texts.keep(member), None, MemberSide::Instance, false)? else { return Ok(false) };
        let owner = texts.find(before_last_point(texts.get(hit.symbol))).and_then(|name| self.class_info(TypeRef { name, file: hit.file }));
        let Some(owner) = owner.filter(|owner| !std::ptr::eq(*owner, own)) else { return Ok(true) };
        let Some(path_of) = lexical_path_of(run, language)? else { return Ok(true) };
        let (own_path, owner_path) = (self.path_in(path_of, class.file, own), self.path_in(path_of, hit.file, owner));
        let descends = || self.is_ancestor_at(language, texts.keep(&own_path), texts.keep(&owner_path));
        let leaf = |class: &ClassInfo| after_last(texts.get(run.class_name(class)), ":");
        if leaf(owner) == leaf(own) {
            return Ok(owner_path == own_path || descends()?);
        }
        let name = run.class_name(owner);
        let declares = self.tables.class_files.of(name).iter().filter_map(|file| Some((*file, self.class_info(TypeRef { name, file: *file })?)));
        Ok(declares.map(|(file, class)| self.path_in(path_of, file, class)).all(|path| path == owner_path) || descends()?)
    }

    /// Whether the name is a field of the class around the call or of a base of it (the initializer of a member in a
    /// constructor, read as a call).
    // port: src/core/symbol-linker.ts#namesOwnField@c0f2348484c6
    pub(super) fn names_own_field(self, site: Site<'m>, owner: Option<Text>, name: Text) -> Res<bool> {
        let model = self.run.model();
        let classes = self.run.analysis(site.file).classes.of(model);
        let has = |class: &ClassInfo| class.properties.of(model).iter().any(|property| property.name == name);
        let around = classes_open_at(model, classes, site.line, false).first().map(|class| &classes[*class as usize]);
        // The classes above are looked up even where the one around has the field, as in TypeScript.
        let above = owner.and_then(Text::said).map(|owner| self.classes_above(owner)).transpose()?;
        Ok(around.is_some_and(has) || above.is_some_and(|above| above.classes.iter().any(|class| has(class.of(model)))))
    }

    fn path_in(self, path_of: LexicalPath, file: FileId, class: &'m ClassInfo) -> String {
        path_of(class, self.run.analysis(file).classes.of(self.run.model()), self.run)
    }
}
