//! Which class of a file stands inside which (`src/core/class-nesting.ts`). A class is its place in the list of the file.

use crate::Cx;
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo, Model};

/// Whether the lines of `outer` hold those of `inner` and are not the same.
pub(crate) fn stands_around(outer: &ClassInfo, inner: &ClassInfo) -> bool {
    outer.line <= inner.line && inner.end_line <= outer.end_line && (outer.line < inner.line || inner.end_line < outer.end_line)
}

/// Whether `outer` is declared around `inner`.
// port: src/core/class-nesting.ts#classEncloses@ada77bef829b
pub(crate) fn class_encloses(classes: &[ClassInfo], outer: u32, inner: u32) -> bool {
    stands_around(&classes[outer as usize], &classes[inner as usize])
}

/// The written classes from the outside in: by line, a longer one first where two start on it.
// port: src/core/class-nesting.ts#classesInOrder@80b1aea90278
pub(crate) fn classes_in_order(model: &Model, classes: &[ClassInfo]) -> Vec<u32> {
    let mut ordered: Vec<u32> = (0..classes.len() as u32).filter(|c| classes[*c as usize].synthetic(model).is_none()).collect();
    ordered.sort_by_key(|c| (classes[*c as usize].line, std::cmp::Reverse(classes[*c as usize].end_line)));
    ordered
}

/// For each class the one right around it. `ordered` is what [`classes_in_order`] gives; a class that it leaves out has none.
// port: src/core/class-nesting.ts#classesAround@35cddd828c5d
pub(crate) fn classes_around(classes: &[ClassInfo], ordered: &[u32]) -> Vec<Option<u32>> {
    let mut around = vec![None; classes.len()];
    let mut open: Vec<u32> = Vec::new();
    for c in ordered {
        let class = &classes[*c as usize];
        while open.pop_if(|o| !(classes[*o as usize].line < class.line && class.end_line <= classes[*o as usize].end_line)).is_some() {}
        around[*c as usize] = open.last().copied();
        open.push(*c);
    }
    around
}

/// The classes whose body holds the line, innermost first, and the file's order among equals. A class that only stands in
/// for one declared elsewhere (`ClassInfo.memberSpanOnly`) holds no line between its members and is left out.
// port: src/core/class-nesting.ts#classesOpenAt@8461b4ff3847
pub(crate) fn classes_open_at(model: &Model, classes: &[ClassInfo], line: u32, skip_synthetic: bool) -> Vec<u32> {
    let holds =
        |c: &ClassInfo| c.line <= line && line <= c.end_line && c.member_span_only(model).is_none() && !(skip_synthetic && c.synthetic(model).is_some());
    let mut open: Vec<u32> = (0..classes.len() as u32).filter(|c| holds(&classes[*c as usize])).collect();
    if open.len() > 1 {
        open.sort_by_key(|c| classes[*c as usize].end_line - classes[*c as usize].line);
    }
    open
}

impl<'m> Cx<'_, 'm> {
    /// The classes of the file whose body holds the line, the synthetic ones too, innermost first.
    pub(crate) fn open_classes(self, file: FileId, line: u32) -> impl Iterator<Item = &'m ClassInfo> + use<'m> {
        let classes = self.run.analysis(file).classes.of(self.run.model());
        classes_open_at(self.run.model(), classes, line, false).into_iter().map(|class| &classes[class as usize])
    }
}

/// The narrower holder of `class`: `f` where its lines strictly hold the class's and those of `held` are no fewer.
// port: src/core/class-nesting.ts#narrowerHolder@87471cd4262f
fn narrower_holder<'m>(f: &'m FunctionInfo, class: &ClassInfo, held: Option<&'m FunctionInfo>) -> Option<&'m FunctionInfo> {
    let holds = f.line <= class.line && f.end_line >= class.end_line && (f.line < class.line || f.end_line > class.end_line);
    if holds && held.is_none_or(|held| lines(f.line, f.end_line) < lines(held.line, held.end_line)) {
        Some(f)
    } else {
        held
    }
}

/// The narrowest function or method of the file whose lines strictly hold those of the class.
// port: src/core/class-nesting.ts#classHolder@d7dbb0efa2a2
pub(crate) fn class_holder<'m>(model: &'m Model, file: &FileAnalysis, class: &ClassInfo) -> Option<&'m FunctionInfo> {
    let methods = file.classes.of(model).iter().flat_map(|c| c.methods.of(model));
    file.functions.of(model).iter().chain(methods).fold(None, |held, f| narrower_holder(f, class, held))
}

/// How far a declaration reaches below its first line. One whose end lies before its start reaches less than none.
pub(crate) fn lines(line: u32, end_line: u32) -> i64 {
    i64::from(end_line) - i64::from(line)
}

