//! What a variable that a call hands over is declared as: a parameter or a local of the function around it, or a field.

use crate::tables::InFile;
use crate::{Cx, Res};
use js_regex::js_regex;
use link_api::{OverloadTypeKey, Text};
use link_shared::written::matching_bracket;
use model::{is_space, said, ClassInfo, FileId, FunctionInfo, FunctionInfoLocalTypes, Id, ParamInfo, PropertyInfo};
use std::borrow::Cow;

/// Where a variable is read (`{ fn, cls }` and the callback `inherited` of the TypeScript).
#[derive(Clone, Copy)]
pub(crate) struct VariableSite {
    pub function: Id<FunctionInfo>,
    /// The line whose locals count, of a function that states the blocks of them. All of them without one.
    pub line: Option<u32>,
    /// The class whose fields the function sees, in the file of the call.
    pub class: Option<InFile<ClassInfo>>,
    /// Whether a field of a base counts too.
    pub inherited: bool,
}

/// What is read of a local that has the name of the variable.
#[derive(Clone, Copy, Debug)]
pub(crate) struct NamedLocal<'m> {
    /// Its declared type; empty where it states none.
    pub written: &'m str,
    /// Its initializer.
    pub from: Option<&'m str>,
    /// Whether it is declared as a pointer.
    pub pointer: bool,
}

