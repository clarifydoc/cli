//! Calls whose name says nothing (`find`, `close`), told from those of the library by what they are called on.

use std::borrow::Cow;

use file_core::facts::{Call, Class, Function, Import, Local};
use file_core::is_type_shaped;
use lookup::{LookupMap, LookupSet};
use model::{is_word, receiver_type, without_space};

use crate::program::{Draft, Language};

type Names<'t> = LookupSet<Cow<'t, str>>;

/// The names that stand for the instance a method runs on.
// port: src/core/typed-receivers.ts#SELF_HEADS@985fb477b5c2
pub const SELF_HEADS: [&str; 7] = ["this", "self", "Self", "$this", "cls", "Me", "me"];

/// The names of methods that make an instance of their type.
// port: src/core/typed-receivers.ts#CTOR_NAMES@d39e5ef62123
const CTOR_NAMES: [&str; 7] = ["constructor", "__init__", "__construct", "New", "new", "init", "initialize"];

/// The type whose methods are called on a value of a written type. None: it is a list, a type of the language, or no one
/// type. A call on one of `wrappers` is one on what that holds. No language that is read here names a type by its owner.
///
// port: src/extractors/shared/type-parser.ts#receiverTypeName@ef52398b6d7e
pub fn receiver_type_name<'t>(raw: &'t str, builtin_types: &[&str], wrappers: &[&str]) -> Option<&'t str> {
    let is_named = |name: &str| receiver_type::is_name(name, true) && !receiver_type::is_absent(name) && !builtin_types.contains(&name);
    let name = receiver_type::last_part(receiver_type::peeled(raw, |name| wrappers.contains(&name))?)?;
    is_named(name).then_some(name)
}

/// Puts back the calls that were held as noise where what they are called on has a type that is named: a parameter, a
/// variable or a field. A bare one comes back where it can be a function of the project.
///
// port: src/core/typed-receivers.ts#restoreTypedReceiverCalls@f7dee9934c32
pub fn restore<'t, L: Language>(draft: &mut Draft<'t>, imports: &[Import<'t>], builtin_types: &[&str]) {
    if draft.members().all(|function| function.calls.held().next().is_none()) {
        return;
    }
    let is_private = |function: &&Function| !function.is_exported && !function.name.contains(['.', ':', '>']);
    let names_of = |imports: &mut dyn Iterator<Item = &Import<'t>>| imports.flat_map(|import| import.specifiers.iter().cloned()).collect();
    let file = InFile::<L> {
        private: draft.functions.iter().filter(is_private).map(|function| function.name.clone()).collect(),
        classes: draft.classes.iter().map(|class| class.name.clone()).collect(),
        imported: names_of(&mut imports.iter()),
        // A name of an import is the one of what it loads, and none of the project.
        functions: names_of(&mut imports.iter().filter(|import| !import.runs)),
        builtin_types,
        language: std::marker::PhantomData,
    };
    let none = Names::default();
    draft.functions.iter_mut().for_each(|function| file.restore(function, &none, &none));
    let types: Vec<(Names, Names)> = {
        let mut by_name: LookupMap<&str, &Class> = LookupMap::new();
        for class in &draft.classes {
            by_name.insert(&class.name, class);
        }
        draft.classes.iter().map(|class| members_of::<L>(class, &by_name, builtin_types)).collect()
    };
    for (class, (fields, methods)) in draft.classes.iter_mut().zip(&types) {
        class.methods.iter_mut().for_each(|method| file.restore(method, fields, methods));
    }
}

/// What the file says of names.
struct InFile<'t, 'b, L> {
    /// Its functions that no other file calls.
    private: Names<'t>,
    classes: Names<'t>,
    imported: Names<'t>,
    functions: Names<'t>,
    builtin_types: &'b [&'b str],
    language: std::marker::PhantomData<L>,
}

