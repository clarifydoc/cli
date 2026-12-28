//! What the project declares of its types: what stands above each one, and what builds one.

use super::arg_fit::{arg_fit, Ranking, TypeFacts, NEVER};
use super::names::{after_last, before_generics, before_last, last_step, path_parts, pointer_parts};
use super::overloads::may_be_left;
use crate::classes::declaration::{is_constructor, is_type_part};
use crate::groups::add_once;
use crate::name_set::NameSet;
use crate::{Cx, Res};
use link_api::{once_or_try, ByText, Cached, NumberMap, NumberTable, OverloadTypeKey, Run, Text};
use link_shared::services::bases_of;
use model::{is_space, said, trim, CallFactsHas, ClassInfo, Language, Str};
use std::rc::Rc;

/// What stands above a type.
pub(crate) struct Ancestors {
    /// The simple names of all of them.
    pub names: NameSet,
    /// Whether the project knows each of them.
    pub closed: bool,
    /// Whether one of them is a library's: the project does not declare it, or only adds to it.
    pub library_reached: bool,
}

/// The types that the project declares, by their simple names.
pub(crate) struct ProjectTypes {
    supertypes: NumberMap<Text, Rc<[Text]>>,
    /// The names that are no library's.
    own: NameSet,
    /// The names of the classes as they are declared, without those that the project only adds to.
    declared: NameSet,
    builders: NumberMap<Text, Builders>,
    ancestors: Cached<Text, Rc<Ancestors>>,
}

/// What builds the classes of one simple name out of a single argument, in a language that converts so.
struct Builders {
    language: Language,
    /// The keys of the arguments that a conversion may hand to a constructor.
    keys: Vec<Box<str>>,
    /// Those of the constructors that only a written construction runs.
    written: Vec<Box<str>>,
    /// A conversion may run a constructor whose argument nobody states.
    open: bool,
    refusing: Vec<Refusing>,
}

/// A class, and the keys of which a temporary value does not build it (`ClassInfo.refusesTemporaryOf`).
struct Refusing {
    namespace: Option<Text>,
    name: Text,
    keys: Vec<Box<str>>,
}

/// Where a type is written: the whole of it, and the namespace around it.
#[derive(Clone, Copy)]
pub(crate) struct WrittenIn<'t> {
    pub written: &'t str,
    pub namespace: &'t str,
}

/// `League.Table<Club>` is `Table`.
fn simple(written: &str) -> &str {
    trim(last_step(before_generics(written)))
}

