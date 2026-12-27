//! What the declarations say of types by their names alone: the type of a library that a receiver is declared with, and the
//! types that the fields of one name have.

use super::library_types::is_dynamic_type;
use crate::basics::names::{before_last_point, last_step};
use crate::tables::bare_supertype_name;
use crate::{Cx, Res, Site};
use js_regex::js_regex;
use link_api::{NumberMap, Text};
use link_shared::written::{is_one_word, is_word};
use link_shared::{is_builtin_type, library_receiver_type, split_top_level, Split, Tail};
use model::{is_space, trim, FileId, FunctionInfo, FunctionInfoLocalTypes, Id};

impl<'r, 'm> Cx<'r, 'm> {
    /// The last name of the type that `head` is declared with, where that is a type of a library or of the language: one that
    /// the language states (`String`, `string_view`) and that no class, alias or typedef of the project spells. The call goes to
    /// that type, so a method of the project with the called name is a namesake and never the target.
    // port: src/core/symbol-linker.ts#receiverDeclaredLibrary@6e1baba91005
    pub(crate) fn receiver_declared_library(self, site: Site<'m>, head: Text) -> Res<Option<Text>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let owner = run.texts.get(site.symbol).split_once('.').filter(|(owner, _)| !owner.is_empty());
        let Some(callable) = self.callable_around(site, owner)? else { return Ok(None) };
        let mut raw = match self.locals_visible_at(callable, Some(site.line)).find(|local| local.name == head) {
            // A type that is read off a call, an element or a pattern is a guess, which a method of the project may outrank.
            Some(local) => (!self.is_type_guessed(local)).then(|| local.r#type.into()),
            None => match callable.of(model).params.of(model).iter().find(|param| param.name == head) {
                Some(param) => param.type_as_written.or(param.r#type).map(Text::from),
                None => {
                    let class = owner.and_then(|(owner, _)| self.class_parts_named(site.file).of(run.texts.find(owner)?).next());
                    let field = class.and_then(|class| class.of(model).properties.of(model).iter().find(|field| field.name == head));
                    field.and_then(|field| field.r#type).map(Text::from)
                }
            },
        };
        if site.call.receiver_untyped(model).is_some() {
            raw = self.nearer_type_of(site).or(raw);
        }
        let Some(raw) = raw.and_then(Text::said).map(|raw| run.texts.get(raw)) else { return Ok(None) };
        if self.receiver_type_name(Some(raw), language, false).and_then(Text::said).is_some() {
            return Ok(None);
        }
        let Some(peeled) = library_receiver_type(raw, language, false, run) else { return Ok(None) };
        let bare = without_qualifiers(peeled);
        let leaf = last_step(&bare);
        let is_name = !leaf.is_empty() && !leaf.starts_with(|c: char| c.is_ascii_digit()) && leaf.chars().all(|c| is_word(c) || c == '$');
        if !is_name || is_dynamic_type(leaf) || !is_builtin_type(leaf, language, run) {
            return Ok(None);
        }
        let leaf = run.texts.keep(leaf);
        Ok((!self.tables.class_catalog.contains(leaf) && !self.is_alias_name(leaf)).then_some(leaf))
    }

    /// The function that the caller of the site is: of several with its name the one whose lines hold the call. `None` where not
    /// exactly one is left.
    fn callable_around(self, site: Site<'m>, owner: Option<(&str, &str)>) -> Res<Option<Id<FunctionInfo>>> {
        let (run, model) = (self.run, self.run.model());
        let mut spelled: Vec<Id<FunctionInfo>> = self.functions_named(site.file, site.symbol).collect();
        if let (true, Some((owner, method))) = (spelled.is_empty(), owner) {
            let classes = run.texts.find(owner).map(|owner| self.class_parts_named(site.file).of(owner)).into_iter().flatten();
            let methods = classes.flat_map(|class| class.of(model).methods.ids());
            spelled = methods.filter(|own| run.text(own.of(model).name) == method).collect();
        }
        if spelled.len() > 1 {
            spelled.retain(|own| (own.of(model).line..=own.of(model).end_line).contains(&site.line));
        }
        Ok(<[_; 1]>::try_from(spelled).ok().map(|[own]| own))
    }

    /// Whether the author has not written the type on the variable.
    fn is_type_guessed(self, local: &FunctionInfoLocalTypes) -> bool {
        let model = self.run.model();
        let is_said = |text: Option<model::Str>| text.is_some_and(|text| Text::from(text) != Text::EMPTY);
        local.soft(model).is_some()
            || local.destructured(model).is_some()
            || is_said(local.from)
            || local.element(model).is_some()
            || local.iterator(model).is_some()
            || local.received(model).is_some()
            || local.member(model).is_some()
            || is_said(local.alias_of(model))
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
    pub(crate) fn field_named_holds(self, name: Text, target: Text) -> Res<bool> {
        let texts = &self.run.texts;
        let held = self.caches.rules.declared.field_types_by_name.get_or_init(|| self.index_field_types());
        Ok(texts.find(last_step(texts.get(target))).is_some_and(|target| held.contains_key(&(name, target))))
    }

    fn index_field_types(self) -> NumberMap<(Text, Text), ()> {
        let (run, model) = (self.run, self.run.model());
        let mut held = NumberMap::default();
        for file in run.files() {
            for field in file.classes.of(model).iter().flat_map(|class| class.properties.of(model)) {
                let written = field.r#type.map(|written| run.text(written)).filter(|written| !written.is_empty());
                let peeled = written.and_then(|written| library_receiver_type(written, file.language, false, run));
                let leaf = peeled.map_or("", |peeled| last_step(trim(peeled.split('<').next().unwrap_or(""))));
                if !leaf.is_empty() {
                    held.insert((field.name.into(), run.texts.keep(leaf)), ());
                }
            }
        }
        held
    }

    /// The name of `IRepo<Club, List<int>>` without its namespace, and its arguments. `None` for what is neither a name nor a name
    /// with arguments.
    // port: src/core/symbol-linker.ts#parseGenericType@3480e6ee9e3e
    pub(crate) fn parse_generic_type(self, written: &str) -> Res<Option<(Text, Vec<Text>)>> {
        let texts = &self.run.texts;
        Ok(generic_parts(written).map(|(name, args)| (texts.keep(name), args.into_iter().map(|arg| texts.keep(arg)).collect())))
    }

    /// The method that the file declares at the line under the name (`Garage.park`), in any part of the class.
    // port: src/core/symbol-linker.ts#memberDeclaredAt@4f97e6da3526
    pub(crate) fn member_declared_at(self, file: FileId, symbol: Text, line: u32) -> Res<Option<Id<FunctionInfo>>> {
        let (run, model) = (self.run, self.run.model());
        let symbol = run.texts.get(symbol);
        let name = symbol.rsplit('.').next().unwrap_or(symbol);
        let Some(owner) = run.texts.find(before_last_point(symbol)) else { return Ok(None) };
        let is_it = |own: &Id<FunctionInfo>| own.of(model).line == line && run.text(own.of(model).name) == name;
        Ok(self.class_parts_named(file).of(owner).find_map(|class| class.of(model).methods.ids().find(is_it)))
    }
}

/// The path of a type without its arguments, the words that qualify it, and its marks.
pub(super) fn without_qualifiers(written: &str) -> String {
    let bare = written.split(['<', '(']).next().unwrap_or("");
    let words = js_regex!(r"\b(?:const|volatile|mutable|static|constexpr|struct|class|typename)\b", "g");
    words.replace(bare, "").chars().filter(|c| !is_space(*c) && !matches!(c, '&' | '*' | '?' | '!')).collect()
}

fn generic_parts(written: &str) -> Option<(&str, Vec<&str>)> {
    let written = trim(written);
    let written = written.strip_suffix('?').unwrap_or(written);
    let (head, inner) = written.split_once('<').map_or((written, None), |(head, inner)| (head, Some(inner)));
    let name = bare_supertype_name(head);
    if !is_one_word(name) {
        return None;
    }
    let Some(inner) = inner else { return Some((name, Vec::new())) };
    let by = Split { brackets: "<>[]()", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() };
    let args = split_top_level(inner.strip_suffix('>')?, by);
    args.iter().all(|arg| !arg.is_empty()).then_some((name, args))
}