/// `auto club = Club(3);`: the class that the only initializer of a local builds, a call with nothing read off its result
/// (`Club(3).coach()`).
// port: src/core/symbol-linker.ts#constructedType@d02eb7223e9d
fn constructed_type<'m>(locals: &[NamedLocal<'m>], is_class: &dyn Fn(&str) -> bool) -> Option<&'m str> {
    let [NamedLocal { written: "", from: Some(from), .. }] = locals else { return None };
    let from = from.trim_end_matches(is_space);
    let head = js_regex!(r"^([A-Za-z_]\w*)\s*[({]").exec(from, 0)?;
    let end = matching_bracket(from, head.end() - 1, "\"")?;
    let class = head.get(1)?;
    (end + 1 >= from.len() && is_class(class)).then_some(class)
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The type that the variable is declared with, as written: that of a parameter of the function, of a typed local, of a
    /// field of the class, then of one of its bases. A local that only its initializer states hides a field of its name: what
    /// types it is that call or read, or nothing does.
    // port: src/core/symbol-linker.ts#declaredVariableType@dce27b18345e
    pub(crate) fn declared_variable_type(self, name: &str, site: VariableSite, is_class: &dyn Fn(&str) -> bool) -> Res<Option<&'m str>> {
        self.declared_among(name, site, &self.locals_named(name, site), is_class)
    }

    /// The same for a reader that knows the locals of the name itself; the line of the site is not read then.
    pub(crate) fn declared_among<'k>(self, name: &str, site: VariableSite, locals: &[NamedLocal<'k>], is_class: &dyn Fn(&str) -> bool) -> Res<Option<&'k str>>
    where
        'm: 'k,
    {
        let run = self.run;
        let is_written = |written: &&'k str| !written.is_empty();
        let local = self
            .param_named(name, site)
            .and_then(|param| param.r#type.map(|written| run.text(written)))
            .or_else(|| locals.iter().map(|local| local.written).find(is_written))
            .or_else(|| constructed_type(locals, is_class));
        if local.is_some_and(|local| !local.is_empty()) || locals.iter().any(|local| local.from.is_some()) {
            return Ok(local.filter(is_written));
        }
        let Some((file, class)) = site.class else { return Ok(None) };
        if let Some(own) = self.own_field(class, name) {
            return Ok(own.r#type.map(|written| run.text(written)).filter(is_written));
        }
        match run.texts.find(name) {
            Some(name) if site.inherited => self.inherited_field_type(class, file, name),
            _ => Ok(None),
        }
    }

    /// The locals of the name that the line of the variable sees.
    fn locals_named(self, name: &str, site: VariableSite) -> Vec<NamedLocal<'m>> {
        let (run, model) = (self.run, self.run.model());
        let named = self.locals_visible_at(site.function, site.line).filter(|local| run.text(local.name) == name);
        let seen = |local: &'m FunctionInfoLocalTypes| NamedLocal {
            written: run.text(local.r#type),
            from: said(local.from).map(|from| run.text(from)),
            pointer: local.pointer(model).is_some(),
        };
        named.map(seen).collect()
    }

    /// The parameter of the name, which is no receiver.
    fn param_named(self, name: &str, site: VariableSite) -> Option<&'m ParamInfo> {
        let (run, model) = (self.run, self.run.model());
        site.function.of(model).params.of(model).iter().find(|param| run.text(param.name) == name && param.is_receiver(model) != Some(true))
    }

    /// The field of the name that the class itself declares.
    fn own_field(self, class: Id<ClassInfo>, name: &str) -> Option<&'m PropertyInfo> {
        class.of(self.run.model()).properties.of(self.run.model()).iter().find(|field| self.run.text(field.name) == name)
    }

    /// The declared type of a field that the class has from a base, for a reader in the file (`inherited_field`).
    // port: src/core/symbol-linker.ts#inheritedFieldType@4c750b033da9
    // port: src/core/symbol-linker.ts#inheritedFieldOf@1967437262e9
    pub(crate) fn inherited_field_type(self, class: Id<ClassInfo>, file: FileId, name: Text) -> Res<Option<&'m str>> {
        let known = &self.caches.rules.names.inherited_fields;
        let found = known.get_or_try((class, file, name), || Res::Ok(self.inherited_field((file, class), name)?.and_then(|field| field.r#type)))?;
        Ok(found.map(|written| self.run.text(written)))
    }

    /// The key that overloads compare the variable by, `?` where nothing declares it. With `pointers` a variable that is
    /// declared as a pointer is keyed as one, its stars behind the type.
    // port: src/core/symbol-linker.ts#variableKind@7bb5fda038c3
    pub(crate) fn variable_kind(
        self,
        written: &'m str,
        site: VariableSite,
        key_of: OverloadTypeKey,
        is_class: &dyn Fn(&str) -> bool,
        pointers: bool,
    ) -> Res<Cow<'m, str>> {
        let key_of = |spelled: Cow<'m, str>| match spelled {
            Cow::Borrowed(spelled) => Ok(key_of(spelled)),
            Cow::Owned(spelled) => Ok(Cow::Owned(key_of(&spelled).into_owned())),
        };
        let locals = self.locals_named(written.strip_prefix('*').unwrap_or(written), site);
        self.variable_kind_among(written, site, &locals, &key_of, is_class, pointers)
    }

    /// The same for a reader that knows the locals of the name itself, which is `written` without its star.
    pub(crate) fn variable_kind_among<'k>(
        self,
        written: &'k str,
        site: VariableSite,
        locals: &[NamedLocal<'k>],
        key_of: &dyn Fn(Cow<'k, str>) -> Res<Cow<'k, str>>,
        is_class: &dyn Fn(&str) -> bool,
        pointers: bool,
    ) -> Res<Cow<'k, str>>
    where
        'm: 'k,
    {
        let (run, model) = (self.run, self.run.model());
        let unknown = Cow::Borrowed("?");
        // `*name`: what a pointer to a class points at. An iterator or a smart pointer states nothing that overloads compare.
        let dereferenced = written.strip_prefix('*');
        let name = dereferenced.unwrap_or(written);
        let Some(declared) = self.declared_among(name, site, locals, is_class)? else { return Ok(unknown) };
        let mut spelled: Cow<'k, str> = Cow::Borrowed(declared);
        if pointers && dereferenced.is_none() {
            if let Some(param) = self.param_named(name, site) {
                if let Some(whole) = param.type_as_written.map(|whole| run.text(whole)).filter(|whole| whole.contains('*')) {
                    spelled = Cow::Borrowed(whole);
                }
            } else {
                let own = || site.class.and_then(|(_, class)| self.own_field(class, name));
                let pointed = if locals.is_empty() {
                    own().is_some_and(|field| field.pointer(model).is_some())
                } else {
                    locals.iter().any(|local| local.written == declared && local.pointer)
                };
                if pointed {
                    spelled = Cow::Owned(format!("{declared}*"));
                }
            }
        }
        let key = key_of(spelled)?;
        // A type that the parameter of a template decides (`range_value_t<T>`) is unknown, unless its head is a class of the
        // project. Written as it is (`~`), it still meets a parameter that is written the same.
        let depends = site.function.of(model).dependent_typed(model).unwrap_or_default().of(model).iter().any(|own| run.text(*own) == name);
        if depends && !is_class(&key) {
            return Ok(if key.starts_with('~') { key } else { Cow::Owned(format!("~{key}")) });
        }
        Ok(if dereferenced.is_some() && !is_class(&key) { unknown } else { key })
    }
}