impl ProjectTypes {
    /// A class inside another one (`League::Striker`) is found by its last name too, where that can mean nothing else: no
    /// other class ends so, none bears the name itself, and no template has a parameter of the name.
    // port: src/core/symbol-linker.ts#projectTypeHierarchy@eb58c8e2b9c6
    pub(crate) fn of(run: &Run) -> Res<Self> {
        let (model, texts) = (run.model(), &run.texts);
        let mut supertypes: NumberTable<Text, Vec<Text>> = NumberTable::default();
        // By the last name, the one class that ends so. Nothing where there are more.
        let mut nested: NumberTable<Text, Option<Text>> = NumberTable::default();
        let mut parameters: Vec<Text> = Vec::new();
        let mut own: Vec<Text> = Vec::new();
        let mut builders: NumberMap<Text, Builders> = NumberMap::default();
        for file in run.files() {
            let converts = run.call_facts(file.language).is_some_and(|calls| calls.converting_constructors == Some(true))
                && run.gives_for_calls(file.language, CallFactsHas::OverloadTypeKey);
            let key_of = match run.ask(file.language).calls().filter(|_| converts) {
                Some(calls) => calls.overload_type_key()?,
                None => None,
            };
            let mut seen: Vec<Text> = Vec::new();
            for class in file.classes.of(model) {
                let name = run.class_name(class);
                let written = texts.get(name);
                if !is_type_part(run, class) {
                    own.push(name);
                }
                if let Some(key_of) = key_of {
                    let new = || Builders { language: file.language, keys: Vec::new(), written: Vec::new(), open: false, refusing: Vec::new() };
                    let into = builders.entry(texts.keep(simple(written))).or_insert_with(new);
                    into.add(run, class, key_of);
                    if class.extension.is_none() {
                        into.open |= seen.contains(&name);
                        add_once(&mut seen, name);
                        let refused = class.refuses_temporary_of(model).unwrap_or_default().of(model);
                        into.refusing.push(Refusing {
                            namespace: run.class_namespace(class).or(class.scope_namespace(model).map(Text::from)),
                            name,
                            keys: refused.iter().map(|of| Box::from(&*key_of(run.text(*of)))).collect(),
                        });
                    }
                }
                let above = supertypes.get_or_set(name, Vec::new);
                for supertype in bases_of(class, run) {
                    add_once(above, texts.keep(simple(supertype)));
                }
                if !before_last(written, "::").is_empty() {
                    let only = nested.get_or_set(texts.keep(after_last(written, "::")), || Some(name));
                    *only = only.filter(|only| *only == name);
                }
                parameters.extend(type_parameters(run, class));
            }
            let of_functions = file.functions.of(model).iter().flat_map(|function| function.type_parameter_names(model).unwrap_or_default().of(model));
            let of_file = file.template_parameter_names(model).unwrap_or_default().of(model);
            parameters.extend(of_functions.chain(of_file).map(|name| Text::from(*name)));
        }
        let parameters: NameSet = parameters.into_iter().collect();
        let declared: NameSet = own.iter().copied().collect();
        let mut found: NumberMap<Text, Rc<[Text]>> = NumberMap::default();
        for (name, above) in supertypes.rows() {
            found.insert(*name, above.as_slice().into());
        }
        for (last, only) in nested.rows() {
            let of_one = only.and_then(|only| found.get(&only).map(|above| (only, Rc::clone(above))));
            let Some((only, above)) = of_one.filter(|_| !found.contains_key(last) && !parameters.contains(*last)) else { continue };
            found.insert(*last, above);
            if declared.contains(only) {
                own.push(*last);
            }
        }
        Ok(ProjectTypes { supertypes: found, own: own.into_iter().collect(), declared, builders, ancestors: Cached::default() })
    }

    /// Whether the project declares a type of the name. A class inside another one has its path alone (`League::Table`), and a
    /// type of a library that the project only adds to is none.
    pub(crate) fn declares(&self, run: &Run, name: &str) -> bool {
        self.declared.has_text(&run.texts, name)
    }

    /// Whether the supertype is a library's: declared nowhere, or only added to.
    pub(crate) fn is_of_library(&self, supertype: Text) -> bool {
        !self.own.contains(supertype)
    }

    /// What stands above the type, as far up as the project declares it. `None` for a type that it does not declare.
    pub(crate) fn ancestors(&self, run: &Run, written: &str) -> Option<Rc<Ancestors>> {
        let start = run.texts.find(simple(written))?;
        let nearest = self.supertypes.get(&start)?;
        let above = self.ancestors.get_or(start, || {
            let mut names = nearest.to_vec();
            let (mut closed, mut library_reached, mut at) = (true, false, 0);
            while let Some(name) = names.get(at).copied() {
                at += 1;
                library_reached |= self.is_of_library(name);
                match self.supertypes.get(&name) {
                    Some(above) => above.iter().for_each(|above| add_once(&mut names, *above)),
                    None => closed = false,
                }
            }
            Rc::new(Ancestors { names: names.into_iter().collect(), closed, library_reached })
        });
        Some(above)
    }

    /// Whether an argument of the key may build the class: a constructor of it takes the key, or one that the key converts to.
    pub(super) fn builds_from(&self, run: &Run, class: &str, arg: &str) -> bool {
        let class = simple(class);
        let Some(own) = self.builders.get_text(&run.texts, class) else { return false };
        let calls = run.call_facts(own.language);
        let among: &[Str] = calls.and_then(|calls| calls.converts_among).map_or(&[], |among| among.of(run.model()));
        let is_among = among.iter().any(|key| run.text(*key) == arg);
        let takes = |keys: &[Box<str>]| keys.iter().any(|key| **key == *arg || is_among && among.iter().any(|value| run.text(*value) == &**key));
        if takes(&own.keys) {
            return true;
        }
        if !takes(&own.written) {
            return false;
        }
        // Only a constructor that no conversion runs states the key. Another one may still take the argument, but not by a
        // second constructor.
        let types = TypeFacts { builds: false, ..TypeFacts::of(run, self) };
        own.open || own.keys.iter().any(|key| simple(key) != class && arg_fit(arg, key, &types, Ranking::of(calls)) > NEVER)
    }

