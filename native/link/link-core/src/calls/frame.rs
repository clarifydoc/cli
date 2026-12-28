//! The loop over the files: every call of a function, a method, a route and a data source is asked about once, and makes its
//! link. The steps after it work on the lists it leaves.

use super::route::RouteLinks;
use super::{CallRef, Made};
use crate::{Cx, Link, Res, Site, Stop};
use link_api::Text;
use model::recording::Caller;
use model::{said, CallInfo, FileAnalysis, FileId, List, RouteInfo, RouteInfoKind, Str};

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
    link_files_by(cx, order, &|site| cx.resolve_call_to_definition(site)).0
}

/// How long the lists of the run are when the calls of a file begin.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FileStart {
    pub file: FileId,
    pub links: usize,
    pub extra: usize,
    pub attribute_writes: usize,
}

/// The same with the question handed in, for the tests: they say what a call means. It also says what each file added.
pub(crate) fn link_files_by<'m>(cx: Cx<'_, 'm>, order: &[FileId], resolve: Resolve<'_, 'm>) -> (Looped, Vec<FileStart>) {
    let calls = &cx.caches.calls;
    if cx.run.facts().wants.is_some_and(|wants| wants.attribute_writes == Some(true)) {
        calls.attribute_writes.borrow_mut().get_or_insert_default();
    }
    let mut walk = Walk { cx, resolve, looped: Looped::default() };
    let mut starts = Vec::with_capacity(order.len());
    for &file in order {
        let attribute_writes = calls.attribute_writes.borrow().as_ref().map_or(0, Vec::len);
        starts.push(FileStart { file, links: walk.looped.links.len(), extra: calls.extra.borrow().len(), attribute_writes });
        walk.file(file);
    }
    (Looped { extra: calls.extra.take(), ..walk.looped }, starts)
}

