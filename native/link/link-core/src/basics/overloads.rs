//! The definitions of one name, and which of them the arguments of a call fit.

use super::filled::{filled_params, passes_every_parameter, FitParam};
use super::fit::{exact_args, passed_params};
use super::links::receiver_namespace;
use crate::calls::FitDef;
use crate::groups::Groups;
use crate::imports::Defined;
use crate::tables::function_def;
use crate::{Cx, Fit, Res, SymbolDef};
use link_api::Text;
use link_shared::{split_top_level, Split};
use model::{trim, CallInfo, ClassInfo, FileId, FunctionInfo, Id, Language, Model, ParamInfo};

/// What a definition accepts at most, where a parameter takes any number.
const ANY: u32 = u32::MAX;

impl<'r, 'm> Cx<'r, 'm> {
    /// The methods of the file that share their symbol (`Club.play`) with another one, by the symbol: overloads, and those of
    /// a class and its companion.
    // port: src/core/symbol-linker.ts#methodOverloads@86b9b730ce6c
    pub(crate) fn method_overloads(self, file: FileId) -> &'r Groups<Id<FunctionInfo>> {
        self.caches.basics.method_overloads.of(self.run, file, || {
            let (run, model) = (self.run, self.run.model());
            let mut symbol = String::new();
            let mut methods: Vec<(Text, Id<FunctionInfo>)> = Vec::new();
            for class in run.analysis(file).classes.of(model) {
                symbol.clear();
                symbol.push_str(run.texts.get(run.class_name(class)));
                symbol.push('.');
                let of_class = symbol.len();
                for method in class.methods.ids() {
                    symbol.truncate(of_class);
                    symbol.push_str(run.text(method.of(model).name));
                    methods.push((run.texts.keep(&symbol), method));
                }
            }
            methods.sort_by_key(|(symbol, _)| symbol.index());
            let several = methods.chunk_by(|(a, _), (b, _)| a == b).filter(|of_symbol| of_symbol.len() > 1);
            Groups::new(several.flatten().copied().collect())
        })
    }

    /// Whether a class of the file has one body for a name, as its language has no overloads.
    pub(crate) fn has_no_overloads(self, file: FileId) -> bool {
        self.run.states_of_calls(self.run.language_of(file), |calls| calls.no_overloads)
    }

    /// The definition, or where the functions of its name return different types (the one in the index then states none), what
    /// those say together that take as many arguments as the caller passes: `pick(1)` beside `Club pick(int)` and
    /// `Garage pick(int, int)` is a `Club`. `args` is the text between the parentheses.
    // port: src/core/symbol-linker.ts#overloadsTakingCount@70160a93f9d0
    pub(crate) fn overloads_taking_count(self, file: FileId, symbol: Text, hit: Defined, args: Option<Text>) -> Res<SymbolDef> {
        let (run, model) = (self.run, self.run.model());
        if self.rest_of(hit.def).return_type.is_some() || self.has_no_overloads(file) {
            return Ok(hit.def);
        }
        if self.functions_named(hit.file, hit.def.name).len() < 2 {
            return Ok(hit.def);
        }
        let Some(count) = self.written_arg_count(file, symbol, hit.def.name, args) else { return Ok(hit.def) };
        let taking = self.caches.basics.taking_count.get_or_try((hit.file, hit.def.name, count), || -> Res<_> {
            let element_of = run.ask(run.language_of(hit.file)).collection_element_of()?;
            let mut taking = None;
            for function in self.functions_named(hit.file, hit.def.name).map(|function| function.of(model)) {
                if accepts_count(model, function, count) {
                    taking = Some(function_def(run, element_of, function, taking.as_ref().map(|(_, rest)| rest)));
                }
            }
            Ok(taking.map(|(def, rest)| self.changed_definition((def.name, def.line, def.flags), rest)))
        })?;
        Ok(taking.unwrap_or(hit.def))
    }

    /// How many arguments the caller passes to the function that it calls by the name, bare or through a namespace: the count
    /// that these calls share, or of several the one that the text of the call shows. None where a call has no exact count, or
    /// where the text shows one that none of them passes.
    // port: src/core/symbol-linker.ts#writtenArgCount@a6a2829d1303
    pub(crate) fn written_arg_count(self, file: FileId, symbol: Text, name: Text, args: Option<Text>) -> Option<u32> {
        let (run, model) = (self.run, self.run.model());
        let caller = self.enclosing_callable(file, symbol)?;
        let leaf = run.texts.get(name);
        let mut counts: Vec<u32> = Vec::new();
        for call in caller.of(model).calls.of(model) {
            let through_namespace = || receiver_namespace(run.text(call.name), call.receiver_type.map(|of| run.text(of)), leaf).is_some();
            if Text::from(call.name) != name && !through_namespace() {
                continue;
            }
            let count = exact_args(call)?;
            counts.push(count);
        }
        let args = args.map(|args| run.texts.get(args)).filter(|args| !trim(args).is_empty() && !args.contains(['<', '>']));
        let shown = args.map(|args| split_top_level(args, Split { escapes: "\"'", ..Split::default() }).len() as u32);
        match shown {
            Some(shown) => counts.contains(&shown).then_some(shown),
            None => counts.first().copied().filter(|first| counts.iter().all(|count| count == first)),
        }
    }

    /// Whether the call passes more arguments than any function of the name in the file takes, where a parser read the whole
    /// file and counted both.
    // port: src/core/symbol-linker.ts#passesTooMany@c5ebf291ebff
    pub(crate) fn passes_too_many(self, language: Language, file: FileId, name: Text, call: &CallInfo) -> bool {
        let model = self.run.model();
        let Some(count) = self.counted_arguments(Some(file), call).filter(|_| self.run.language_of(file) == language) else { return false };
        let mut functions = self.functions_named(file, name).map(|function| function.of(model)).peekable();
        let most = |function: &FunctionInfo| arity_of(model, passed_params(model, function.params), function.variadic(model) == Some(true)).1;
        functions.peek().is_some() && functions.all(|function| function.params_approximate(model).is_none() && count > most(function))
    }

    /// The places of the definitions whose parameters accept the call. `picked` are the places that the kinds of the arguments
    /// left: with one of them that accepts it, only those stay and what has the same parameter types (the twins of one name
    /// under `#ifdef`). None where nothing fits: who asks then reads the whole group.
    // port: src/core/overload-fit.ts#overloadsFitting@d4953e44c0c9
    // port: src/core/overload-fit.ts#typeSignature@914800919696
    pub(crate) fn overloads_fitting(self, group: &[FitDef<'m>], fit: &Fit, picked: &[usize]) -> Vec<usize> {
        let mut fitting: Vec<usize> = (0..group.len()).filter(|place| self.accepts(&group[*place], fit)).collect();
        let picks: Vec<usize> = picked.iter().copied().filter(|place| fitting.contains(place)).collect();
        if !picks.is_empty() {
            let typed = |place: usize| group[place].params.iter().all(|param| param.r#type.is_some_and(|written| !self.run.text(written).is_empty()));
            let types = |place: usize| group[place].params.iter().map(|param| param.r#type);
            fitting.retain(|own| picks.iter().any(|pick| own == pick || typed(*own) && typed(*pick) && types(*own).eq(types(*pick))));
        }
        fitting
    }

    // port: src/core/overload-fit.ts#accepts@7cd6c5af8bcf
    fn accepts(self, def: &FitDef<'m>, call: &Fit) -> bool {
        let model = self.run.model();
        let (min, max) = match (def.min, def.max) {
            (Some(min), Some(max)) => (min, max),
            _ => arity_of(model, def.params.iter().copied(), def.variadic),
        };
        if call.count.is_some_and(|count| count < min || count > max) {
            return false;
        }
        call.labels.as_ref().is_none_or(|labels| {
            let params: Vec<FitParam> = def.params.iter().map(|param| FitParam::of(model, param)).collect();
            self.labels_fit(&params, def.variadic, labels, call)
        })
    }

    /// Whether the labels of the call name parameters of the definition: in their order where they must stand so, else each
    /// one anywhere.
    // port: src/core/overload-fit.ts#labelsFit@9e9bdeffac81
    pub(crate) fn labels_fit(self, params: &[FitParam], variadic: bool, labels: &[Text], call: &Fit) -> bool {
        if !call.bound {
            return labels.iter().all(|label| params.iter().any(|param| param.label == *label));
        }
        if call.positional.is_some() {
            let filled = filled_params(self.run.texts.find("_"), params, variadic, call, &|_| false);
            return filled.is_some() || call.exported && passes_every_parameter(params, labels, call);
        }
        self.labels_in_order(params, labels, call)
    }

    /// Whether each label names a later parameter than the one before (`move(by:)` is no call of `move(to:by:)`). A parameter
    /// that is passed over is one that a call may leave out or fill without a label; behind the last label it is any one that
    /// a trailing argument fills.
    // port: src/core/overload-fit.ts#labelsInOrder@64ac44725723
    fn labels_in_order(self, params: &[FitParam], labels: &[Text], call: &Fit) -> bool {
        let mut next = 0;
        for param in params.iter().filter(|param| param.fillable) {
            if labels.get(next) == Some(&param.label) {
                next += 1;
            } else if self.run.texts.get(param.label) != "_" && !param.left && (next < labels.len() || !call.trailing) {
                return false;
            }
        }
        next == labels.len()
    }
}

/// The label that an argument for the parameter is written with.
pub(crate) fn label_of(param: &ParamInfo) -> Text {
    param.argument_label.unwrap_or(param.name).into()
}

/// Whether a call may leave the parameter without an argument.
// port: src/core/overload-fit.ts#mayBeLeft@a279a47769e4
pub(super) fn may_be_left(model: &Model, param: &ParamInfo) -> bool {
    param.variadic(model) == Some(true) || param.optional(model) == Some(true) || param.default_value.is_some()
}

/// The fewest and the most arguments that a definition takes. A parameter that no call ever passes counts for neither.
// port: src/core/overload-fit.ts#arityOf@ab9c6e21838a
pub(crate) fn arity_of<'p>(model: &Model, params: impl Iterator<Item = &'p ParamInfo>, variadic: bool) -> (u32, u32) {
    let (mut min, mut real, mut rest) = (0, 0, variadic);
    for param in params {
        rest |= param.variadic(model) == Some(true);
        if param.phantom(model).is_none() {
            real += 1;
            min += u32::from(!may_be_left(model, param));
        }
    }
    (min, if rest { ANY } else { real })
}

/// Whether the function takes as many arguments. A receiver and the left operand of an operator are none.
// port: src/core/symbol-linker.ts#acceptsCount@3d6e65a51ab2
pub(crate) fn accepts_count(model: &Model, function: &FunctionInfo, count: u32) -> bool {
    let (min, max) = arity_of(model, passed_params(model, function.params), function.variadic(model) == Some(true));
    count >= min && count <= max
}

/// Whether a member of the name may take as many arguments. A body that stands outside the braces of the class, as every one of
/// an extension does, does not repeat the defaults that its declaration states: too few arguments refuse none, nor does a
/// list that the reader did not count.
// port: src/core/symbol-linker.ts#mayTakeCount@3d7e28232563
pub(crate) fn may_take_count(model: &Model, class: &ClassInfo, name: impl Into<Text>, count: u32) -> bool {
    let name = name.into();
    let takes = |member: &FunctionInfo| {
        if Text::from(member.name) != name {
            return false;
        }
        if member.params_approximate(model).is_some() {
            return true;
        }
        let (min, max) = arity_of(model, passed_params(model, member.params), member.variadic(model) == Some(true));
        let is_body = || class.extension.is_some() || member.line < class.line || member.end_line > class.end_line || member.paired_with(model).is_some();
        count <= max && (count >= min || is_body())
    };
    let declared = class.declared_members(model).unwrap_or_default();
    class.methods.of(model).iter().chain(declared.of(model)).any(takes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, class, classes, fields, function, list, method, param, params, typed, with_run, Given};

    #[test]
    fn the_methods_that_share_a_symbol_are_overloads() {
        let method = |name, line| function(name, [line, line], "");
        let cup = class("Cup", [1, 9], &[method("play", 2), method("rest", 3), method("play", 4)], "");
        let companion = class("Cup", [10, 19], &[method("rest", 11), method("end", 12)], "");
        with_run(Given { files: &[("cup.go", &classes(&[cup, companion]))], ..Given::default() }, |cx| {
            let overloads = cx.method_overloads(cx.file_of("cup.go"));
            let lines = |symbol| overloads.of(cx.name(symbol)).map(|method| method.of(cx.run.model()).line).collect::<Vec<_>>();
            assert_eq!([lines("Cup.play"), lines("Cup.rest"), lines("Cup.end"), lines("play")], [vec![2, 4], vec![3, 11], vec![], vec![]]);
            assert_eq!(overloads.by_key().count(), 2);
        });
    }

    /// What `pick`, declared as `functions`, returns for the caller `play` that makes these calls, where the text shows `args`.
    fn picked(calls: &[String], args: Option<&str>) -> (u32, Option<Option<String>>) {
        let pick = |line, params: &[String], returned: &str| {
            function("pick", [line, line], &fields(&[&list("params", params), &format!(r#""returnType":"{returned}""#)]))
        };
        let (one, two) = (param("a", ""), param("b", ""));
        let operand = param("left", r#""isOperand":true"#);
        let functions = [
            pick(1, &[operand, one.clone()], "Club"),
            pick(2, &[one.clone(), two.clone()], "Garage"),
            pick(3, &[one, two, param("c", r#""phantom":true"#)], "Garage"),
            pick(4, &[param("all", ""), param("more", ""), param("rest", ""), param("others", r#""variadic":true"#)], "Car"),
            function("play", [10, 19], &list("calls", calls)),
        ];
        with_run(Given { files: &[("club.go", &list("functions", &functions))], ..Given::default() }, |cx| {
            let file = cx.file_of("club.go");
            let def = *cx.tables.symbols.get(file, cx.name("pick")).unwrap();
            let ask = || cx.overloads_taking_count(file, cx.name("play"), Defined::of(file, def), args.map(|args| cx.name(args))).unwrap();
            let found = ask();
            assert_eq!(ask(), found);
            (found.line, cx.rest_of(found).return_type.map(|returned| returned.map(|of| cx.run.texts.get(of).to_string())))
        })
    }

    #[test]
    fn the_overloads_that_take_the_count_say_what_is_returned() {
        let passing = |line, count: u32| call("pick", line, &format!(r#""argCount":{count}"#));
        let returning = |line, of: &str| (line, Some(Some(of.to_string())));
        let open = picked(&[], None);
        assert_eq!(open.1, None);
        assert_eq!(picked(&[passing(11, 1)], None), returning(1, "Club"));
        assert_eq!(picked(&[passing(11, 2), call("rest", 12, "")], None), returning(3, "Garage"));
        assert_eq!(picked(&[passing(11, 9)], None), returning(4, "Car"));
        // Nothing takes none.
        assert_eq!(picked(&[passing(11, 0)], None), open);
        let through = call("util.pick", 11, r#""argCount":1,"receiverType":"league::util""#);
        assert_eq!(picked(&[through], None), returning(1, "Club"));
        let approximate = call("pick", 12, r#""argCount":1,"argCountApproximate":true"#);
        assert_eq!([picked(&[passing(11, 1), approximate], None), picked(&[call("pick", 11, "")], None)], [open.clone(), open.clone()]);
    }

    #[test]
    fn the_text_of_the_call_tells_two_counts_apart() {
        let passing = |line, count: u32| call("pick", line, &format!(r#""argCount":{count}"#));
        let calls = [passing(11, 1), passing(12, 2)];
        let line = |args| picked(&calls, args).0;
        let open = line(None);
        assert_eq!([line(Some("home")), line(Some(r#"f(1, 2), "a\", b""#)), line(Some("a, b,"))], [1, 3, 3]);
        assert_eq!([line(Some("a, b, c")), line(Some("a < b")), line(Some("  "))], [open; 3]);
    }

    /// The places of the definitions with these parameters that fit, by [`Cx::overloads_fitting`].
    fn fitting(group: &[&[String]], fit: impl Fn(Cx) -> Fit, picked: &[usize]) -> Vec<usize> {
        let functions: Vec<String> = (1..).zip(group).map(|(line, params)| function("move", [line, line], &list("params", params))).collect();
        with_run(Given { files: &[("club.go", &list("functions", &functions))], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let of = |function: &'_ FunctionInfo| function.params.of(model).iter().collect();
            let functions = cx.run.analysis(cx.file_of("club.go")).functions.of(model);
            let group: Vec<FitDef> = functions.iter().map(|own| FitDef { line: own.line, params: of(own), variadic: false, min: None, max: None }).collect();
            cx.overloads_fitting(&group, &fit(cx), picked)
        })
    }

    fn labelled(cx: Cx, labels: &[&str]) -> Fit {
        Fit { labels: Some(labels.iter().map(|label| cx.name(label)).collect()), ..Fit::default() }
    }

    #[test]
    fn a_definition_fits_by_its_count_and_a_pick_brings_its_twins() {
        let (whistle, count) = (typed("cb", "Whistle"), typed("n", "int"));
        let group: [&[String]; 4] =
            [&[whistle.clone(), count.clone()], &[count.clone(), whistle.clone()], std::slice::from_ref(&whistle), &[whistle.clone(), count]];
        let counted = |count| move |_: Cx| Fit { count: Some(count), ..Fit::default() };
        assert_eq!(fitting(&group, counted(1), &[]), vec![2]);
        assert_eq!(fitting(&group, counted(2), &[2]), vec![0, 1, 3]);
        assert_eq!(fitting(&group, counted(4), &[0]), vec![]);
        assert_eq!([fitting(&group, |_| Fit::default(), &[0]), fitting(&group, |_| Fit::default(), &[1, 2])], [vec![0, 3], vec![1, 2]]);
        // Nothing says that two definitions agree where a type is not written.
        let untyped: [&[String]; 2] = [&[param("a", "")], &[param("a", "")]];
        assert_eq!(fitting(&untyped, |_| Fit::default(), &[1]), vec![1]);
        let bounds = |cx: Cx| {
            let def = |min, max| FitDef { line: 1, params: vec![], variadic: false, min, max };
            let fit = Fit { count: Some(3), ..Fit::default() };
            cx.overloads_fitting(&[def(Some(1), Some(3)), def(Some(4), Some(9)), def(Some(1), None)], &fit, &[])
        };
        assert_eq!(with_run(Given::default(), bounds), vec![0]);
    }

    #[test]
    fn labels_name_parameters_in_any_order_where_they_do_not_bind() {
        let group: [&[String]; 2] = [&[param("home", ""), param("away", "")], &[param("club", r#""argumentLabel":"away""#)]];
        assert_eq!(fitting(&group, |cx| labelled(cx, &["away"]), &[]), vec![0, 1]);
        assert_eq!(fitting(&group, |cx| labelled(cx, &["away", "home"]), &[]), vec![0]);
    }

    #[test]
    fn labels_that_bind_stand_in_the_order_of_the_parameters() {
        let label = |name, label, more: &str| param(name, &format!(r#""argumentLabel":"{label}"{more}"#));
        let days = label("days", "by", r#","defaultValue":"0""#);
        let group: [&[String]; 4] = [
            &[label("stadium", "to", ""), days],
            &[label("days", "by", "")],
            &[param("self", r#""isReceiver":true"#), param("of", r#""argumentLabel":"_""#)],
            &[param("row", "")],
        ];
        let bound = |labels: &'static [&str], trailing| move |cx: Cx| Fit { bound: true, trailing, ..labelled(cx, labels) };
        assert_eq!([fitting(&group, bound(&["by"], false), &[]), fitting(&group, bound(&["to"], false), &[])], [vec![1], vec![0]]);
        assert_eq!(fitting(&group, bound(&["by", "to"], false), &[]), vec![]);
        assert_eq!([fitting(&group, bound(&[], false), &[]), fitting(&group, bound(&[], true), &[])], [vec![2], vec![0, 1, 2, 3]]);
        // Where every argument is known, each one fills a parameter.
        let known = |cx: Cx| Fit { bound: true, positional: Some(0), ..labelled(cx, &[]) };
        assert_eq!(fitting(&group, known, &[]), vec![]);
    }

    #[test]
    fn a_member_may_take_a_count_that_its_body_does_not_show_to_be_too_small() {
        let load = |line, more: &str| function("load", [line, line], &fields(&[&params(&[param("a", ""), param("b", r#""defaultValue":"0""#)]), more]));
        let counts = |member: &str, more: &str| {
            let holds = classes(&[class("Lorry", [2, 9], &[member.to_owned()], more)]);
            with_run(Given { files: &[("lorry.go", &holds)], ..Given::default() }, |cx| {
                let model = cx.run.model();
                let class = &cx.run.analysis(cx.file_of("lorry.go")).classes.of(model)[0];
                assert!(!may_take_count(model, class, cx.name("drive"), 1));
                [0, 1, 2, 3].map(|count| may_take_count(model, class, cx.name("load"), count))
            })
        };
        assert_eq!(counts(&load(3, ""), ""), [false, true, true, false]);
        assert_eq!(counts(&load(3, r#""paramsApproximate":true"#), ""), [true; 4]);
        assert_eq!(counts(&load(3, r#""variadic":true"#), ""), [false, true, true, true]);
        let body = [true, true, true, false];
        assert_eq!([counts(&load(1, ""), ""), counts(&load(10, ""), ""), counts(&load(3, ""), r#""extension":true"#)], [body; 3]);
        assert_eq!(counts(&load(3, r#""pairedWith":{"file":"lorry.h","line":3}"#), ""), body);
        // One that the class only declares counts too.
        assert_eq!(counts(&method("drives", 3), &list("declaredMembers", &[load(4, "")])), [false, true, true, false]);
    }

    #[test]
    fn a_call_passes_too_many_where_every_function_of_the_name_takes_fewer() {
        let read = r#""frontEnd":{"parser":"tree-sitter","grammar":"go"}"#;
        let too_many = |more: &str, count: u32, language| {
            let pick = |line, params: &[String], more: &str| function("pick", [line, line], &fields(&[&list("params", params), more]));
            let functions = [
                pick(1, &[param("self", r#""isReceiver":true"#), param("a", "")], ""),
                pick(2, &[param("a", ""), param("b", "")], more),
                function("play", [3, 9], &list("calls", &[call("pick", 5, &format!(r#""argCount":{count}"#))])),
            ];
            with_run(Given { files: &[("club.go", &fields(&[&list("functions", &functions), read]))], ..Given::default() }, |cx| {
                let (file, call) = (cx.file_of("club.go"), cx.site("club.go", "play", 5).call);
                assert!(!cx.passes_too_many(language, file, cx.name("rest"), call));
                cx.passes_too_many(language, file, cx.name("pick"), call)
            })
        };
        assert_eq!([1, 2, 3].map(|count| too_many("", count, Language::Go)), [false, false, true]);
        assert_eq!([too_many("", 3, Language::C), too_many(r#""paramsApproximate":true"#, 3, Language::Go)], [false; 2]);
    }
}