    /// Whether a temporary value of the key builds no class of this name, since its constructor for one is deleted. Of several
    /// classes of the name counts the one that the type means where it is written: in the innermost namespace that has it, and
    /// all of them where none has. A value of the class itself or of one below it always builds it.
    pub(crate) fn refuses_temporary(&self, run: &Run, class: &str, arg: &str, at: Option<WrittenIn>) -> bool {
        let class = simple(class);
        let Some(all) = self.builders.get_text(&run.texts, class).map(|own| own.refusing.as_slice()) else { return false };
        let refuses = |refusing: &Refusing| refusing.keys.iter().any(|key| **key == *arg);
        if !all.iter().any(refuses) {
            return false;
        }
        let meant = at.filter(|_| all.len() > 1).and_then(|at| {
            let paths: Vec<String> = all.iter().map(|refusing| refusing.path(run)).collect();
            let mut words = before_generics(at.written).split(|c: char| is_space(c) || matches!(c, '&' | '*')).map(|word| path_parts(word).collect::<Vec<_>>());
            let written = words.find(|parts| parts.last() == Some(&class)).unwrap_or_default();
            let around: Vec<&str> = path_parts(at.namespace).collect();
            (0..=around.len()).rev().find_map(|depth| {
                let path = [&around[..depth], &written].concat().join("::");
                let of_path: Vec<bool> = all.iter().zip(&paths).filter(|(_, held)| **held == path).map(|(refusing, _)| refuses(refusing)).collect();
                (!of_path.is_empty()).then(|| of_path.iter().all(|refuses| *refuses))
            })
        });
        let is_below = || self.ancestors(run, arg).is_some_and(|above| above.names.has_text(&run.texts, class));
        meant.unwrap_or_else(|| all.iter().all(refuses)) && simple(arg) != class && !is_below()
    }
}

impl Refusing {
    /// The path of the class from the top.
    fn path(&self, run: &Run) -> String {
        let namespace = self.namespace.map_or("", |namespace| run.texts.get(namespace));
        path_parts(namespace).chain(path_parts(run.texts.get(self.name))).collect::<Vec<_>>().join("::")
    }
}

impl Builders {
    /// Adds what the constructors of the class say that one argument may call. A parameter whose type a template decides, or
    /// that takes any number, gives no key that tells anything, so the class stays open to every argument.
    // port: src/core/symbol-linker.ts#addConvertingKeys@dd897cca2a71
    fn add(&mut self, run: &Run, class: &ClassInfo, key_of: OverloadTypeKey) {
        let model = run.model();
        self.open |= class.inherits_constructors(model).is_some();
        let declared = class.declared_members(model).unwrap_or_default().of(model);
        for method in class.methods.of(model).iter().chain(declared).filter(|method| is_constructor(run, method, class)) {
            let mut params = method.params.of(model).iter().filter(|param| param.phantom(model).is_none());
            let Some(first) = params.next().filter(|_| params.all(|param| may_be_left(model, param))) else { continue };
            let only_written = method.no_conversion(model).is_some() || method.paired_with(model).is_some_and(|pair| pair.of(model).no_conversion.is_some());
            let written = said(first.r#type).map(|of| run.text(of)).filter(|of| !of.is_empty() && first.variadic(model) != Some(true));
            let key = written.map(|of| key_of(first.type_as_written.map(|whole| run.text(whole)).filter(|whole| whole.contains('*')).unwrap_or(of)));
            if let Some(key) = &key {
                add_once(if only_written { &mut self.written } else { &mut self.keys }, Box::from(&**key));
            }
            let is_generic = |key: &str| {
                let element = pointer_parts(key).map_or(key, |(element, _)| element);
                run.texts.find(element).is_some_and(|element| type_parameters(run, class).any(|own| own == element))
            };
            self.open |= !only_written && key.is_none_or(|key| is_generic(&key));
        }
    }
}

impl<'r> Cx<'r, '_> {
    /// The types that the project declares, read on the first question.
    // port: src/core/symbol-linker.ts#typeHierarchyOf@a6c69fc72a18
    pub(crate) fn type_hierarchy(self) -> Res<&'r ProjectTypes> {
        once_or_try(&self.caches.rules.names.type_hierarchy, || ProjectTypes::of(self.run))
    }
}