/// For each class of the file the narrowest function or method whose lines strictly hold it: a class local to a function.
// port: src/core/class-nesting.ts#classHolders@5cad0fc76e94
pub(crate) fn class_holders<'m>(model: &'m Model, file: &FileAnalysis) -> Vec<Option<&'m FunctionInfo>> {
    let all = file.classes.of(model);
    let mut out = vec![None; all.len()];
    let mut classes: Vec<u32> = (0..all.len() as u32).collect();
    if classes.is_empty() {
        return out;
    }
    classes.sort_by_key(|c| all[*c as usize].line);
    let methods = all.iter().flat_map(|c| c.methods.of(model));
    let mut functions: Vec<&FunctionInfo> = file.functions.of(model).iter().chain(methods).collect();
    functions.sort_by_key(|f| f.line);
    let mut first = 0;
    for f in functions {
        while classes.get(first).is_some_and(|c| all[*c as usize].line < f.line) {
            first += 1;
        }
        for c in &classes[first..] {
            let class = &all[*c as usize];
            if class.line > f.end_line {
                break;
            }
            out[*c as usize] = narrower_holder(f, class, out[*c as usize]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    /// The classes of a file of which the text gives the rows of `classes`.
    fn with_classes(classes: &str, ask: impl FnOnce(&Model, &[ClassInfo])) {
        with_facts(&format!(r#"[{{"filePath":"club.ts","language":"typescript","classes":[{classes}]}}]"#), NO_FACTS, |run| {
            ask(run.model(), run.files()[0].classes.of(run.model()));
        });
    }

    #[test]
    fn a_class_encloses_another_that_is_not_as_long() {
        let rows = r#"{"name":"Club","line":1,"endLine":9},{"name":"Kit","line":1,"endLine":9},{"name":"Badge","line":1,"endLine":5},{"name":"Crest","line":5,"endLine":9},{"name":"Stand","line":8,"endLine":12}"#;
        with_classes(rows, |_, classes| {
            assert!(class_encloses(classes, 0, 2) && class_encloses(classes, 0, 3));
            assert!(!class_encloses(classes, 0, 0) && !class_encloses(classes, 0, 1) && !class_encloses(classes, 2, 0) && !class_encloses(classes, 0, 4));
        });
    }

    #[test]
    fn classes_come_by_line_the_longer_first() {
        let rows = r#"{"name":"Kit","line":4,"endLine":5},{"name":"Badge","line":1,"endLine":2},{"name":"Made","line":1,"endLine":9,"synthetic":true},{"name":"Club","line":1,"endLine":9},{"name":"Away","line":4,"endLine":5}"#;
        with_classes(rows, |model, classes| assert_eq!(classes_in_order(model, classes), [3, 1, 0, 4]));
    }

    #[test]
    fn the_class_around_is_the_innermost() {
        // `Stand` ends behind `Squad`.
        let rows = r#"{"name":"Club","line":1,"endLine":20},{"name":"Badge","line":2,"endLine":3},{"name":"Squad","line":4,"endLine":12},{"name":"Player","line":5,"endLine":12},{"name":"Kit","line":6,"endLine":7},{"name":"Stand","line":10,"endLine":13},{"name":"Away","line":21,"endLine":22}"#;
        with_classes(rows, |model, classes| {
            let around = classes_around(classes, &classes_in_order(model, classes));
            assert_eq!(around, [None, Some(0), Some(0), Some(2), Some(3), Some(0), None]);
        });
        // One that starts on the line of `Club` closes it, for those behind it too.
        let rows = r#"{"name":"Club","line":1,"endLine":20},{"name":"Badge","line":1,"endLine":3},{"name":"Squad","line":4,"endLine":12}"#;
        with_classes(rows, |model, classes| assert_eq!(classes_around(classes, &classes_in_order(model, classes)), [None, None, None]));
    }

    #[test]
    fn the_classes_at_a_line_come_from_the_inside_out() {
        let rows = r#"{"name":"Club","line":1,"endLine":20},{"name":"Kit","line":5,"endLine":9},{"name":"Badge","line":4,"endLine":8},{"name":"Stub","line":2,"endLine":7,"memberSpanOnly":true},{"name":"Made","line":6,"endLine":6,"synthetic":true}"#;
        with_classes(rows, |model, classes| {
            assert_eq!(classes_open_at(model, classes, 6, false), [4, 1, 2, 0]);
            assert_eq!(classes_open_at(model, classes, 6, true), [1, 2, 0]);
            assert_eq!(classes_open_at(model, classes, 20, true), [0]);
            assert_eq!(classes_open_at(model, classes, 21, false), []);
        });
    }

    #[test]
    fn a_class_is_held_by_the_narrowest_function_around_it() {
        let file = r#"[{"filePath":"club.ts","language":"typescript",
            "functions":[{"name":"season","line":1,"endLine":30},{"name":"match","line":2,"endLine":10},{"name":"replay","line":2,"endLine":10},{"name":"exact","line":4,"endLine":6}],
            "classes":[{"name":"Kit","line":4,"endLine":6},{"name":"Club","line":12,"endLine":20,"methods":[{"name":"play","line":13,"endLine":18}]},{"name":"Badge","line":14,"endLine":15},{"name":"Away","line":40,"endLine":41}]}]"#;
        with_facts(file, NO_FACTS, |run| {
            let holders = class_holders(run.model(), &run.files()[0]);
            let names: Vec<_> = holders.iter().map(|f| f.map(|f| run.text(f.name))).collect();
            assert_eq!(names, [Some("match"), Some("season"), Some("play"), None]);
        });
    }
}
