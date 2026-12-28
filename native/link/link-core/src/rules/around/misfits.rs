//! Whether the arguments of a call can be none that the function of its name takes. Such a call means another function: one
//! that the type of an argument brings in, or one of a library.

use crate::basics::arg_fit::{arg_fit, Ranking, TypeFacts, NEVER};
use crate::calls::{Place, Segment};
use crate::name_set::NameSet;
use crate::rules::names::variables::VariableSite;
use crate::tables::InFile;
use crate::{Cx, Res, Site, SymbolDef, TypeRef};
use link_api::{Asked, CallHooks, OverloadTypeKey, Run, Text};
use model::{said, CallFactsHas, CallInfo, ClassInfo, FileId, List, ParamInfo, Str, TypeAliasInfo};
use std::borrow::Cow;

/// How the types of a caller's language are compared.
struct Comparison<'r, 'm> {
    cx: Cx<'r, 'm>,
    key_of: OverloadTypeKey,
    types: TypeFacts<'r, 'm>,
    ranking: Ranking<'m>,
}

impl<'r, 'm> Comparison<'r, 'm> {
    fn of(cx: Cx<'r, 'm>, file: FileId, key_of: OverloadTypeKey) -> Res<Self> {
        let run = cx.run;
        let ranking = Ranking::of(run.call_facts(run.language_of(file)));
        Ok(Comparison { cx, key_of, types: TypeFacts::of(run, cx.type_hierarchy()?), ranking })
    }

    /// The key of the variable (`club` of `@club`).
    fn variable(&self, name: &'m str, site: VariableSite) -> Res<Cow<'m, str>> {
        self.cx.variable_kind(name, site, self.key_of, &|class| self.types.declares(class), false)
    }

    /// Whether an argument of the kind is no value of the type.
    fn never_fits(&self, kind: &str, key: &str) -> bool {
        is_told(kind) && arg_fit(kind, key, &self.types, self.ranking) == NEVER
    }
}

/// Whether the kind says anything.
fn is_told(kind: &str) -> bool {
    kind != "?" && !kind.starts_with('@')
}

/// The parameters that the arguments fill.
pub(super) fn filled<'m>(run: &Run<'m>, params: impl Iterator<Item = &'m ParamInfo>) -> Vec<&'m ParamInfo> {
    params.filter(|param| param.is_receiver(run.model()) != Some(true)).collect()
}

/// Whether the variable of the argument is written again between its declaration and the call.
pub(super) fn is_rebound(run: &Run, call: &CallInfo, place: usize) -> bool {
    call.rebound_args(run.model()).is_some_and(|places| places.of(run.model()).iter().any(|rebound| *rebound as usize == place))
}

/// The class that the caller is in, whose fields it sees.
pub(super) fn class_of_caller<'m>(cx: Cx<'_, 'm>, site: Site<'m>) -> Res<Option<InFile<ClassInfo>>> {
    let class = cx.caller_class(site)?.and_then(|name| cx.class_of(TypeRef { name, file: site.file }));
    Ok(class.map(|class| (site.file, class)))
}

