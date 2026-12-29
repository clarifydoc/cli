//! What a name means that a value is set to.

use super::host::{FlowHost, HeldTarget};
use crate::basics::names::{is_name, without_parameters};
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{CallInfoKind, FileId, FunctionInfo, FunctionInfoVisibility, Id, Num};

impl FlowHost<'_, '_, '_> {
    /// The function that a name means where the scope `symbol` of the file writes it on the line. No name is guessed. `within` is
    /// the function of the symbol that holds the name, where that is one of several on a line. The answer says nothing of an
    /// overload.
    ///
    /// It is `resolveSeed` of `valueFlowLinks`.
    pub(in crate::tail) fn resolve_seed(&self, file: FileId, symbol: Text, name: Text, line: u32, within: Option<Id<FunctionInfo>>) -> Res<Option<HeldTarget>> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let written = run.texts.get(name);
        let own = |function: Id<FunctionInfo>, column| Ok(Some(HeldTarget::at(file, function.of(model).name.into(), function.of(model).line, column)));
        let mut named = cx.functions_named(file, name);
        // A function in place that a value holds (`<toast.action@17>`) is the file's own of that name.
        if written.starts_with('<') {
            if let Some(first) = named.next() {
                return own(first, None);
            }
        }
        // A function nested in the one that sets the value (`def make(): def _handler(): …; return _handler`) is that one, never
        // a namesake that another function of the file nests. The nested functions of a twin begin on its own line: its columns
        // say which are its.
        let host = if is_name(written) { within.or_else(|| cx.enclosing_callable(file, symbol)) } else { None };
        if let Some(host) = host {
            let outer = host.of(model);
            let below = |inner: &FunctionInfo| inner.line > outer.line && inner.end_line <= outer.end_line;
            let mut nested = named.filter(|inner| if within.is_some() { holds_by_column(cx, host, *inner) } else { below(inner.of(model)) });
            if let (Some(only), None) = (nested.next(), nested.next()) {
                return own(only, column_of(cx, only).filter(|_| within.is_some()));
            }
        }
        let column = within.map(|within| if line == within.of(model).line { within.of(model).column(model) } else { Num::new(0) });
        let mut site = Site { column: column.flatten(), ..Site::unwritten(file, symbol, name, line) };
        let head = written.split(['.', ':']).next().unwrap_or("");
        if let Some(head) = run.texts.find(head).filter(|_| is_name(head)) {
            let imports = cx.imports_at_line(file, Some(line));
            let binds = |import| imports.lists(run, import, head) || cx.own_value(import.aliases(model), head).is_some();
            let import = imports.iter().find(|import| !import.is_type && import.executes(model).is_none() && binds(import));
            if let Some(import) = import {
                site = Site { kind: CallInfoKind::CrossFile, target: Some(import.source.into()), ..site };
            }
        }
        let Some(link) = cx.resolve_passed_name(site, 0)? else { return Ok(None) };
        // Reading a property runs it: what the name then holds is the value of the property.
        let is_property = || {
            let member = cx.member_declared_at(link.target_file, link.target_symbol, link.target_line);
            member.is_some_and(|member| member.of(model).property(model).is_some())
        };
        if run.states(run.language_of(file), |facts| facts.property_is_getter) && is_property() {
            return Ok(None);
        }
        let line = visible_seed_overload(cx, file, symbol, &link);
        Ok(Some(HeldTarget::at(link.target_file, link.target_symbol, line, link.target_column.map(Num::get))))
    }
}

fn column_of(cx: Cx, function: Id<FunctionInfo>) -> Option<u32> {
    let model = cx.run.model();
    function.of(model).column(model).map(Num::get)
}

/// Whether the inner function is written inside the outer one, by the columns that both state where they share a line.
// port: src/core/symbol-linker.ts#holdsByColumn@6403ae9ef9a5
fn holds_by_column(cx: Cx, outer: Id<FunctionInfo>, inner: Id<FunctionInfo>) -> bool {
    let model = cx.run.model();
    let ends = |function: Id<FunctionInfo>| function.of(model).end_column(model).map(Num::get);
    let (out, within) = (outer.of(model), inner.of(model));
    if inner == outer || within.line < out.line || within.end_line > out.end_line {
        return false;
    }
    let after_start = || column_of(cx, inner).zip(column_of(cx, outer)).is_some_and(|(inner, outer)| inner > outer);
    let before_end = || ends(outer).is_some_and(|outer| ends(inner).is_some_and(|inner| inner <= outer));
    (within.line > out.line || after_start()) && (within.end_line < out.end_line || before_end())
}

