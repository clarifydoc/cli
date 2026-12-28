//! The caller and what its body, its class and its file say of a name.

use crate::tables::on_companion_object;
use crate::{Cx, Res, Site, SymbolDef};
use link_api::Text;
use model::{says, CallInfo, FileId, FunctionInfo, Id};

/// The class that a caller's name (`Garage.park`) begins with. None for a function outside of any, and none for a route, whose
/// path can have a point. Not for a class inside another one (`League.Club.play`), whose own name is up to the last point:
/// that is asked of the classes of the file.
pub(crate) fn class_of_caller(symbol: &str) -> Option<&str> {
    let (class, _) = symbol.split_once('.')?;
    (!class.is_empty() && !symbol.starts_with("route:")).then_some(class)
}

/// A function or a method that bears the name (`routinesAt`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Routine {
    pub function: Id<FunctionInfo>,
    /// It is the companion object's own.
    pub of_companion: bool,
}

/// The function that a definition names, and the class of the file it is a method of; empty for none (`functionOfDef`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OwnedFunction {
    pub function: Id<FunctionInfo>,
    pub owner: Text,
}

impl<'m> Cx<'_, 'm> {
    /// Whether a parameter or a local of the caller has the name.
    // port: src/core/symbol-linker.ts#shadowedLocally@0d495c81cb7c
    pub(crate) fn shadowed_locally(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let Some(function) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        Ok(self.has_param(function, name) || self.locals_in_sight(symbol, function).any(|local| local.name == name))
    }

    fn has_param(self, function: Id<FunctionInfo>, name: Text) -> bool {
        let model = self.run.model();
        function.of(model).params.of(model).iter().any(|param| param.name == name)
    }

    /// Whether the caller or a function around it binds the name, as a parameter, a local or in another way.
    // port: src/core/symbol-linker.ts#heldByValue@d6f760aa5033
    pub(crate) fn held_by_value(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let model = self.run.model();
        let Some(caller) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        let binds = |function: Id<FunctionInfo>| {
            self.has_param(function, name) || function.of(model).bound_names(model).is_some_and(|names| names.of(model).iter().any(|bound| *bound == name))
        };
        if binds(caller) || self.locals_in_sight(symbol, caller).any(|local| local.name == name) {
            return Ok(true);
        }
        // Those around a caller with locals out of sight are not asked: its copy is not found among the functions.
        let Some(scopes) = self.nested_scopes_of(file).filter(|_| self.sees_all_locals(symbol, caller)) else { return Ok(false) };
        let mut around = scopes.nodes.iter().find(|node| node.function == caller).and_then(|node| node.parent);
        while let Some(node) = around.map(|at| &scopes.nodes[at as usize]) {
            if binds(node.function) || self.locals_visible_at(node.function, None).any(|local| local.name == name) {
                return Ok(true);
            }
            around = node.parent;
        }
        Ok(false)
    }

    /// The namespace that the caller stands in. The first one of the file stands for that of a caller that the file does not
    /// place; a function that it places in none has `None`.
    // port: src/core/symbol-linker.ts#callerNamespace@a51c0a650a22
    pub(crate) fn caller_namespace(self, file: FileId, symbol: Text) -> Res<Option<Text>> {
        let (run, model) = (self.run, self.run.model());
        let caller = self.enclosing_callable(file, symbol)?;
        let owner = run.texts.get(symbol).rfind('.').filter(|dot| *dot > 0).map(|_| self.shape(symbol).owner);
        let stated = caller.map(|caller| caller.of(model)).map_or([None, None], |caller| [caller.namespace(model), caller.scope_namespace(model)]);
        let class = owner.flatten().filter(|_| !stated.into_iter().any(says)).and_then(|owner| self.tables.class_at.get(file, owner));
        let of_class = || {
            let class = class?.of(model);
            run.class_namespace(class).or_else(|| class.scope_namespace(model).map(Text::from))
        };
        let placed = stated.into_iter().flatten().next().map(Text::from).or_else(of_class);
        if placed.is_some() {
            return Ok(placed);
        }
        let is_top = caller.is_some_and(|caller| if owner.is_some() { class.is_some() } else { self.sees_all_locals(symbol, caller) });
        if is_top {
            return Ok(None);
        }
        Ok(run
            .analysis(file)
            .functions
            .of(model)
            .iter()
            .find_map(|function| function.namespace(model).filter(|namespace| says(Some(*namespace))))
            .map(Text::from))
    }

    /// The functions of the file that bear the name, else the methods of the class it writes.
    // port: src/core/symbol-linker.ts#routinesAt@7e07a964bfba
    pub(crate) fn routines_at(self, file: FileId, symbol: Text) -> Vec<Routine> {
        let model = self.run.model();
        let functions = self.functions_named(file, symbol);
        if functions.len() > 0 {
            return functions.map(|function| Routine { function, of_companion: false }).collect();
        }
        let Some((class, name)) = self.cut_name(symbol) else { return Vec::new() };
        let mut routines = Vec::new();
        for class in self.class_parts_named(file).of(class) {
            let class = class.of(model);
            let named = class.methods.ids().filter(|method| method.of(model).name == name);
            routines.extend(named.map(|function| Routine { function, of_companion: on_companion_object(self.run, class, function.of(model)) }));
        }
        routines
    }

    /// The function of the file that the definition is of.
    // port: src/core/symbol-linker.ts#functionAt@2f2e7993ee4e
    pub(crate) fn function_at(self, file: FileId, def: SymbolDef) -> Option<Id<FunctionInfo>> {
        self.functions_named(file, def.name).find(|function| function.of(self.run.model()).line == def.line)
    }

    /// Whether the definition is of a function that stands in another namespace than the caller.
    // port: src/core/symbol-linker.ts#inAnotherNamespace@17255f80bb89
    pub(crate) fn in_another_namespace(self, site: Site<'m>, (file, def): (FileId, SymbolDef)) -> Res<bool> {
        let model = self.run.model();
        let Some(caller) = self.find_enclosing_callable(site, site.symbol)? else { return Ok(false) };
        let Some(target) = self.function_at(file, def) else { return Ok(false) };
        let namespace = |function: Id<FunctionInfo>| function.of(model).namespace(model).or(function.of(model).scope_namespace(model));
        Ok(namespace(caller) != namespace(target))
    }

    /// The function that the definition names. Of several of its name that none begins on its line, it is the caller's.
    // port: src/core/symbol-linker.ts#functionOfDef@479a9898124e
    pub(crate) fn function_of_def(self, file: FileId, def: SymbolDef) -> Res<Option<OwnedFunction>> {
        let function = match self.function_at(file, def) {
            Some(function) => Some(function),
            None => self.enclosing_callable(file, def.name)?,
        };
        let owner = self.shape(def.name).owner.filter(|owner| self.tables.class_at.has(file, *owner)).unwrap_or(Text::EMPTY);
        Ok(function.map(|function| OwnedFunction { function, owner }))
    }

    /// Whether the class of the caller is one of the file.
    // port: src/core/symbol-linker.ts#ownClass@c043be5f989e
    pub(crate) fn own_class(self, file: FileId, consumer: Text) -> bool {
        consumer != Text::EMPTY && self.tables.class_at.has(file, consumer)
    }

    /// Those of the calls that stand on the line whose receiver is typed, where that line is one of this caller.
    // port: src/core/symbol-linker.ts#callsOnChainLine@fbad57c970e0
    pub(crate) fn calls_on_chain_line(self, file: FileId, symbol: Text, written: &'m [CallInfo]) -> impl Iterator<Item = &'m CallInfo> {
        let line = self.caches.calls.chain_site.get().filter(|site| site.file == file && site.symbol == symbol).map(|site| site.line);
        written.iter().filter(move |call| Some(call.line) == line)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::guards::set;
    use crate::tests::{calls, class, definition, function, lines, list, with_run, Given};
    use crate::{CallAt, ChainSite};

    const FILE: &str = "club.ts";

    /// The file with the functions, and one class `Club` with the methods.
    fn with_club(functions: &[String], methods: &[String], more: &str, test: impl FnOnce(Cx, FileId)) {
        let holds = [list("functions", functions), list("classes", &[class("Club", [1, 90], methods, more)])].join(",");
        with_run(Given { files: &[(FILE, &holds)], ..Given::default() }, |cx| test(cx, cx.file_of(FILE)));
    }

    fn at(cx: Cx, symbol: &str, line: u32) -> Option<CallAt> {
        Some(CallAt { file: cx.file_of(FILE), symbol: cx.name(symbol), line, column: None })
    }

    #[test]
    fn the_class_of_a_caller_is_what_stands_before_the_first_point() {
        assert_eq!(class_of_caller("Club.play"), Some("Club"));
        assert_eq!(class_of_caller("League.Club.play"), Some("League"));
        for alone in ["", "play", ".play", "route:/clubs/list.json"] {
            assert_eq!(class_of_caller(alone), None, "{alone}");
        }
    }

    #[test]
    fn a_name_is_held_by_the_caller_or_around_it() {
        let outer = function("season", [1, 30], r#""params":[{"name":"team"}],"localTypes":[{"name":"kit"}],"boundNames":["ball"]"#);
        let blocks = r#""localTypes":[{"name":"cup","line":12,"endLine":14},{"name":"pitch"}]"#;
        with_club(&[outer, function("play", [10, 20], blocks)], &[], "", |cx, file| {
            let play = cx.name("play");
            let held = |name: &str| cx.held_by_value(file, play, cx.name(name)).unwrap();
            let shadowed = |name: &str| cx.shadowed_locally(file, play, cx.name(name)).unwrap();
            assert_eq!(["team", "kit", "ball", "cup", "pitch", "goal"].map(held), [true, true, true, true, true, false]);
            assert_eq!(["team", "cup", "pitch"].map(shadowed), [false, true, true]);
            let _inside = set(&cx.caches.calls.call_at, at(cx, "play", 13));
            assert_eq!(["team", "cup", "pitch"].map(held), [true, true, true], "the line sees all");
            let _outside = set(&cx.caches.calls.call_at, at(cx, "play", 18));
            assert_eq!(["team", "cup", "pitch"].map(held), [false, false, true], "a copy of the function has nothing around it");
            assert_eq!(["cup", "pitch"].map(shadowed), [false, true]);
        });
    }

    #[test]
    fn the_namespace_is_that_of_the_function_then_of_its_class() {
        let functions = [
            function("play", [1, 2], r#""namespace":"League""#),
            function("rest", [3, 4], ""),
            function("warm", [5, 6], r#""scopeNamespace":"League::Kit""#),
            function("cool", [7, 9], r#""localTypes":[{"name":"ice","line":8,"endLine":8}]"#),
        ];
        let of = |cx: Cx, file, symbol: &str| cx.caller_namespace(file, cx.name(symbol)).unwrap().map(|name| cx.run.texts.get(name).to_owned());
        with_club(&functions, &[function("train", [20, 21], "")], r#""namespace":"Clubs""#, |cx, file| {
            let found = ["play", "rest", "warm", "Club.train", "Club.none", "none", "Cup.none"].map(|symbol| of(cx, file, symbol));
            assert_eq!(
                found.each_ref().map(Option::as_deref),
                [Some("League"), None, Some("League::Kit"), Some("Clubs"), Some("Clubs"), Some("League"), Some("League")]
            );
            assert_eq!(of(cx, file, "cool"), None);
            let _outside = set(&cx.caches.calls.call_at, at(cx, "cool", 7));
            assert_eq!(of(cx, file, "cool").as_deref(), Some("League"), "a copy is no function of the file");
        });
        with_club(&functions, &[function("train", [20, 21], "")], "", |cx, file| assert_eq!(of(cx, file, "Club.train"), None));
    }

    #[test]
    fn a_routine_is_a_function_or_a_method() {
        let methods = [function("play", [20, 21], ""), function("play", [30, 31], r#""localTo":{"line":29,"column":1,"endLine":32,"endColumn":2}"#)];
        with_club(&[function("play", [1, 2], ""), function("play", [3, 4], "")], &methods, r#""companionObject":true"#, |cx, file| {
            let of = |symbol: &str| {
                cx.routines_at(file, cx.name(symbol)).into_iter().map(|one| (one.function.of(cx.run.model()).line, one.of_companion)).collect::<Vec<_>>()
            };
            assert_eq!(
                [of("play"), of("Club.play"), of("Club.rest"), of("rest")],
                [vec![(1, false), (3, false)], vec![(20, true), (30, false)], vec![], vec![]]
            );
        });
    }

    #[test]
    fn a_definition_leads_to_its_function() {
        with_club(&[function("play", [1, 2], ""), function("play", [3, 4], "")], &[function("train", [20, 21], "")], "", |cx, file| {
            let named = |name: &str, line| definition(cx.name(name), line);
            assert_eq!(lines(cx, cx.function_at(file, named("play", 3))), [3]);
            assert_eq!(lines(cx, cx.function_at(file, named("play", 9))), [0; 0]);
            let of = |name: &str, line| {
                cx.function_of_def(file, named(name, line)).unwrap().map(|of| (of.function.of(cx.run.model()).line, cx.run.texts.get(of.owner).to_owned()))
            };
            assert_eq!([of("play", 3), of("play", 9)], [Some((3, String::new())), Some((1, String::new()))]);
            assert_eq!([of("Club.train", 20), of("Club.rest", 9)], [Some((20, "Club".into())), None]);
            assert!(cx.own_class(file, cx.name("Club")) && !cx.own_class(file, cx.name("Cup")) && !cx.own_class(file, Text::EMPTY));
        });
    }

    #[test]
    fn only_the_calls_of_the_chain_s_line_count() {
        let written = calls("kit.wash", 5, "");
        with_club(&[function("play", [1, 9], &written)], &[], "", |cx, file| {
            let model = cx.run.model();
            let written = cx.run.analysis(file).functions.of(model)[0].calls.of(model);
            let count = |symbol: &str| cx.calls_on_chain_line(file, cx.name(symbol), written).count();
            assert_eq!(count("play"), 0);
            let _typed = set(&cx.caches.calls.chain_site, Some(ChainSite { file, symbol: cx.name("play"), line: 5 }));
            assert_eq!([count("play"), count("rest")], [1, 0]);
        });
    }
}
