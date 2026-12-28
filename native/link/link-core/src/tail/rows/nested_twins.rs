//! The files whose callers a name does not tell apart, and the classes that a file declares in several scopes.

use crate::name_set::NameSet;
use crate::tables::written_twice;
use crate::{Cx, Link};
use link_api::{NumberMap, NumberSet, Text};
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo};

/// What a file says of two functions that spell one name (`handleSave` in two others): their final ids tell them apart.
#[derive(Default)]
pub(super) struct Namesakes {
    /// Whether the file has any.
    pub(super) any: bool,
    /// Where only the methods of some classes are told apart, not the callers of the whole file.
    pub(super) nested: Option<NestedTwins>,
}

/// The classes that are written twice in different scopes.
pub(super) struct NestedTwins {
    pub(super) names: NameSet,
    scopes: Vec<Scope>,
}

/// What a class can be written in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Scope {
    name: Text,
    line: u32,
    end_line: u32,
    is_class: bool,
}

/// The names of the classes that the file declares twice with a member name in common, each written inside another scope (a
/// function, a method or a class), where those scopes spell different names: one class of a name for each scope. A class
/// beside its extension, the parts of a type out of line, classes that share a scope and the overloads of one function are one
/// type or one scope, and no twins.
// port: src/core/symbol-linker.ts#twinNestedClasses@604cb379b1dd
fn twin_nested_classes(cx: Cx, file: &FileAnalysis) -> Option<NestedTwins> {
    let (run, model) = (cx.run, cx.run.model());
    let classes = || file.classes.of(model).iter().filter(|class| class.extension.is_none());
    // Only a name that two declarations spell can be a twin: the scopes are read for those alone.
    let written = written_twice(classes().map(|class| run.class_name(class)));
    if written.is_empty() {
        return None;
    }
    let scopes = scopes_of(cx, file);
    let mut twins = Vec::new();
    let mut seen: NumberMap<Text, Vec<(Text, &ClassInfo)>> = NumberMap::default();
    for class in classes() {
        let name = run.class_name(class);
        if !written.contains(name) {
            continue;
        }
        let Some(scope) = enclosing_scope(&scopes, class) else { continue };
        let held = seen.entry(name).or_default();
        let shares = |other: &ClassInfo| {
            let named = |name| other.methods.of(model).iter().any(|method| method.name == name);
            class.methods.of(model).iter().any(|method| named(method.name))
        };
        if held.iter().any(|(other, declared)| *other != scope.name && shares(declared)) {
            twins.push(name);
        }
        held.push((scope.name, class));
    }
    (!twins.is_empty()).then(|| NestedTwins { names: twins.into_iter().collect(), scopes })
}

/// The scopes that a class can be written in: the functions of the file, its classes and their methods.
// port: src/core/symbol-linker.ts#scopesOf@c7dc8f70ac69
fn scopes_of(cx: Cx, file: &FileAnalysis) -> Vec<Scope> {
    let (run, model) = (cx.run, cx.run.model());
    let function = |f: &FunctionInfo| Scope { name: f.name.into(), line: f.line, end_line: f.end_line, is_class: false };
    let own = file.functions.of(model).iter().map(function);
    let of_classes = file.classes.of(model).iter().flat_map(|class| {
        let itself = Scope { name: run.class_name(class), line: class.line, end_line: class.end_line, is_class: true };
        [itself].into_iter().chain(class.methods.of(model).iter().map(function))
    });
    own.chain(of_classes).collect()
}

/// The innermost scope that holds the lines of the class, the class itself and its namesakes apart.
// port: src/core/symbol-linker.ts#enclosingScope@695d2b5f4ead
fn enclosing_scope(scopes: &[Scope], class: &ClassInfo) -> Option<Scope> {
    let around = scopes.iter().filter(|scope| scope.line < class.line && class.end_line <= scope.end_line);
    // Of two that start on one line the later one.
    around.max_by_key(|scope| scope.line).copied()
}

fn holds([line, end]: [u32; 2], at: u32) -> bool {
    line <= at && at <= end
}

