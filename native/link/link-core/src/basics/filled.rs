//! Which parameters the arguments of a call fill, where its labels bind and every argument is known.

use super::overloads::{label_of, may_be_left};
use crate::Fit;
use link_api::Text;
use lookup::LookupSet;
use model::{Model, ParamInfo};

/// A parameter as the labels and the arguments of a call are held against it (`FitParam`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FitParam {
    pub label: Text,
    /// A call may leave it out.
    pub left: bool,
    pub variadic: bool,
    /// An argument may fill it: it is no receiver, and none that no call ever passes.
    pub fillable: bool,
}

impl FitParam {
    // port: src/core/overload-fit.ts#fillable@9cda0a02cf93
    pub(crate) fn of(model: &Model, param: &ParamInfo) -> Self {
        FitParam {
            label: label_of(param),
            left: may_be_left(model, param),
            variadic: param.variadic(model) == Some(true),
            fillable: param.phantom(model).is_none() && param.is_receiver(model) != Some(true),
        }
    }

    /// A parameter that no file declares and every call fills.
    pub(crate) fn required(name: Text) -> Self {
        FitParam { label: name, left: false, variadic: false, fillable: true }
    }
}

/// Which parameter each argument of the call fills, by its place in the list and in the order of the arguments. One in the
/// parentheses fills the parameter of its label, or one whose label is `_`; a variadic parameter takes the arguments without a
/// label behind its first. The first closure behind the parentheses fills one parameter after those, whatever its label, and
/// each later one that of its own label (`load(id) { } failed: { }`). What is left takes a default, and a parameter that has
/// none refuses the call: then there is no answer. `variadic`: the definition takes any number more.
///
/// The call does not say where the arguments without a label stand among the others, so more than one filling is tried. One
/// that led nowhere is not tried again, which keeps a long list of defaults cheap. `takes_function` says of a parameter that
/// it is written as a function: that decides which one the first closure fills, never whether the call fits.
// port: src/core/overload-fit.ts#filledParams@782650d1e67d
pub(crate) fn filled_params(
    underscore: Option<Text>,
    params: &[FitParam],
    variadic: bool,
    call: &Fit,
    takes_function: &dyn Fn(usize) -> bool,
) -> Option<Vec<usize>> {
    let mut filling = Filling {
        params: params.iter().copied().enumerate().filter(|(_, param)| param.fillable).collect(),
        underscore,
        labels: call.labels.as_deref().unwrap_or_default(),
        later: call.trailing_labels.as_deref().unwrap_or_default(),
        trailing: call.trailing,
        variadic,
        takes_function,
        refused: LookupSet::new(),
        refused_closures: LookupSet::new(),
        filled: Vec::new(),
    };
    let fits = filling.written(0, 0, call.positional.unwrap_or(0) as usize);
    fits.then(|| {
        filling.filled.reverse();
        filling.filled
    })
}

/// Whether a call from another language passes as many arguments as the definition has parameters, or one more.
// port: src/core/overload-fit.ts#passesEveryParameter@46291ff194a7
pub(super) fn passes_every_parameter(params: &[FitParam], labels: &[Text], call: &Fit) -> bool {
    let passed = call.positional.unwrap_or(0) as usize + labels.len();
    let taken = params.iter().filter(|param| param.fillable).count();
    passed == taken || passed == taken + 1 && passed > 1
}

struct Filling<'c> {
    /// Those that an argument may fill, each with its place in the list.
    params: Vec<(usize, FitParam)>,
    /// The label `_`, where the project writes it.
    underscore: Option<Text>,
    labels: &'c [Text],
    /// The labels of the closures behind the first one.
    later: &'c [Text],
    trailing: bool,
    variadic: bool,
    takes_function: &'c dyn Fn(usize) -> bool,
    /// What led nowhere.
    refused: LookupSet<(usize, usize, usize)>,
    refused_closures: LookupSet<(usize, Option<usize>)>,
    /// What is filled, the last argument first: written once the parameters behind are known to take the rest.
    filled: Vec<usize>,
}

