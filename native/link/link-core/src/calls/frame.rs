//! The loop over the files: every call of a function, a method, a route and a data source is asked about once, and makes its
//! link. The steps after it work on the lists it leaves.

use super::{CallRef, Made};
use crate::languages::textual_include;
use crate::{Cx, Link, Res, Site, Stop};
use link_api::Text;
use model::recording::Caller;
use model::{CallInfo, CallInfoKind, FileAnalysis, FileId, List, RouteInfo, RouteInfoKind};

/// What the loop makes of the files.
#[derive(Debug, Default)]
pub struct Looped {
    /// In the order in which they are made, each with its call.
    pub links: Vec<Made>,
    /// The links that calls make beside their own (`ctx.extraLinks`). The TypeScript adds them behind the others, once these
    /// are in the order of the paths.
    pub extra: Vec<Made>,
    /// What stopped, in order. There is no call where no row stands behind the question: a route's handler, its middleware.
    /// What stopped leaves nothing in `links` and `extra`.
    pub stopped: Vec<(FileId, Option<CallRef>, Stop)>,
}

/// Links the calls of these files, in this order. What a file leaves for the next one is in the caches, so the order is part
/// of the answer. A call that stops ends nothing but itself.
///
/// This is the loop of `buildSymbolLinks`. Putting the links in the order of the paths is the step behind it.
pub fn link_files(cx: Cx, order: &[FileId]) -> Looped {
    if cx.run.facts().wants.is_some_and(|wants| wants.attribute_writes == Some(true)) {
        cx.caches.calls.attribute_writes.borrow_mut().get_or_insert_default();
    }
    link_files_by(cx, order, &|site| cx.resolve_call_to_definition(site))
}

/// The same with the question handed in, for the tests: they say what a call means.
fn link_files_by<'m>(cx: Cx<'_, 'm>, order: &[FileId], resolve: Resolve<'_, 'm>) -> Looped {
    let mut walk = Walk { cx, resolve, looped: Looped::default() };
    for &file in order {
        walk.file(file);
    }
    Looped { extra: cx.caches.calls.extra.take(), ..walk.looped }
}

type Resolve<'f, 'm> = &'f dyn Fn(Site<'m>) -> Res<Option<Link>>;

struct Walk<'r, 'm, 'f> {
    cx: Cx<'r, 'm>,
    resolve: Resolve<'f, 'm>,
    looped: Looped,
}

impl<'m> Walk<'_, 'm, '_> {
    fn file(&mut self, file: FileId) {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let analysis = run.analysis(file);
        for (at, function) in (0..).zip(analysis.functions.of(model)) {
            self.calls(file, Caller::Function(at), function.name.into(), function.calls);
        }
        for (class, info) in (0..).zip(analysis.classes.of(model)) {
            let class_name = run.texts.get(run.class_name(info));
            for (method, function) in (0..).zip(info.methods.of(model)).filter(|(_, function)| !function.calls.is_empty()) {
                let symbol = format!("{class_name}.{}", run.text(function.name));
                self.calls(file, Caller::Method { class, method }, run.texts.keep(&symbol), function.calls);
            }
        }
        for (at, route) in (0..).zip(analysis.routes.of(model)) {
            self.route(file, analysis, at, route);
        }
        for (at, source) in (0..).zip(analysis.data_sources.of(model)) {
            for (call, row) in rows(file, Caller::DataSource(at), source.calls) {
                let site = Site::new(file, source.name.into(), row.of(model), false);
                self.keep(call, |walk| walk.resolve_own_call(site, call));
            }
        }
    }

    /// The calls of a function: `linkCall` for each.
    fn calls(&mut self, file: FileId, caller: Caller, symbol: Text, calls: List<CallInfo>) {
        for (call, row) in rows(file, caller, calls) {
            let site = Site::new(file, symbol, row.of(self.cx.run.model()), false);
            self.keep(call, |walk| walk.link_call(site, call));
        }
    }

    /// The link of a call in a function, with what stands beside it.
    fn link_call(&self, site: Site<'m>, call: CallRef) -> Res<Option<Link>> {
        let model = self.cx.run.model();
        let Some(link) = self.resolve_own_call(site, call)? else {
            self.cx.included_by_links(site)?;
            return Ok(None);
        };
        if site.call.link_as(model).is_some() {
            outside!(24788); // `stampLinkAs`
        }
        self.cx.macro_body_links(site, &link)?;
        Ok(Some(link))
    }