/// What a call means, asked by who links it.
pub(crate) type Resolve<'f, 'm> = &'f dyn Fn(Site<'m>) -> Res<Option<Link>>;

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
                self.keep(file, Some(call), |walk| walk.resolve_own_call(site, call));
            }
        }
    }

    /// The calls of a function: `linkCall` for each.
    fn calls(&mut self, file: FileId, caller: Caller, symbol: Text, calls: List<CallInfo>) {
        for (call, row) in rows(file, caller, calls) {
            let site = Site::new(file, symbol, row.of(self.cx.run.model()), false);
            self.keep_all(file, Some(call), |walk| walk.link_call(site, call));
        }
    }

    /// The link of a call in a function, and those that stand behind it: of the calls in the text of a macro, or where it has
    /// none, to the files that copy the text.
    fn link_call(&self, site: Site<'m>, call: CallRef) -> Res<(Option<Link>, Vec<Link>)> {
        let Some(link) = self.resolve_own_call(site, call)? else { return Ok((None, self.cx.included_by_links(site)?)) };
        // The text of a macro is asked for by the link that the rules made, before the call says anything of it.
        let beside = self.cx.macro_body_links(site, &link, self.resolve)?;
        let said = site.call.link_as(self.cx.run.model());
        Ok((Some(said.map_or(link, |said| link.stamped(said.of(self.cx.run.model())))), beside))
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

    /// Keeps the links of the question, or why there are none.
    fn keep<L: IntoIterator<Item = Link>>(&mut self, file: FileId, call: Option<CallRef>, ask: impl FnOnce(&Self) -> Res<L>) {
        self.keep_all(file, call, |walk| Ok((ask(walk)?, Vec::new())));
    }

    /// The same with links behind them, of which none is made for the row itself. A question that stops may have added links
    /// beside its own and writes of members: they go, since whoever asks it again adds them again.
    fn keep_all<L: IntoIterator<Item = Link>>(&mut self, file: FileId, call: Option<CallRef>, ask: impl FnOnce(&Self) -> Res<(L, Vec<Link>)>) {
        let calls = &self.cx.caches.calls;
        let extra = calls.extra.borrow().len();
        let written = calls.attribute_writes.borrow().as_ref().map(Vec::len);
        match ask(self) {
            Ok((links, beside)) => {
                self.looped.links.extend(links.into_iter().map(|link| Made { link, call }));
                self.looped.links.extend(beside.into_iter().map(|link| Made { link, call: None }));
            }
            Err(stop) => {
                calls.extra.borrow_mut().truncate(extra);
                if let (Some(writes), Some(before)) = (&mut *calls.attribute_writes.borrow_mut(), written) {
                    writes.truncate(before);
                }
                self.looped.stopped.push((file, call, stop));
            }
        }
        debug_assert!(calls.nothing_is_open(), "a question of {call:?} left a guard");
    }

    /// A route's links: to its handler, to what its class overrides of it, to the implementation of its contract, to its
    /// middleware, and what it calls itself. The handler of a contract is the name of an operation and no symbol of the project.
    fn route(&mut self, file: FileId, analysis: &'m FileAnalysis, at: u32, route: &'m RouteInfo) {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let links = RouteLinks { cx, resolve: self.resolve, file, route, symbol: cx.route_symbol_name(route) };
        let of_contract = run.states(analysis.language, |stated| stated.api_contract);
        if let Some(handler) = said(route.handler).filter(|_| !of_contract).map(Text::from) {
            self.keep(file, None, |_| links.handler_links(handler));
            if let Some(owner) = said(route.owner) {
                self.keep(file, None, |_| links.owner_override_links(owner.into(), handler));
            }
        }
        if of_contract && route.kind == RouteInfoKind::Api {
            self.keep(file, None, |_| cx.contract_link(file, route));
        }
        let others = |names: List<Str>| names.of(model).iter().filter(|name| Some(**name) != route.handler).map(|name| Text::from(*name));
        for name in others(route.middleware_calls.unwrap_or_default()) {
            self.keep(file, None, |_| links.middleware_link(file, name, true));
        }
        // What a route inherits from where it is mounted is named in the file of the mount, and means what it means there.
        for mount in route.inherited_middleware(model).unwrap_or_default().of(model) {
            let Some(mounted) = run.file(run.text(mount.file)) else { continue };
            for name in others(mount.calls) {
                self.keep(file, None, |_| Ok(links.middleware_link(mounted, name, false)?.map(|link| Link { source_file: file, ..link })));
            }
        }
        self.route_calls(file, at, route);
    }

    /// What the route calls itself. Its body is written inside a function, whose fields, parameters and locals it sees: its calls
    /// mean what they mean there, and are the route's.
    fn route_calls(&mut self, file: FileId, at: u32, route: &'m RouteInfo) {
        if route.calls.is_empty() {
            return;
        }
        let symbol = self.cx.route_symbol_name(route);
        let scope = self.cx.callable_at_line(file, route.line);
        for (call, row) in rows(file, Caller::Route(at), route.calls) {
            let site = Site::new(file, scope.unwrap_or(symbol), row.of(self.cx.run.model()), false);
            self.keep(file, Some(call), |walk| {
                Ok(walk.resolve_own_call(site, call)?.map(|link| Link { source_symbol: scope.map_or(link.source_symbol, |_| symbol), ..link }))
            });
        }
    }
}

/// The calls of a caller, each with its place.
fn rows(file: FileId, caller: Caller, calls: List<CallInfo>) -> impl Iterator<Item = (CallRef, model::Id<CallInfo>)> {
    (0..).zip(calls.ids()).map(move |(number, row)| (CallRef { file, caller, number }, row))
}