impl Filling<'_> {
    /// Whether the parameters from `at` on take what is left in the parentheses, behind `named` labels and beside `unnamed`
    /// arguments without one, and then the closures.
    fn written(&mut self, at: usize, named: usize, unnamed: usize) -> bool {
        if self.refused.contains(&(at, named, unnamed)) {
            return false;
        }
        let fits = self.written_anew(at, named, unnamed);
        if !fits {
            self.refused.insert((at, named, unnamed));
        }
        fits
    }

    fn written_anew(&mut self, at: usize, named: usize, unnamed: usize) -> bool {
        if named == self.labels.len() && unnamed == 0 {
            return self.closures(at, if self.trailing { None } else { Some(self.later.len()) });
        }
        let Some((_, param)) = self.params.get(at) else { return self.variadic && named == self.labels.len() };
        let FitParam { label, left, variadic, .. } = *param;
        if self.labels.get(named) == Some(&label) {
            return self.taking(at, variadic, named + 1, unnamed);
        }
        let own = Some(label) == self.underscore && unnamed > 0 && self.taking(at, variadic, named, unnamed - 1);
        own || left && self.written(at + 1, named, unnamed)
    }

    /// The parameter at `at` is filled. A variadic one takes of the arguments behind it as many as it can: the next parameter
    /// has a label, so none of them is its own.
    fn taking(&mut self, at: usize, variadic: bool, named: usize, unnamed: usize) -> bool {
        let most = if variadic { unnamed } else { 0 };
        let taken = (0..=most).rev().find(|taken| self.written(at + 1, named, unnamed - taken));
        let place = self.params[at].0;
        self.filled.extend(std::iter::repeat_n(place, taken.map_or(0, |taken| taken + 1)));
        taken.is_some()
    }

    /// Whether the parameters from `at` on take the closures behind the parentheses. `placed` counts the later ones that have
    /// theirs, and is `None` while the first has none.
    fn closures(&mut self, at: usize, placed: Option<usize>) -> bool {
        if self.refused_closures.contains(&(at, placed)) {
            return false;
        }
        let fits = self.closures_anew(at, placed);
        if !fits {
            self.refused_closures.insert((at, placed));
        }
        fits
    }

    fn closures_anew(&mut self, at: usize, placed: Option<usize>) -> bool {
        let Some((place, param)) = self.params.get(at) else { return placed == Some(self.later.len()) };
        let (place, FitParam { label, left, .. }) = (*place, *param);
        match placed {
            Some(placed) if self.later.get(placed) == Some(&label) => self.closing(at, placed + 1),
            Some(_) => left && self.closures(at + 1, placed),
            // A parameter that is written as a function is the closure's before one behind it. Any other with a default gives way.
            None if left && !(self.takes_function)(place) => self.closures(at + 1, None) || self.closing(at, 0),
            None => self.closing(at, 0) || left && self.closures(at + 1, None),
        }
    }

    /// A closure fills the parameter at `at`, and `placed` later ones have theirs.
    fn closing(&mut self, at: usize, placed: usize) -> bool {
        let fits = self.closures(at + 1, Some(placed));
        if fits {
            self.filled.push(self.params[at].0);
        }
        fits
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::FitDef;
    use crate::tests::{function, functions, list, param, with_run, Given};

    /// What a call states of its arguments: how many have no label, the labels, and those of the closures behind the
    /// parentheses, with the first one's in front.
    #[derive(Clone, Copy, Default)]
    struct Passed<'a> {
        unnamed: u32,
        labels: &'a [&'a str],
        closures: Option<&'a [&'a str]>,
        exported: bool,
    }

    fn fits(params: &[String], variadic: bool, passed: Passed) -> bool {
        let play = functions(&[function("play", [1, 1], &list("params", params))]);
        with_run(Given { files: &[("club.swift", &play)], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let play = &cx.run.analysis(cx.file_of("club.swift")).functions.of(model)[0];
            let def = FitDef { line: 1, params: play.params.of(model).iter().collect(), variadic, min: None, max: None };
            let labels = |names: &[&str]| names.iter().map(|name| cx.name(name)).collect::<Box<[Text]>>();
            let call = Fit {
                labels: Some(labels(passed.labels)),
                trailing: passed.closures.is_some(),
                trailing_labels: passed.closures.map(labels),
                positional: Some(passed.unnamed),
                bound: true,
                exported: passed.exported,
                count: None,
            };
            cx.overloads_fitting(&[def], &call, &[]) == [0]
        })
    }

    fn passing<'a>(unnamed: u32, labels: &'a [&'a str]) -> Passed<'a> {
        Passed { unnamed, labels, ..Passed::default() }
    }

    fn open(name: &str, more: &str) -> String {
        param(name, &format!(r#""argumentLabel":"_"{more}"#))
    }

    const DEFAULT: &str = r#""defaultValue":"0""#;
    const VARIADIC: &str = r#","variadic":true"#;

    #[test]
    fn an_argument_fills_the_parameter_of_its_label_or_an_open_one() {
        let sign = [open("player", ""), param("fee", DEFAULT), param("club", "")];
        let fit = |unnamed, labels| fits(&sign, false, passing(unnamed, labels));
        assert!(fit(1, &["club"]) && fit(1, &["fee", "club"]));
        assert_eq!([fit(2, &["club"]), fit(0, &["club"]), fit(1, &["club", "fee"]), fit(1, &["fee"])], [false; 4]);
        assert_eq!([0, 1].map(|unnamed| fits(&[], false, passing(unnamed, &[]))), [true, false]);
        let received = [param("self", r#""isReceiver":true"#), param("way", r#""phantom":true"#), open("club", "")];
        assert_eq!([0, 1, 2].map(|unnamed| fits(&received, false, passing(unnamed, &[]))), [false, true, false]);
    }

    #[test]
    fn a_variadic_parameter_takes_the_unnamed_arguments_behind_its_first() {
        let note = [open("goals", VARIADIC), param("minute", "")];
        assert_eq!([0, 1, 3].map(|unnamed| fits(&note, false, passing(unnamed, &["minute"]))), [true; 3]);
        assert!(!fits(&note, false, passing(3, &[])));
        // It leaves the parameter behind it what that one needs.
        let score = [open("goals", VARIADIC), open("minute", "")];
        assert_eq!([0, 1, 2, 5].map(|unnamed| fits(&score, false, passing(unnamed, &[]))), [false, true, true, true]);
        let named = [param("goals", r#""variadic":true"#), param("minute", "")];
        assert!(fits(&named, false, passing(2, &["goals", "minute"])));
        // A definition that takes any number more takes what is left, but no label.
        assert_eq!([passing(4, &[]), passing(1, &["fee"])].map(|passed| fits(&[open("club", "")], true, passed)), [true, false]);
    }

    #[test]
    fn a_closure_behind_the_parentheses_fills_one_parameter_whatever_its_label() {
        let poster = [param("url", ""), param("size", DEFAULT), param("content", ""), param("placeholder", "")];
        let fit = |params: &[String], closures| fits(params, false, Passed { closures: Some(closures), ..passing(0, &["url"]) });
        assert_eq!([fit(&poster, &["placeholder"]), fit(&poster, &[])], [true, false]);
        assert_eq!([fit(&poster[..3], &[]), fit(&poster[..3], &["placeholder"])], [true, false]);
        // The first takes a parameter with a default where nothing behind it needs one.
        let load = [param("url", ""), param("done", DEFAULT), param("queue", DEFAULT)];
        assert_eq!([fit(&load, &[]), fit(&load, &["queue"]), fit(&load, &["done"]), fit(&load[..1], &[])], [true, true, false, false]);
    }

    /// The names of the parameters that the arguments fill, in their order.
    fn filled(params: &[String], passed: Passed) -> String {
        let play = functions(&[function("play", [1, 1], &list("params", params))]);
        with_run(Given { files: &[("club.swift", &play)], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let own: Vec<&ParamInfo> = cx.run.analysis(cx.file_of("club.swift")).functions.of(model)[0].params.of(model).iter().collect();
            let labels = |names: &[&str]| names.iter().map(|name| cx.name(name)).collect::<Box<[Text]>>();
            let call = Fit {
                labels: Some(labels(passed.labels)),
                trailing: passed.closures.is_some(),
                trailing_labels: passed.closures.map(labels),
                positional: Some(passed.unnamed),
                ..Fit::default()
            };
            let params: Vec<FitParam> = own.iter().map(|param| FitParam::of(model, param)).collect();
            let takes_function = |at: usize| own[at].r#type.is_some_and(|written| cx.run.text(written).contains("->"));
            let filled = filled_params(cx.run.texts.find("_"), &params, false, &call, &takes_function);
            filled.map_or("none".to_owned(), |filled| filled.iter().map(|at| cx.run.text(own[*at].name)).collect::<Vec<_>>().join(" "))
        })
    }

    #[test]
    fn what_is_filled_is_told_in_the_order_of_the_arguments() {
        let sign = [param("self", r#""isReceiver":true"#), open("player", ""), param("fee", DEFAULT), param("club", "")];
        assert_eq!(filled(&sign, passing(1, &["club"])), "player club");
        assert_eq!(filled(&sign, passing(1, &["fee", "club"])), "player fee club");
        assert_eq!(filled(&sign, passing(2, &["club"])), "none");
        // A variadic parameter stands there as often as it takes one, maybe never, and leaves the next one what that needs.
        let score = [open("goals", VARIADIC), open("minute", "")];
        assert_eq!([1, 2, 4].map(|unnamed| filled(&score, passing(unnamed, &[]))), ["minute", "goals minute", "goals goals goals minute"]);
    }

    #[test]
    fn the_first_closure_fills_a_function_before_a_parameter_behind_it() {
        let closing = |closures| Passed { closures: Some(closures), ..passing(0, &[]) };
        let of = |name: &str, of: &str| param(name, &format!(r#""type":"{of}",{DEFAULT}"#));
        let load = [of("size", "Int"), of("done", "() -> Void"), of("queue", "Queue")];
        assert_eq!(filled(&load, closing(&[])), "done");
        // Of two functions the first one, and where none is written the last parameter.
        assert_eq!(filled(&[of("done", "() -> Void"), of("failed", "() -> Void")], closing(&[])), "done");
        assert_eq!(filled(&[of("done", "Action"), of("failed", "Action")], closing(&[])), "failed");
        // The later ones go by their labels.
        assert_eq!(filled(&[of("done", "Action"), of("failed", "Action")], closing(&["failed"])), "done failed");
    }

    #[test]
    fn a_long_list_is_filled_as_a_short_one_is() {
        let names: Vec<String> = (0..70).map(|at| format!("p{at}")).collect();
        let labels: Vec<&str> = names.iter().map(String::as_str).collect();
        for count in [31, 32, 33, 63, 64, 65, 70] {
            let params: Vec<String> = labels[..count].iter().map(|name| param(name, "")).collect();
            assert!(fits(&params, false, passing(0, &labels[..count])));
            assert!(!fits(&params, false, passing(0, &labels[..count - 1])));
            assert!(!fits(&params, false, passing(0, &labels[1..count])));
            let open: Vec<String> = labels[..count].iter().map(|name| open(name, "")).collect();
            assert_eq!([count - 1, count, count + 1].map(|unnamed| fits(&open, false, passing(unnamed as u32, &[]))), [false, true, false]);
        }
        // A list that no filling fits is refused without trying every one.
        let mut defaults: Vec<String> = labels.iter().map(|name| open(name, &format!(",{DEFAULT}"))).collect();
        defaults.push(param("last", ""));
        assert!(!fits(&defaults, false, passing(35, &[])));
        let mut variadic: Vec<String> = labels[..12].iter().map(|name| open(name, VARIADIC)).collect();
        variadic.push(param("last", ""));
        assert!(!fits(&variadic, false, passing(40, &[])));
    }

    #[test]
    fn a_call_from_another_language_passes_every_parameter_or_one_more() {
        let params = [param("home", ""), param("away", "")];
        let fit = |params: &[String], unnamed| fits(params, false, Passed { exported: true, ..passing(unnamed, &[]) });
        assert_eq!([1, 2, 3, 4].map(|unnamed| fit(&params, unnamed)), [false, true, true, false]);
        assert_eq!([fit(&[], 1), fit(&params[..1], 2), fits(&params, false, passing(2, &[]))], [false, true, false]);
    }
}