    /// `resolveCallToDefinition` for a row of its caller: the links that the call adds beside its own know the row too.
    // port: src/core/symbol-linker.ts#resolveOwnCall@491b58596225
    fn resolve_own_call(&self, site: Site<'m>, call: CallRef) -> Res<Option<Link>> {
        let extra = &self.cx.caches.calls.extra;
        let before = extra.borrow().len();
        let link = (self.resolve)(site)?;
        extra.borrow_mut()[before..].iter_mut().for_each(|made| made.call = Some(call));
        Ok(link)
    }

    /// Keeps the link of the call, or why there is none. A question that stops may have added links beside its own and
    /// writes of members: they go, since whoever asks it again adds them again.
    fn keep(&mut self, call: CallRef, ask: impl FnOnce(&Self) -> Res<Option<Link>>) {
        let calls = &self.cx.caches.calls;
        let extra = calls.extra.borrow().len();
        let written = calls.attribute_writes.borrow().as_ref().map(Vec::len);
        match ask(self) {
            Ok(link) => self.looped.links.extend(link.map(|link| Made { link, call: Some(call) })),
            Err(stop) => {
                calls.extra.borrow_mut().truncate(extra);
                if let (Some(writes), Some(before)) = (&mut *calls.attribute_writes.borrow_mut(), written) {
                    writes.truncate(before);
                }
                self.looped.stopped.push((call.file, Some(call), stop));
            }
        }
        debug_assert!(calls.nothing_is_open(), "a question of {call:?} left a guard");
    }

    /// A route's links: to its handler, the implementation of its contract, its middleware, and what it calls itself. None of
    /// them is ported; a route that has nothing of the kind makes no link.
    fn route(&mut self, file: FileId, analysis: &'m FileAnalysis, at: u32, route: &'m RouteInfo) {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of_contract = run.states(analysis.language, |stated| stated.api_contract);
        let handler = route.handler.filter(|handler| !run.text(*handler).is_empty());
        let others = |names: List<model::Str>| names.of(model).iter().any(|name| Some(*name) != route.handler);
        let mounted = |mount: &model::RouteInfoInheritedMiddleware| run.file(run.text(mount.file)).is_some() && others(mount.calls);
        let questions: [&dyn Fn() -> Res<()>; 4] = [
            // The generic resolution of the handler, and the overrides of its owner behind it.
            &|| if handler.is_some() && !of_contract { outside!(526) } else { Ok(()) },
            // `specRouteHandlerLink`
            &|| if of_contract && route.kind == RouteInfoKind::Api { outside!(791) } else { Ok(()) },
            // `resolveMiddlewareName`, in the route's file and in the one it is mounted in.
            &|| if route.middleware_calls.is_some_and(others) { outside!(800) } else { Ok(()) },
            &|| if route.inherited_middleware(model).is_some_and(|from| from.of(model).iter().any(mounted)) { outside!(809) } else { Ok(()) },
        ];
        self.looped.stopped.extend(questions.iter().filter_map(|ask| ask().err()).map(|stop| (file, None, stop)));
        for (call, _) in rows(file, Caller::Route(at), route.calls) {
            self.keep(call, |_| outside!(8266)); // `callableAtLine`: the function that the route stands in
        }
    }
}

/// The calls of a caller, each with its place.
fn rows(file: FileId, caller: Caller, calls: List<CallInfo>) -> impl Iterator<Item = (CallRef, model::Id<CallInfo>)> {
    (0..).zip(calls.ids()).map(move |(number, row)| (CallRef { file, caller, number }, row))
}

