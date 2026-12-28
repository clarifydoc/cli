//! What a bare call hands over, and which functions can take it.

use super::misfits::{class_of_caller, filled, is_rebound};
use crate::basics::arg_fit::{arg_fit, Ranking, TypeFacts, ASSIGNABLE, NEVER};
use crate::basics::names::{before_generics, is_deferred_kind, is_value_key, type_head_name};
use crate::basics::overloads::arity_of;
use crate::markers::has_marker;
use crate::rules::names::variables::VariableSite;
use crate::{Cx, Link, Res, Site, TypeRef};
use js_regex::js_regex;
use link_api::{OverloadTypeKey, RefusesArgument, Text};
use model::{is_space, said, trim, CallFactsHas, ClassInfoKind, Confidence, FileId, FunctionInfo, ImportInfo, Language, SymbolLinkStrategy};
use std::borrow::Cow;

/// So many names that stand for another type are followed.
const MAX_ALIASES: usize = 4;

/// One argument.
struct Kind<'r> {
    kind: Cow<'r, str>,
    /// Whether the file of the call itself spells its type. A base in another file may spell that of a field.
    own: bool,
}

/// The arguments of a call as the parameters of a function are compared with them.
pub(crate) struct Passed<'r, 'm> {
    kinds: Vec<Kind<'r>>,
    file: FileId,
    language: Language,
    key_of: OverloadTypeKey,
    refuses: Option<RefusesArgument>,
    types: TypeFacts<'r, 'm>,
}

impl Passed<'_, '_> {
    /// The key of each argument in their order, `?` for one that nothing is known of.
    pub(crate) fn kinds(&self) -> impl ExactSizeIterator<Item = &str> {
        self.kinds.iter().map(|passed| &*passed.kind)
    }
}

/// A type as an argument is compared with it.
struct Stated<'s> {
    key: Cow<'s, str>,
    written: Cow<'s, str>,
    file: FileId,
}

/// The type without the blanks around it and the `?` behind it.
// port: src/core/symbol-linker.ts#plainParamType@71aee96a63a7
fn plain_type(written: &str) -> &str {
    let written = trim(written);
    written.strip_suffix('?').unwrap_or(written)
}

/// Whether the key is no type that anybody declares: a function, a value, or the type above all of them.
fn is_built_in(cx: Cx, key: &str) -> bool {
    key.starts_with("->") || key == "object" || is_value_key(cx.run, key, &[])
}

impl<'r, 'm> Cx<'r, 'm> {
    /// What a bare call hands over, its variables typed by their declarations. `None` where the call says nothing of its
    /// arguments, and in a language that compares no types. With `pointers`, a variable that is a pointer is keyed as one.
    // port: src/core/symbol-linker.ts#passedArguments@b4b302dc705d
    pub(crate) fn passed_arguments(self, site: Site<'m>, pointers: bool) -> Res<Option<Passed<'r, 'm>>> {
        let (run, model, call, file) = (self.run, self.run.model(), site.call, site.file);
        let language = run.language_of(file);
        let kinds = call.arg_kinds(model).unwrap_or_default().of(model);
        if kinds.is_empty() || run.call_facts(language).is_none_or(|calls| calls.has.get(model, CallFactsHas::OverloadTypeKey).is_none()) {
            return Ok(None);
        }
        let Some(function) = self.find_enclosing_callable(site, site.symbol)? else { return Ok(None) };
        let Some(calls) = run.ask(language).calls() else { return Ok(None) };
        let Some(key_of) = calls.overload_type_key()? else { return Ok(None) };
        let declared = TypeFacts::of(run, self.type_hierarchy()?);
        let types = TypeFacts { value_supertypes: calls.value_supertypes()?, library_ancestors: calls.library_ancestors()?, ..declared };
        let own = VariableSite { function, line: self.line_within(site, site.symbol), class: class_of_caller(self, site)?, inherited: false };
        // In an extension the name may be a member of the receiver, which comes before the field of the class.
        let in_extension = function.of(model).params.of(model).iter().any(|param| param.is_receiver(model) == Some(true));
        let unsure = call.unsure_args(model).unwrap_or_default().of(model);
        let is_class = |class: &str| declared.declares(class);
        let mut passed = Vec::with_capacity(kinds.len());
        for (place, kind) in kinds.iter().enumerate() {
            let unknown = Kind { kind: Cow::Borrowed("?"), own: true };
            let is_open = unsure.iter().any(|unsure| *unsure as usize == place) || is_rebound(run, call, place);
            passed.push(match run.text(*kind).strip_prefix('@') {
                _ if is_open => unknown,
                None => Kind { kind: Cow::Borrowed(run.texts.get(self.unboxed_kind(language, (*kind).into())?)), own: true },
                Some(_) if in_extension => unknown,
                Some(name) => {
                    let kind = self.variable_kind(name, own, key_of, &is_class, pointers)?;
                    if kind == "?" {
                        let inherited = VariableSite { inherited: true, ..own };
                        Kind { kind: self.variable_kind(name, inherited, key_of, &is_class, pointers)?, own: false }
                    } else {
                        Kind { kind, own: true }
                    }
                }
            });
        }
        Ok(Some(Passed { kinds: passed, file, language, key_of, refuses: calls.refuses_argument()?, types }))
    }