/// The line that a function which is named as a value reaches. What names it outside the class of the target (another file that
/// holds no part of it, in no member of it) never means a private overload: where the name rests on one, and one alone of the
/// overloads is not private, that is the value. Inside the class it stays what it named.
// port: src/core/symbol-linker.ts#visibleSeedOverload@db8353b0b503
fn visible_seed_overload(cx: Cx, file: FileId, symbol: Text, link: &Link) -> u32 {
    let (run, model) = (cx.run, cx.run.model());
    let bare = without_parameters(run.texts.get(link.target_symbol));
    let Some((owner, name)) = bare.rsplit_once('.').filter(|(owner, _)| link.target_file != file && !owner.is_empty()) else { return link.target_line };
    let owned = |file: FileId| run.analysis(file).classes.of(model).iter().filter(|class| run.texts.get(run.class_name(class)) == owner);
    let in_owner = crate::shape::behind(run.texts.get(symbol), owner).is_some();
    if in_owner || owned(file).next().is_some() {
        return link.target_line;
    }
    let is_private = |method: &&FunctionInfo| method.visibility.flatten() == Some(FunctionInfoVisibility::Private);
    let methods = owned(link.target_file).flat_map(|class| class.methods.of(model)).filter(|method| run.text(method.name) == name);
    if !methods.clone().any(|method| method.line == link.target_line && is_private(&method)) {
        return link.target_line;
    }
    let mut visible = methods.filter(|method| !is_private(method));
    match (visible.next(), visible.next()) {
        (Some(only), None) => only.line,
        _ => link.target_line,
    }
}

#[cfg(test)]
mod tests {
    use super::super::FlowHost;
    use super::*;
    use crate::tail::{Links, ProjectGroups, SolveOptions};
    use crate::tests::{class, classes, fields, function, functions, import, imports, lines, method, with_run, Given, BY_PATH, PATH_HOOKS};

    /// Where the name leads that `symbol` of `club.ts` writes on the line: `club.ts save:3`, with the column behind it. `within` is
    /// the line of the function `symbol` that is stated.
    fn seeds(stated: &str, files: &[(&str, &str)], asked: &[(&str, &str, u32, Option<usize>)]) -> Vec<String> {
        with_run(Given::of(&PATH_HOOKS, &fields(&[BY_PATH, stated]), files), |cx| {
            let mut links = Links::default();
            let host = FlowHost::new(cx, &mut links, [&[], &[]], &ProjectGroups::default(), SolveOptions::default()).unwrap();
            let file = cx.file_of("club.ts");
            let ask = |(symbol, name, line, within): &(&str, &str, u32, Option<usize>)| {
                let within = within.map(|at| cx.functions_named(file, cx.name(symbol)).nth(at).unwrap());
                let target = host.resolve_seed(file, cx.name(symbol), cx.name(name), *line, within).unwrap();
                target.map_or_else(String::new, |target| {
                    assert_eq!(target, HeldTarget::at(target.file, target.symbol, target.line, target.column));
                    let column = target.column.map_or_else(String::new, |column| format!(" {column}"));
                    format!("{} {}:{}{column}", cx.run.path(target.file), cx.run.texts.get(target.symbol), target.line)
                })
            };
            asked.iter().map(ask).collect()
        })
    }