/// The fields of a type that have a type of their own, and its methods, with those of the types it extends.
fn members_of<'t, L: Language>(class: &Class<'t>, by_name: &LookupMap<&str, &Class<'t>>, builtin_types: &[&str]) -> (Names<'t>, Names<'t>) {
    let (mut fields, mut methods, mut seen) = (Names::default(), Names::default(), LookupSet::default());
    let is_typed = |of: &Option<Cow<str>>| of.as_deref().is_some_and(|of| receiver_type_name(of, builtin_types, L::WRAPPERS).is_some());
    let mut next = Some(class);
    while let Some(class) = next.filter(|class| seen.insert(&*class.name)) {
        class.fields.iter().filter(|field| is_typed(&field.of)).for_each(|field| {
            fields.insert(field.name.clone());
        });
        for method in &class.methods {
            if names_constructor(&method.name, &class.name) {
                method.params.iter().filter(|param| is_typed(&param.of)).for_each(|param| {
                    fields.insert(param.name.clone());
                });
            } else {
                methods.insert(method.name.clone());
            }
        }
        next = class.extends.as_deref().and_then(|name| by_name.get(name).copied());
    }
    (fields, methods)
}

/// Whether the method of a name makes an instance of the class of a name: by one of the shared names, or by that of the class. A
/// nested class that bears its path (`Paddock::Iterator`) is made by its own name.
///
// port: src/core/typed-receivers.ts#isConstructor@7527513c5654
pub fn names_constructor(method: &str, class: &str) -> bool {
    // Where there is no `::`, the cut of the TypeScript begins at -1 + 2.
    let own = class.rfind("::").map_or_else(|| class.char_indices().nth(1).map_or("", |(at, _)| &class[at..]), |at| &class[at + 2..]);
    CTOR_NAMES.contains(&method) || method == class || method == own
}

impl<'t, L: Language> InFile<'t, '_, L> {
    fn restore(&self, function: &mut Function<'t>, fields: &Names<'t>, methods: &Names<'t>) {
        if function.calls.held().next().is_none() {
            return;
        }
        let is_typed = |of: &str| receiver_type_name(of, self.builtin_types, L::WRAPPERS).is_some();
        let typed_params = function.params.iter().filter(|param| param.of.as_deref().is_some_and(is_typed));
        let is_known =
            |local: &&Local| is_typed(&local.of) || local.of.is_empty() && (local.from.is_some() || local.alias_of.is_some() || local.element_of.is_some());
        let typed_locals = function.locals.iter().filter(is_known).map(|local| &local.name);
        let own: Names = typed_params.map(|param| &param.name).chain(typed_locals).cloned().collect();
        let in_scope = |name: &str| own.contains(name) || fields.contains(name);
        let params: Names = function.params.iter().map(|param| param.name.clone()).collect();
        function.calls.restore(|call| {
            if call.name.contains('.') {
                return self.is_on_a_type(call, in_scope, methods);
            }
            let name = &call.name;
            // A name that the language has itself, unless the file has a function of its own by it.
            let is_predeclared = L::PREDECLARED.contains(&&**name) && !self.private.contains(name);
            if name.contains([':', '>']) || is_predeclared || params.contains(name) || in_scope(name) || self.functions.contains(name) {
                return false;
            }
            call.facts_mut().noise_named = true;
            true
        });
    }

    fn is_on_a_type(&self, call: &Call<'t>, in_scope: impl Fn(&str) -> bool, methods: &Names<'t>) -> bool {
        if call.facts().receiver_untyped {
            return call.receiver_type().is_some() || call.facts().receiver_from.is_some();
        }
        let parts: Vec<&str> = call.name.split('.').collect();
        is_receiver_known(&parts, &in_scope, L::VALUE_PATHS)
            || parts.len() == 2 && (SELF_HEADS.contains(&parts[0]) && methods.contains(parts[1]) || !in_scope(parts[0]) && self.names_class(parts[0]))
    }

    /// Whether a name is the one of a type that the file can name.
    fn names_class(&self, head: &str) -> bool {
        let (owners, name) = head.rsplit_once("::").unwrap_or(("", head));
        let is_owner = |name: &str| name.starts_with(|c: char| c.is_ascii_uppercase()) && name.chars().all(is_word);
        is_type_shaped(name)
            && (owners.is_empty() || owners.split("::").all(is_owner))
            && receiver_type_name(head, self.builtin_types, L::WRAPPERS).is_some()
            && (!L::IMPORTS_BIND_NAMES || self.classes.contains(head) || self.imported.contains(head))
    }
}