    /// Whether a bare call can be one of the function of the file: by the number of its arguments, and as no parameter refuses
    /// the one that it gets. A closure that is written last may stand behind the call, where it fills the last parameter.
    // port: src/core/symbol-linker.ts#takesCall@e6f5f4d90da6
    pub(crate) fn takes_call(self, function: &'m FunctionInfo, file: FileId, count: u32, passed: Option<&Passed<'r, 'm>>) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let params = filled(run, function.params.of(model).iter());
        let (min, max) = arity_of(model, params.iter().copied(), function.variadic(model) == Some(true));
        if count < min || count > max {
            return Ok(false);
        }
        let Some(passed) = passed.filter(|passed| passed.kinds.len() == count as usize) else { return Ok(true) };
        let rest = params.iter().position(|param| param.variadic(model) == Some(true));
        let meets = |place: usize, param: Option<&&'m model::ParamInfo>| {
            let Some(param) = param else { return true };
            let written = param.r#type.map_or("", |written| run.text(written));
            let one = if param.variadic(model) == Some(true) { ["[]", "*", "..."].iter().find_map(|many| written.strip_suffix(many)) } else { None };
            self.argument_meets(passed, place, one.unwrap_or(written), file) != Some(false)
        };
        Ok(passed.kinds().enumerate().all(|(place, kind)| {
            let is_last = place + 1 == passed.kinds.len();
            meets(place, params.get(rest.map_or(place, |rest| place.min(rest)))) || (is_last && kind.starts_with("->") && meets(place, params.last()))
        }))
    }

    /// Whether an argument can be handed to a parameter of a function of the file, with its type as written. `None` where
    /// either type is unknown. A test before the call may have narrowed a variable of a wider type (`Any`, a base), so that one
    /// is unknown too.
    // port: src/core/symbol-linker.ts#argumentMeets@12891272111b
    fn argument_meets(self, passed: &Passed<'r, 'm>, place: usize, written: &str, file: FileId) -> Option<bool> {
        let (run, texts) = (self.run, &self.run.texts);
        let Kind { kind, own } = passed.kinds.get(place)?;
        let (kind, own, types) = (&**kind, *own, &passed.types);
        if written.is_empty() || kind == "?" || is_deferred_kind(kind) {
            return None;
        }
        let want = self.stated_type(file, written, passed.key_of)?;
        if kind == "null" && run.language_of(file) != passed.language {
            return None;
        }
        let is_literal = kind == "null" || kind.starts_with("->") || is_value_key(run, kind, &[]);
        let have = if is_literal {
            Cow::Borrowed(kind)
        } else if own {
            self.stated_type(passed.file, kind, passed.key_of)?.key
        } else {
            Cow::Borrowed(types.declares(kind).then_some(kind)?)
        };
        if let Some(refused) = passed.refuses.and_then(|refuses| refuses(&have, &want.written)) {
            return Some(!refused);
        }
        let fits = |argument: &str, parameter: &str| arg_fit(argument, parameter, types, Ranking::default());
        let fit = fits(&have, &want.key);
        let above = types.ancestors(&have);
        let name = texts.find(&have);
        let holders = name.map_or(&[][..], |name| self.tables.class_files.of(name));
        if let (Some(above), true) = (&above, types.declares(&want.key)) {
            if have == want.key {
                // Two classes of one name in two packages are two types, unless the one extends the other.
                let named = name?;
                let from = if own { self.class_path_seen_from(passed.file, named) } else { None };
                let to = if want.written.contains('.') { None } else { self.class_path_seen_from(want.file, named) };
                let differ = from.zip(to).is_some_and(|(from, to)| from != to);
                return if differ && above.names.contains(named) { None } else { Some(!differ) };
            }
            if fit >= ASSIGNABLE {
                return Some(true);
            }
            // A supertype of a library is never below a class of the project: where the file of the class names each one that
            // the project does not declare as such a one, the class is refused.
            let is_placed = |above: Text| {
                let library =
                    || holders.first().is_some_and(|holder| self.extends_library_path(TypeRef { name: name.unwrap_or(Text::EMPTY), file: *holder }, above));
                types.declares(texts.get(above)) || matches!(holders, [holder] if self.names_library_type(*holder, above) || library())
            };
            return if above.names.iter().all(|above| is_placed(*above)) && fits(&want.key, &have) < ASSIGNABLE { Some(false) } else { None };
        }
        if fit > NEVER {
            return (fit >= ASSIGNABLE).then_some(true);
        }
        if !is_literal && fits(&want.key, &have) > NEVER {
            return None;
        }
        // An enum has supertypes in the library that its declaration does not write.
        let is_enum = |holder: &FileId| {
            let class = name.and_then(|name| self.class_info(TypeRef { name, file: *holder }));
            class.is_some_and(|class| class.kind == Some(ClassInfoKind::Enum))
        };
        if above.is_some() && !is_value_key(run, &want.key, &[]) && holders.iter().any(is_enum) {
            return None;
        }
        Some(false)
    }

    /// Whether the class states a supertype by a path that ends in the name and begins outside of the packages of the project.
    fn extends_library_path(self, class: TypeRef, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let Some(class) = self.class_info(class) else { return false };
        let stated = said(class.extends).into_iter().chain(class.implements.of(model).iter().copied());
        stated
            .map(|written| before_generics(run.text(written)))
            .any(|written| written.strip_suffix(run.texts.get(name)).is_some_and(|path| path.ends_with('.')) && !self.under_project_package(written))
    }

    /// The written type as arguments are compared with it: its key, and where it only is a name for another type, that one.
    /// `None` where the key says nothing: for a type parameter, for a name of which the declarations say different things, and
    /// for one that neither the project nor an import declares.
    // port: src/core/symbol-linker.ts#statedType@76dff1cfdf5d
    fn stated_type<'s>(self, mut file: FileId, mut written: &'s str, key_of: OverloadTypeKey) -> Option<Stated<'s>>
    where
        'm: 's,
    {
        let (run, texts) = (self.run, &self.run.texts);
        let mut nullable = false;
        for _ in 0..MAX_ALIASES {
            if self.is_declared_type_parameter(file, written) {
                return None;
            }
            let key = key_of(written);
            let declaring = texts.find(type_head_name(plain_type(written))).map_or(&[][..], |name| self.tables.class_files.of(name));
            nullable |= written.trim_end_matches(is_space).ends_with('?');
            let spelled = || if nullable { Cow::Owned(format!("{}?", plain_type(written))) } else { Cow::Borrowed(written) };
            if declaring.is_empty() {
                let is_known = is_built_in(self, &key) || texts.find(&key).is_some_and(|key| self.names_library_type(file, key));
                return is_known.then(|| Stated { written: spelled(), key, file });
            }
            // A class of the project that shares the name of a value (`class Character`) is not that value.
            if is_built_in(self, &key) {
                return None;
            }
            let named = texts.find(&key);
            let class = |file: &FileId| named.and_then(|name| self.class_info(TypeRef { name, file: *file }));
            let is_alias = |file: &&FileId| class(file).is_some_and(|class| has_marker(run, class, "typealias"));
            let Some(alias) = declaring.iter().find(is_alias) else { return Some(Stated { written: spelled(), key, file }) };
            let target = class(alias).filter(|_| declaring.len() == 1).and_then(|class| said(class.extends))?;
            (written, file) = (run.text(target), *alias);
        }
        None
    }

    /// Whether the written type (`T`, `T[]`, `T...`) is one that a class or a function of the file is given.
    // port: src/core/symbol-linker.ts#declaredTypeParameter@44f5b35dc090
    fn is_declared_type_parameter(self, file: FileId, written: &str) -> bool {
        let mut head = plain_type(written);
        while let Some(of_many) = head.strip_suffix("[]").or_else(|| head.strip_suffix("...")) {
            head = of_many;
        }
        if !js_regex!(r"^[A-Za-z_$][\w$]*$").test(head) {
            return false;
        }
        let Some(head) = self.run.texts.find(head) else { return false };
        self.tables.class_files.of(head).is_empty() && self.type_parameter_names_of(file).contains(head)
    }

    /// Whether the file names a type of a library so: one that the language gives every file, or one that an import takes from
    /// outside of the packages of the project.
    // port: src/core/symbol-linker.ts#namesLibraryType@83c9362d648b
    fn names_library_type(self, file: FileId, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        if let Some(import) = run.imports_of(file).iter().find(|import| run.specifiers(import).has(name)) {
            return self.own_value(import.aliases(model), name).is_none() && !self.under_project_package(run.text(import.source));
        }
        let given = run.facts_for(run.language_of(file)).and_then(|facts| facts.default_imported_classes);
        given.is_some_and(|given| run.texts.in_model(name).is_some_and(|name| given.has(model, name)))
    }

    /// The declared path (`com.example.league.Car`) of the class that the file means by the name: as an import spells it, or
    /// that of the one class of its package.
    // port: src/core/symbol-linker.ts#classPathSeenFrom@139dbdd0b7b5
    fn class_path_seen_from(self, file: FileId, name: Text) -> Option<Text> {
        let (run, model) = (self.run, self.run.model());
        let package_of = |file: FileId| run.analysis(file).package_name(model);
        let package = said(package_of(file))?;
        if let Some(import) = run.imports_of(file).iter().find(|import| run.specifiers(import).has(name)) {
            return self.own_value(import.aliases(model), name).map_or_else(|| self.spelled_path(import, name), |_| None);
        }
        let mut beside = self.tables.class_files.of(name).iter().filter(|holder| package_of(**holder) == Some(package));
        let only = beside.next().filter(|_| beside.next().is_none())?;
        self.declared_path_of(*only, name)
    }

    /// The file's own function, where the import of the name is one of a library: only if an argument is a class of the project
    /// that no library knows and the function plainly takes every argument. Then only a function that takes anything could be
    /// meant instead.
    // port: src/core/symbol-linker.ts#ownOverLibraryImport@92a71055eb70
    pub(super) fn own_over_library_import(self, site: Site<'m>, binders: &[&'m ImportInfo], passed: Option<&Passed<'r, 'm>>) -> Option<Link> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let passed = passed.filter(|_| !binders.is_empty())?;
        let mut own = self.functions_named(file, site.name).map(|own| own.of(model));
        if own.len() == 0 || binders.iter().any(|import| self.under_project_package(run.texts.get(self.import_of_member(import, site.name).0))) {
            return None;
        }
        let is_class = |class: TypeRef| self.class_info(class).is_some_and(|class| class.kind == Some(ClassInfoKind::Class));
        let is_project_only = |kind: &str| {
            let Some(name) = run.texts.find(kind) else { return false };
            let declaring = self.tables.class_files.of(name);
            let is_closed = || passed.types.ancestors(kind).is_some_and(|above| above.closed);
            !declaring.is_empty() && is_closed() && declaring.iter().all(|file| is_class(TypeRef { name, file: *file }))
        };
        if !passed.kinds().any(is_project_only) {
            return None;
        }
        let function = own.find(|function| {
            let params = filled(run, function.params.of(model).iter());
            let takes = |(place, param): (usize, &&model::ParamInfo)| {
                let written = param.r#type.map_or("", |written| run.text(written));
                param.variadic(model) != Some(true) && self.argument_meets(passed, place, written, file) == Some(true)
            };
            params.len() == passed.kinds.len() && params.iter().enumerate().all(takes)
        })?;
        let link = self.call_link(site, (file, site.name, function.line), Confidence::Inferred, SymbolLinkStrategy::Direct);
        Some(Link { source_column: site.column, ..link })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::basics::names::after_last;
    use crate::tests::{borrowed, call, class, classes, fields, function, import, imports, list, param, typed, with_run, Given};
    use link_api::{CallHooks, Hooks, ValueForm};

    fn key_of(written: &str) -> Cow<'_, str> {
        if written.contains("->") {
            return "->0:void".into();
        }
        let plain = before_generics(plain_type(written));
        match after_last(plain, ".") {
            "Int" => "int".into(),
            "String" => "string".into(),
            "Any" => "object".into(),
            name => name.into(),
        }
    }

    static HOOKS: Hooks = Hooks {
        calls: &CallHooks {
            overload_type_key: Some(key_of),
            value_form: Some(|kind| (kind == "Int").then_some(ValueForm::Boxed)),
            value_supertypes: Some(|key| (key == "string").then_some(&["CharSequence"][..])),
            library_ancestors: Some(|key| (key == "MatchError").then(|| vec!["Throwable"])),
            refuses_argument: Some(|key, written| (key == "null").then(|| !written.ends_with('?'))),
            ..CallHooks::NONE
        },
        ..Hooks::NONE
    };
    const FACTS: &str = r#""calls":{"has":{"overloadTypeKey":true,"valueForm":true,"valueSupertypes":true,"libraryAncestors":true,"refusesArgument":true},"importsBindOverOwnFunctions":true}"#;

    /// What `play` of `club.x` hands to `draw`, and what stands in `cup.x`, whose function takes it.
    #[derive(Clone, Copy, Default)]
    struct World<'s> {
        /// The parameters of `play`.
        params: &'s [String],
        call: &'s str,
        club: &'s [&'s str],
        cup: &'s [&'s str],
        others: &'s [(&'s str, &'s str)],
        stated: &'s str,
    }

    impl World<'_> {
        fn ask<T>(self, ask: impl for<'r, 'm> FnOnce(Cx<'r, 'm>, Option<&Passed<'r, 'm>>) -> T) -> T {
            let play = function("play", [20, 29], &fields(&[&list("params", self.params), &list("calls", &[call("draw", 25, self.call)])]));
            let own: Vec<String> = self.club.iter().filter_map(|field| field.strip_prefix("functions:").map(str::to_owned)).chain([play]).collect();
            let more: Vec<&str> = self.club.iter().copied().filter(|field| !field.starts_with("functions:")).collect();
            let files = [("club.x", fields(&[&list("functions", &own), &fields(&more)])), ("cup.x", fields(self.cup))];
            let files: Vec<(&str, &str)> = borrowed(&files).into_iter().chain(self.others.iter().copied()).collect();
            let given = Given { hooks: &HOOKS, loaded: FACTS, stated: self.stated, files: &files, ..Given::default() };
            with_run(given, |cx| ask(cx, cx.passed_arguments(cx.site("club.x", "play", 25), false).unwrap().as_ref()))
        }

        /// Whether the parameter of each type in `cup.x` takes the first argument.
        fn meets<const N: usize>(self, types: [&str; N]) -> [Option<bool>; N] {
            self.ask(|cx, passed| types.map(|written| cx.argument_meets(passed.unwrap(), 0, written, cx.file_of("cup.x"))))
        }
    }

    fn declares(rows: &[(&str, &str)]) -> String {
        classes(&rows.iter().map(|(name, more)| class(name, [1, 2], &[], more)).collect::<Vec<_>>())
    }

    const IT: &str = r#""argKinds":["@it"]"#;
    const YES: Option<bool> = Some(true);
    const NO: Option<bool> = Some(false);

    #[test]
    fn a_call_hands_over_what_its_variables_are_declared_as() {
        let kinds = |params: &[String], call: &str| {
            let club = declares(&[("Boot", "")]);
            let world = World { params, call, club: &[&club], ..World::default() };
            world.ask(|_, passed| passed.map(|passed| passed.kinds.iter().map(|kind| (kind.kind.to_string(), kind.own)).collect::<Vec<_>>()))
        };
        let own = |kinds: &[&str]| Some(kinds.iter().map(|kind| ((*kind).to_owned(), true)).collect::<Vec<_>>());
        let it = [typed("it", "league.Boot<Kit>")];
        assert_eq!(kinds(&it, r#""argKinds":["@it","Int","string","?"]"#), own(&["Boot", "int", "string", "?"]));
        assert_eq!(kinds(&it, r#""argKinds":["@it","@it","string"],"unsureArgs":[0,2],"reboundArgs":[1]"#), own(&["?"; 3]));
        assert_eq!(kinds(&it, r#""argKinds":["@lost"]"#), Some(vec![("?".to_owned(), false)]));
        let in_extension = [typed("it", "Boot"), param("club", r#""type":"Club","isReceiver":true"#)];
        assert_eq!(kinds(&in_extension, r#""argKinds":["@it","string"]"#), own(&["?", "string"]));
        assert_eq!([kinds(&it, ""), kinds(&it, r#""argKinds":[]"#)], [None, None]);
    }

    #[test]
    fn a_field_of_a_base_is_no_type_that_the_file_spells() {
        let field = |name: &str| {
            list("properties", &[format!(r#"{{"name":"{name}","type":"Boot","visibility":null,"isStatic":false,"isReadonly":false,"pointer":true}}"#)])
        };
        let play = function("play", [20, 29], &list("calls", &[call("draw", 25, r#""argKinds":["@kit","@own"]"#)]));
        let club = fields(&[&classes(&[
            class("Club", [10, 30], &[play], &fields(&[r#""extends":"Team""#, &field("own")])),
            class("Team", [1, 9], &[], &field("kit")),
        ])]);
        with_run(Given { hooks: &HOOKS, loaded: FACTS, files: &[("club.x", &club)], ..Given::default() }, |cx| {
            let site = cx.site("club.x", "Club.play", 25);
            let kinds = |pointers: bool| {
                let passed = cx.passed_arguments(site, pointers).unwrap().unwrap();
                passed.kinds.iter().map(|kind| (kind.kind.to_string(), kind.own)).collect::<Vec<_>>()
            };
            assert_eq!(kinds(false), [("Boot".to_owned(), false), ("Boot".to_owned(), true)]);
            assert_eq!(kinds(true)[1], ("Boot*".to_owned(), true), "its own field is a pointer");
        });
    }

    #[test]
    fn a_language_that_compares_no_types_hands_nothing_over() {
        let club = list("functions", &[function("play", [20, 29], &list("calls", &[call("draw", 25, r#""argKinds":["string"]"#)]))]);
        for loaded in ["", r#""calls":{"has":{}}"#] {
            with_run(Given { hooks: &HOOKS, loaded, files: &[("club.x", &club)], ..Given::default() }, |cx| {
                assert!(cx.passed_arguments(cx.site("club.x", "play", 25), false).unwrap().is_none());
            });
        }
    }

    #[test]
    fn a_value_is_taken_by_its_type_and_what_stands_above_it() {
        let cup = [
            declares(&[("Boot", "")]),
            imports(&[import("kit.CharSequence", r#""specifiers":["CharSequence"]"#), import("kit.Table", r#""specifiers":["Table"]"#)]),
        ];
        let cup = cup.each_ref().map(String::as_str);
        let world = |call: &'static str| World { call, cup: &cup, ..World::default() };
        let of = |call| world(call).meets(["String", "Int", "Boot", "CharSequence", "Table", "Ghost", "Any", ""]);
        assert_eq!(of(r#""argKinds":["string"]"#), [YES, NO, NO, None, NO, None, None, None]);
        assert_eq!(world(r#""argKinds":["?"]"#).meets(["String"]), [None]);
        assert_eq!(world(r#""argKinds":[".size"]"#).meets(["String"]), [None], "what another call gives");
        assert_eq!(world(r#""argKinds":["null"]"#).meets(["String", "String?", "Boot? "]), [NO, YES, YES], "the language says it itself");
        assert_eq!(world(r#""argKinds":["->0:void"]"#).meets(["() -> Unit", "Int"]), [YES, NO]);
    }

    #[test]
    fn a_class_is_taken_by_itself_and_its_bases() {
        let held = declares(&[("Boot", r#""extends":"Shoe""#), ("Shoe", ""), ("Ball", ""), ("Cone", r#""extends":"Mystery""#)]);
        let of = |it: &str| World { params: &[typed("it", it)], call: IT, club: &[&held], ..World::default() }.meets(["Boot", "Shoe", "Ball", "Int"]);
        assert_eq!(of("Boot"), [YES, YES, NO, NO]);
        assert_eq!(of("Shoe"), [None, YES, NO, NO], "a test may have narrowed it");
        assert_eq!(of("Cone"), [None, None, None, NO], "nobody knows what stands above it");
    }

    #[test]
    fn a_base_of_a_library_leaves_the_class_refused() {
        let of = |extends: &str, imported: &[String]| {
            let held = [declares(&[("Boot", extends), ("Ball", "")]), imports(imported), r#""packageName":"league""#.to_owned()];
            World { params: &[typed("it", "Boot")], call: IT, club: &[&held[0], &held[1], &held[2]], ..World::default() }.meets(["Ball"])
        };
        let leather = |source: &str, more: &str| import(source, &format!(r#""specifiers":["Leather"]{more}"#));
        assert_eq!(of(r#""extends":"Leather""#, &[]), [None]);
        assert_eq!(of(r#""extends":"Leather""#, &[leather("craft.Leather", "")]), [NO]);
        assert_eq!(of(r#""extends":"Leather""#, &[leather("league.kit.Leather", "")]), [None], "a package of the project");
        assert_eq!(of(r#""extends":"Leather""#, &[leather("craft.Leather", r#","aliases":{"Leather":"Hide"}"#)]), [None]);
        assert_eq!(of(r#""extends":"craft.Leather<Hide>""#, &[]), [NO], "it is written by its path");
        assert_eq!(of(r#""implements":["craft.Leather"]"#, &[]), [NO]);
        assert_eq!(of(r#""extends":"league.kit.Leather""#, &[]), [None]);
    }

    #[test]
    fn two_classes_of_one_name_in_two_packages_are_two_types() {
        let boot = declares(&[("Boot", "")]);
        let of = |cup: &[&str], club: &[&str], written: &str| {
            let club = fields(&[r#""packageName":"league""#, &fields(club)]);
            let others = [("league.x", fields(&[r#""packageName":"league""#, &boot]))];
            World { params: &[typed("it", "Boot")], call: IT, club: &[&club], cup, others: &borrowed(&others), ..World::default() }.meets([written])[0]
        };
        let there = [r#""packageName":"cup""#, &boot];
        assert_eq!(of(&there, &[], "Boot"), NO);
        assert_eq!(of(&there, &[], "cup.Boot"), YES, "the path in the type is not read");
        let of_cup = imports(&[import("cup.Boot", r#""specifiers":["Boot"]"#)]);
        assert_eq!(of(&there, &[&of_cup], "Boot"), YES, "the import spells the other one");
        let renamed = imports(&[import("cup.Shoe", r#""specifiers":["Boot"],"aliases":{"Boot":"Shoe"}"#)]);
        assert_eq!(of(&there, &[&renamed], "Boot"), YES, "a name that stands for another says no path");
        assert_eq!(of(&[&boot], &[], "Boot"), YES, "a file without a package");
        let above = declares(&[("Boot", r#""extends":"league.Boot""#)]);
        assert_eq!(of(&[r#""packageName":"cup""#, &above], &[], "Boot"), None, "the one extends the other");
    }

    #[test]
    fn an_enum_has_supertypes_that_its_declaration_does_not_write() {
        let of = |kind: &str| {
            let club = [declares(&[("Boot", &format!(r#""kind":"{kind}""#))]), String::new()];
            let cup = imports(&[import("kit.Comparable", r#""specifiers":["Comparable"]"#)]);
            World { params: &[typed("it", "Boot")], call: IT, club: &[&club[0]], cup: &[&cup], ..World::default() }.meets(["Comparable", "String"])
        };
        assert_eq!([of("class"), of("enum")], [[NO, NO], [None, NO]]);
    }

    #[test]
    fn a_library_class_is_taken_by_what_the_language_puts_above_it() {
        let of = |kind: &str| {
            let rows = [import("kit.Throwable", r#""specifiers":["Throwable"]"#), import("kit.MatchError", r#""specifiers":["MatchError"]"#)];
            let imported = imports(&rows);
            World { params: &[typed("it", kind)], call: IT, club: &[&imported], cup: &[&imported], ..World::default() }.meets(["Throwable", "MatchError"])
        };
        assert_eq!(of("MatchError"), [YES, YES]);
        assert_eq!(of("Throwable")[1], None, "a wider type may have been narrowed");
        let named = r#""defaultImportedClasses":["Throwable"]"#;
        let world = World { params: &[typed("it", "Throwable")], call: IT, ..World::default() };
        assert_eq!(
            [world.meets(["Throwable"]), World { stated: named, ..world }.meets(["Throwable"])],
            [[None], [YES]],
            "without an import only what every file has"
        );
    }

    #[test]
    fn a_name_for_another_type_is_that_type() {
        let alias = |name: &str, extends: &str| class(name, [1, 2], &[], &format!(r#""markers":["typealias"]{extends}"#));
        let rows = [
            class("Boot", [1, 2], &[], ""),
            alias("Shoe", r#","extends":"Boot""#),
            alias("Label", r#","extends":"String?""#),
            alias("Bare", ""),
            alias("Loop", r#","extends":"Loop""#),
            class("String", [9, 9], &[], ""),
        ];
        let functions = list("functions", &[function("draw", [40, 41], r#""typeParameterNames":["T","Boot"]"#)]);
        let twin = classes(&[alias("Twin", r#","extends":"Boot""#)]);
        let cup = classes(&[rows.as_slice(), &[alias("Twin", r#","extends":"Boot""#)]].concat());
        World { cup: &[&cup, &functions], others: &[("twin.x", &twin)], call: r#""argKinds":["string"]"#, ..World::default() }.ask(|cx, _| {
            let file = cx.file_of("cup.x");
            let stated = |written: &str| cx.stated_type(file, written, key_of).map(|stated| format!("{} {}", stated.key, stated.written));
            let is = |stated: &str| Some(stated.to_owned());
            assert_eq!(
                ["Boot", "Boot? ", "Shoe", " Shoe?", "Int", "() -> Unit"].map(stated),
                ["Boot Boot", "Boot Boot?", "Boot Boot", "Boot Boot?", "int Int", "->0:void () -> Unit"].map(is)
            );
            assert_eq!(["Bare", "Loop", "Twin", "String", "Label", "T", "T[]?", "Ghost"].map(stated), [const { None }; 8], "nothing certain");
            assert!(["T", " T[]...? "].iter().all(|written| cx.is_declared_type_parameter(file, written)));
            assert!(
                !["Boot", "List<T>", "1T", "", "k.T"].iter().any(|written| cx.is_declared_type_parameter(file, written)),
                "a class of the project, and no single name"
            );
        });
    }

    #[test]
    fn a_function_takes_a_call_by_the_number_and_the_kinds() {
        let world = |params: &[String], call: &str, count: u32| {
            let cup = [list("functions", &[function("draw", [1, 2], &list("params", params))])];
            World { call, cup: &[&cup[0]], ..World::default() }.ask(|cx, passed| {
                let file = cx.file_of("cup.x");
                let draw = &cx.run.analysis(file).functions.of(cx.run.model())[0];
                cx.takes_call(draw, file, count, passed).unwrap()
            })
        };
        let (text, number, block) = (|| typed("a", "String"), || typed("b", "Int"), || typed("block", "() -> Unit"));
        let rest = |of: &str| param("rest", &format!(r#""type":"{of}","variadic":true"#));
        assert!(world(&[text(), number()], r#""argKinds":["string","int"]"#, 2));
        assert!(!world(&[text(), number()], r#""argKinds":["string","string"]"#, 2));
        assert!(!world(&[text(), number()], r#""argKinds":["string"]"#, 1), "too few");
        assert!(world(&[text()], r#""argKinds":["int","int"]"#, 1), "more kinds than arguments say nothing");
        assert!(world(&[text()], "", 1));
        let receiver = param("club", r#""type":"Club","isReceiver":true"#);
        assert!(world(&[receiver, text()], r#""argKinds":["string"]"#, 1));
        for many in ["Int", "Int[]", "Int*", "Int..."] {
            let of = |kinds: &str| world(&[text(), rest(many)], &format!(r#""argKinds":["string",{kinds}]"#), 3);
            assert_eq!([of(r#""int","int""#), of(r#""int","string""#)], [true, false], "{many}");
        }
        let optional = || param("a", r#""type":"String","optional":true"#);
        assert!(world(&[optional(), block()], r#""argKinds":["->0:void"]"#, 1), "a closure behind the call fills the last parameter");
        assert!(!world(&[optional(), number()], r#""argKinds":["->0:void"]"#, 1));
    }

    #[test]
    fn a_class_that_no_library_knows_is_for_the_function_of_the_file() {
        let of = |params: &[String], class: &str, import_row: &str, it: &str| {
            let draw = format!("functions:{}", function("draw", [11, 12], &list("params", params)));
            let held = [declares(&[("Boot", class)]), imports(&[import_row.to_owned()]), r#""packageName":"league""#.to_owned()];
            let world = World {
                params: &[typed("it", it), typed("other", it)],
                call: r#""argKinds":["@it","@other"],"argCount":2"#,
                club: &[&draw, &held[0], &held[1], &held[2]],
                ..World::default()
            };
            world.ask(|cx, passed| {
                let binders: Vec<&ImportInfo> = cx.run.imports_of(cx.file_of("club.x")).iter().collect();
                let link = cx.own_over_library_import(cx.site("club.x", "play", 25), &binders, passed)?;
                Some((link.target_line, link.confidence))
            })
        };
        let library = import("maths.draw", r#""specifiers":["draw"]"#);
        let two = |of: &str| [typed("a", of), typed("b", of)];
        assert_eq!(of(&two("Boot"), r#""kind":"class""#, &library, "Boot"), Some((11, Some(Confidence::Inferred))));
        assert_eq!(of(&two("Boot"), r#""kind":"interface""#, &library, "Boot"), None);
        assert_eq!(of(&two("Boot"), r#""kind":"class","extends":"Leather""#, &library, "Boot"), None, "a library may know it by its base");
        assert_eq!(of(&two("Boot"), r#""kind":"class""#, &library, "String"), None, "no argument is a class of the project");
        assert_eq!(of(&two("Boot"), r#""kind":"class""#, &import("league.draw", r#""specifiers":["draw"]"#), "Boot"), None, "the import is one of the project");
        assert_eq!(of(&two("Ghost"), r#""kind":"class""#, &library, "Boot"), None, "each argument has to be taken for certain");
        assert_eq!(of(&two("Boot")[..1], r#""kind":"class""#, &library, "Boot"), None);
        let many = param("b", r#""type":"Boot","variadic":true"#);
        assert_eq!(of(&[typed("a", "Boot"), many], r#""kind":"class""#, &library, "Boot"), None);
    }
}
