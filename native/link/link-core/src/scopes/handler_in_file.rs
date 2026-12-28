//! Which function of its own file a route's handler can mean by a bare name, where the file nests a function of that name or
//! declares it in a class. Read from the facts of the file alone (`src/core/route-handler-scope.ts`).

use super::callable_nesting::{innermost, span_holds, NestedScopes, ScopeNode};
use crate::name_set::NameSet;
use crate::shape::SETUP;
use crate::{Cx, Told};
use js_regex::js_regex;
use link_api::Text;
use model::{ClassInfo, Confidence, FileId, FunctionInfo, Id, ImportInfo, Model, ValueFlowFact};

/// The function that a route's bare handler name stands for in the route's file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct HandlerInFile {
    pub function: Id<FunctionInfo>,
    /// `Extracted`: in scope, or bound to the result of the function that declares it. `Inferred`: a value of that name holds
    /// it. `Ambiguous`: it, or a twin.
    pub confidence: Confidence,
}

/// The method that a route's bare handler name stands for in the class around the route.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct MethodAtRoute {
    pub class: Id<ClassInfo>,
    pub function: Id<FunctionInfo>,
    /// The route is written on this very method (an annotation, an attribute, a decorator), so none of its overloads and no
    /// namesake in another class of the file is meant.
    pub declared: bool,
    /// The class declares the name again, in any of its parts in the file.
    pub overloaded: bool,
}

/// What a file says of its functions for the handlers of its routes. The functions themselves are in [`NestedScopes`].
pub(super) struct FileScopes {
    setup: Option<Id<FunctionInfo>>,
    /// The last part of every name that a function of the file calls, and the lines they call from.
    called: NameSet,
    call_lines: Box<[u32]>,
}

/// The initializer of what binds a name, where one is stated.
type Initializer<'m> = Option<&'m str>;

// port: src/core/route-handler-scope.ts#leafOf@69a3bb4b268a
fn leaf_of(name: &str) -> &str {
    name.rfind(['.', ':', '\\']).map_or(name, |at| &name[at + 1..])
}

// port: src/core/route-handler-scope.ts#holdsLine@b72babd855b8
fn holds_line(line: u32, end_line: u32, at: u32) -> bool {
    line <= at && at <= end_line
}

/// Whether a parameter as it is written binds the name: it is the name, or a pattern that has it.
// port: src/core/route-handler-scope.ts#binds@2fc724de2727
fn binds(pattern: &str, name: &str) -> bool {
    pattern == name || pattern.starts_with(['{', '[', '(']) && js_regex!(r"[\p{L}_$][\p{L}\p{N}_$]*", "gu").match_all(pattern).any(|word| word.as_str() == name)
}

/// The callee that an initializer starts with: `buildGarage` of `await buildGarage().showCar`.
// port: src/core/route-handler-scope.ts#calleeOf@9defec62d85a
fn callee_of(from: Initializer<'_>) -> Option<&str> {
    js_regex!(r"^(?:await\s+|new\s+|\()*([\p{L}\p{N}_$.:\\]+)\s*\(", "u").exec(from?, 0)?.get(1)
}

/// The last of them. Where there are several nothing says which.
// port: src/core/route-handler-scope.ts#oneOf@a1cdb4315750
fn one_of(hits: &[ScopeNode], confidence: Confidence) -> Option<HandlerInFile> {
    let confidence = if hits.len() == 1 { confidence } else { Confidence::Ambiguous };
    hits.last().map(|last| HandlerInFile { function: last.function, confidence })
}

/// The functions of one file, for one route of it.
#[derive(Clone, Copy)]
struct AtRoute<'r, 'm> {
    cx: Cx<'r, 'm>,
    file: FileId,
    line: u32,
    nesting: &'r NestedScopes,
}