impl Namesakes {
    /// It is `twinIndexOf` of `linkFiles` (line 989).
    pub(super) fn of(cx: Cx, file: FileId) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let analysis = run.analysis(file);
        let mut declared = NumberSet::default();
        let mut twins = false;
        for function in analysis.functions.of(model) {
            twins |= !declared.insert(function.name.into());
        }
        // Overloads of a member that is written apart from its class (`Whistle::Whistle(int)` beside `Whistle::Whistle()`, a part
        // that the plugin calls an extension where the lines of a class are no block) are spelled as functions of the file.
        let stated = run.facts_for(analysis.language);
        if !twins && stated.is_some_and(|stated| stated.overloaded_members == Some(true) && stated.lexical_class_ranges != Some(true)) {
            for class in analysis.classes.of(model).iter().filter(|class| class.extension.is_some()) {
                for method in class.methods.of(model) {
                    twins |= !declared.insert(run.texts.member(run.class_name(class), method.name));
                }
            }
        }
        // Two classes of one name that both declare a member of one name, each nested in a function of another name (a `Fan` in
        // each of two test functions): their methods only, never the callers of a class that holds a local type of the name in
        // each overload.
        let nested = if twins { None } else { twin_nested_classes(cx, analysis) };
        Namesakes { any: twins || nested.is_some(), nested }
    }
}

impl NestedTwins {
    /// Whether the link ends in a twin that the scope of its own caller holds: the caller is the function that the twin is written
    /// in, or a method of the class that it is nested in. Each namesake of a caller has its own. A link to the twin of another
    /// scope is the same wherever it is made from. It is `targetInsideCaller` of `linkFiles` (line 968).
    pub(super) fn target_inside_caller(&self, cx: Cx, link: &Link) -> bool {
        if link.target_file != link.source_file {
            return false;
        }
        let (run, model) = (cx.run, cx.run.model());
        let file = run.analysis(link.source_file);
        let mut twin: Option<&ClassInfo> = None;
        for class in file.classes.of(model) {
            let around = self.names.contains(run.class_name(class)) && holds([class.line, class.end_line], link.target_line);
            if around && twin.is_none_or(|known| class.line > known.line) {
                twin = Some(class);
            }
        }
        let Some(held) = twin.and_then(|twin| enclosing_scope(&self.scopes, twin)) else { return false };
        let leaf = crate::basics::names::after_last(run.texts.get(link.source_symbol), ".");
        let calls = |function: &FunctionInfo| run.text(function.name) == leaf && holds([function.line, function.end_line], link.source_line);
        if held.is_class {
            let its_own = |class: &&ClassInfo| class.line == held.line && class.end_line == held.end_line;
            return file.classes.of(model).iter().filter(its_own).any(|class| class.methods.of(model).iter().any(calls));
        }
        let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
        file.functions.of(model).iter().chain(methods).any(|function| function.line == held.line && calls(function))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, functions, method, with_run, Given};

    fn asked<T>(stated: &str, holds: &str, test: impl FnOnce(Cx, FileId) -> T) -> T {
        with_run(Given { language: "cpp", stated, files: &[("src/club.cc", holds)], ..Given::default() }, |cx| test(cx, cx.file_of("src/club.cc")))
    }

