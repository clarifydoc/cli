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
