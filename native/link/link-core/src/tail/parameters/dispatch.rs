//! What a generic handler calls on the value that its caller hands it.

use crate::calls::Receiver;
use crate::classes::MemberSide;
use crate::tables::{InterfaceEntry, InterfaceId, SymbolDef};
use crate::tail::{LinkId, Tail};
use crate::{Cx, Link, Res};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use link_shared::written::is_word;
use model::{trim, Confidence, FileId, FunctionInfo, Str, SymbolLinkStrategy};
use std::borrow::Cow;

/// A function by its file and its symbol.
type Place = (FileId, Text);

/// The interfaces by their name.
type Interfaces = NumberTable<Text, Option<InterfaceId>>;

/// A parameter whose type is an interface with implementations, and the members that the function calls on it.
struct Dispatch<'r> {
    param: Str,
    interface: &'r InterfaceEntry,
    methods: Vec<Text>,
}

/// Adds the links from who calls a generic handler to the methods of the one implementation that it hands over.
///
/// `create(match: IMatch)` calls `match.save()`, and who calls it hands a `Friendly`: the type stands at the call, not in the
/// handler. The call says it in a literal (`create(&league.Friendly{})`), else the types of the caller's parameters and locals
/// do, where they name exactly one implementation. A route whose handler is built for one type says it for all the handlers
/// that its own hands the value on to, three calls deep.
// port: src/core/symbol-linker.ts#parameterDispatchLinks@0e272cd38941
pub(in crate::tail) fn parameter_dispatch_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (run, model) = (cx.run, cx.run.model());
    let by_name = interfaces_by_name(cx);
    if by_name.is_empty() {
        return Ok(());
    }
    let dispatches = dispatches_of(cx, &by_name)?;
    if dispatches.is_empty() {
        return Ok(());
    }
    let mut found = Found { cx, seen: NumberSet::default(), links: Vec::new() };
    let function_at = |file, symbol| cx.functions_by_symbol(file, symbol).next_back().map(|function| function.of(model));
    for (_, link) in tail.links.iter() {
        let Some(of_target) = dispatches.get((link.target_file, link.target_symbol)) else { continue };
        let Some(caller) = function_at(link.source_file, link.source_symbol) else { continue };
        let mentioned = types_of(cx, caller);
        // A literal that the call hands to the parameter names its type outright, whatever else the caller speaks of.
        let is_site = |call: &&model::CallInfo| call.line == link.source_line && Text::from(call.name) == link.call_name;
        let args = caller.calls.of(model).iter().filter(is_site).find_map(|call| call.args(model));
        let handler = args.and_then(|args| Some((args.of(model), function_at(link.target_file, link.target_symbol)?)));
        for dispatch in of_target {
            let arg = handler.and_then(|(args, handler)| {
                let index = handler.params.of(model).iter().position(|param| param.name == dispatch.param)?;
                args.get(index)
            });
            let literal = arg.and_then(|arg| js_regex!(r"^&?([\w.]+)\{").first_group(run.text(*arg)));
            let source = (link.source_file, link.source_symbol, link.source_line);
            found.dispatch(source, dispatch, literal.unwrap_or(&mentioned))?;
        }
    }

    let mut forward: Option<NumberMap<Place, Vec<LinkId>>> = None;
    for file in run.files() {
        for route in file.routes.of(model) {
            let Some(types) = route.handler_types(model).filter(|types| !types.is_empty()) else { continue };
            let forward = forward.get_or_insert_with(|| {
                let mut by_source: NumberMap<Place, Vec<LinkId>> = NumberMap::default();
                for (id, link) in tail.links.iter().filter(|(_, link)| !link.navigational) {
                    by_source.entry((link.source_file, link.source_symbol)).or_default().push(id);
                }
                by_source
            });
            let mentioned = types.of(model).iter().map(|name| run.text(*name)).collect::<Vec<_>>().join(" ");
            let symbol = cx.route_symbol_name(route);
            let mut visited: NumberSet<Place> = NumberSet::default();
            let mut frontier = vec![(file.file_path, symbol)];
            for _ in 0..3 {
                let mut next = Vec::new();
                for link in frontier.iter().filter_map(|place| forward.get(place)).flatten() {
                    let link = tail.links.get(*link);
                    let target = (link.target_file, link.target_symbol);
                    if !visited.insert(target) {
                        continue;
                    }
                    let Some(of_target) = dispatches.get(target) else {
                        next.push(target);
                        continue;
                    };
                    for dispatch in of_target {
                        found.dispatch((file.file_path, symbol, route.line), dispatch, &mentioned)?;
                    }
                }
                frontier = next;
            }
        }
    }
    for link in found.links {
        tail.links.add(link);
    }
    Ok(())
}

