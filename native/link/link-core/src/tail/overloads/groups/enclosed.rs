//! The methods of a class that are written inside another of its methods.

use super::super::overload::EnclosingSpan;
use model::{ClassInfo, FunctionInfo, Model};
use std::cmp::Reverse;

/// For each method of the class whether it is written inside another one: a member of an anonymous instance, a local function.
/// Methods that begin on one line are not inside each other.
// port: src/core/symbol-linker.ts#enclosedMethods@e8799937823f
pub(super) fn enclosed_methods(model: &Model, class: &ClassInfo) -> Vec<bool> {
    let methods = class.methods.of(model);
    let mut enclosed = vec![false; methods.len()];
    if methods.len() < 2 {
        return enclosed;
    }
    let mut by_line: Vec<usize> = (0..methods.len()).collect();
    by_line.sort_by_key(|at| methods[*at].line);
    let mut reach = None;
    for beside in by_line.chunk_by(|a, b| methods[*a].line == methods[*b].line) {
        for at in beside {
            enclosed[*at] = reach.is_some_and(|reach| methods[*at].end_line <= reach);
        }
        reach = reach.max(beside.iter().map(|at| methods[*at].end_line).max());
    }
    enclosed
}

/// For each enclosed method the lines in which alone a bare call reaches it: the body of the anonymous instance where the plugin
/// states one, since the rest of the method that builds the instance reaches the namesakes of the class; else the innermost
/// method around it.
// port: src/core/symbol-linker.ts#enclosingSpans@041a357fd27d
pub(super) fn enclosing_spans(model: &Model, class: &ClassInfo, enclosed: &[bool]) -> Vec<Option<EnclosingSpan>> {
    let methods = class.methods.of(model);
    let mut spans = vec![None; methods.len()];
    if !enclosed.contains(&true) {
        return spans;
    }
    let mut by_line: Vec<usize> = (0..methods.len()).collect();
    by_line.sort_by_key(|at| (methods[*at].line, Reverse(methods[*at].end_line)));
    let mut open: Vec<&FunctionInfo> = Vec::new();
    for at in by_line {
        let method = &methods[at];
        while open.pop_if(|before| before.end_line < method.line).is_some() {}
        if enclosed[at] {
            spans[at] = match method.local_to(model) {
                Some(instance) => {
                    let of = instance.of(model);
                    Some(EnclosingSpan { line: of.line, end_line: of.end_line, column: Some(of.column), end_column: Some(of.end_column) })
                }
                None => {
                    let around = open.iter().rev().find(|holder| holder.line < method.line && method.end_line <= holder.end_line);
                    around.map(|holder| EnclosingSpan { line: holder.line, end_line: holder.end_line, column: None, end_column: None })
                }
            };
        }
        open.push(method);
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, function, with_run, Given};

    fn asked<T>(methods: &[String], ask: impl FnOnce(&Model, &ClassInfo) -> T) -> T {
        with_run(Given { files: &[("src/club.ts", &classes(&[class("Club", [1, 40], methods, "")]))], ..Given::default() }, |cx| {
            let model = cx.run.model();
            ask(model, &cx.run.files()[0].classes.of(model)[0])
        })
    }

    #[test]
    fn a_method_inside_another_is_enclosed_and_one_on_the_same_line_is_not() {
        let methods = [function("play", [2, 9], ""), function("play", [3, 4], ""), function("rest", [2, 2], ""), function("play", [10, 11], "")];
        assert_eq!(asked(&methods, enclosed_methods), [false, true, false, false]);
        assert_eq!(asked(&methods[..1], enclosed_methods), [false]);
    }

    #[test]
    fn a_bare_call_reaches_it_from_the_method_around_or_from_the_stated_instance() {
        let instance = r#""localTo":{"line":21,"endLine":29,"column":4,"endColumn":2}"#;
        let methods = [
            function("play", [2, 19], ""),
            function("pass", [3, 12], ""),
            function("play", [4, 5], ""),
            function("rest", [20, 30], ""),
            function("play", [22, 23], instance),
        ];
        let spans = asked(&methods, |model, class| enclosing_spans(model, class, &enclosed_methods(model, class)));
        let around = |line, end_line| Some(EnclosingSpan { line, end_line, column: None, end_column: None });
        let stated = Some(EnclosingSpan { line: 21, end_line: 29, column: Some(4), end_column: Some(2) });
        assert_eq!(spans, [None, around(2, 19), around(3, 12), None, stated]);
    }
}