impl<'m> Cx<'_, 'm> {
    /// Whether the arguments of the call that a chain begins with cannot be given to the function of the file that has the
    /// name. `false` where the language compares no types, and where either side is unknown.
    // port: src/core/symbol-linker.ts#argumentsMisfit@2ec8fba52f1f
    pub(crate) fn arguments_misfit(self, place: Place, head: Segment) -> Res<bool> {
        let (run, model, Place { file, symbol, consumer }) = (self.run, self.run.model(), place);
        let language = run.language_of(file);
        if run.call_facts(language).is_none_or(|calls| calls.has.get(model, CallFactsHas::OverloadTypeKey).is_none()) {
            return Ok(false);
        }
        let Some(function) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        let calls = function.of(model).calls.of(model);
        let says_arguments = |call: &&CallInfo| call.name == head.name && call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty());
        if !calls.iter().any(|call| says_arguments(&call)) {
            return Ok(false);
        }
        let Some(def) = self.symbol_in(file, head.name)? else { return Ok(false) };
        let Some(target) = self.function_of_def(file, *def)? else { return Ok(false) };
        let params = filled(run, target.function.of(model).params.of(model).iter());
        let Some(key_of) = run.ask(language).calls().map_or(Ok(None), |calls| calls.overload_type_key())? else { return Ok(false) };
        let compared = Comparison::of(self, file, key_of)?;
        let class = self.class_of(TypeRef { name: consumer, file }).map(|class| (file, class));
        let site = VariableSite { function, line: self.line_of_call_in(symbol), class, inherited: true };
        // The call of the chain itself is the one on its line: another one of the name beside it says nothing.
        let on_line: Vec<&CallInfo> = self.calls_on_chain_line(file, symbol, calls).filter(says_arguments).collect();
        let written = if on_line.is_empty() { calls.iter().filter(says_arguments).collect() } else { on_line };
        for call in written {
            for (place, kind) in call.arg_kinds(model).unwrap_or_default().of(model).iter().enumerate() {
                let typed = params.get(place).filter(|param| param.variadic(model) != Some(true)).and_then(|param| said(param.r#type));
                let Some(declared) = typed.filter(|_| !is_rebound(run, call, place)) else { continue };
                let kind = match run.text(*kind).strip_prefix('@') {
                    Some(name) => compared.variable(name, site)?,
                    None => Cow::Borrowed(run.texts.get(self.unboxed_kind(language, (*kind).into())?)),
                };
                if compared.never_fits(&kind, &key_of(run.text(declared))) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether a bare call cannot be one of the free function: an argument is a variable of a type that no parameter written
    /// as this one takes, such as an iterator of a library for a pointer to a class of the project. Not where the call gives
    /// more than the function has, where the file has another function of the name, and where the type is only a name for
    /// another one.
    // port: src/core/symbol-linker.ts#directCallMisfit@c5345e4d3399
    pub(crate) fn direct_call_misfit(self, site: Site<'m>, target_file: FileId, def: &SymbolDef) -> Res<bool> {
        let (run, model, call, file) = (self.run, self.run.model(), site.call, site.file);
        let kinds = call.arg_kinds(model).unwrap_or_default().of(model);
        let language = run.language_of(file);
        let has = |hook| run.call_facts(language).is_some_and(|calls| calls.has.get(model, hook).is_some());
        let compares = has(CallFactsHas::OverloadTypeKey) && has(CallFactsHas::MisfitCheckedParam);
        if !compares || run.texts.get(def.name).contains('.') || !kinds.iter().any(|kind| run.text(*kind).starts_with('@')) {
            return Ok(false);
        }
        let Some(target) = self.function_of_def(target_file, *def)? else { return Ok(false) };
        let params = filled(run, target.function.of(model).params.of(model).iter());
        if kinds.len() > params.len() || params.iter().any(|param| param.variadic(model) == Some(true)) {
            return Ok(false);
        }
        if self.function_name_count(target_file, def.name)? != 1 || self.is_method_name_of(target_file, def.name) {
            return Ok(false);
        }
        let Some(function) = self.find_enclosing_callable(site, site.symbol)? else { return Ok(false) };
        let Some(calls) = run.ask(language).calls() else { return Ok(false) };
        let (Some(key_of), Some(is_checked)) = (calls.overload_type_key()?, calls.misfit_checked_param()?) else { return Ok(false) };
        let compared = Comparison::of(self, file, key_of)?;
        let variables = VariableSite { function, line: self.line_within(site, site.symbol), class: class_of_caller(self, site)?, inherited: true };
        for (place, (kind, param)) in kinds.iter().zip(params).enumerate() {
            let (Some(name), Some(declared)) = (run.text(*kind).strip_prefix('@'), said(param.r#type)) else { continue };
            let checked = said(param.type_as_written).is_some_and(|written| is_checked(run.text(written)));
            if !checked || is_rebound(run, call, place) {
                continue;
            }
            let want = key_of(run.text(declared));
            if !compared.types.declares(&want) {
                continue;
            }
            let kind = compared.variable(name, variables)?;
            if self.is_plain_type(&calls, site, function.of(model).local_aliases(model), &compared, &kind)? && compared.never_fits(&kind, &want) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether the key is a type that the project or the language knows, and none that may stand for another one.
    fn is_plain_type(
        self,
        calls: &Asked<'_, CallHooks>,
        site: Site<'m>,
        aliases: Option<List<TypeAliasInfo>>,
        compared: &Comparison<'_, 'm>,
        kind: &str,
    ) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if !compared.types.declares(kind) && !calls.known_foreign_type()?.is_some_and(|is_known| is_known(kind)) {
            return Ok(false);
        }
        let is_kind = |name: Str| run.text(name) == kind;
        let stands_for_other = self.is_name_of_alias(kind)
            || run.texts.find(kind).is_some_and(|name| self.is_renaming_macro(name))
            || run.analysis(site.file).template_parameter_names(model).unwrap_or_default().of(model).iter().any(|name| is_kind(*name))
            || aliases.unwrap_or_default().of(model).iter().any(|alias| is_kind(alias.name));
        Ok(!stands_for_other && !calls.placeholder_type()?.is_some_and(|is_placeholder| is_placeholder(kind)))
    }

    /// Whether a macro of some file gives something else this name.
    fn is_renaming_macro(self, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let names = || run.files().iter().flat_map(|file| file.renaming_macros(model).unwrap_or_default().of(model)).map(|name| Text::from(*name));
        self.caches.rules.around.renaming_macros.get_or_init(|| names().collect()).contains(name)
    }

    /// Whether a class of the file has a method of the name.
    // port: src/core/symbol-linker.ts#methodNamesOf@164d15ebc424
    fn is_method_name_of(self, file: FileId, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let names = || -> NameSet {
            let classes = run.analysis(file).classes.of(model).iter();
            classes.flat_map(|class| class.methods.of(model)).map(|method| Text::from(method.name)).collect()
        };
        self.caches.rules.around.method_names.of(run, file, names).contains(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::guards::set;
    use crate::tests::{borrowed, call, class, classes, fields, function, list, method, param, with_run, Given};
    use crate::ChainSite;
    use link_api::{CallHooks, Hooks};

    static HOOKS: Hooks = Hooks {
        calls: &CallHooks {
            overload_type_key: Some(|written| written.trim_end_matches('*').into()),
            misfit_checked_param: Some(|written| written.ends_with('*')),
            placeholder_type: Some(|kind| kind == "Any"),
            known_foreign_type: Some(|kind| matches!(kind, "Cursor" | "Any" | "Rental" | "Seat" | "Local")),
            ..CallHooks::NONE
        },
        ..Hooks::NONE
    };
    const COMPARES: &str = r#""calls":{"has":{"overloadTypeKey":true,"misfitCheckedParam":true,"placeholderType":true,"knownForeignType":true}}"#;

    fn handed(name: &str, of: &str, more: &str) -> String {
        param(name, &format!(r#""type":"{}","typeAsWritten":"{of}"{more}"#, of.trim_end_matches('*')))
    }

    fn wash(line: u32, params: &[String]) -> String {
        function("wash", [line, line], &list("params", params))
    }

    fn kinds(kinds: &str, more: &str) -> String {
        format!(r#""argKinds":[{kinds}]{more}"#)
    }

    /// Whether `wash` of `kit.x`, whose functions these are, cannot be the call with these arguments of `play` in `club.x`.
    /// `play` has the parameters `it` of the type and `car` of a class of the project.
    fn misfits(washes: &[String], more: &str, of: &str, given: &str) -> bool {
        misfits_of(&handed("it", of, ""), washes, more, given)
    }

    /// The same where `it` is this parameter.
    fn misfits_of(it: &str, washes: &[String], more: &str, given: &str) -> bool {
        let play = function(
            "play",
            [20, 29],
            &fields(&[
                &list("params", &[it.to_string(), handed("car", "Car", "")]),
                r#""localAliases":[{"name":"Local","type":"Car"}]"#,
                &list("calls", &[call("wash", 25, given)]),
            ]),
        );
        let club = fields(&[&list("functions", &[play]), r#""templateParameterNames":["Seat"],"renamingMacros":["Rental"]"#]);
        let held = [class("Car", [1, 2], &[], ""), class("Club", [3, 4], &[], "")];
        let kit = fields(&[&list("functions", washes), &classes(&held), more]);
        let files = [("club.x", club), ("kit.x", kit)];
        with_run(Given { hooks: &HOOKS, loaded: COMPARES, files: &borrowed(&files), ..Given::default() }, |cx| {
            let kit = cx.file_of("kit.x");
            let def = SymbolDef { name: cx.name("wash"), ..crate::tests::definition(cx.name("wash"), 1) };
            cx.direct_call_misfit(cx.site("club.x", "play", 25), kit, &def).unwrap()
        })
    }

    #[test]
    fn a_library_type_is_no_pointer_to_a_class_of_the_project() {
        let to_car = [wash(1, &[handed("car", "Car*", "")])];
        let it = kinds(r#""@it""#, "");
        let of = |kind: &str| misfits(&to_car, "", kind, &it);
        assert_eq!([of("Cursor"), of("Club"), of("Car"), of("Ghost")], [true, true, false, false], "nobody knows the last one");
        assert_eq!([of("Any"), of("Rental"), of("Seat"), of("Local")], [false; 4], "each of these may be anything");
        assert!(!misfits(&to_car, r#""typeAliases":[{"name":"league.Cursor","type":"Car"}]"#, "Cursor", &it), "it is given to another type");
        // No fact holds the last name alone.
        let pointer = param("it", r#""type":"Cursor*","typeAsWritten":"Cursor*""#);
        assert!(!misfits_of(&pointer, &to_car, r#""typeAliases":[{"name":"league.Cursor","type":"Car"}]"#, &it));
    }

    #[test]
    fn only_one_function_whose_parameters_the_arguments_fill_is_compared() {
        let of = |washes: &[String], more: &str, given: &str| misfits(washes, more, "Cursor", given);
        let (to_car, it) = (|| handed("car", "Car*", ""), kinds(r#""@it""#, ""));
        assert!(of(&[wash(1, &[handed("own", "Ball", r#","isReceiver":true"#), to_car()])], "", &it), "a receiver takes no argument");
        assert!(!of(&[wash(1, &[to_car(), handed("rest", "Car", r#","variadic":true"#)])], "", &it));
        assert!(!of(&[wash(1, &[to_car()])], "", &kinds(r#""@it","@car""#, "")), "more than it takes");
        assert!(!of(&[wash(1, &[to_car()]), wash(9, &[])], "", &it), "another function of the name");
        assert!(!of(&[wash(1, &[to_car()])], "", &kinds(r#""int""#, "")), "no variable");
        assert!(!of(&[wash(1, &[to_car()])], "", &kinds(r#""@it""#, r#","reboundArgs":[0]"#)));
        assert!(!of(&[wash(1, &[handed("car", "Car", "")])], "", &it), "no pointer");
        assert!(!of(&[wash(1, &[handed("ball", "Ball*", "")])], "", &it), "no class of the project");
        assert!(of(&[wash(1, &[handed("car", "Car", ""), to_car()])], "", &kinds(r#""@it","@it""#, "")), "each argument at its place");
    }

    #[test]
    fn a_method_of_the_name_may_be_meant() {
        let garage = classes(&[class("Car", [1, 2], &[method("wash", 2)], "")]);
        let files = [
            (
                "club.x",
                list(
                    "functions",
                    &[function(
                        "play",
                        [20, 29],
                        &fields(&[&list("params", &[handed("it", "Cursor", "")]), &list("calls", &[call("wash", 25, &kinds(r#""@it""#, ""))])]),
                    )],
                ),
            ),
            ("kit.x", fields(&[&list("functions", &[wash(1, &[handed("car", "Car*", "")])]), &garage])),
        ];
        with_run(Given { hooks: &HOOKS, loaded: COMPARES, files: &borrowed(&files), ..Given::default() }, |cx| {
            let def = |name: &str| crate::tests::definition(cx.name(name), 1);
            let site = cx.site("club.x", "play", 25);
            assert!(!cx.direct_call_misfit(site, cx.file_of("kit.x"), &def("wash")).unwrap());
            assert!(!cx.direct_call_misfit(site, cx.file_of("kit.x"), &def("Car.wash")).unwrap());
            assert_eq!(
                [cx.is_method_name_of(cx.file_of("kit.x"), cx.name("wash")), cx.is_method_name_of(cx.file_of("club.x"), cx.name("wash"))],
                [true, false]
            );
        });
    }

    /// Whether the calls of `wash` in `play`, one of a line, cannot be the function of the parameters; the chain that is read
    /// stands on the line.
    fn head_misfits(params: &[String], given: &[(u32, &str)], chain: Option<u32>) -> bool {
        let written: Vec<String> = given.iter().map(|(line, kinds)| call("wash", *line, kinds)).collect();
        let play = function("play", [20, 29], &fields(&[&list("params", &[handed("it", "Cursor", "")]), &list("calls", &written)]));
        let club = fields(&[&list("functions", &[wash(1, params), play]), &classes(&[class("Car", [3, 4], &[], "")])]);
        with_run(Given { hooks: &HOOKS, loaded: COMPARES, files: &[("club.x", &club)], ..Given::default() }, |cx| {
            let (file, symbol) = (cx.file_of("club.x"), cx.name("play"));
            let _on = set(&cx.caches.calls.chain_site, chain.map(|line| ChainSite { file, symbol, line }));
            cx.arguments_misfit(Place { file, symbol, consumer: Text::EMPTY }, Segment::named(cx.name("wash"))).unwrap()
        })
    }

    #[test]
    fn the_head_of_a_chain_gives_what_its_function_does_not_take() {
        let (car, it, text) = (|| handed("car", "Car", ""), kinds(r#""@it""#, ""), kinds(r#""String""#, ""));
        assert!(head_misfits(&[car()], &[(25, &it)], None));
        assert!(head_misfits(&[handed("count", "int", "")], &[(25, &text)], None), "a kind that the call states");
        assert!(!head_misfits(&[handed("name", "String", "")], &[(25, &text)], None));
        assert!(!head_misfits(&[car()], &[(25, r#""argKinds":["?"]"#)], None));
        assert!(!head_misfits(&[param("car", "")], &[(25, &it)], None), "the parameter states no type");
        assert!(!head_misfits(&[handed("car", "Car", r#","variadic":true"#)], &[(25, &it)], None));
        assert!(!head_misfits(&[car()], &[(25, &kinds(r#""@it""#, r#","reboundArgs":[0]"#))], None));
        assert!(!head_misfits(&[], &[(25, &it)], None), "an argument that fills no parameter");
    }

    #[test]
    fn only_the_call_on_the_line_of_the_chain_is_its_head() {
        let (it, unknown) = (kinds(r#""@it""#, ""), kinds(r#""?""#, ""));
        let given = [(23, unknown.as_str()), (25, it.as_str())];
        let car = [handed("car", "Car", "")];
        assert_eq!(
            [Some(23), Some(25), Some(27), None].map(|line| head_misfits(&car, &given, line)),
            [false, true, true, true],
            "without one on it, each of them"
        );
    }
}