/// The interfaces that something implements, by their name: nothing for a name that several of them have.
fn interfaces_by_name(cx: Cx) -> Interfaces {
    let mut by_name = Interfaces::default();
    for (_, id) in cx.tables.interfaces.rows() {
        let interface = cx.tables.interfaces.at(*id);
        if !interface.impls.is_empty() {
            let is_first = !by_name.contains(interface.name);
            by_name.set(interface.name, is_first.then_some(*id));
        }
    }
    by_name
}

/// The dispatches of every function that has some. Of several functions of a symbol the last one with a dispatch counts.
fn dispatches_of<'r>(cx: Cx<'r, '_>, by_name: &Interfaces) -> Res<NumberTable<Place, Vec<Dispatch<'r>>>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut dispatches = NumberTable::default();
    for file in run.files() {
        let path = file.file_path;
        for function in file.functions.of(model) {
            let own = of_function(cx, path, function, by_name)?;
            if !own.is_empty() {
                dispatches.set((path, function.name.into()), own);
            }
        }
        for class in file.classes.of(model) {
            for method in class.methods.of(model) {
                let own = of_function(cx, path, method, by_name)?;
                if !own.is_empty() {
                    dispatches.set((path, run.texts.member(run.class_name(class), method.name)), own);
                }
            }
        }
    }
    Ok(dispatches)
}

fn of_function<'r>(cx: Cx<'r, '_>, file: FileId, function: &FunctionInfo, by_name: &Interfaces) -> Res<Vec<Dispatch<'r>>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut dispatches = Vec::new();
    for param in function.params.of(model) {
        let interface = interface_of(cx, file, function, param.r#type.map_or("", |written| run.text(written)), by_name)?;
        let Some(interface) = interface.filter(|interface| !interface.impls.is_empty()) else { continue };
        let name = run.text(param.name);
        let member = |call: &model::CallInfo| run.text(call.name).strip_prefix(name)?.strip_prefix('.').filter(|member| !member.contains('.'));
        let methods: Vec<Text> = function.calls.of(model).iter().filter_map(member).map(|member| run.texts.keep(member)).collect();
        if !methods.is_empty() {
            dispatches.push(Dispatch { param: param.name, interface, methods });
        }
    }
    Ok(dispatches)
}

/// The interface that the type of a parameter names: of two that only the number of their type parameters tells apart, the one
/// that is written, looked up from the file of the function.
fn interface_of<'r>(cx: Cx<'r, '_>, file: FileId, function: &FunctionInfo, written: &str, by_name: &Interfaces) -> Res<Option<&'r InterfaceEntry>> {
    let (texts, interfaces) = (&cx.run.texts, &cx.tables.interfaces);
    let bare = bare(written);
    let Some(name) = texts.find(&bare) else { return Ok(None) };
    if !written.is_empty() && cx.tables.arity_twins.has(name) {
        let own_class = if function.returns_own_class(cx.run.model()).is_some() { SymbolDef::RETURNS_OWN_CLASS } else { 0 };
        let by = SymbolDef::new(function.name.into(), function.line, own_class);
        let point = cx.returned_point(Some(texts.keep(written)), file, Receiver::none(Text::EMPTY), false, Some(by))?;
        let at = point.filter(|point| cx.plain(point.type_name) == name).and_then(|point| point.type_file);
        if let Some(twin) = at.and_then(|at| cx.arity_twin(file, Some(function.line), Some(written), at, name)) {
            return Ok(interfaces.of(twin.file, twin.name));
        }
    }
    Ok(by_name.get(name).copied().flatten().map(|id| interfaces.at(id)))
}

