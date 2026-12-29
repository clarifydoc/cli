//! What the views and the serializers of the project state in their bodies: the serializer of a view, and the fields of a serializer.

use crate::builtins::is_builtin_call;
use crate::dispatch::classes::{Chain, ClassAt, ClassIndex};
use crate::facts::{serializer_class, MetaFields, SerializerFields, SERIALIZER_FIELDS, VIEW_CLASS};
use link_api::{NumberMap, Res, Text};
use link_shared::dispatch::{facts_of, DispatchCx};
use link_shared::written::{is_name, is_one_word};
use model::{said, FileId};

/// The classes of the project with what their files state of them (`PythonClassIndex`).
pub struct Serializers<'c, 'r, 'm> {
    pub classes: ClassIndex<'c, 'r, 'm>,
    of_views: NumberMap<(FileId, Text), Text>,
    fields: NumberMap<(FileId, Text), SerializerFields>,
}

impl<'c, 'r, 'm> Serializers<'c, 'r, 'm> {
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.constructor@957bb9d68d42
    pub fn new(cx: &'c DispatchCx<'r, 'm>) -> Res<Self> {
        let run = cx.run;
        let (mut of_views, mut fields) = (NumberMap::default(), NumberMap::default());
        for file in cx.files() {
            for fact in facts_of(run, file, VIEW_CLASS) {
                if let Some(owner) = said(fact.owner) {
                    // The last fact of a class holds, though it states no serializer.
                    let stated = serializer_class(run, fact)?.unwrap_or(Text::EMPTY);
                    of_views.insert((file.file_path, owner.into()), stated);
                }
            }
            for fact in facts_of(run, file, SERIALIZER_FIELDS) {
                if let Some(owner) = said(fact.owner) {
                    fields.insert((file.file_path, owner.into()), SerializerFields::read(run, fact)?);
                }
            }
        }
        Ok(Serializers { classes: ClassIndex::new(cx), of_views, fields })
    }

    fn fields_of(&self, class: ClassAt) -> Option<&SerializerFields> {
        self.fields.get(&(class.file.file_path, self.classes.cx.run.class_name(class.class)))
    }

    /// The functions that the fields of a serializer run on their value, as written.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.validatorsOf@562a441cae80
    pub fn validators_of(&self, class: ClassAt) -> &[Text] {
        self.fields_of(class).map_or(&[], |fields| &fields.validators)
    }

    /// The methods that compute a field of a serializer.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.methodFieldsOf@6f7e1fe2fa50
    pub fn method_fields_of(&self, class: ClassAt) -> &[Text] {
        self.fields_of(class).map_or(&[], |fields| &fields.method_fields)
    }

    /// The serializers of the project that are fields of a serializer.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.nestedSerializersOf@06804a6b03f0
    pub fn nested_serializers_of(&self, class: ClassAt<'m>) -> Res<Vec<ClassAt<'m>>> {
        let mut found = Vec::new();
        for written in self.fields_of(class).into_iter().flat_map(|fields| &fields.nested) {
            if let Some(child) = self.classes.class_named(self.classes.cx.run.texts.get(*written), class.file)? {
                if self.is_serializer(child)? {
                    found.push(child);
                }
            }
        }
        Ok(found)
    }

    /// Whether a serializer declares a field of the name, or lists it in the `Meta.fields` that stands nearest to it.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.hasField@cce719886350
    pub fn has_field(&self, chain: &Chain, name: &str) -> bool {
        let is_it = |field: &Text| self.classes.cx.run.texts.get(*field) == name;
        let stated = || chain.classes.iter().filter_map(|class| self.fields_of(*class));
        if stated().any(|fields| fields.fields.iter().any(is_it)) {
            return true;
        }
        match stated().find_map(|fields| fields.meta_fields.as_ref()) {
            Some(MetaFields::All) => true,
            Some(MetaFields::Of(names)) => names.iter().any(is_it),
            None => false,
        }
    }

    /// Whether a class ends on one of the serializers of the library.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.isSerializer@ed6f3e5030f0
    pub fn is_serializer(&self, class: ClassAt<'m>) -> Res<bool> {
        let texts = &self.classes.cx.run.texts;
        let is_library =
            |base: &Text| matches!(texts.get(*base), "BaseSerializer" | "Serializer" | "ModelSerializer" | "HyperlinkedModelSerializer" | "ListSerializer");
        Ok(self.classes.chain_of(class)?.external.iter().any(is_library))
    }

    /// Whether the view has a `get_serializer` of its own that builds nothing but other serializers than the stated one.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.buildsAnother@dce86733631f
    fn builds_another(&self, chain: &Chain<'m>, stated: ClassAt<'m>) -> Res<bool> {
        let run = self.classes.cx.run;
        let Some(own) = self.classes.declared_along(chain, "get_serializer", 0) else { return Ok(false) };
        let mut builds = false;
        for call in own.function.calls.of(run.model()) {
            let name = run.text(call.name);
            if is_builtin_call(name) || name.strip_prefix("kwargs.").is_some_and(is_one_word) || name == "self.get_serializer_context" {
                continue;
            }
            let built = self.classes.class_named(name, chain.classes[own.at].file)?;
            match built.filter(|built| !built.is(stated)) {
                Some(built) if self.is_serializer(built)? => builds = true,
                _ => return Ok(false),
            }
        }
        Ok(builds)
    }

    /// The serializer that a view states, where nothing says that it builds another one.
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.viewSerializer@e65580ab3aaa
    // port: src/extractors/plugins/python/django/drf.ts#PythonClassIndex.viewFact@a3a4a78112e5
    pub fn view_serializer(&self, chain: &Chain<'m>) -> Res<Option<ClassAt<'m>>> {
        if self.classes.declared_along(chain, "get_serializer_class", 0).is_some() {
            return Ok(None);
        }
        for class in &chain.classes {
            let stated = self.of_views.get(&(class.file.file_path, self.classes.cx.run.class_name(class.class)));
            let Some(written) = stated.and_then(|class| class.said()) else { continue };
            let Some(serializer) = self.classes.class_named(self.classes.cx.run.texts.get(written), class.file)? else { return Ok(None) };
            let holds = self.is_serializer(serializer)? && !self.builds_another(chain, serializer)?;
            return Ok(holds.then_some(serializer));
        }
        Ok(None)
    }
}

/// What a call on a local or a parameter names: `serializer.save` has the local and the method.
pub fn on_local(name: &str) -> Option<(&str, &str)> {
    name.split_once('.').filter(|(local, _)| is_name(local))
}
