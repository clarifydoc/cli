//! The namespace that the target of a link is in, and what a call through a namespace can mean there.

use crate::basics::links::receiver_namespace;
use crate::basics::names::outward_names;
use crate::basics::overloads::accepts_count;
use crate::calls::NamespaceCall;
use crate::members::owner_path::in_library_namespace;
use crate::{Cx, Link, Res, Site, Told};
use js_regex::js_regex;
use link_api::Text;
use model::{says, CallInfoKind, ClassInfo, FunctionInfo, Num};

/// Where the target of a link is declared (`linkTargetScope`). The namespace is empty for none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TargetScope<'r> {
    namespace: &'r str,
    member: bool,
    /// The target is a constructor or the class itself.
    constructs: bool,
}

/// The symbol without its parameters.
fn without_parameters(symbol: &str) -> &str {
    symbol.split_once('(').map_or(symbol, |(name, _)| name)
}

impl<'r, 'm> Cx<'r, 'm> {
    // port: src/core/symbol-linker.ts#linkTargetScope@36d8c1bcf9be
    fn link_target_scope(self, link: &Link) -> Option<TargetScope<'r>> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(link.target_file);
        let on_line = |function: &&FunctionInfo| function.line == link.target_line && !run.text(function.name).contains('.');
        if let Some(function) = analysis.functions.of(model).iter().find(on_line) {
            let namespace = function.namespace(model).or(function.scope_namespace(model)).or(analysis.declared_namespace);
            return Some(TargetScope { namespace: namespace.map_or("", |namespace| run.text(namespace)), member: false, constructs: false });
        }
        let symbol = run.texts.get(link.target_symbol);
        for class in analysis.classes.of(model) {
            let name = run.texts.get(run.class_name(class));
            let namespace = run.class_namespace(class).or_else(|| class.scope_namespace(model).map(Text::from));
            let namespace = namespace.map_or("", |namespace| run.texts.get(namespace));
            if class.line == link.target_line && js_regex!(r"\(.*$").replace(symbol, "") == name {
                return Some(TargetScope { namespace, member: true, constructs: true });
            }
            if let Some(method) = class.methods.of(model).iter().find(|method| method.line == link.target_line) {
                let leaf = name.rsplit("::").next().and_then(|name| name.rsplit('.').next()).unwrap_or_default();
                return Some(TargetScope { namespace, member: true, constructs: run.text(method.name) == leaf });
            }
        }
        None
    }

    /// The class that a link to a constructor builds: the target itself, or the class of the constructor on the line.
    // port: src/core/symbol-linker.ts#constructedClass@87b521de6733
    fn constructed_class(self, link: &Link) -> Option<&'m ClassInfo> {
        let (run, model) = (self.run, self.run.model());
        let symbol = without_parameters(run.texts.get(link.target_symbol));
        run.analysis(link.target_file).classes.of(model).iter().find(|class| {
            let member = || symbol.strip_prefix(run.texts.get(run.class_name(class))).is_some_and(|rest| rest.starts_with('.'));
            run.texts.get(run.class_name(class)) == symbol || member() && class.methods.of(model).iter().any(|method| method.line == link.target_line)
        })
    }

    /// Whether the target, or another definition of its name in the file, takes the exact number of arguments of the call. True
    /// for a call that states none, and for a name that the file does not define.
    // port: src/core/symbol-linker.ts#takesArgumentCount@80236cd6d834
    fn takes_argument_count(self, link: &Link, site: Site<'m>) -> bool {
        let (run, model) = (self.run, self.run.model());
        let Some(count) = site.call.arg_count.map(Num::get).filter(|_| site.call.arg_count_approximate.is_none()) else { return true };
        let analysis = run.analysis(link.target_file);
        let name = without_parameters(run.texts.get(link.target_symbol));
        let takes = |function: &FunctionInfo| accepts_count(model, function, count);
        let mut group: Vec<&FunctionInfo> = Vec::new();
        match name.rsplit_once('.').filter(|(owner, _)| !owner.is_empty()) {
            Some((owner, leaf)) => {
                let classes = analysis.classes.of(model).iter().filter(|class| run.texts.get(run.class_name(class)) == owner);
                group.extend(classes.flat_map(|class| class.methods.of(model)).filter(|method| run.text(method.name) == leaf));
            }
            None => group.extend(analysis.functions.of(model).iter().filter(|function| run.text(function.name) == name)),
        }
        group.is_empty() || group.into_iter().any(takes)
    }

    /// Whether a call from the global scope (`::Kit(3)`, `::RANK(x)`) can mean a target that is no global function: a macro, a
    /// class of no namespace, or a function that a `using` outside of every namespace brings in.
    // port: src/core/symbol-linker.ts#reachedFromGlobalScope@de0a5308d755
    pub(super) fn reached_from_global_scope(self, link: &Link) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let macros = run.analysis(link.target_file).macros(model).unwrap_or_default().of(model);
        if macros.iter().any(|named| Text::from(named.name) == link.target_symbol && named.line == link.target_line) {
            return Ok(true);
        }
        let Some(scope) = self.link_target_scope(link) else { return Ok(false) };
        if scope.constructs {
            return Ok(scope.namespace.is_empty());
        }
        if scope.member || scope.namespace.is_empty() {
            return Ok(false);
        }
        let path = [scope.namespace, "::", run.texts.get(link.target_symbol)].concat();
        let names_it = |source: &str| source.strip_prefix("::").unwrap_or(source) == path;
        Ok(self.visible_imports(link.source_file)?.into_iter().any(|import| !says(import.declared_in(model)) && names_it(run.text(import.source))))
    }

    /// The function or the class that a call through a namespace (`league::draw()`) names, found by its bare name where no rule
    /// for namespaces answers. It counts only where it is in the very namespace that the path names from the caller's
    /// outwards, and takes the arguments. A path that no namespace of the project has leads to nothing of the project.
    // port: src/core/symbol-linker.ts#throughNamespaceByBareName@cc1c60ab8b20
    pub(super) fn through_namespace_by_bare_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, texts, language) = (self.run, &self.run.texts, self.run.language_of(site.file));
        if site.kind != CallInfoKind::Internal || site.receiver_type.is_none() {
            return Ok(None);
        }
        let name = texts.get(site.name);
        let Some((_, leaf)) = name.split_once('.').filter(|(head, _)| !head.is_empty()) else { return Ok(None) };
        let path = receiver_namespace(name, site.receiver_type.map(|of| texts.get(of)), leaf);
        let Some(path) = path.filter(|_| js_regex!(r"^[A-Za-z_]\w*$").test(leaf)) else { return Ok(None) };
        if !self.has_function_namespaces(language) && !self.has_class_namespaces(language)? {
            return Ok(None);
        }
        // The namespace of a member is that of its class.
        let around = match self.namespace_scope(site.file, site.symbol)?.chain.first() {
            Some(around) => Some(*around),
            None => self.caller_namespace(site.file, site.symbol)?,
        };
        let named = match self.aliased_qualifier(site.file, NamespaceCall::of(site), texts.keep(path), around)? {
            Told::Nothing => return Ok(None),
            Told::Is((meant, _)) => meant,
            Told::Unsaid => {
                let known = self.known_namespaces(language);
                let names = outward_names(around.map(|around| texts.get(around)), path);
                let Some(named) = names.iter().filter_map(|name| texts.find(name)).find(|name| known.contains(*name)) else { return Ok(None) };
                named
            }
        };
        let named = texts.get(named);
        if in_library_namespace(run, language, named) {
            return Ok(None);
        }
        let Some(link) = self.resolve_call_to_definition_body(Site { name: texts.keep(leaf), receiver_type: None, ..site })? else { return Ok(None) };
        let Some(target) = self.link_target_scope(&link) else { return Ok(None) };
        let same = || self.without_inline_namespaces(language, target.namespace) == self.without_inline_namespaces(language, named);
        if target.member && !target.constructs || target.namespace != named && !same() {
            return Ok(None);
        }
        if self.takes_argument_count(&link, site) {
            return Ok(Some(Link { call_name: site.name, ..link }));
        }
        // The constructor without parameters can be one that the reader gives no body for (`Kit() = default;`).
        let owner = if target.constructs && site.call.arg_count.is_some_and(|count| count.get() == 0) { self.constructed_class(&link) } else { None };
        Ok(owner.map(|class| Link { target_symbol: run.class_name(class), target_line: class.line, call_name: site.name, ..link }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{borrowed, calls, class, classes, fields, function, import, imports, list, param, with_run, Given, BY_PATH, PATH_HOOKS};
    use model::Confidence;
    use std::slice::from_ref;

    const IN_LEAGUE: &str = r#""namespace":"league""#;

    /// A C++ file whose `play` on the lines 1 to 9 has the call on line 5, before the functions and what else it holds.
    fn in_cpp<T>(name: &str, call: &str, functions: &[String], more: &str, ask: impl FnOnce(Cx) -> T) -> T {
        let stated = fields(&[BY_PATH, r#""importsShareScope":true,"libraryNamespaces":["std"]"#]);
        let play = function("play", [1, 9], &calls(name, 5, call));
        let held = fields(&[&list("functions", &[&[play], functions].concat()), more]);
        let files = [("a.cpp", held)];
        with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &borrowed(&files), ..Given::default() }, ask)
    }

    /// What a call through the path leads to, that no other rule answers.
    fn through(path: &str, name: &str, call: &str, functions: &[String], more: &str) -> Option<(String, u32)> {
        let last = path.rsplit("::").next().unwrap();
        in_cpp(&format!("{last}.{name}"), &format!(r#""receiverType":"{path}"{call}"#), functions, more, |cx| {
            let link = cx.through_namespace_by_bare_name(cx.site("a.cpp", "play", 5)).unwrap()?;
            assert_eq!(cx.run.texts.get(link.call_name), format!("{last}.{name}"), "it is of the call as it is written");
            Some((cx.run.texts.get(link.target_symbol).to_owned(), link.target_line))
        })
    }

    fn at(symbol: &str, line: u32) -> Option<(String, u32)> {
        Some((symbol.to_owned(), line))
    }

    fn draw(line: u32, more: &str) -> String {
        function("draw", [line, line + 1], more)
    }

    #[test]
    fn a_function_of_the_very_namespace_is_meant() {
        let own = [draw(11, IN_LEAGUE)];
        assert_eq!([through("league", "draw", "", &own, ""), through("::league", "draw", "", &own, "")], [at("draw", 11), at("draw", 11)]);
        let inner = [draw(11, r#""scopeNamespace":"league::cup""#), function("rank", [21, 22], IN_LEAGUE)];
        assert_eq!(through("league::cup", "draw", "", &inner, ""), at("draw", 11), "a namespace without a name is in the one around it");
        assert_eq!(through("league", "draw", "", &inner, ""), None, "it is of another one");
        assert_eq!(through("league", "draw", "", &inner, r#""inlineNamespaces":["league::cup"]"#), at("draw", 11));
        assert_eq!(through("cup", "draw", "", &own, ""), None, "nothing of the project is in such a namespace");
        let library = [draw(11, r#""namespace":"std""#)];
        assert_eq!(through("std", "draw", "", &library, ""), None);
        assert_eq!(through("league", "draw::more", "", &own, ""), None, "no name of a function");
    }

    #[test]
    fn a_path_is_read_from_the_namespace_of_the_caller_and_by_its_aliases() {
        let own = [draw(11, r#""namespace":"league::cup""#)];
        let of = |path: &str, more: &str| through(path, "draw", "", &own, more);
        assert_eq!(of("cup", ""), None);
        let alias = |target: &str, line: u32| format!(r#"{{"name":"cup","target":"{target}","line":{line}}}"#);
        assert_eq!(of("cup", &list("namespaceAliases", &[alias("league::cup", 1)])), at("draw", 11));
        assert_eq!(of("cup", &list("namespaceAliases", &[alias("std", 1)])), None, "it stands for one of the library");
        let member = class("Club", [31, 39], &[function("run", [32, 34], &calls("cup.draw", 33, r#""receiverType":"cup""#))], IN_LEAGUE);
        in_cpp("rest", "", &own, &classes(&[member]), |cx| {
            let link = cx.through_namespace_by_bare_name(cx.site("a.cpp", "Club.run", 33)).unwrap();
            assert_eq!(link.map(|link| link.target_line), Some(11), "the class of the caller is in `league`");
        });
    }

    #[test]
    fn a_function_that_does_not_take_the_arguments_is_not_meant() {
        let of = |call: &str, functions: &[String]| through("league", "draw", call, functions, "");
        let one = [draw(11, &fields(&[IN_LEAGUE, &list("params", &[param("a", "")])]))];
        assert_eq!([of(r#","argCount":1"#, &one), of(r#","argCount":2"#, &one)], [at("draw", 11), None]);
        assert_eq!(of(r#","argCount":2,"argCountApproximate":true"#, &one), at("draw", 11), "nobody counted them");
        let two = [one[0].clone(), draw(21, IN_LEAGUE)];
        assert!(of(r#","argCount":0"#, &two).is_some() && of(r#","argCount":1"#, &two).is_some(), "one of several takes them");
    }

    #[test]
    fn a_class_of_the_namespace_is_built() {
        let kit = |methods: &[String]| classes(&[class("Kit", [21, 29], methods, IN_LEAGUE)]);
        let takes_one = function("Kit", [22, 23], &list("params", &[param("a", "")]));
        let of = |call: &str, methods: &[String]| through("league", "Kit", call, &[draw(11, IN_LEAGUE)], &kit(methods));
        assert_eq!(of(r#","argCount":1"#, from_ref(&takes_one)), at("Kit.Kit", 22));
        assert_eq!(of(r#","argCount":0"#, from_ref(&takes_one)), at("Kit", 21), "the constructor without arguments has no body");
        assert_eq!(of(r#","argCount":2"#, &[takes_one]), None);
        assert_eq!(of(r#","argCount":0"#, &[]), at("Kit", 21));
    }

    /// The scope of the target of a link to the symbol on the line, and whether `::` before the call can mean it.
    fn scope_of(symbol: &str, line: u32, functions: &[String], more: &str) -> (Option<(String, bool, bool)>, bool) {
        in_cpp("rest", "", functions, more, |cx| {
            let site = cx.site("a.cpp", "play", 5);
            let link = cx.call_link(site, (site.file, cx.name(symbol), line), Confidence::Extracted, model::SymbolLinkStrategy::Direct);
            let scope = cx.link_target_scope(&link).map(|scope| (scope.namespace.to_owned(), scope.member, scope.constructs));
            (scope, cx.reached_from_global_scope(&link).unwrap())
        })
    }

    #[test]
    fn a_target_is_in_the_namespace_of_its_declaration() {
        let some = |namespace: &str, member, constructs| Some((namespace.to_owned(), member, constructs));
        assert_eq!(scope_of("draw", 11, &[draw(11, "")], ""), (some("", false, false), false));
        assert_eq!(scope_of("draw", 11, &[draw(11, "")], r#""declaredNamespace":"league""#).0, some("league", false, false));
        assert_eq!(scope_of("draw", 12, &[draw(11, "")], ""), (None, false));
        let kit = |more: &str| classes(&[class("league::Kit", [21, 29], &[function("Kit", [22, 23], ""), function("wash", [24, 25], "")], more)]);
        assert_eq!(scope_of("league::Kit", 21, &[], &kit("")), (some("", true, true), true));
        assert_eq!(scope_of("league::Kit(int a)", 21, &[], &kit("")).0, some("", true, true));
        assert_eq!(scope_of("league::Kit(int a,\nint b)", 21, &[], &kit("")).0, None, "the end of the line ends what is left out");
        assert_eq!(scope_of("league::Kit.Kit", 22, &[], &kit(r#""scopeNamespace":"league""#)), (some("league", true, true), false));
        assert_eq!(scope_of("league::Kit.wash", 24, &[], &kit("")), (some("", true, false), false), "a method has an owner");
    }

    #[test]
    fn a_macro_and_what_a_using_brings_are_reached_from_the_global_scope() {
        let own = [draw(11, IN_LEAGUE)];
        let reached = |symbol: &str, line: u32, more: &str| scope_of(symbol, line, &own, more).1;
        let macros = r#""macros":[{"name":"RANK","params":[],"line":3,"endLine":3}]"#;
        assert_eq!([reached("RANK", 3, macros), reached("RANK", 4, macros), reached("RANK", 3, "")], [true, false, false]);
        let using = |source: &str, more: &str| imports(&[import(source, more)]);
        assert_eq!([reached("draw", 11, &using("league::draw", "")), reached("draw", 11, &using("::league::draw", ""))], [true, true]);
        assert!(!reached("draw", 11, &using("league::rank", "")));
        assert!(!reached("draw", 11, &using("league::draw", r#""declaredIn":"cup""#)), "it is of the names of another namespace");
    }
}