impl<'m> Cx<'_, 'm> {
    /// The caller that the links of a route have: `route:GET /clubs`. The function that registers it stands behind, where one is
    /// stated: two of them in one file can declare the same path.
    // port: src/core/route-symbol.ts#routeSymbolName@21c6ca44bfe4
    pub(crate) fn route_symbol_name(self, route: &RouteInfo) -> Text {
        let run = self.run;
        let method = route.http_method.map_or("USE", |method| run.text(method));
        let mut symbol = format!("route:{method} {}", run.text(route.path));
        if let Some(registrar) = said(route.registrar(run.model())) {
            symbol += &format!(" @{}", run.text(registrar));
        }
        run.texts.keep(&symbol)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::calls::{guards, AttributeWrite};
    use crate::tests::{call, class, function, functions, list, stop, with_run, Given};
    use model::{Confidence, SymbolLinkRelation, SymbolLinkStrategy};

    /// Not `internal`, so that no macro is asked for behind the link.
    const IMPORTED: &str = r#""kind":"cross-file""#;

    fn link_files_by<'m>(cx: Cx<'_, 'm>, order: &[FileId], resolve: Resolve<'_, 'm>) -> Looped {
        super::link_files_by(cx, order, resolve).0
    }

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
        let club = [functions(&[play]), list("classes", &[of_class]), list("dataSources", &[source])].join(",");
        let garage = functions(&[function("park", [1, 9], &list("calls", &[imported("wash", 2)]))]);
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
        let play = functions(&[function("play", [1, 9], &list("calls", &rows))]);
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
    fn a_call_says_what_its_link_is() {
        let typed = imported("wash", 2).replace(IMPORTED, &format!(r#"{IMPORTED},"linkAs":{{"relation":"reference"}}"#));
        let play = functions(&[function("play", [1, 9], &list("calls", &[typed]))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let files = [cx.file_of("src/club.ts")];
            let looped = link_files_by(cx, &files, &|site| Ok(Some(link(cx, site))));
            let [made] = looped.links[..] else { panic!("one link") };
            assert_eq!((made.link.strategy, made.link.relation), (SymbolLinkStrategy::ClassName, SymbolLinkRelation::Reference));
            assert!(link_files_by(cx, &files, &|_| Ok(None)).stopped.is_empty(), "no link, nothing to mark");
        });
    }

    /// The links that a route on line 5 with these fields has, as `<caller's file> <file> <name asked for> <strategy>`. Every name
    /// but `none` has a link into the second file, and the asked names of one letter stop.
    fn links_of(stated: &str, fields: &str) -> (Vec<String>, Vec<u32>) {
        let route = format!(r#"{{"httpMethod":"GET","path":"/clubs","line":5,"kind":"api","middleware":[],{fields}}}"#);
        let holds = [list("routes", &[route]), list("classes", &[class("Club", [2, 40], &[], "")])].join(",");
        let files = [("src/club.ts", holds.as_str()), ("src/app.ts", "")];
        with_run(Given::of(&link_api::Hooks::NONE, stated, &files), |cx| {
            let texts = &cx.run.texts;
            let looped = link_files_by(cx, &[cx.file_of("src/club.ts")], &|site| {
                let made = cx.call_link(site, (cx.file_of("src/app.ts"), site.name, 7), Confidence::Extracted, SymbolLinkStrategy::ClassName);
                match texts.get(site.name) {
                    "none" => Ok(None),
                    name if name.len() == 1 => stop(name.as_bytes()[0].into()),
                    _ => Ok(Some(made)),
                }
            });
            let row = |made: &Made| {
                let link = made.link;
                assert_eq!((texts.get(link.source_symbol), link.source_line), ("route:GET /clubs", 5 + u32::from(made.call.is_some())));
                format!("{} {} {} {:?}", cx.run.path(link.source_file), cx.run.path(link.target_file), texts.get(link.call_name), link.strategy)
            };
            let line = |stop| if let Stop::Outside((_, line)) = stop { line } else { 0 };
            (looped.links.iter().map(row).collect(), looped.stopped.iter().map(|(_, _, stop)| line(*stop)).collect())
        })
    }

    #[test]
    fn a_route_has_its_links_in_the_order_of_what_runs() {
        let mounts = r#""inheritedMiddleware":[{"file":"src/app.ts","calls":["log","list","none"]},{"file":"src/gone.ts","calls":["log"]}]"#;
        let own = r#""middlewareCalls":["signIn","list","none","check"]"#;
        let calls = list("calls", &[imported("wash", 6)]);
        let to = |file, name: &str| format!("{file} src/app.ts {name} ClassName");
        let of_route = |name| to("src/club.ts", name);
        let body = "src/club.ts src/club.ts Club RouteOverride".to_owned();
        let all = [r#""handler":"list","owner":"Club""#, own, mounts, &calls].join(",");
        let links = [of_route("list"), body, of_route("signIn"), of_route("check"), of_route("log"), of_route("wash")];
        assert_eq!(links_of("", &all), (links.to_vec(), vec![]), "the handler is not its own middleware, and a mount that is not analyzed has none");
        assert_eq!(links_of("", r#""handler":null,"owner":"Club","calls":[]"#), (vec![], vec![]));
        assert_eq!(links_of("", r#""handler":"","owner":"Club","calls":[]"#), (vec![], vec![]), "an empty handler is none");
    }

    #[test]
    fn a_link_of_a_route_that_stops_leaves_the_others() {
        let mount = r#""inheritedMiddleware":[{"file":"src/app.ts","calls":["c","log"]}]"#;
        let (links, stopped) = links_of("", &format!(r#""handler":"a","middlewareCalls":["b","check"],{mount},"calls":[]"#));
        assert_eq!((links.len(), stopped), (2, vec![97, 98, 99]));
    }

    #[test]
    fn the_handler_of_a_contract_is_no_symbol_of_the_project() {
        let contract = r#""apiContract":true"#;
        assert_eq!(links_of(contract, r#""handler":"list","owner":"Club","calls":[]"#), (vec![], vec![]));
        assert_eq!(links_of(contract, r#""kind":"frontend","handler":"list","calls":[]"#), (vec![], vec![]));
    }

    #[test]
    fn a_route_calls_from_the_function_it_is_written_in() {
        let route = |line: u32, fields: &str| {
            let calls = list("calls", &[imported("wash", line + 1)]);
            format!(r#"{{"path":"/clubs","line":{line},"kind":"api","handler":null,"middleware":[],{fields},{calls}}}"#)
        };
        let routes =
            [route(5, r#""httpMethod":"GET""#), route(20, r#""httpMethod":null,"registrar":"Club.open""#), route(20, r#""httpMethod":"","registrar":"""#)];
        let holds = [functions(&[function("open", [2, 9], "")]), list("routes", &routes)].join(",");
        with_run(Given { files: &[("src/club.ts", &holds)], ..Given::default() }, |cx| {
            let asked = std::cell::RefCell::new(Vec::new());
            let looped = link_files_by(cx, &[cx.file_of("src/club.ts")], &|site| {
                asked.borrow_mut().push(cx.run.texts.get(site.symbol).to_owned());
                cx.caches.calls.extra.borrow_mut().push(Made { link: link(cx, site), call: None });
                Ok(Some(link(cx, site)))
            });
            assert_eq!(asked.take(), ["open", "route:USE /clubs @Club.open", "route: /clubs"]);
            assert_eq!(written(cx, &looped.links), ["route:GET /clubs>wash", "route:USE /clubs @Club.open>wash", "route: /clubs>wash"]);
            assert_eq!(written(cx, &looped.extra)[0], "open>wash", "what the call adds beside its link is that function's");
            let callers = looped.links.iter().map(|made| made.call.unwrap().caller);
            assert_eq!(callers.collect::<Vec<_>>(), [Caller::Route(0), Caller::Route(1), Caller::Route(2)]);
        });
    }
}
