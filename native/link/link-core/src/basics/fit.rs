//! What a call says of its arguments, for the choice between overloads.

use crate::{Cx, Fit, Res};
use link_api::{Run, Text, ValueForm};
use model::{CallInfo, FileId, HasModel, Language, List, Num, ParamInfo, Str};

/// How many arguments the call passes, where that is known exactly: not behind a spread. A rule that also asks how well the
/// file of the declaration was read takes `counted_arguments`.
pub(crate) fn exact_args(call: &CallInfo) -> Option<u32> {
    call.arg_count.filter(|_| call.arg_count_approximate.is_none()).map(Num::get)
}

impl Fit {
    /// What a call states, whose arguments must fill the parameters as they stand: each label the parameter of its name, the
    /// closures behind the parentheses the last ones.
    // port: src/core/overload-fit.ts#boundCall@08b1e64b9dfb
    pub(crate) fn bound(run: &Run, call: &CallInfo) -> Self {
        let model = run.model();
        let texts = |list: List<Str>| list.of(model).iter().map(|text| Text::from(*text)).collect::<Box<[Text]>>();
        let labels = call.arg_labels(model).map(texts).unwrap_or_default();
        let trailing_labels = call.trailing_labels(model).map(texts);
        let trailing = call.trailing_closure(model).is_some();
        let closures = if trailing { 1 + trailing_labels.as_ref().map_or(0, |labels| labels.len()) } else { 0 };
        let named = (labels.len() + closures) as u32;
        Fit {
            count: None,
            positional: call.arg_count.map(|count| count.get().saturating_sub(named)),
            labels: Some(labels),
            trailing,
            trailing_labels,
            bound: true,
            exported: false,
        }
    }

    /// What a call states where it is not known that its labels name parameters: its count too, where that is exact.
    // port: src/core/symbol-linker.ts#callFit@37afc61d7ab0
    pub(crate) fn of_call(run: &Run, call: &CallInfo) -> Self {
        let bound = Self::bound(run, call);
        let labels = bound.labels.filter(|_| call.arg_labels(run.model()).is_some());
        Fit { count: exact_args(call), labels, bound: false, ..bound }
    }
}

/// The parameters without the receiver, which some languages write among them.
pub(crate) fn stated_params<S: HasModel>(model: &S, params: List<ParamInfo>) -> impl Iterator<Item = &ParamInfo> + Clone {
    params.of(model).iter().filter(move |param| param.is_receiver(model) != Some(true))
}

/// The parameters that a call passes something for: neither the receiver nor the operand of an operator.
// port: src/core/overload-fit.ts#passedParams@4422bef1a0a3
pub(crate) fn passed_params<S: HasModel>(model: &S, params: List<ParamInfo>) -> impl Iterator<Item = &ParamInfo> + Clone {
    stated_params(model, params).filter(move |param| param.is_operand(model).is_none())
}

impl<'m> Cx<'_, 'm> {
    /// How many arguments the call has, where that is exact and a parser read all of the file whose declarations it is held
    /// against.
    // port: src/core/symbol-linker.ts#countedArguments@535ab15df0a0
    pub(crate) fn counted_arguments(self, declaring: Option<FileId>, call: &CallInfo) -> Option<u32> {
        let read = self.run.analysis(declaring?).front_end?.of(self.run.model());
        exact_args(call).filter(|_| read.fallback.is_none())
    }

    /// The kind of an argument as the fits compare it: a box that the call names is what it boxes.
    // port: src/core/symbol-linker.ts#unboxedKind@fed95ba6a424
    pub(crate) fn unboxed_kind(self, language: Language, kind: Text) -> Res<Text> {
        let Some(calls) = self.run.ask(language).calls() else { return Ok(kind) };
        let written = self.run.texts.get(kind);
        if !calls.value_form()?.is_some_and(|form_of| form_of(written) == Some(ValueForm::Boxed)) {
            return Ok(kind);
        }
        Ok(calls.overload_type_key()?.map_or(kind, |key_of| self.run.texts.keep(&key_of(written))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{calls, function, functions, with_run, Given};

    fn fit_of(more: &str, ask: impl FnOnce(Cx, &CallInfo)) {
        let play = functions(&[function("play", [1, 9], &calls("warm", 5, more))]);
        with_run(Given { files: &[("club.go", &play)], ..Given::default() }, |cx| ask(cx, cx.site("club.go", "play", 5).call));
    }

    #[test]
    fn the_unnamed_arguments_are_those_that_no_label_and_no_closure_takes() {
        fit_of(r#""argCount":5,"argLabels":["speed"],"trailingClosure":true,"trailingLabels":["after"]"#, |cx, call| {
            let labels = |names: &[&str]| Some(names.iter().map(|name| cx.name(name)).collect());
            let bound =
                Fit { labels: labels(&["speed"]), trailing: true, trailing_labels: labels(&["after"]), positional: Some(2), bound: true, ..Fit::default() };
            assert_eq!(Fit::bound(cx.run, call), bound);
            assert_eq!(Fit::of_call(cx.run, call), Fit { count: Some(5), bound: false, ..bound });
        });
    }

    #[test]
    fn a_call_states_a_count_only_where_it_is_exact() {
        fit_of(r#""argCount":2,"argCountApproximate":true"#, |cx, call| {
            let stated = Fit { positional: Some(2), ..Fit::default() };
            assert_eq!(Fit::bound(cx.run, call), Fit { labels: Some(Box::default()), bound: true, ..stated.clone() });
            assert_eq!(Fit::of_call(cx.run, call), stated);
        });
    }

    #[test]
    fn arguments_count_against_a_file_that_a_parser_read() {
        let play = functions(&[function("play", [1, 9], &[calls("warm", 5, r#""argCount":2"#)].concat())]);
        let read = |more: &str| format!(r#"{play},"frontEnd":{{"parser":"tree-sitter","grammar":"go"{more}}}"#);
        let (whole, fallen) = (read(""), read(r#","fallback":"syntax-errors""#));
        let files = [("a.go", whole.as_str()), ("b.go", &fallen), ("c.go", &play)];
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let call = cx.site("a.go", "play", 5).call;
            let counts = files.map(|(path, _)| cx.counted_arguments(Some(cx.file_of(path)), call));
            assert_eq!((counts, cx.counted_arguments(None, call)), ([Some(2), None, None], None));
        });
    }

    #[test]
    fn a_receiver_and_an_operand_are_not_passed() {
        let params = r#""params":[{"name":"self","type":null,"defaultValue":null,"isReceiver":true},{"name":"club","type":null,"defaultValue":null},{"name":"other","type":null,"defaultValue":null,"isOperand":true}]"#;
        let play = functions(&[function("play", [1, 9], params)]);
        with_run(Given { files: &[("club.go", &play)], ..Given::default() }, |cx| {
            let play = &cx.run.analysis(cx.file_of("club.go")).functions.of(cx.run.model())[0];
            let names: Vec<&str> = passed_params(cx.run.model(), play.params).map(|param| cx.run.text(param.name)).collect();
            assert_eq!(names, ["club"]);
        });
    }

    #[test]
    fn a_kind_stays_where_the_language_has_no_box() {
        fit_of("", |cx, _| assert_eq!(cx.unboxed_kind(Language::Go, cx.name("Integer")), Ok(cx.name("Integer"))));
    }
}