/// Whether the value that a member is called on has a type: it is in scope, or a chain begins with one that is.
///
// port: src/core/typed-receivers.ts#receiverIn@a2f844a7e79e
pub fn is_receiver_known(parts: &[&str], in_scope: impl Fn(&str) -> bool, value_paths: bool) -> bool {
    let Some((_, receiver)) = parts.split_last().filter(|(_, receiver)| !receiver.is_empty()) else { return false };
    let is_self = |name: &str| SELF_HEADS.contains(&name);
    if let Some(call) = receiver.iter().position(|part| part.ends_with("()")) {
        let head: Vec<&str> = receiver[..=call].iter().map(|part| part.strip_suffix("()").unwrap_or(part)).collect();
        if head.len() >= 2 && head[0].starts_with(|c: char| c.is_ascii_uppercase()) {
            return true;
        }
        let names = if head.len() >= 2 && is_self(head[0]) { &head[1..] } else { &head[..] };
        return names.len() == 2 && in_scope(names[0]);
    }
    let receiver: Vec<Cow<str>> = receiver.iter().map(|part| bare(part)).collect();
    let receiver = if receiver.len() == 2 && is_self(&receiver[0]) { &receiver[1..] } else { &receiver[..] };
    let is_path = receiver.len() == 1 || value_paths && receiver.iter().all(|part| receiver_type::is_name(part, false));
    is_path && in_scope(&receiver[0])
}

/// A part of a path without white space, and without the `?` or `!` behind it.
fn bare(part: &str) -> Cow<'_, str> {
    let part = without_space(part);
    let len = part.strip_suffix('?').unwrap_or_else(|| part.trim_end_matches('!')).len();
    match part {
        Cow::Borrowed(part) => part[..len].into(),
        Cow::Owned(part) => part[..len].to_string().into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_receiver_is_known_by_what_is_in_scope() {
        let known = |name: &str, value_paths| is_receiver_known(&name.split('.').collect::<Vec<_>>(), |name| name == "club", value_paths);
        for name in
            ["club.find", "self.club.find", "club?.find", "club!!.find", "club\n .find", "club.first().find", "self.club.first().find", "Club.first().find"]
        {
            assert!(known(name, false), "{name}");
        }
        for name in ["find", "player.find", "club.owner.find", "club().find", "club.a.b().find", "player.first().find", "self.find", "club!?.find!"] {
            assert!(!known(name, false), "{name}");
        }
        assert!(known("club.owner.find", true) && !known("club.own-er.find", true) && !known("player.owner.find", true));
    }

    #[test]
    fn a_constructor_has_a_shared_name_or_the_one_of_its_class() {
        for (method, class) in [("init", "Club"), ("Club", "Club"), ("lub", "Club"), ("Iterator", "Paddock::Iterator"), ("b", "éb"), ("", "C")] {
            assert!(names_constructor(method, class), "{method} {class}");
        }
        for (method, class) in [("kick", "Club"), ("ub", "Club"), ("addock", "Paddock::Iterator"), ("terator", "Paddock::Iterator")] {
            assert!(!names_constructor(method, class), "{method} {class}");
        }
    }

    #[test]
    fn the_type_of_a_receiver_is_its_last_name() {
        for written in ["*league.Club", "Club", "Club[Player]", " *Club ", "Kit<league::Club>"] {
            assert_eq!(receiver_type_name(written, &["int"], &["Kit"]), Some("Club"), "{written}");
        }
        for written in ["", "[]Club", "map[string]Club", "int", "nil", "chan Club", "func() Club", "Kit<int>"] {
            assert_eq!(receiver_type_name(written, &["int"], &["Kit"]), None, "{written}");
        }
    }
}