    #[test]
    fn a_function_inside_the_one_that_writes_the_name_comes_first() {
        let club = functions(&[
            function("home", [1, 9], ""),
            function("save", [2, 3], ""),
            function("away", [11, 19], ""),
            function("save", [12, 13], ""),
            function("<home.save@7>", [7, 7], r#""column":5"#),
            function("line", [31, 31], ""),
            function("load", [31, 31], ""),
        ]);
        let of = |asked: &[(&str, &str, u32, Option<usize>)]| seeds("", &[("club.ts", &club)], asked);
        assert_eq!(of(&[("home", "save", 5, None), ("away", "save", 15, None)]), ["club.ts save:2", "club.ts save:12"]);
        assert_eq!(of(&[("home", "<home.save@7>", 7, None), ("away", "<none@7>", 7, None)]), ["club.ts <home.save@7>:7", ""]);
        assert_eq!(of(&[("line", "load", 31, None)]), ["club.ts load:31"], "what begins on the same line is not below it");
    }

    #[test]
    fn of_functions_on_one_line_the_columns_say_which_holds_the_name() {
        let on_line = |name: &str, from: u32, to: u32| function(name, [1, 1], &format!(r#""column":{from},"endColumn":{to}"#));
        let own = [on_line("play", 1, 40), on_line("pick", 5, 20), on_line("play", 50, 90), on_line("pick", 60, 90), method("rest", 1)];
        let asked = [("play", "pick", 1, Some(0)), ("play", "pick", 1, Some(1))];
        assert_eq!(seeds("", &[("club.ts", &functions(&own))], &asked), ["club.ts pick:1 5", "club.ts pick:1 60"]);
    }

    #[test]
    fn a_function_holds_another_by_the_columns_they_state() {
        let of = |outer: ([u32; 2], &str), inner: ([u32; 2], &str)| {
            let club = functions(&[function("play", outer.0, outer.1), function("pick", inner.0, inner.1)]);
            with_run(Given::of(&PATH_HOOKS, BY_PATH, &[("club.ts", &club)]), |cx| {
                let [outer, inner] = ["play", "pick"].map(|name| cx.functions_named(cx.file_of("club.ts"), cx.name(name)).next().unwrap());
                assert_eq!(lines(cx, [outer]).len(), 1);
                assert!(!holds_by_column(cx, outer, outer));
                holds_by_column(cx, outer, inner)
            })
        };
        let whole = r#""column":1,"endColumn":40"#;
        assert!(of(([1, 9], ""), ([2, 8], "")) && of(([1, 9], whole), ([1, 9], r#""column":5,"endColumn":40"#)));
        assert!(!of(([2, 9], ""), ([1, 8], "")) && !of(([1, 9], ""), ([2, 10], "")));
        assert!(!of(([1, 9], whole), ([1, 8], r#""column":1"#)) && !of(([1, 9], whole), ([2, 9], r#""endColumn":41"#)));
        assert!(!of(([1, 9], ""), ([1, 8], r#""column":5"#)) && !of(([1, 9], whole), ([1, 8], "")), "one of them states none");
        assert!(!of(([1, 9], ""), ([2, 9], r#""endColumn":5"#)) && !of(([1, 9], whole), ([2, 9], "")));
    }

    #[test]
    fn an_import_says_where_a_name_leads() {
        let club = fields(&[
            &functions(&[function("play", [1, 9], "")]),
            &imports(&[
                import("types.ts", r#""specifiers":["store"],"isType":true"#),
                import("cup.ts", r#""specifiers":["store"],"aliases":{"keep":"store"}"#),
            ]),
        ]);
        let cup = functions(&[function("store", [3, 4], "")]);
        let files = [("club.ts", club.as_str()), ("types.ts", &cup), ("cup.ts", &cup)];
        let asked = [("play", "store", 5, None), ("play", "keep", 5, None), ("play", "nobody", 5, None), ("play", "", 5, None)];
        assert_eq!(seeds("", &files, &asked), ["cup.ts store:3", "cup.ts store:3", "", ""]);
        // A function inside is meant before the import.
        let own = [function("play", [1, 9], ""), method("store", 2)];
        let club = fields(&[&functions(&own), &imports(&[import("cup.ts", r#""specifiers":["store"]"#)])]);
        assert_eq!(seeds("", &[("club.ts", &club), ("cup.ts", &cup)], &asked[..1]), ["club.ts store:2"]);
    }

    #[test]
    fn a_property_that_is_read_is_no_function() {
        let own = class("Club", [1, 9], &[function("name", [2, 3], r#""property":true"#), function("play", [4, 5], "")], "");
        let club = classes(&[own]);
        let of = |stated: &str| seeds(stated, &[("club.ts", &club)], &[("Club.play", "this.name", 5, None), ("Club.play", "this.play", 5, None)]);
        assert_eq!(of(""), ["club.ts Club.name:2", "club.ts Club.play:4"]);
        assert_eq!(of(r#""propertyIsGetter":true"#), ["", "club.ts Club.play:4"]);
    }

    #[test]
    fn a_name_outside_of_the_class_never_means_a_private_overload() {
        let save = |line: u32, more: &str| function("save", [line, line], more);
        let private = r#""visibility":"private""#;
        let asked = |methods: &[String], file: &str, symbol: &str, line: u32| {
            let club = class("Club", [1, 9], methods, "");
            let (own, part) = (classes(&[club]), classes(&[class("Club", [1, 2], &[], "")]));
            with_run(Given { files: &[("club.go", &own), ("play.go", ""), ("part.go", &part)], ..Given::default() }, |cx| {
                let link = Link { target_symbol: cx.name("Club.save(int)"), target_line: line, ..Link::blank(cx.file_of("club.go")) };
                visible_seed_overload(cx, cx.file_of(file), cx.name(symbol), &link)
            })
        };
        let two = [save(2, private), save(3, "")];
        assert_eq!(asked(&two, "play.go", "play", 2), 3);
        assert_eq!(asked(&two, "play.go", "play", 3), 3);
        assert_eq!(asked(&two, "club.go", "play", 2), 2, "the file of the class");
        assert_eq!(asked(&two, "part.go", "play", 2), 2, "a file with a part of it");
        assert_eq!(asked(&two, "play.go", "Club.rest", 2), 2, "a member of it");
        assert_eq!(asked(&two, "play.go", "Clubs.rest", 2), 3);
        assert_eq!(asked(&[save(2, private), save(3, ""), save(4, "")], "play.go", "play", 2), 2, "two are left");
        assert_eq!(asked(&[save(2, private), save(3, private)], "play.go", "play", 2), 2);
    }
}