impl<'m> Cx<'_, 'm> {
    /// The functions of the files that this one is copied into, for a call that has no link of its own.
    // port: src/core/symbol-linker.ts#includedByLinks@757aeeb46696
    fn included_by_links(self, site: Site<'m>) -> Res<()> {
        let (run, model) = (self.run, self.run.model());
        let of_no_text = site.kind != CallInfoKind::Internal || site.call.entry(model).is_some() || site.passed(model).is_some() || site.read().is_some();
        if of_no_text || run.texts.get(site.name).contains('.') || !textual_include(run, run.analysis(site.file).language) {
            return Ok(());
        }
        outside!(24803)
    }

    /// The calls in the text of the macro that the link leads to, which the preprocessor writes where the macro is used.
    // port: src/core/symbol-linker.ts#macroBodyLinks@1911ba3540cf
    fn macro_body_links(self, site: Site<'m>, link: &Link) -> Res<()> {
        if site.kind != CallInfoKind::Internal || link.call_name != site.name {
            return Ok(());
        }
        let Some((file, found)) = self.macro_definition(site.file, site.name)? else { return Ok(()) };
        let found = found.of(self.run.model());
        if found.calls.is_none() || (link.target_file, link.target_symbol, link.target_line) != (file, site.name, found.line) {
            return Ok(());
        }
        outside!(27235)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{guards, AttributeWrite};
    use crate::tests::{call, calls, class, function, list, stop, with_run, Given};
    use model::{Confidence, SymbolLinkStrategy};

    /// Not `internal`, so that no macro is asked for behind the link.
    const IMPORTED: &str = r#""kind":"cross-file""#;

    fn link<'m>(cx: Cx<'_, 'm>, site: Site<'m>) -> Link {
        cx.call_link(site, (site.file, cx.name("Kit.wash"), 40), Confidence::Extracted, SymbolLinkStrategy::ClassName)
    }

    fn imported(name: &str, line: u32) -> String {
        call(name, line, "").replace(r#""kind":"internal""#, IMPORTED)
    }

    fn written(cx: Cx, made: &[Made]) -> Vec<String> {
        let texts = &cx.run.texts;
        made.iter().map(|made| format!("{}>{}", texts.get(made.link.source_symbol), texts.get(made.link.call_name))).collect()
    }

    #[test]
    fn every_call_is_asked_in_the_order_of_the_facts_and_the_file_of_the_order_given() {
        let play = function("play", [1, 9], &list("calls", &[imported("wash", 2), imported("rest", 3)]));
        let of_class = class("Club", [10, 30], &[function("play", [11, 19], &list("calls", &[imported("sing", 12)])), function("sit", [20, 21], "")], "");
        let source = format!(r#"{{"name":"onKickOff","kind":"store","target":null,"line":31,"calls":[{}]}}"#, imported("cheer", 31));
        let club = [list("functions", &[play]), list("classes", &[of_class]), list("dataSources", &[source])].join(",");
        let garage = list("functions", &[function("park", [1, 9], &list("calls", &[imported("wash", 2)]))]);
        with_run(Given { files: &[("src/club.ts", &club), ("src/garage.ts", &garage)], ..Given::default() }, |cx| {
            let [club, garage] = ["src/club.ts", "src/garage.ts"].map(|path| cx.file_of(path));
            let looped = link_files_by(cx, &[garage, club], &|site| Ok(Some(link(cx, site))));
            assert_eq!(written(cx, &looped.links), ["park>wash", "play>wash", "play>rest", "Club.play>sing", "onKickOff>cheer"]);
            let callers = [Caller::Function(0), Caller::Function(0), Caller::Function(0), Caller::Method { class: 0, method: 0 }, Caller::DataSource(0)];
            let calls: Vec<CallRef> = looped.links.iter().filter_map(|made| made.call).collect();
            assert_eq!(calls.iter().map(|call| call.caller).collect::<Vec<_>>(), callers);
            assert_eq!(calls.iter().map(|call| (call.file, call.number)).collect::<Vec<_>>(), [(garage, 0), (club, 0), (club, 1), (club, 0), (club, 0)]);
            assert!(looped.extra.is_empty() && looped.stopped.is_empty());
        });
    }

    #[test]
    fn a_call_that_stops_leaves_nothing_and_the_next_one_goes_on() {
        let rows = ["wash", "rest", "sing"].map(|name| imported(name, 2));
        let play = list("functions", &[function("play", [1, 9], &list("calls", &rows))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let (file, calls) = (cx.file_of("src/club.ts"), &cx.caches.calls);
            *calls.attribute_writes.borrow_mut() = Some(Vec::new());
            let looped = link_files_by(cx, &[file], &|site| {
                let _head = guards::set(&calls.tail_head, Some(site.name));
                let made = link(cx, site);
                calls.extra.borrow_mut().push(Made { link: made, call: None });
                let write = AttributeWrite { function: site.symbol, file, line: site.line, member: site.name, type_name: site.name, type_file: file };
                calls.attribute_writes.borrow_mut().as_mut().unwrap().push(write);
                match cx.run.texts.get(site.name) {
                    "rest" => stop(7),
                    "sing" => Ok(None),
                    _ => Ok(Some(made)),
                }
            });
            let at = |number| CallRef { file, caller: Caller::Function(0), number };
            assert_eq!(written(cx, &looped.links), ["play>wash"]);
            assert_eq!(written(cx, &looped.extra), ["play>wash", "play>sing"], "they stay where the call then has no link");
            assert_eq!(looped.extra.iter().map(|made| made.call).collect::<Vec<_>>(), [Some(at(0)), Some(at(2))]);
            assert_eq!(looped.stopped, [(file, Some(at(1)), Stop::Outside(("symbol-linker", 7)))]);
            let members = calls.attribute_writes.borrow().as_ref().unwrap().iter().map(|write| write.member).collect::<Vec<_>>();
            assert_eq!(members, [cx.name("wash"), cx.name("sing")]);
            assert!(calls.extra.borrow().is_empty() && calls.nothing_is_open());
        });
    }

    #[test]
    fn what_stands_beside_a_link_is_not_ported() {
        let typed = imported("wash", 2).replace(IMPORTED, &format!(r#"{IMPORTED},"linkAs":{{"relation":"reference"}}"#));
        let play = list("functions", &[function("play", [1, 9], &list("calls", &[typed]))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let files = [cx.file_of("src/club.ts")];
            let looped = link_files_by(cx, &files, &|site| Ok(Some(link(cx, site))));
            assert!(looped.links.is_empty());
            assert_eq!(looped.stopped[0].2, Stop::Outside(("symbol-linker", 24788)));
            assert!(link_files_by(cx, &files, &|_| Ok(None)).stopped.is_empty(), "no link, nothing to mark");
        });
    }

    #[test]
    fn only_a_bare_call_of_a_language_that_copies_texts_is_looked_for_in_the_includers() {
        let rows = [call("wash", 2, ""), call("kit.wash", 3, ""), call("rest", 4, r#""passed":"property""#), imported("sing", 5)];
        let play = list("functions", &[function("play", [1, 9], &list("calls", &rows))]);
        let stopped = |stated: &str| {
            with_run(Given::of(&link_api::Hooks::NONE, stated, &[("src/club.ts", &play)]), |cx| {
                let looped = link_files_by(cx, &[cx.file_of("src/club.ts")], &|_| Ok(None));
                looped.stopped.iter().map(|(_, call, stop)| (call.unwrap().number, *stop)).collect::<Vec<_>>()
            })
        };
        assert_eq!(stopped(r#""textualInclude":true"#), [(0, Stop::Outside(("symbol-linker", 24803)))]);
        assert_eq!(stopped(""), []);
    }

    /// A route with these fields; the line of every stop, and the call it is of.
    fn stops_of(stated: &str, fields: &str) -> Vec<(u32, Option<u32>)> {
        let fields = if fields.contains(r#""calls":[{"name""#) { fields.to_owned() } else { format!(r#"{fields},"calls":[]"#) };
        let route = format!(r#"{{"httpMethod":"GET","path":"/clubs","line":5,"kind":"api","middleware":[],{fields}}}"#);
        with_run(Given::of(&link_api::Hooks::NONE, stated, &[("src/club.ts", &list("routes", &[route]))]), |cx| {
            let looped = link_files(cx, &[cx.file_of("src/club.ts")]);
            assert!(looped.links.is_empty());
            let line = |stop| if let Stop::Outside((_, line)) = stop { line } else { 0 };
            looped.stopped.iter().map(|(_, call, stop)| (line(*stop), call.map(|call| call.number))).collect()
        })
    }

    #[test]
    fn a_route_stops_once_for_each_kind_of_link_it_would_make() {
        assert_eq!(stops_of("", r#""handler":null"#), []);
        assert_eq!(stops_of("", r#""handler":"list""#), [(526, None)]);
        assert_eq!(stops_of(r#""apiContract":true"#, r#""handler":"list""#), [(791, None)]);
        assert_eq!(stops_of("", r#""handler":null,"middlewareCalls":["signIn"]"#), [(800, None)]);
        assert_eq!(stops_of("", r#""handler":"list","middlewareCalls":["list"]"#), [(526, None)], "the handler itself is not its middleware");
        let from = |file: &str| format!(r#""handler":null,"inheritedMiddleware":[{{"file":"{file}","calls":["signIn"]}}]"#);
        assert_eq!(stops_of("", &from("src/club.ts")), [(809, None)]);
        assert_eq!(stops_of("", &from("src/other.ts")), [], "a file that is not analyzed");
        let own = format!(r#""handler":null,{}"#, calls("wash", 6, ""));
        assert_eq!(stops_of("", &own), [(8266, Some(0))]);
    }
}