/// The last name of a written type, without the marks around it: `Match` of `*league.Match[]` and of `Match<Club>`.
fn bare(written: &str) -> String {
    let plain = js_regex!(r"^[*&\s]+|\[\]|<.*$", "gs").replace(written, "");
    trim(plain.rsplit(['.', ':', '\\']).next().unwrap_or("")).to_owned()
}

/// The types that the parameters and the locals of the function are written with.
fn types_of<'m>(cx: Cx<'_, 'm>, function: &FunctionInfo) -> Cow<'m, str> {
    let (run, model) = (cx.run, cx.run.model());
    let params = function.params.of(model).iter().map(|param| param.r#type.map_or("", |written| run.text(written)));
    let locals = function.local_types.unwrap_or_default().of(model).iter().map(|local| run.text(local.r#type));
    params.chain(locals).collect::<Vec<_>>().join(" ").into()
}

/// Whether the text names the class, with no letter beside it. The name is part of a pattern in the TypeScript, so one with a
/// sign of a pattern in it is read as one. So is one with a letter beyond ASCII, which can end one name and begin the next.
fn names_class(text: &str, class: &str) -> Res<bool> {
    if !class.chars().all(is_word) {
        let Ok(pattern) = js_regex::dynamic(&format!(r"(?:^|[^\w]){class}(?![\w])"), "") else { outside!(1300) };
        return Ok(pattern.test(text));
    }
    Ok(text.match_indices(class).any(|(at, _)| !text[..at].ends_with(is_word) && !text[at + class.len()..].starts_with(is_word)))
}

/// The links that are found, each caller to each target once.
struct Found<'r, 'm> {
    cx: Cx<'r, 'm>,
    seen: NumberSet<(Place, Place)>,
    links: Vec<Link>,
}

impl Found<'_, '_> {
    /// The links of a caller to what the handler calls on the parameter, where the text names one implementation.
    fn dispatch(&mut self, source: (FileId, Text, u32), dispatch: &Dispatch, mentioned: &str) -> Res<()> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let mut only = None;
        for class in &dispatch.interface.impls {
            if names_class(mentioned, texts.get(class.class))? && only.replace(class).is_some() {
                return Ok(());
            }
        }
        let Some(class) = only else { return Ok(()) };
        let owner = cx.count_twin_key(class.class, class.twin_key);
        for method in &dispatch.methods {
            let Some(target) = cx.find_method_in_class(owner, class.file, *method, None, MemberSide::Instance, false)? else { continue };
            if !self.seen.insert(((source.0, source.1), (target.file, target.symbol))) {
                continue;
            }
            let call_name = texts.member(dispatch.param.into(), *method);
            let link = Link::between(source, call_name, crate::classes::Hit { symbol: cx.plain(target.symbol), ..target });
            self.links.push(Link { confidence: Some(Confidence::Inferred), ..link.by(SymbolLinkStrategy::InterfaceRedirect) });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{after, from_to};
    use super::*;
    use crate::tests::{call, class, classes, fields, function, functions, list, locals, params, stop, typed, with_run, Given};

    #[test]
    fn the_last_name_of_a_type_stands_without_its_marks() {
        let read = ["*league.Match", "&Match[]", " * &Match", "Match<Club, Player>", "league::Match", r"League\Match", "[]*Match", "Match ", ""];
        assert_eq!(read.map(bare), ["Match", "Match", "Match", "Match", "Match", "Match", "*Match", "Match", ""]);
        assert_eq!(bare("Match<\nClub>"), "Match");
    }

    #[test]
    fn a_text_names_a_class_where_no_letter_stands_beside_it() {
        let named = |text: &str, class: &str| names_class(text, class).unwrap();
        assert_eq!(["Cup", "league.Cup[]", "*Cup Club", "WorldCup Cup"].map(|text| named(text, "Cup")), [true; 4]);
        assert_eq!(["WorldCup", "Cups", "Cup_", "cup", ""].map(|text| named(text, "Cup")), [false; 5]);
        assert!(named("ÖCup", "Cup"), "a letter beyond ASCII is none here");
        assert_eq!(["ÖÖ", "aÖÖ", "aÖÖÖ"].map(|text| named(text, "ÖÖ")), [true, false, true], "each place of the name is looked at");
        // The name is read as a pattern.
        assert!(named("League-Cup", "League.Cup") && !named("Cup$", "Cup$") && named("Cup", "Cup$"));
        assert_eq!(names_class("Cup", "Cup("), stop(1300));
    }

    /// `IMatch` with two implementations in `cup.ts`, `create` and `store` that take one in `store.ts`, and a caller in `club.ts`.
    fn of_matches<T>(club: &str, store: &str, ask: impl FnOnce(Cx) -> T) -> T {
        let saves = |line| [function("save", [line, line + 1], ""), function("load", [line + 2, line + 3], "")];
        let is_match = r#""implements":["IMatch"]"#;
        let cup = classes(&[
            class("IMatch", [1, 5], &saves(2), r#""kind":"interface""#),
            class("Cup", [11, 19], &saves(12), is_match),
            class("Friendly", [21, 29], &saves(22), is_match),
        ]);
        with_run(Given { language: "typescript", files: &[("club.ts", club), ("store.ts", store), ("cup.ts", &cup)], ..Given::default() }, ask)
    }

    fn handler(name: &str, line: u32, called: &[&str]) -> String {
        let calls = list("calls", &called.iter().map(|called| call(called, line + 1, "")).collect::<Vec<_>>());
        function(name, [line, line + 8], &fields(&[&params(&[typed("size", "number"), typed("match", "*league.IMatch")]), &calls]))
    }

    #[test]
    fn a_caller_that_speaks_of_one_implementation_hands_it_over() {
        let store = fields(&[
            &functions(&[handler("create", 1, &["match.save", "match.club.load", "matches.load", "match.none", "match.save"])]),
            &classes(&[class("Store", [31, 49], &[handler("add", 32, &["match.load"])], "")]),
        ]);
        let args = |second: &str| format!(r#""args":["1","{second}"]"#);
        let of = |name: &str, line: u32, own: &str, made: &[String]| function(name, [line, line + 8], &fields(&[own, &list("calls", made)]));
        let club = functions(&[
            of("play", 1, &params(&[typed("cup", "Cup")]), &[call("create", 2, "")]),
            of("rest", 11, &locals(&[typed("one", "Friendly[]")]), &[call("store.add", 12, "")]),
            of("both", 21, &fields(&[&params(&[typed("cup", "Cup")]), &locals(&[typed("one", "Friendly")])]), &[call("create", 22, "")]),
            of("none", 31, "", &[call("create", 32, "")]),
            of("literal", 41, &params(&[typed("cup", "Cup")]), &[call("create", 42, ""), call("create", 42, &args("&league.Friendly{}"))]),
            of("other", 51, &params(&[typed("cup", "Cup")]), &[call("create", 52, &args("cup{"))]),
        ]);
        of_matches(&club, &store, |cx| {
            let to = |name: &str, line, called: &str, target: &str| from_to(cx, ("club.ts", name, line, called), ("store.ts", target));
            let added = |links: &[Link]| after(cx, links, parameter_dispatch_links).split_off(links.len());
            // `match.save` is called twice, `match.club.load` is on another value and nobody declares `none`.
            assert_eq!(added(&[to("play", 2, "create", "create")]), ["club.ts play:2 match.save > cup.ts Cup.save:12"]);
            assert_eq!(added(&[to("rest", 12, "store.add", "Store.add")]), ["club.ts rest:12 match.load > cup.ts Friendly.load:24"]);
            assert_eq!(added(&[to("both", 22, "create", "create"), to("none", 32, "create", "create")]), [""; 0]);
            assert_eq!(added(&[to("literal", 42, "create", "create")]), ["club.ts literal:42 match.save > cup.ts Friendly.save:22"]);
            // A literal of no implementation says that it is none of them.
            assert_eq!(added(&[to("other", 52, "create", "create")]), [""; 0]);
            // Each caller to each method once, by the first line. A caller that is no function hands nothing.
            assert_eq!(added(&[to("play", 2, "create", "create"), to("play", 7, "create", "create"), to("<setup>", 2, "create", "create")]).len(), 1);
            let mut tail = Tail::new(cx, crate::tail::Links::default());
            tail.links.add(to("play", 2, "create", "create"));
            parameter_dispatch_links(&mut tail).unwrap();
            let link = tail.links.iter().last().unwrap().1;
            assert_eq!((link.confidence, link.strategy), (Some(Confidence::Inferred), SymbolLinkStrategy::InterfaceRedirect));
        });
    }

    #[test]
    fn a_route_built_for_one_type_says_it_three_calls_deep() {
        let route = |path: &str, line: u32, types: &str| {
            format!(r#"{{"path":"{path}","httpMethod":"GET","middleware":[],"calls":[],"kind":"api","line":{line},"handler":null,"handlerTypes":[{types}]}}"#)
        };
        let club = list("routes", &[route("/cups", 3, r#""league.Cup""#), route("/all", 4, r#""Cup","Friendly""#), route("/none", 5, "")]);
        let store = functions(&[handler("create", 1, &["match.save"]), handler("deep", 11, &["match.load"])]);
        of_matches(&club, &store, |cx| {
            let step = |from: &str, to: &str| from_to(cx, ("store.ts", from, 1, to), ("store.ts", to));
            let by = |path: &str| from_to(cx, ("club.ts", &format!("route:GET {path}"), 1, "first"), ("store.ts", "first"));
            let added = |links: &[Link]| after(cx, links, parameter_dispatch_links).split_off(links.len());
            let chain = [step("first", "second"), step("second", "create"), step("second", "third"), step("third", "deep")];
            let wanted = ["club.ts route:GET /cups:3 match.save > cup.ts Cup.save:12"];
            assert_eq!(added(&[&[by("/cups"), by("/all"), by("/none")][..], &chain].concat()), wanted, "`deep` is a fourth call");
            // What hands the value on to a handler with calls of its own on it is not followed behind that one.
            assert_eq!(added(&[by("/cups"), step("first", "create"), step("create", "deep"), step("first", "first")]), wanted);
            let leads = Link { navigational: true, ..by("/cups") };
            assert_eq!(added(&[&[leads][..], &chain].concat()), [""; 0]);
        });
    }

    #[test]
    fn an_interface_whose_name_two_files_have_is_none_of_them() {
        let is_match = |line| class("Cup", [line, line + 5], &[function("save", [line + 1, line + 2], "")], r#""implements":["IMatch"]"#);
        let own = classes(&[class("IMatch", [1, 5], &[function("save", [2, 3], "")], r#""kind":"interface""#), is_match(11)]);
        let store = functions(&[handler("create", 1, &["match.save"])]);
        let club = functions(&[function("play", [1, 9], &params(&[typed("cup", "Cup")]))]);
        let added = |files: &[(&str, &str)]| {
            with_run(Given { language: "typescript", files, ..Given::default() }, |cx| {
                after(cx, &[from_to(cx, ("club.ts", "play", 2, "create"), ("store.ts", "create"))], parameter_dispatch_links).len()
            })
        };
        assert_eq!(added(&[("club.ts", &club), ("store.ts", &store), ("a.ts", &own)]), 2);
        assert_eq!(added(&[("club.ts", &club), ("store.ts", &store), ("a.ts", &own), ("b.ts", &own)]), 1);
        assert_eq!(added(&[("club.ts", &club), ("store.ts", &store)]), 1);
    }
}
