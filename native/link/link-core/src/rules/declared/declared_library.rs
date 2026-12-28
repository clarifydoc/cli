//! What the declarations say of types by their names alone: the type of a library that a receiver is declared with, and the
//! types that the fields of one name have.

use super::library_types::is_dynamic_type;
use crate::basics::names::{after_last, before_generics, before_last_point, last_step};
use crate::shape::is_plain_name;
use crate::{Cx, Site};
use js_regex::js_regex;
use link_api::{is_said, NumberSet, Text};
use link_shared::{is_builtin_type, library_receiver_type};
use model::{is_space, says, trim, FileId, FunctionInfo, FunctionInfoLocalTypes, Id};

impl<'r, 'm> Cx<'r, 'm> {
    /// The last name of the type that `head` is declared with, where that is a type of a library or of the language: one that
    /// the language states (`String`, `string_view`) and that no class, alias or typedef of the project spells. The call goes to
    /// that type, so a method of the project with the called name is a namesake and never the target.
    // port: src/core/symbol-linker.ts#receiverDeclaredLibrary@6e1baba91005
    pub(crate) fn receiver_declared_library(self, site: Site<'m>, head: Text) -> Option<Text> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let owner = run.texts.get(site.symbol).split_once('.').filter(|(owner, _)| !owner.is_empty());
        let callable = self.callable_around(site, owner)?;
        let mut raw = match self.locals_visible_at(callable, Some(site.line)).find(|local| local.name == head) {
            // A type that is read off a call, an element or a pattern is a guess, which a method of the project may outrank.
            Some(local) => (!self.is_type_guessed(local)).then(|| local.r#type.into()),
            None => match callable.of(model).params.of(model).iter().find(|param| param.name == head) {
                Some(param) => param.type_as_written.or(param.r#type).map(Text::from),
                None => {
                    let class = owner.and_then(|(owner, _)| self.class_parts_named(site.file).of_text(&run.texts, owner).next());
                    let field = class.and_then(|class| class.of(model).properties.of(model).iter().find(|field| field.name == head));
                    field.and_then(|field| field.r#type).map(Text::from)
                }
            },
        };
        if site.call.receiver_untyped(model).is_some() {
            raw = self.nearer_type_of(site).or(raw);
        }
        let raw = raw.and_then(Text::said).map(|raw| run.texts.get(raw))?;
        if is_said(self.receiver_type_name(Some(raw), language, false)) {
            return None;
        }
        let peeled = library_receiver_type(raw, language, false, run)?;
        let bare = without_qualifiers(peeled);
        let leaf = last_step(&bare);
        if !is_plain_name(leaf) || is_dynamic_type(leaf) || !is_builtin_type(leaf, language, run) {
            return None;
        }
        let leaf = run.texts.keep(leaf);
        (!self.tables.class_catalog.contains(leaf) && !self.is_alias_name(leaf)).then_some(leaf)
    }

    /// The function that the caller of the site is: of several with its name the one whose lines hold the call. `None` where not
    /// exactly one is left.
    fn callable_around(self, site: Site<'m>, owner: Option<(&str, &str)>) -> Option<Id<FunctionInfo>> {
        let (run, model) = (self.run, self.run.model());
        let mut spelled: Vec<Id<FunctionInfo>> = self.functions_named(site.file, site.symbol).collect();
        if let (true, Some((owner, method))) = (spelled.is_empty(), owner) {
            let classes = self.class_parts_named(site.file).of_text(&run.texts, owner);
            let methods = classes.flat_map(|class| class.of(model).methods.ids());
            spelled = methods.filter(|own| run.text(own.of(model).name) == method).collect();
        }
        if spelled.len() > 1 {
            spelled.retain(|own| (own.of(model).line..=own.of(model).end_line).contains(&site.line));
        }
        <[_; 1]>::try_from(spelled).ok().map(|[own]| own)
    }

    /// Whether the author has not written the type on the variable.
    fn is_type_guessed(self, local: &FunctionInfoLocalTypes) -> bool {
        let model = self.run.model();
        local.soft(model).is_some()
            || local.destructured(model).is_some()
            || says(local.from)
            || local.element(model).is_some()
            || local.iterator(model).is_some()
            || local.received(model).is_some()
            || local.member(model).is_some()
            || says(local.alias_of(model))
    }

    /// The type that a nearer binding of the receiver states beside the name, as it is written.
    // port: src/extractors/shared/call-graph.ts#nearerTypeOf@480e8a752755
    pub(crate) fn nearer_type_of(self, site: Site<'m>) -> Option<Text> {
        let model = self.run.model();
        let handed_on = || {
            let from = site.call.receiver_from(model)?.of(model);
            from.r#type.filter(|_| from.element.is_none() && from.awaited.is_none()).map(Text::from)
        };
        site.receiver_type.or_else(handed_on)
    }

    /// Whether some class of the project has a field of the name whose type, without its wrappers, has the last name of the
    /// target.
    // port: src/core/symbol-linker.ts#fieldNamedHolds@8caeb820e3ce
    pub(crate) fn field_named_holds(self, name: Text, target: Text) -> bool {
        let texts = &self.run.texts;
        let held = self.caches.rules.declared.field_types_by_name.get_or_init(|| self.index_field_types());
        texts.find(last_step(texts.get(target))).is_some_and(|target| held.contains(&(name, target)))
    }

    fn index_field_types(self) -> NumberSet<(Text, Text)> {
        let (run, model) = (self.run, self.run.model());
        let mut held = NumberSet::default();
        for file in run.files() {
            for field in file.classes.of(model).iter().flat_map(|class| class.properties.of(model)) {
                let written = field.r#type.map(|written| run.text(written)).filter(|written| !written.is_empty());
                let peeled = written.and_then(|written| library_receiver_type(written, file.language, false, run));
                let leaf = peeled.map_or("", |peeled| last_step(trim(before_generics(peeled))));
                if !leaf.is_empty() {
                    held.insert((field.name.into(), run.texts.keep(leaf)));
                }
            }
        }
        held
    }

    /// The method that the file declares at the line under the name (`Garage.park`), in any part of the class.
    // port: src/core/symbol-linker.ts#memberDeclaredAt@4f97e6da3526
    pub(crate) fn member_declared_at(self, file: FileId, symbol: Text, line: u32) -> Option<Id<FunctionInfo>> {
        let (run, model) = (self.run, self.run.model());
        let symbol = run.texts.get(symbol);
        let name = after_last(symbol, ".");
        let owner = run.texts.find(before_last_point(symbol))?;
        let is_it = |own: &Id<FunctionInfo>| own.of(model).line == line && run.text(own.of(model).name) == name;
        self.class_parts_named(file).of(owner).find_map(|class| class.of(model).methods.ids().find(is_it))
    }
}

/// The path of a type without its arguments, the words that qualify it, and its marks.
pub(super) fn without_qualifiers(written: &str) -> String {
    let bare = written.split(['<', '(']).next().unwrap_or("");
    let words = js_regex!(r"\b(?:const|volatile|mutable|static|constexpr|struct|class|typename)\b", "g");
    words.replace(bare, "").chars().filter(|c| !is_space(*c) && !matches!(c, '&' | '*' | '?' | '!')).collect()
}