impl<'r, 'm> Cx<'r, 'm> {
    // port: src/core/route-handler-scope.ts#scopes@1b9a9bd0b209
    fn file_scopes(self, file: FileId) -> &'r FileScopes {
        let (run, model) = (self.run, self.run.model());
        self.caches.scopes.of_handlers.of(run, file, || {
            let analysis = run.analysis(file);
            let functions = analysis.functions.of(model);
            let methods = analysis.classes.of(model).iter().flat_map(|class| class.methods.of(model));
            let calls = || functions.iter().chain(methods.clone()).flat_map(|function| function.calls.of(model));
            let mut call_lines: Vec<u32> = calls().map(|call| call.line).collect();
            call_lines.sort_unstable();
            call_lines.dedup();
            FileScopes {
                setup: analysis.functions.ids().find(|function| run.text(function.of(model).name) == SETUP),
                called: calls().map(|call| run.texts.keep(leaf_of(run.text(call.name)))).collect(),
                call_lines: call_lines.into(),
            }
        })
    }

    /// The method of the name that a route at the line stands for in the innermost class around it that declares one. Of several
    /// (overloads) the one whose lines hold the route's, or, where the language puts what is written above a method on lines of
    /// its own, the decorated one that follows with no other method between. The first of them, undeclared, where the line tells
    /// none: a route that is stated for the whole class, one that a method registers, two methods on one line.
    // port: src/core/route-handler-scope.ts#methodAtRoute@931c7e6ff2e4
    pub(crate) fn method_at_route(self, file: FileId, name: Text, line: u32) -> Option<MethodAtRoute> {
        let (run, model) = (self.run, self.run.model());
        let classes = run.analysis(file).classes;
        let is_named = |method: &FunctionInfo| Text::from(method.name) == name;
        let around = classes.ids().filter(|class| {
            let class = class.of(model);
            holds_line(class.line, class.end_line, line) && class.methods.of(model).iter().any(is_named)
        });
        let id = around.min_by_key(|class| i64::from(class.of(model).end_line) - i64::from(class.of(model).line))?;
        let class = id.of(model);
        let size = |method: &FunctionInfo| i64::from(method.end_line) - i64::from(method.line);
        let mut at: Vec<(Id<FunctionInfo>, &FunctionInfo)> = class.methods.ids().map(|method| (method, method.of(model))).collect();
        if at.iter().any(|(_, method)| holds_line(method.line, method.end_line, line)) {
            at.retain(|(_, method)| holds_line(method.line, method.end_line, line));
            let least = at.iter().map(|(_, method)| size(method)).min();
            at.retain(|(_, method)| Some(size(method)) == least);
        } else {
            let next = at.iter().map(|(_, method)| method.line).filter(|begin| *begin > line).min();
            at.retain(|(_, method)| line > class.line && Some(method.line) == next);
        }
        // Below its first line only what is written above a method declares a route on it: `show() { app.get("/clubs", show) }`
        // registers one. So does one that is written on a single line, which hands its own name on there.
        let registers = |method: &FunctionInfo| {
            let hands_on = |call: &model::CallInfo| call.passed(model).is_some() && Text::from(call.name) == name && call.line == line;
            method.calls.of(model).iter().any(hands_on)
        };
        at.retain(|(_, method)| is_named(method) && (!method.decorators.is_empty() || method.line == line && !registers(method)));
        let first = || class.methods.ids().find(|method| is_named(method.of(model)));
        let function = at.first().map(|(method, _)| *method).or_else(first)?;
        let again = |part: &ClassInfo| {
            run.class_name(part) == run.class_name(class) && part.methods.ids().any(|method| method != function && is_named(method.of(model)))
        };
        Some(MethodAtRoute { class: id, function, declared: at.len() == 1, overloaded: classes.of(model).iter().any(again) })
    }

    /// The import that binds the name at the line under the name it has there. One of a type binds no value.
    // port: src/core/route-handler-scope.ts#importOf@c1e19623ce01
    fn import_of(self, file: FileId, name: Text, line: u32) -> Option<&'m ImportInfo> {
        let imports = self.imports_at_line(file, Some(line));
        let found = imports.iter().find(|import| !import.is_type && self.run.specifiers(import).has(name) && !self.lists_original(import, name));
        found
    }

    /// The function of the route's file that a bare handler name stands for, where the file nests a function of that name or an
    /// import inside a function binds it. `Unsaid` where nothing of the name nests, so that the nesting says nothing. `Nothing`
    /// where the name is no function of this file: it is imported, or declared only inside functions that the route does not reach.
    ///
    /// The nearest binding of the name decides. A function that the route's line sees is it. Else a parameter or local of a
    /// function around the route, an import, then a name that the module binds: a value holds a nested function only where the file
    /// calls the function that declares it, which hands it back, or where a parameter brings it from code unseen. An import names
    /// another file, unless the module binds the name again to what the declaring function returns.
    // port: src/core/route-handler-scope.ts#handlerInFile@106c1a07c7a8
    pub(crate) fn handler_in_file(self, file: FileId, name: Text, line: u32) -> Told<HandlerInFile> {
        let (run, model) = (self.run, self.run.model());
        let spelled = run.texts.get(name);
        if spelled.is_empty() || js_regex!(r"[^\p{L}\p{N}_$]", "u").test(spelled) {
            return Told::Unsaid;
        }
        let nesting = self.nesting(file);
        let named: Vec<ScopeNode> = nesting.by_name.of(name).map(|at| nesting.nodes[at as usize]).collect();
        let at = AtRoute { cx: self, file, line, nesting };
        let nests = named.iter().any(|node| at.holder_of(node).is_some() || node.function.of(model).local_to(model).is_some());
        let scoped = self.scoped_imports_of(file);
        if named.is_empty() || !nests && !scoped {
            return Told::Unsaid;
        }
        let seen: Vec<ScopeNode> = named.iter().filter(|node| at.seen_from(node)).copied().collect();
        let within = if scoped { self.import_of(file, name, line).and_then(|import| import.scope(model)) } else { None };
        // An import that is written in the function around the route is nearer than a function outside of it.
        if let Some(within) = within.map(|within| within.of(model)) {
            if !seen.iter().any(|node| holds_line(within.line, within.end_line, node.function.of(model).line)) {
                return Told::Nothing;
            }
        }
        if !nests {
            return Told::Unsaid;
        }
        if let Some(inner) = seen.into_iter().reduce(|a, b| innermost(model, a, b)) {
            return Told::Is(HandlerInFile { function: inner.function, confidence: Confidence::Extracted });
        }
        // The body of an anonymous function that never lets the name out, or a function that only calls it, hands it to nobody.
        let is_free = |node: &ScopeNode| {
            let function = node.function.of(model);
            function.local_to(model).is_none() && function.only_called(model).is_none()
        };
        let free: Vec<ScopeNode> = named.into_iter().filter(is_free).collect();
        let mut around: Vec<ScopeNode> =
            nesting.nodes.iter().filter(|node| holds_line(node.function.of(model).line, node.function.of(model).end_line, line)).copied().collect();
        around.sort_by_key(|node| std::cmp::Reverse(node.depth));
        for node in around {
            let function = node.function.of(model);
            if function.params.of(model).iter().any(|param| binds(run.text(param.name), spelled)) {
                return Told::or_nothing(one_of(&free, Confidence::Inferred));
            }
            if let Some(from) = at.local_binding(function, name) {
                return Told::or_nothing(at.handed_back(&free, Some(function), from));
            }
        }
        let setup = self.file_scopes(file).setup.map(|setup| setup.of(model));
        let from = setup.and_then(|setup| at.local_binding(setup, name));
        if self.import_of(file, name, line).is_some() {
            // Two bindings of one name, and no fact says which the route reads: `show = build(show)` after `from views import show`.
            let again = at.returned_by(&free, from.flatten());
            let sure = |again: HandlerInFile| again.confidence == Confidence::Extracted;
            return Told::or_nothing(again.map(|again| if sure(again) { HandlerInFile { confidence: Confidence::Inferred, ..again } } else { again }));
        }
        let of_module = || run.analysis(file).module_names.unwrap_or_default().of(model).iter().any(|bound| Text::from(bound.name) == name);
        if from.is_some() || of_module() {
            return Told::or_nothing(at.handed_back(&free, setup, from.flatten()));
        }
        Told::or_nothing(at.among_handed_back(&free))
    }
}

