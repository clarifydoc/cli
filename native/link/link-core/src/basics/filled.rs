//! Which parameters the arguments of a call fill, where its labels bind and every argument is known.

use super::overloads::{label_of, may_be_left};
use crate::calls::FitDef;
use crate::Fit;
use link_api::Text;
use lookup::LookupSet;
use model::{Model, ParamInfo};

/// The parameters that an argument may fill: no receiver, and none that no call ever passes.
// port: src/core/overload-fit.ts#fillable@9cda0a02cf93
pub(super) fn fillable<'p, 'm: 'p>(model: &'p Model, params: &'p [&'m ParamInfo]) -> impl Iterator<Item = &'m ParamInfo> + 'p {
    params.iter().copied().filter(|param| param.phantom(model).is_none() && param.is_receiver(model) != Some(true))
}

/// Whether the arguments fill the parameters. One in the parentheses fills the parameter of its label, or one whose label is
/// `_`; a variadic parameter takes the arguments without a label behind its first. The first closure behind the parentheses
/// fills one parameter after those, whatever its label, and each later one that of its own label
/// (`load(id) { } failed: { }`). What is left takes a default, and a parameter that has none refuses the call.
///
/// The call does not say where the arguments without a label stand among the others, so more than one filling is tried. One
/// that led nowhere is not tried again, which keeps a long list of defaults cheap. Which parameter each argument fills is
/// asked by the pass over the overloads only, and with it which type a closure fills first: whether the call fits does not
/// depend on that.
// port: src/core/overload-fit.ts#filledParams@782650d1e67d
pub(super) fn fills(model: &Model, underscore: Option<Text>, def: &FitDef, call: &Fit) -> bool {
    let mut filling = Filling {
        params: fillable(model, &def.params)
            .map(|param| Fillable { label: label_of(param), left: may_be_left(model, param), variadic: param.variadic(model) == Some(true) })
            .collect(),
        underscore,
        labels: call.labels.as_deref().unwrap_or_default(),
        later: call.trailing_labels.as_deref().unwrap_or_default(),
        trailing: call.trailing,
        variadic: def.variadic,
        refused: LookupSet::new(),
        refused_closures: LookupSet::new(),
    };
    filling.written(0, 0, call.positional.unwrap_or(0) as usize)
}

/// Whether a call from another language passes as many arguments as the definition has parameters, or one more.
// port: src/core/overload-fit.ts#passesEveryParameter@46291ff194a7
pub(super) fn passes_every_parameter(model: &Model, def: &FitDef, labels: &[Text], call: &Fit) -> bool {
    let passed = call.positional.unwrap_or(0) as usize + labels.len();
    let taken = fillable(model, &def.params).count();
    passed == taken || passed == taken + 1 && passed > 1
}

struct Fillable {
    label: Text,
    /// A call may leave it out.
    left: bool,
    variadic: bool,
}

struct Filling<'c> {
    params: Vec<Fillable>,
    /// The label `_`, where the project writes it.
    underscore: Option<Text>,
    labels: &'c [Text],
    /// The labels of the closures behind the first one.
    later: &'c [Text],
    trailing: bool,
    variadic: bool,
    /// What led nowhere.
    refused: LookupSet<(usize, usize, usize)>,
    refused_closures: LookupSet<(usize, Option<usize>)>,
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
        let Some(param) = self.params.get(at) else { return self.variadic && named == self.labels.len() };
        let (label, left, variadic) = (param.label, param.left, param.variadic);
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
        (0..=most).rev().any(|taken| self.written(at + 1, named, unnamed - taken))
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
        let Some(param) = self.params.get(at) else { return placed == Some(self.later.len()) };
        let (label, left) = (param.label, param.left);
        match placed {
            Some(placed) if self.later.get(placed) == Some(&label) => self.closures(at + 1, Some(placed + 1)),
            Some(_) => left && self.closures(at + 1, placed),
            None => left && self.closures(at + 1, None) || self.closures(at + 1, Some(0)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{function, list, param, with_run, Given};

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
        let play = list("functions", &[function("play", [1, 1], &list("params", params))]);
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
            cx.overloads_fitting(&[def], &call, &[]).unwrap() == [0]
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
