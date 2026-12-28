//! `self.init(…)`, which hands the making of an instance to another initializer.

use crate::basics::limits::SELF_HEADS;
use crate::classes::declaration::is_constructor;
use crate::{Cx, Link, TypeRef};
use model::FunctionInfo;

impl Cx<'_, '_> {
    /// Whether the link is a `self.init(…)` that is written in the very initializer it would reach, where the language reads such
    /// a call as handing the construction to another one (`overloadsDelegate`, Swift). Unless the labels that it writes are
    /// exactly that initializer's own and no other's (a recursion, as written), the call is another initializer's: the
    /// memberwise one of a library's type, where the project only extends the type. Elsewhere `self:init()` runs a method again
    /// like any other call. It is `delegatesToItself` of `linkFiles` (line 1096).
    pub(super) fn delegates_to_itself(self, link: &Link) -> bool {
        if link.source_file != link.target_file {
            return false;
        }
        let (run, model) = (self.run, self.run.model());
        let Some((_, name)) = run.texts.get(link.call_name).split_once('.').filter(|(own, name)| SELF_HEADS.contains(own) && !name.contains('.')) else {
            return false;
        };
        let target = run.texts.get(link.target_symbol);
        let target = target.split_once('(').map_or(target, |(target, _)| target);
        let Some((class, _)) = target.rsplit_once('.').filter(|(class, member)| !class.is_empty() && *member == name) else { return false };
        if !run.states(run.language_of(link.source_file), |stated| stated.overloads_delegate) {
            return false;
        }
        let Some(class) = run.texts.find(class).and_then(|class| self.class_info(TypeRef { name: class, file: link.target_file })) else { return false };
        // By name and line: a class that is written on one line declares every member there.
        let methods = class.methods.of(model);
        let Some(at) = methods.iter().position(|method| method.line == link.target_line && run.text(method.name) == name) else { return false };
        let own = &methods[at];
        let is_around = own.line <= link.source_line && link.source_line <= own.end_line;
        if !is_around || !(own.is_constructor(model).is_some() || is_constructor(run, own, class)) {
            return false;
        }
        // A recursion is read only from labels that are written in full: exactly those of the initializer, no closure behind them,
        // and no other initializer of the part that has the same (`init(_ hex: String, alpha:)` beside `init(_ value: Int, alpha:)`).
        let mut calls = own.calls.of(model).iter();
        let call = calls.find(|call| call.line == link.source_line && link.call_name == call.name.into());
        let Some(labels) = call.filter(|call| call.trailing_closure(model).is_none()).and_then(|call| call.arg_labels(model)) else { return true };
        let labels = labels.of(model).iter().map(|label| run.text(*label)).collect::<Vec<_>>().join(":");
        let written = |method: &FunctionInfo| {
            let params = method.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true));
            let names = params.map(|param| run.text(param.argument_label.unwrap_or(param.name)));
            names.filter(|label| *label != "_").collect::<Vec<_>>().join(":")
        };
        let is_other = |(place, other): (usize, &FunctionInfo)| place != at && run.text(other.name) == name && written(other) == labels;
        written(own) != labels || methods.iter().enumerate().any(is_other)
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::{call, class, classes, function, list, param, params, with_run, Given};
    use crate::Link;

    const DELEGATES: &str = r#""overloadsDelegate":true"#;

    /// Whether the call `name` that `init(hex:alpha:)` makes on line 3 is another one's. An `init(name:alpha:)` makes the same on
    /// line 10, beside one with its labels.
    fn is_handed_over(stated: &str, name: &str, call_more: &str, change: impl FnOnce(&mut Link)) -> bool {
        let labelled = |names: &[&str]| params(&names.iter().map(|name| param("value", &format!(r#""argumentLabel":"{name}""#))).collect::<Vec<_>>());
        let making =
            |lines: [u32; 2], names: &[&str]| function("init", lines, &[labelled(names), list("calls", &[call(name, lines[0] + 1, call_more)])].join(","));
        let own = making([2, 5], &["hex", "_", "alpha"]);
        let other = function("init", [6, 8], &labelled(&["name", "alpha"]));
        let twin = making([9, 11], &["name", "_", "alpha"]);
        let color = class("Color", [1, 20], &[own, other, twin, function("mix", [12, 15], "")], "");
        with_run(Given { language: "swift", stated, files: &[("Color.swift", &classes(&[color])), ("Kit.swift", "")], ..Given::default() }, |cx| {
            let symbol = cx.name("Color.init");
            let place = Link {
                call_name: cx.name(name),
                source_symbol: symbol,
                target_symbol: symbol,
                source_line: 3,
                target_line: 2,
                ..Link::blank(cx.file_of("Color.swift"))
            };
            let mut link = place;
            change(&mut link);
            cx.delegates_to_itself(&link)
        })
    }

    fn labels(of: &[&str]) -> String {
        format!(r#""argLabels":[{}]"#, of.iter().map(|label| format!(r#""{label}""#)).collect::<Vec<_>>().join(","))
    }

    #[test]
    fn an_initializer_hands_over_to_another_one() {
        let asked = |more: &str| is_handed_over(DELEGATES, "self.init", more, |_| ());
        assert!(asked(""), "no labels are known");
        assert!(asked(&labels(&["red", "green"])));
        assert!(!asked(&labels(&["hex", "alpha"])), "exactly its own labels: it runs itself again");
        assert!(asked(&[labels(&["hex", "alpha"]), r#""trailingClosure":true"#.to_string()].join(",")));
    }

    #[test]
    fn labels_that_two_initializers_have_say_nothing() {
        assert!(is_handed_over(DELEGATES, "self.init", &labels(&["name", "alpha"]), |link| (link.source_line, link.target_line) = (10, 9)));
    }

    #[test]
    fn any_other_call_is_no_delegation() {
        assert!(!is_handed_over("", "self.init", "", |_| ()), "the language runs the method again");
        for name in ["init", "color.init", "self.color.init", "self.mix"] {
            assert!(!is_handed_over(DELEGATES, name, "", |_| ()), "{name}");
        }
        assert!(!is_handed_over(DELEGATES, "self.init", "", |link| link.source_line = 7), "out of another initializer");
        assert!(!is_handed_over(DELEGATES, "self.init", "", |link| link.target_line = 4), "no initializer is declared there");
        assert!(!is_handed_over(DELEGATES, "self.mix", "", |link| (link.source_line, link.target_line) = (13, 12)), "a method that makes nothing");
    }

    #[test]
    fn a_target_is_read_without_its_parameters_and_in_its_own_file() {
        with_names(|link, cx| link.target_symbol = cx.name("Color.init(hex:)"), true);
        with_names(|link, cx| link.target_symbol = cx.name("init"), false);
        with_names(|link, cx| link.target_symbol = cx.name("Shade.init"), false);
        with_names(|link, cx| link.target_file = cx.file_of("Kit.swift"), false);
    }

    fn with_names(change: impl FnOnce(&mut Link, crate::Cx), wanted: bool) {
        let color = class("Color", [1, 20], &[function("init", [2, 5], "")], "");
        with_run(Given { language: "swift", stated: DELEGATES, files: &[("Color.swift", &classes(&[color])), ("Kit.swift", "")], ..Given::default() }, |cx| {
            let mut link = Link { call_name: cx.name("self.init"), source_line: 3, target_line: 2, ..Link::blank(cx.file_of("Color.swift")) };
            link.target_symbol = cx.name("Color.init");
            change(&mut link, cx);
            assert_eq!(cx.delegates_to_itself(&link), wanted, "{}", cx.run.texts.get(link.target_symbol));
        });
    }
}