/// The names of the type parameters of the class.
fn type_parameters<'m>(run: &Run<'m>, class: &ClassInfo) -> impl Iterator<Item = Text> + use<'m> {
    let model = run.model();
    let lists = [class.type_parameters(model), class.type_parameter_names(model)];
    lists.into_iter().flatten().flat_map(|names| names.of(model)).map(|name| Text::from(*name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, functions, list, param, typed, with_run, Given, TYPE_KEYS};
    use link_api::Hooks;

    const HOOKS: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };
    const BUILDS: &str = r#""calls":{"convertingConstructors":true,"has":{"overloadTypeKey":true}}"#;

    fn asking<T>(loaded: &str, files: &[String], ask: impl FnOnce(Cx, &ProjectTypes) -> T) -> T {
        let paths: Vec<String> = (0..files.len()).map(|at| format!("f{at}.go")).collect();
        let files: Vec<(&str, &str)> = paths.iter().map(String::as_str).zip(files.iter().map(String::as_str)).collect();
        with_run(Given { hooks: &HOOKS, loaded, files: &files, ..Given::default() }, |cx| ask(cx, cx.type_hierarchy().unwrap()))
    }

    /// The names above the type, whether they are all known and whether one is a library's.
    fn above(files: &[String], name: &str) -> Option<(Vec<String>, bool, bool)> {
        asking("", files, |cx, types| {
            let found = types.ancestors(cx.run, name)?;
            let mut names: Vec<String> = found.names.iter().map(|name| cx.run.texts.get(*name).to_owned()).collect();
            names.sort();
            Some((names, found.closed, found.library_reached))
        })
    }

    fn extending(name: &str, extends: &str, more: &str) -> String {
        class(name, [1, 1], &[], &fields(&[&format!(r#""extends":"{extends}""#), more]))
    }

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn the_ancestors_of_a_type_go_as_far_as_the_project_declares_them() {
        let files = [
            classes(&[extending("Keeper", "league::Player<Club>", r#""implements":["Runnable"]"#), class("Person", [1, 1], &[], "")]),
            classes(&[extending("Player", "Person", ""), extending("Lap", "Race", ""), extending("Race", "Lap", "")]),
            classes(&[extending("Runnable", "", r#""extension":true"#)]),
        ];
        assert_eq!(above(&files[..2], "Keeper"), Some((names(&["Person", "Player", "Runnable"]), false, true)));
        assert_eq!(above(&files[..2], "league.Player<Club>"), Some((names(&["Person"]), true, false)));
        assert_eq!(above(&files[..2], "Person"), Some((vec![], true, false)));
        assert_eq!(above(&files[..2], "Lap"), Some((names(&["Lap", "Race"]), true, false)));
        assert_eq!([above(&files[..2], "Runnable"), above(&files[..2], "Club")], [None, None]);
        // What the project only adds to is known, but is a library's.
        assert_eq!(above(&files, "Keeper"), Some((names(&["Person", "Player", "Runnable"]), true, true)));
    }

    #[test]
    fn a_class_inside_another_is_found_by_a_last_name_that_means_nothing_else() {
        let nested = |more: &[String]| classes(&[&[extending("League::Striker", "Player", ""), class("Player", [1, 1], &[], "")], more].concat());
        let found = |file: String| above(&[file], "Striker").map(|(names, ..)| names);
        assert_eq!(found(nested(&[])), Some(names(&["Player"])));
        assert_eq!(found(nested(&[extending("League::Striker", "Person", "")])), Some(names(&["Person", "Player"])));
        assert_eq!(found(nested(&[extending("Cup::Striker", "Person", "")])), None);
        assert_eq!(found(nested(&[extending("Striker", "Person", "")])), Some(names(&["Person"])));
        assert_eq!(found(nested(&[class("Table", [1, 1], &[], r#""typeParameters":["Striker"]"#)])), None);
        assert_eq!(found(nested(&[class("Table", [1, 1], &[], r#""typeParameterNames":["Striker"]"#)])), None);
        let pick = functions(&[function("pick", [1, 1], r#""typeParameterNames":["Striker"]"#)]);
        assert_eq!(found(fields(&[&nested(&[]), &pick])), None);
        assert_eq!(found(fields(&[&nested(&[]), r#""templateParameterNames":["Striker"]"#])), None);
        // The one that ends so may be a library's.
        let below = |more| [classes(&[extending("League::Striker", "", more), extending("Nine", "Striker", "")])];
        assert_eq!([below(""), below(r#""extension":true"#)].map(|files| above(&files, "Nine").unwrap().2), [false, true]);
    }

    /// Which of these keys build a `Table` with the constructors and these fields of the class.
    fn building<const N: usize>(loaded: &str, constructors: &[String], more: &str, keys: [&str; N]) -> [bool; N] {
        let table = class("Table", [1, 9], constructors, more);
        asking(loaded, &[classes(&[table, extending("Keeper", "Player", "")])], |cx, types| {
            keys.map(|key| types.builds_from(cx.run, "league::Table<Club>", key))
        })
    }

    fn constructor(params: &[String], more: &str) -> String {
        function("Table", [2, 2], &fields(&[&list("params", params), more]))
    }

    #[test]
    fn a_constructor_builds_a_class_from_the_argument_that_it_takes() {
        let keys = ["int", "Club", "Keeper"];
        let from = |params: &[String]| building(BUILDS, &[constructor(params, "")], "", keys);
        assert_eq!(from(&[typed("from", "int")]), [true, false, false]);
        assert_eq!(from(&[typed("from", "int"), typed("more", "Club")]), [false; 3]);
        assert_eq!(from(&[param("rank", r#""phantom":true"#), typed("from", "int"), param("more", r#""defaultValue":"0""#)]), [true, false, false]);
        assert_eq!(from(&[]), [false; 3]);
        // The whole of a written pointer is its key.
        assert_eq!(from(&[param("from", r#""type":"int","typeAsWritten":"const int*""#)]), [false; 3]);
        assert_eq!(from(&[param("from", r#""type":"int","typeAsWritten":"const int&""#)]), [true, false, false]);
        // One that the class only declares builds it too. In a language that converts nothing so, none does.
        let declared = list("declaredMembers", &[constructor(&[typed("from", "Club")], "")]);
        assert_eq!(building(BUILDS, &[], &declared, keys), [false, true, false]);
        assert_eq!(building(r#""calls":{"has":{"overloadTypeKey":true}}"#, &[constructor(&[typed("from", "int")], "")], "", keys), [false; 3]);
        assert_eq!(building(r#""calls":{"convertingConstructors":true,"has":{}}"#, &[constructor(&[typed("from", "int")], "")], "", keys), [false; 3]);
        assert!(!asking(BUILDS, &[], |cx, types| types.builds_from(cx.run, "Table", "int")));
    }

    #[test]
    fn a_constructor_that_must_be_written_leaves_the_argument_to_the_others() {
        let written = |more| constructor(&[typed("from", "int")], more);
        let explicit = || written(r#""noConversion":true"#);
        let with = |more: &[String], fields: &str| building(BUILDS, &[&[explicit()], more].concat(), fields, ["int", "Club"]);
        assert_eq!(with(&[], ""), [false, false]);
        assert_eq!(building(BUILDS, &[written(r#""pairedWith":{"file":"f0.go","line":2,"noConversion":true}"#)], "", ["int"]), [false]);
        // Another one may take the argument as something wider, but not by a constructor of the same class.
        assert_eq!(with(&[constructor(&[typed("from", "long")], "")], ""), [true, false]);
        assert_eq!(with(&[constructor(&[typed("from", "Table")], "")], ""), [false, false]);
        assert_eq!(with(&[constructor(&[typed("from", "string")], "")], ""), [false, false]);
        // One that says nothing of its argument may take any.
        assert_eq!(with(&[constructor(&[param("from", "")], "")], ""), [true, false]);
        assert_eq!(with(&[constructor(&[param("from", r#""type":"Club","variadic":true"#)], "")], ""), [true, false]);
        assert_eq!(with(&[constructor(&[typed("from", "T")], "")], r#""typeParameters":["T"]"#), [true, false]);
        assert_eq!(with(&[constructor(&[typed("from", "T*")], "")], r#""typeParameterNames":["T"]"#), [true, false]);
        assert_eq!(with(&[], r#""inheritsConstructors":true"#), [true, false]);
        // A class that the file declares twice (a branch each) does not say all of its members.
        let twice = classes(&[class("Table", [1, 9], &[explicit()], ""), class("Table", [11, 19], &[], "")]);
        assert!(asking(BUILDS, &[twice], |cx, types| types.builds_from(cx.run, "Table", "int")));
        let part = classes(&[class("Table", [1, 9], &[explicit()], ""), class("Table", [11, 19], &[], r#""extension":true"#)]);
        assert!(!asking(BUILDS, &[part], |cx, types| types.builds_from(cx.run, "Table", "int")));
    }

    #[test]
    fn keys_that_a_language_converts_to_one_another_build_the_same() {
        let among = r#""calls":{"convertingConstructors":true,"convertsAmong":["int","uint"],"has":{"overloadTypeKey":true}}"#;
        assert_eq!(building(among, &[constructor(&[typed("from", "int")], "")], "", ["int", "uint", "Club"]), [true, true, false]);
        assert_eq!(building(among, &[constructor(&[typed("from", "Club")], "")], "", ["int", "uint", "Club"]), [false, false, true]);
    }

    /// Whether a temporary of each key builds no `Table` that is written so in the namespace.
    fn refusing<const N: usize>(classes_of: &[String], at: Option<(&str, &str)>, keys: [&str; N]) -> [bool; N] {
        asking(BUILDS, &[classes(classes_of)], |cx, types| {
            let at = at.map(|(written, namespace)| WrittenIn { written, namespace });
            keys.map(|key| types.refuses_temporary(cx.run, "Table", key, at))
        })
    }

    fn table_in(namespace: &str, refused: &str) -> String {
        class("Table", [1, 9], &[], &format!(r#""namespace":"{namespace}","refusesTemporaryOf":["{refused}"]"#))
    }

    #[test]
    fn a_deleted_constructor_refuses_a_temporary_of_its_type() {
        let below = extending("Ladder", "Table", "");
        let one = |refused| [table_in("league", refused), below.clone()];
        assert_eq!(refusing(&one("Club"), None, ["Club", "int"]), [true, false]);
        // A value of the class itself, or of one below it, always builds it.
        assert_eq!(refusing(&one("Table"), None, ["Table"]), [false]);
        assert_eq!(refusing(&one("Ladder"), None, ["Ladder"]), [false]);
        assert_eq!(refusing(&[], None, ["Club"]), [false]);
        let added = class("Table", [1, 9], &[], r#""extension":true,"refusesTemporaryOf":["Club"]"#);
        assert_eq!(refusing(&[added], None, ["Club"]), [false]);
    }

    #[test]
    fn of_several_classes_of_a_name_the_innermost_one_that_is_meant_refuses() {
        let two = [table_in("league", "Club"), table_in("league::cup", "Match")];
        let at = |written, namespace| refusing(&two, Some((written, namespace)), ["Club", "Match"]);
        assert_eq!(refusing(&two, None, ["Club", "Match"]), [false, false]);
        assert_eq!(at("const Table<Club>&", "league"), [true, false]);
        assert_eq!(at("Table", "league::cup"), [false, true]);
        assert_eq!(at("Table", "league::training"), [true, false]);
        assert_eq!(at("cup::Table &", "league::training"), [false, true]);
        assert_eq!(at("league::Table", ""), [true, false]);
        // None has the path: all of them would have to refuse.
        assert_eq!(at("Table", "garage"), [false, false]);
        let both = [table_in("league", "Club"), table_in("cup", "Club")];
        assert_eq!(refusing(&both, Some(("Table", "garage")), ["Club"]), [true]);
    }
}