impl<'r, 'm> AtRoute<'r, 'm> {
    fn model(&self) -> &'m Model {
        self.cx.run.model()
    }

    /// The name of a node: that of a method has its class before it.
    fn name_of(&self, node: &ScopeNode) -> Text {
        let name = node.function.of(self.model()).name;
        node.class.map_or(name.into(), |class| self.cx.run.texts.member(class, name))
    }

    /// The function that holds the node by its span. A second row of one function (the script of a component's file, read twice)
    /// is no holder, nor is one that may be a sibling: where columns are unknown, one that starts on the line this one ends on.
    /// To share only the last line is to hold: a function that starts inside another and ends with it closes its body, as where
    /// indentation ends one.
    // port: src/core/route-handler-scope.ts#holderOf@ae86e4ceab8a
    fn holder_of(&self, node: &ScopeNode) -> Option<&'r ScopeNode> {
        let model = self.model();
        let own = node.function.of(model);
        let up = |node: &ScopeNode| node.parent.map(|parent| &self.nesting.nodes[parent as usize]);
        let again = |holder: &ScopeNode| {
            let function = holder.function.of(model);
            (function.line, function.end_line) == (own.line, own.end_line) && self.name_of(holder) == self.name_of(node)
        };
        let holder = std::iter::successors(up(node), |holder| up(holder)).find(|holder| !again(holder))?;
        let of = holder.function.of(model);
        let sibling = own.end_line == of.line && (of.column(model).is_none() || own.column(model).is_none());
        (!sibling).then_some(holder)
    }

    /// Whether code at the line of the route sees the name of the node: it is written inside the function, the anonymous
    /// function and the block that declare it.
    // port: src/core/route-handler-scope.ts#seenFrom@461614073f01
    fn seen_from(&self, node: &ScopeNode) -> bool {
        let (model, function) = (self.model(), node.function.of(self.model()));
        let held = self.holder_of(node).is_none_or(|holder| holds_line(holder.function.of(model).line, holder.function.of(model).end_line, self.line));
        held && function.local_to(model).is_none_or(|span| span_holds(span.of(model), self.line, None))
            && function.block_scope(model).is_none_or(|block| holds_line(block.of(model).line, block.of(model).end_line, self.line))
    }

    /// The last parts of the names of the functions that declare the node, innermost first.
    // port: src/core/route-handler-scope.ts#declarers@b5e58a6e162a
    fn declarers(&self, node: &ScopeNode) -> impl Iterator<Item = &'m str> + use<'r, 'm> {
        let (run, nodes) = (self.cx.run, &self.nesting.nodes);
        let holders = std::iter::successors(self.holder_of(node), |holder| holder.parent.map(|parent| &nodes[parent as usize]));
        holders.map(|holder| leaf_of(run.text(holder.function.of(run.model()).name)))
    }

    /// What binds the name as a value inside the function (or in the code of the module) at the line of the route, by its
    /// initializer. `None` where nothing binds it.
    // port: src/core/route-handler-scope.ts#localBinding@0e86a3c9e987
    fn local_binding(&self, function: &'m FunctionInfo, name: Text) -> Option<Initializer<'m>> {
        let (model, line) = (self.model(), self.line);
        let is_name = |other: model::Str| Text::from(other) == name;
        let locals = function.local_types.unwrap_or_default().of(model).iter();
        let mut typed = locals.filter(|local| {
            is_name(local.name) && local.line.is_none_or(|begin| begin.get() <= line) && local.end_line(model).is_none_or(|end| line <= end.get())
        });
        if let Some(local) = typed.next() {
            return Some(local.from.filter(|_| typed.next().is_none()).map(|from| self.cx.run.text(from)));
        }
        let is_bound = |fact: &ValueFlowFact| {
            let to = match fact {
                ValueFlowFact::Copy(copy) => copy.of(model).to,
                ValueFlowFact::Result(result) => result.of(model).to,
                ValueFlowFact::Seed(seed) => seed.of(model).to,
                _ => return false,
            };
            is_name(to.of(model).name) && to.of(model).member.is_none()
        };
        let untyped = function.untyped_locals(model).unwrap_or_default().of(model).iter().any(|local| is_name(*local));
        (untyped || function.value_flow.unwrap_or_default().of(model).iter().any(is_bound)).then_some(None)
    }

    /// Those of the functions that the function which an initializer calls declares itself: `const { showCar } = buildGarage()`.
    // port: src/core/route-handler-scope.ts#returnedBy@2133b8c1e6e6
    fn returned_by(&self, named: &[ScopeNode], from: Initializer<'_>) -> Option<HandlerInFile> {
        let callee = leaf_of(callee_of(from)?);
        let direct: Vec<ScopeNode> = named.iter().filter(|node| self.declarers(node).next() == Some(callee)).copied().collect();
        // `const { car: showCar } = buildGarage()` reads another member of what the function returns.
        let member = js_regex!(r"\)\.([\p{L}\p{N}_$]+)$", "u").exec(from?, 0).and_then(|read| read.get(1));
        let is_other = |member: &str| direct.first().is_none_or(|node| self.cx.run.texts.get(self.name_of(node)) != member);
        one_of(&direct, if member.is_some_and(is_other) { Confidence::Inferred } else { Confidence::Extracted })
    }

    /// Of the functions of a name that no scope of the route reaches, those that a value of their name can hold: what the
    /// function that declares one hands back, called by the initializer itself, or anywhere in the file where the way from that
    /// call to the name is not stated (an argument, a wrapper, a value in between).
    // port: src/core/route-handler-scope.ts#handedBack@ad5c392c9c46
    fn handed_back(&self, named: &[ScopeNode], binder: Option<&FunctionInfo>, from: Initializer<'_>) -> Option<HandlerInFile> {
        if let Some(direct) = self.returned_by(named, from) {
            return Some(direct);
        }
        let run = self.cx.run;
        let read = from.filter(|_| callee_of(from).is_none());
        if let Some(root) = read.and_then(|from| js_regex!(r"^[\p{L}_$][\p{L}\p{N}_$]*", "u").exec(from, 0)).map(|root| root.as_str().to_owned()) {
            // A member of an imported module or value is another file's; one of a parameter comes from code unseen.
            if self.cx.import_of(self.file, run.texts.keep(&root), self.line).is_some() {
                return None;
            }
            if binder.is_some_and(|binder| binder.params.of(self.model()).iter().any(|param| binds(run.text(param.name), &root))) {
                return one_of(named, Confidence::Inferred);
            }
        }
        self.among_handed_back(named)
    }

    fn among_handed_back(&self, named: &[ScopeNode]) -> Option<HandlerInFile> {
        let handed: Vec<ScopeNode> = named.iter().filter(|node| self.may_hand_back(node)).copied().collect();
        one_of(&handed, Confidence::Inferred)
    }

    /// Whether the file calls a function that declares the node: one that it never calls hands nothing back to it. Where no row
    /// holds a call on the route's line, the code around the route is unread (the body of an anonymous function that no row
    /// states) and may call anything.
    // port: src/core/route-handler-scope.ts#mayHandBack@dd284e67b78f
    fn may_hand_back(&self, node: &ScopeNode) -> bool {
        let scopes = self.cx.file_scopes(self.file);
        let is_called = |name: &str| self.cx.run.texts.find(name).is_some_and(|name| scopes.called.contains(name));
        scopes.call_lines.binary_search(&self.line).is_err() || self.declarers(node).any(is_called)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, class, function, imports, list, param, with_run, Given};

    const FILE: &str = "src/club.ts";

    /// The line of the function that `play` is, for a route on the line, and how sure that is.
    fn meant(file: &str, line: u32) -> Told<(u32, Confidence)> {
        of_name(file, "play", line)
    }

    fn of_name(file: &str, name: &str, line: u32) -> Told<(u32, Confidence)> {
        with_run(Given { files: &[(FILE, file)], ..Given::default() }, |cx| match cx.handler_in_file(cx.file_of(FILE), cx.name(name), line) {
            Told::Is(found) => Told::Is((found.function.of(cx.run.model()).line, found.confidence)),
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        })
    }

    const fn sure(line: u32) -> Told<(u32, Confidence)> {
        Told::Is((line, Confidence::Extracted))
    }

    const fn likely(line: u32) -> Told<(u32, Confidence)> {
        Told::Is((line, Confidence::Inferred))
    }

    const fn either(line: u32) -> Told<(u32, Confidence)> {
        Told::Is((line, Confidence::Ambiguous))
    }

    fn file(functions: &[String]) -> String {
        list("functions", functions)
    }

    /// The function `build` with a `play` inside, and what the code of the module binds and calls.
    fn module(setup: &str) -> String {
        file(&[function("build", [1, 9], ""), function("play", [2, 4], ""), function(SETUP, [20, 40], setup)])
    }

    /// A local of the name whose value starts with this.
    fn local(name: &str, from: &str) -> String {
        format!(r#""localTypes":[{{"name":"{name}","type":"","from":"{from}"}}]"#)
    }

    fn span([line, end]: [u32; 2]) -> String {
        format!(r#"{{"line":{line},"endLine":{end}}}"#)
    }

    #[test]
    fn only_a_nested_name_says_anything() {
        let free = file(&[function("play", [2, 4], "")]);
        assert_eq!(meant(&free, 3), Told::Unsaid, "nothing of the name nests");
        assert_eq!(meant(&module(""), 3), sure(2));
        for name in ["", "kit.play", "play!", "rest"] {
            assert_eq!(of_name(&module(""), name, 3), Told::Unsaid, "{name}");
        }
    }

    #[test]
    fn the_innermost_function_that_the_line_sees_is_the_handler() {
        let twice = file(&[function("play", [1, 30], ""), function("play", [4, 6], ""), function("rest", [3, 9], "")]);
        assert_eq!(meant(&twice, 7), sure(4));
        assert_eq!(meant(&twice, 20), sure(1), "the one in `rest` is out of reach");
        let boxed = |more: &str| file(&[function("play", [4, 6], more), function("build", [1, 30], "")]);
        let block = format!(r#""blockScope":{}"#, span([3, 9]));
        assert_eq!([meant(&boxed(&block), 8), meant(&boxed(""), 20)], [sure(4), sure(4)]);
        assert_ne!(meant(&boxed(&block), 20), sure(4), "behind its block");
        let hidden = file(&[function("play", [4, 6], &format!(r#""localTo":{}"#, span([3, 9])))]);
        assert_eq!([meant(&hidden, 8), meant(&hidden, 20)], [sure(4), Told::Nothing], "an anonymous function hands it to nobody");
    }

    #[test]
    fn a_function_read_twice_and_one_on_the_first_line_of_another_do_not_nest() {
        let again = file(&[function("play", [2, 4], ""), function("play", [2, 4], "")]);
        assert_eq!(meant(&again, 3), Told::Unsaid);
        let beside = |more: &str| file(&[function("rest", [4, 9], more), function("play", [4, 4], more)]);
        assert_eq!(meant(&beside(""), 4), Told::Unsaid, "a sibling, for all that the lines say");
        assert_eq!(meant(&beside(r#""column":2"#), 4), sure(4));
    }

    #[test]
    fn a_parameter_or_a_local_of_the_function_around_the_route_is_nearer_than_the_module() {
        let around = |more: &str| file(&[function("build", [1, 9], ""), function("play", [2, 4], ""), function("open", [20, 40], more)]);
        let with = |pattern: &str| around(&list("params", &[param(pattern, "")]));
        assert_eq!(meant(&with("play"), 30), likely(2));
        assert_eq!(meant(&with("{ rest, play }"), 30), likely(2));
        assert_eq!(meant(&with("{ player }"), 30), likely(2), "no call is on the line, so that the code there is unread");
        let calls = |pattern: &str| around(&[list("params", &[param(pattern, "")]), list("calls", &[call("get", 30, "")])].join(","));
        assert_eq!([meant(&calls("{ player }"), 30), meant(&calls("[play]"), 30)], [Told::Nothing, likely(2)]);
        assert_eq!(meant(&around(&local("play", "build()")), 30), sure(2));
        assert_eq!(meant(&around(&local("play", "build().rest")), 30), likely(2), "another member of what is built");
        assert_eq!(meant(&around(&local("play", "await build().play")), 30), sure(2));
        // The nearer of two functions around the route binds it.
        let deep = file(&[
            function("build", [1, 9], ""),
            function("play", [2, 4], ""),
            function("open", [20, 40], &local("play", "build()")),
            function("shut", [25, 35], &[list("params", &[param("play", "")])].join(",")),
        ]);
        assert_eq!([meant(&deep, 30), meant(&deep, 22)], [likely(2), sure(2)]);
    }

    #[test]
    fn a_local_without_a_stated_value_is_one_all_the_same() {
        let calls = list("calls", &[call("get", 30, "")]);
        let around = |more: &str| file(&[function("build", [1, 9], ""), function("play", [2, 4], ""), function("open", [20, 40], &format!("{more},{calls}"))]);
        let place = r#"{"name":"play"}"#;
        for bound in [
            r#""untypedLocals":["play"]"#.to_owned(),
            format!(r#""valueFlow":[{{"kind":"copy","to":{place},"from":{{"name":"kit"}},"line":21}}]"#),
            r#""localTypes":[{"name":"play","type":"Kit","from":"build()"},{"name":"play","type":"Cup","from":"build()"}]"#.to_owned(),
        ] {
            assert_eq!(meant(&around(&bound), 30), Told::Nothing, "nothing of it is called: {bound}");
        }
        let elsewhere = r#""localTypes":[{"name":"play","type":"","from":"build()","line":21,"endLine":24}]"#;
        assert_eq!([meant(&around(elsewhere), 30), meant(&around(elsewhere), 22)], [Told::Nothing, sure(2)]);
    }

    #[test]
    fn what_the_module_binds_is_read_behind_the_functions() {
        let calls = |name: &str| list("calls", &[call("get", 50, ""), call(name, 21, "")]);
        assert_eq!(meant(&module(&local("play", "build()")), 50), sure(2));
        assert_eq!(meant(&module(&calls("league.build")), 50), likely(2), "the last part of what is called");
        assert_eq!(meant(&module(&calls("rest")), 50), Told::Nothing);
        assert_eq!(meant(&module(&calls("rest")), 51), likely(2), "a line of code that is unread");
        let names = format!(r#"{},"moduleNames":[{{"name":"play","line":21}}]"#, module(&calls("rest")));
        assert_eq!(meant(&names, 50), Told::Nothing);
        let two = file(&[
            function("build", [1, 9], ""),
            function("play", [2, 4], ""),
            function("train", [11, 19], ""),
            function("play", [12, 14], ""),
            function(SETUP, [20, 40], ""),
        ]);
        assert_eq!(meant(&two, 50), either(12), "the last of several");
    }

    #[test]
    fn a_member_of_an_import_is_of_another_file_and_one_of_a_parameter_of_unseen_code() {
        let open = |from: &str, more: &str| {
            let holds = [local("play", from), list("params", &[param("{ kit }", "")])].join(",");
            let functions = [function("build", [1, 9], ""), function("play", [2, 4], more), function("open", [20, 40], &holds)];
            [file(&functions), imports(&[r#"{"source":"./cup","specifiers":["cup"]}"#])].join(",")
        };
        assert_eq!(meant(&open("cup.play", ""), 30), Told::Nothing);
        assert_eq!(meant(&open("kit.play", ""), 30), likely(2));
        assert_eq!(meant(&open("kit.play", r#""onlyCalled":true"#), 30), Told::Nothing, "it is only called there, and handed to nobody");
    }

    #[test]
    fn an_import_names_another_file_unless_the_module_binds_the_name_again() {
        let with = |setup: &str, import: &str| [module(setup), imports(&[import])].join(",");
        let import = r#"{"source":"./views","specifiers":["play"]}"#;
        assert_eq!(meant(&with("", import), 50), Told::Nothing);
        assert_eq!(meant(&with(&local("play", "build(play)"), import), 50), likely(2));
        let of_type = r#"{"source":"./views","specifiers":["play"],"isType":true}"#;
        let original = r#"{"source":"./views","specifiers":["show"],"aliases":{"show":"play"}}"#;
        assert_eq!([meant(&with("", of_type), 50), meant(&with("", original), 50)], [likely(2), likely(2)], "they bind no value of the name");
        // Of two that the import leaves, neither is sure.
        let twins = [
            file(&[
                function("build", [1, 9], ""),
                function("play", [2, 3], ""),
                function("play", [5, 6], ""),
                function(SETUP, [20, 40], &local("play", "build()")),
            ]),
            imports(&[import]),
        ];
        assert_eq!(meant(&twins.join(","), 50), either(5));
    }

    #[test]
    fn an_import_inside_the_function_of_the_route_is_nearer_than_a_function_outside() {
        let import = r#"{"source":"./views","specifiers":["play"],"scope":{"line":20,"endLine":40}}"#;
        let free = [file(&[function("play", [2, 4], ""), function("open", [20, 40], "")]), imports(&[import])].join(",");
        assert_eq!([meant(&free, 30), meant(&free, 50)], [Told::Nothing, Told::Unsaid]);
        let nested = [file(&[function("open", [20, 40], ""), function("play", [22, 24], "")]), imports(&[import])].join(",");
        assert_eq!(meant(&nested, 30), sure(22), "the function declares it itself");
    }

    #[test]
    fn a_pattern_binds_the_whole_words_in_it() {
        assert!(binds("play", "play") && binds("{ rest, play: show }", "play") && binds("[first, ...play]", "play") && binds("(a, spiél)", "spiél"));
        assert!(!binds("play, rest", "play"), "no pattern");
        assert!(!binds("{ player }", "play") && !binds("{ spiél }", "spi"));
    }

    #[test]
    fn an_initializer_begins_with_what_it_calls() {
        for (from, callee) in [
            ("build()", Some("build")),
            ("await build().play", Some("build")),
            ("new Garage(kit)", Some("Garage")),
            ("(await league.build (kit))", Some("league.build")),
            ("App\\Club::build()", Some("App\\Club::build")),
            ("kit.play", None),
            ("", None),
        ] {
            assert_eq!(callee_of(Some(from)), callee, "{from}");
        }
        assert_eq!(callee_of(None), None);
        assert_eq!(["league.build", "App\\Club::build", "App\\build", "build"].map(leaf_of), ["build"; 4]);
    }

    /// The class, the line of the method, whether the route is written on it, and whether there are more.
    fn on_method(holds: &str, line: u32) -> Option<(String, u32, bool, bool)> {
        with_run(Given { files: &[(FILE, holds)], ..Given::default() }, |cx| {
            let model = cx.run.model();
            let at = cx.method_at_route(cx.file_of(FILE), cx.name("play"), line)?;
            Some((cx.run.text(at.class.of(model).name).to_owned(), at.function.of(model).line, at.declared, at.overloaded))
        })
    }

    const DECORATED: &str = r#""decorators":["Get"]"#;

    fn of_club(methods: &[String]) -> String {
        list("classes", &[class("Club", [10, 50], methods, "")])
    }

    #[test]
    fn the_innermost_class_that_declares_the_name_has_the_method() {
        let inner = class("Garage", [12, 30], &[function("play", [14, 16], "")], "");
        let empty = class("Cup", [13, 20], &[function("rest", [14, 16], "")], "");
        let holds = list("classes", &[class("Club", [10, 50], &[function("play", [40, 42], "")], ""), inner, empty]);
        assert_eq!(on_method(&holds, 14), Some(("Garage".into(), 14, true, false)));
        assert_eq!(on_method(&holds, 40), Some(("Club".into(), 40, true, false)));
        assert_eq!(on_method(&holds, 60), None);
    }

    #[test]
    fn of_overloads_the_one_that_the_route_is_written_on() {
        let two = of_club(&[function("play", [12, 15], DECORATED), function("play", [20, 25], DECORATED)]);
        assert_eq!(on_method(&two, 21), Some(("Club".into(), 20, true, true)));
        assert_eq!(on_method(&two, 18), Some(("Club".into(), 20, true, true)), "what is written above it, on lines of its own");
        assert_eq!(on_method(&two, 10), Some(("Club".into(), 12, false, true)), "a route of the whole class");
        assert_eq!(on_method(&two, 30), Some(("Club".into(), 12, false, true)), "no method follows");
        let bare = of_club(&[function("play", [12, 15], ""), function("play", [20, 25], "")]);
        assert_eq!(on_method(&bare, 21), Some(("Club".into(), 12, false, true)), "below its first line a method without decorators declares nothing");
        let line = of_club(&[function("play", [12, 12], ""), function("play", [12, 12], "")]);
        assert_eq!(on_method(&line, 12), Some(("Club".into(), 12, false, true)), "two on one line");
        let other = of_club(&[function("play", [12, 15], ""), function("rest", [20, 25], DECORATED)]);
        assert_eq!(on_method(&other, 21), Some(("Club".into(), 12, false, false)));
    }

    #[test]
    fn a_method_that_hands_its_name_on_registers_the_route() {
        let with = |more: &str| of_club(&[function("play", [12, 12], &list("calls", &[call("play", 12, more)]))]);
        assert_eq!(on_method(&with(r#""passed":"argument""#), 12), Some(("Club".into(), 12, false, false)));
        assert_eq!(on_method(&with(""), 12), Some(("Club".into(), 12, true, false)));
    }

    #[test]
    fn another_part_of_the_class_in_the_file_overloads_it_too() {
        let part = |span, line| class("Club", span, &[function("play", [line, line + 1], "")], "");
        let parts = list("classes", &[part([10, 20], 12), part([30, 40], 32)]);
        assert_eq!(on_method(&parts, 32), Some(("Club".into(), 32, true, true)));
    }
}