    /// Whether the callers of the file are told apart: all of them, those of some classes, or none.
    fn told(stated: &str, holds: &str) -> &'static str {
        asked(stated, holds, |cx, file| match Namesakes::of(cx, file) {
            Namesakes { any: false, .. } => "none",
            Namesakes { nested: Some(_), .. } => "nested",
            _ => "all",
        })
    }

    fn fan(lines: [u32; 2], member: &str, more: &str) -> String {
        class("Fan", lines, &[method(member, lines[0] + 1)], more)
    }

    #[test]
    fn two_functions_of_a_name_tell_the_callers_of_a_file_apart() {
        assert_eq!(told("", &functions(&[method("kickoff", 1), method("play", 2), method("kickoff", 3)])), "all");
        assert_eq!(told("", &functions(&[method("kickoff", 1), method("play", 2)])), "none");
        let whistle = |more| classes(&[class("Whistle", [1, 9], &[method("Whistle", 1)], more), class("Whistle", [20, 29], &[method("Whistle", 20)], more)]);
        let (part, overloads) = (r#""extension":true"#, r#""overloadedMembers":true"#);
        assert_eq!(told(overloads, &whistle(part)), "all", "two parts of a type, each with an overload");
        assert_eq!(told(overloads, &whistle("")), "none");
        assert_eq!(told("", &whistle(part)), "none");
        assert_eq!(told(r#""overloadedMembers":true,"lexicalClassRanges":true"#, &whistle(part)), "none");
        let part_and_function = [classes(&[class("Whistle", [1, 9], &[method("blow", 1)], part)]), functions(&[method("Whistle.blow", 20)])];
        assert_eq!(told(overloads, &fields(&part_and_function.each_ref().map(String::as_str))), "all");
    }

    #[test]
    fn a_class_of_each_of_two_scopes_is_a_twin() {
        let scopes = |names: [&str; 2]| functions(&[function(names[0], [1, 10], ""), function(names[1], [20, 30], "")]);
        let fans = |fans: [String; 2], names| told("", &fields(&[&scopes(names), &classes(&fans)]));
        let (home, away) = (fan([2, 5], "cheer", ""), fan([22, 25], "cheer", ""));
        assert_eq!(fans([home.clone(), away.clone()], ["testHome", "testAway"]), "nested");
        assert_eq!(fans([home.clone(), fan([22, 25], "leave", "")], ["testHome", "testAway"]), "none", "no member in common");
        assert_eq!(fans([home.clone(), fan([22, 25], "cheer", r#""extension":true"#)], ["testHome", "testAway"]), "none", "its extension");
        assert_eq!(fans([home.clone(), fan([42, 45], "cheer", "")], ["testHome", "testAway"]), "none", "one is in no scope");
        assert_eq!(fans([home, fan([6, 9], "cheer", "")], ["testHome", "testAway"]), "none", "both are in one scope");
    }

    #[test]
    fn the_later_of_two_scopes_that_start_on_a_line_is_the_inner_one() {
        let holds =
            fields(&[&functions(&[function("test", [1, 10], "")]), &classes(&[class("Match", [1, 10], &[method("rest", 9)], ""), fan([2, 5], "cheer", "")])]);
        asked("", &holds, |cx, file| {
            let analysis = cx.run.analysis(file);
            let scopes = scopes_of(cx, analysis);
            let around = |class: usize| enclosing_scope(&scopes, &analysis.classes.of(cx.run.model())[class]).map(|scope| cx.run.texts.get(scope.name));
            assert_eq!([around(0), around(1)], [None, Some("Match")]);
        });
    }

    #[test]
    fn a_link_into_a_twin_is_told_apart_where_its_own_scope_makes_it() {
        let cheers = |name: &str, lines| function(name, lines, "");
        let holds = fields(&[
            &functions(&[cheers("testHome", [1, 10]), cheers("testAway", [20, 30])]),
            &classes(&[
                fan([2, 5], "cheer", ""),
                fan([22, 25], "cheer", ""),
                class("Match", [40, 60], &[cheers("play", [50, 55])], ""),
                fan([42, 45], "cheer", ""),
                class("Kit", [70, 80], &[cheers("play", [71, 75])], ""),
            ]),
        ]);
        asked("", &holds, |cx, file| {
            let twins = Namesakes::of(cx, file).nested.expect("twins");
            let inside = |caller: &str, line, target_line| {
                let link = Link { source_symbol: cx.name(caller), source_line: line, target_line, ..Link::blank(file) };
                twins.target_inside_caller(cx, &link)
            };
            assert!(inside("testHome", 7, 3) && inside("testAway", 27, 23), "each onto its own");
            assert!(!inside("testAway", 27, 3) && !inside("testHome", 7, 23), "onto that of the other");
            assert!(!inside("testHome", 15, 3), "a line outside of the function");
            assert!(!inside("testHome", 7, 8), "a line outside of the twins");
            assert!(inside("Match.play", 51, 43) && !inside("Kit.play", 72, 43), "a method of the class around it");
        });
    }
}
