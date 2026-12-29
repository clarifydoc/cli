//! What follows the linker: the resolvers of the languages, whose links are folded behind its own
//! (`src/extractors/dispatch/index.ts`). Core knows no resolver by name. It says which of them run and in which order, gives
//! each the files of its languages, and writes on each link whose it is.

mod members;

use crate::{Cx, Hit, Link, Made, Res, Stop, Tail, APPENDED};
use link_shared::dispatch::{DispatchCx, DispatchLink, Members, Resolver, SeenFiles, Spot};
use members::LinkerMembers;
use model::{FileId, Language, SymbolLinkStrategy};
use std::cell::RefCell;
use std::rc::Rc;

/// The resolvers over one run. A table is made when a resolver first asks for it, and stays for the others.
pub struct Dispatch<'r, 'm> {
    cx: Cx<'r, 'm>,
    resolvers: &'static [Resolver],
    members: Rc<dyn Members<'m> + 'r>,
    dropped_routes: Rc<link_api::NumberSet<(FileId, u32)>>,
    /// The files that the resolvers see, one entry for each list of languages.
    seen: RefCell<Vec<(&'static [Language], Rc<SeenFiles<'r, 'm>>)>>,
}

impl<'r, 'm> Dispatch<'r, 'm> {
    /// `dropped_routes` are the routes that nothing registers, as [`Tail::dropped_routes`] has them.
    pub fn new(cx: Cx<'r, 'm>, resolvers: &'static [Resolver], dropped_routes: &[(FileId, u32)]) -> Self {
        let dropped_routes = Rc::new(dropped_routes.iter().copied().collect());
        Dispatch { cx, resolvers, members: Rc::new(LinkerMembers(cx)), dropped_routes, seen: RefCell::default() }
    }

    /// The resolvers that run for these files, in the order in which they run. One needs a file that loads a plugin that has
    /// it, and a file that it sees.
    // port: src/extractors/dispatch/index.ts#resolveProjectDispatch@42f2fc15d7f5
    pub fn running(&self) -> Vec<&'static Resolver> {
        let has_any = |languages: &[Language]| self.cx.run.files().iter().any(|file| languages.contains(&file.language));
        let mut running: Vec<_> = self.resolvers.iter().filter(|own| has_any(own.loaded_with) && has_any(own.languages)).collect();
        running.sort_by_key(|resolver| resolver.priority);
        running
    }

    /// The links of a resolver, in its order, as it gives them. Any may be asked, in any order and more than once.
    pub fn ask(&self, resolver: &'static Resolver) -> Res<Vec<DispatchLink>> {
        let (members, dropped_routes) = (Rc::clone(&self.members), Rc::clone(&self.dropped_routes));
        (resolver.resolve)(&DispatchCx { run: self.cx.run, seen: self.seen_by(resolver.languages), members, dropped_routes })
    }

    fn seen_by(&self, languages: &'static [Language]) -> Rc<SeenFiles<'r, 'm>> {
        let mut seen = self.seen.borrow_mut();
        if let Some((_, files)) = seen.iter().find(|(known, _)| *known == languages) {
            return Rc::clone(files);
        }
        let files = Rc::new(SeenFiles::new(self.cx.run, languages));
        seen.push((languages, Rc::clone(&files)));
        files
    }

    /// The links of these resolvers as the linker keeps them, one behind the other. A link from production to a test is none:
    /// a test that listens to an event is no reader of what production sends.
    // port: src/extractors/dispatch/index.ts#dropProductionToTestLinks@cd103b5acb1c
    pub fn stamped(&self, heard: Vec<(&'static Resolver, Vec<DispatchLink>)>) -> Vec<Link> {
        let is_kept = |link: &DispatchLink| self.cx.is_test_file(link.source.file) || !self.cx.is_test_file(link.target.file);
        let of_one = |(resolver, links): (&'static Resolver, Vec<DispatchLink>)| links.into_iter().map(move |link| (resolver, link));
        heard.into_iter().flat_map(of_one).filter(|(_, link)| is_kept(link)).map(|(resolver, link)| self.link(resolver, link)).collect()
    }

    /// The link of a resolver as the linker keeps it. It is a dispatch unless it says itself what it is.
    pub fn link(&self, resolver: &'static Resolver, link: DispatchLink) -> Link {
        let made = Link::between(link.source, link.call_name, link.target.into()).by(SymbolLinkStrategy::DispatchOf(resolver.strategy));
        let (via_type, via_type_file) = link.via_type.unzip();
        Link {
            relation: link.relation.unwrap_or(made.relation),
            confidence: Some(link.confidence),
            resolved_by_text: link.by_text,
            via_type,
            via_type_file: via_type_file.flatten(),
            via_usage: link.via_usage.map(|usages| self.cx.caches.calls.keep_usages(usages.into())),
            ..made
        }
    }
}

impl From<Spot> for Hit {
    fn from(Spot { file, symbol, line }: Spot) -> Self {
        Hit { file, symbol, line }
    }
}

/// Asks every resolver that runs, folds the links behind those of the tail and says how many they were, repeats and all. The
/// first one that stops ends it and is named: what the tail then holds is no answer.
pub fn link_dispatch(tail: &mut Tail, resolvers: &'static [Resolver]) -> Result<usize, (&'static str, Stop)> {
    let dispatch = Dispatch::new(tail.cx, resolvers, &tail.dropped_routes);
    let ask = |resolver: &'static Resolver| dispatch.ask(resolver).map(|links| (resolver, links)).map_err(|stop| (resolver.id, stop));
    let heard = dispatch.running().into_iter().map(ask).collect::<Result<Vec<_>, _>>()?;
    tail.pending = dispatch.stamped(heard).into_iter().map(|link| Made { link, call: None }).collect();
    let found = tail.pending.len();
    (APPENDED.run)(tail).map_err(|stop| (APPENDED.part, stop))?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::Building;
    use crate::tests::{with_facts, with_run, Given, NO_FACTS};
    use crate::Links;
    use link_api::Run;
    use link_shared::dispatch::{Owner, Usage};
    use model::{Confidence, Str, SymbolLinkRelation};

    const GO: &[Language] = &[Language::Go];
    const PAGES: &[Language] = &[Language::Go, Language::Html];

    const STOP: Stop = Stop::Outside(("event-bus", 1));

    static RESOLVERS: &[Resolver] = &[
        Resolver::new("subject", Owner::alone(GO), PAGES, 20, files_seen),
        Resolver::new("renders", Owner { of: GO, loaded_with: &[Language::Html] }, GO, 10, |_| Ok(Vec::new())),
        Resolver::new("event-bus", Owner::alone(GO), GO, 10, |_| Err(STOP)),
    ];

    /// A link from each file that the resolver sees to itself.
    fn files_seen(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
        let at = |file: FileId| Spot { file, symbol: cx.run.texts.keep(cx.run.path(file)), line: 1 };
        let link = |file: FileId| DispatchLink::between(at(file), cx.run.texts.keep("kick"), at(file), Confidence::Inferred);
        Ok(cx.files().map(|file| link(file.file_path)).collect())
    }

    fn asked<T>(files: &[(&str, &str)], ask: impl FnOnce(Dispatch) -> T) -> T {
        let file = |(path, language): &(&str, &str)| format!(r#"{{"filePath":"{path}","language":"{language}"}}"#);
        let files: Vec<String> = files.iter().map(file).collect();
        with_facts(&format!("[{}]", files.join(",")), NO_FACTS, |run: &Run| ask(Dispatch::new(Building::make(run, &mut ()).cx(), RESOLVERS, &[])))
    }

    #[test]
    fn a_resolver_runs_with_a_file_that_loads_it_and_one_that_it_sees() {
        let ids = |files: &[(&str, &str)]| asked(files, |dispatch| dispatch.running().iter().map(|resolver| resolver.id).collect::<Vec<_>>());
        assert_eq!(ids(&[("club.go", "go"), ("club.html", "html")]), ["renders", "event-bus", "subject"], "by priority, equal ones in their order");
        assert_eq!(ids(&[("club.go", "go")]), ["event-bus", "subject"]);
        assert_eq!(ids(&[("club.html", "html")]), [""; 0], "it sees the page, and nothing loads it");
    }

    #[test]
    fn a_resolver_sees_the_files_of_its_languages() {
        asked(&[("club.html", "html"), ("club.py", "python"), ("club.go", "go")], |dispatch| {
            let links = dispatch.ask(&RESOLVERS[0]).unwrap();
            assert_eq!(links.iter().map(|link| dispatch.cx.run.path(link.source.file)).collect::<Vec<_>>(), ["club.html", "club.go"]);
            assert!(Rc::ptr_eq(&dispatch.seen_by(PAGES), &dispatch.seen_by(PAGES)), "one table for the resolvers of the same languages");
            assert_eq!(dispatch.ask(&RESOLVERS[2]), Err(STOP));
        });
    }

    #[test]
    fn a_link_has_the_strategy_of_its_resolver_and_leads_from_no_production_to_a_test() {
        asked(&[("club.go", "go"), ("club.test.go", "go")], |dispatch| {
            let (run, resolver) = (dispatch.cx.run, &RESOLVERS[0]);
            let at = |path: &str| Spot { file: run.file(path).unwrap(), symbol: run.texts.keep("play"), line: 3 };
            let link = |from, to| DispatchLink::between(at(from), run.texts.keep("kick"), at(to), Confidence::Ambiguous);
            let pairs = [("club.go", "club.go"), ("club.go", "club.test.go"), ("club.test.go", "club.go"), ("club.test.go", "club.test.go")];
            let made = dispatch.stamped(vec![(resolver, pairs.map(|(from, to)| link(from, to)).into())]);
            let ends: Vec<_> = made.iter().map(|link| (run.path(link.source_file), run.path(link.target_file))).collect();
            assert_eq!(ends, [pairs[0], pairs[2], pairs[3]]);
            assert_eq!((made[0].strategy, made[0].relation), (SymbolLinkStrategy::DispatchOf(Str::of_resolver("subject")), SymbolLinkRelation::Dispatch));
            assert_eq!((made[0].confidence, made[0].source_line, made[0].via_usage), (Some(Confidence::Ambiguous), 3, None));

            let usage = Usage { file: at("club.go").file, line: 7, through: Vec::new() };
            let club = run.texts.keep("Club");
            let said = DispatchLink {
                relation: Some(SymbolLinkRelation::Reference),
                by_text: true,
                via_type: Some((club, None)),
                via_usage: Some(vec![usage.clone()]),
                ..link("club.go", "club.go")
            };
            let made = dispatch.link(resolver, said);
            assert_eq!((made.relation, made.resolved_by_text, made.via_type, made.via_type_file), (SymbolLinkRelation::Reference, true, Some(club), None));
            assert_eq!(*dispatch.cx.caches.calls.usages_of(made.via_usage.unwrap()), [usage]);
        });
    }

    #[test]
    fn the_first_resolver_that_stops_is_named() {
        with_run(Given { files: &[("club.go", "")], ..Given::default() }, |cx| {
            let mut tail = Tail::new(cx, Links::default());
            assert_eq!(link_dispatch(&mut tail, RESOLVERS), Err(("event-bus", STOP)));
            assert_eq!(link_dispatch(&mut tail, &RESOLVERS[..1]), Ok(1));
            assert_eq!(link_dispatch(&mut tail, &RESOLVERS[..1]), Ok(1), "a repeat counts");
            assert_eq!(tail.links.len(), 1, "and is no other link");
        });
    }

    #[test]
    fn a_dropped_route_is_not_shown() {
        let route = |line: u32| format!(r#"{{"path":"/clubs","httpMethod":"GET","kind":"api","handler":null,"calls":[],"middleware":[],"line":{line}}}"#);
        let routes = format!(r#""routes":[{},{}]"#, route(1), route(2));
        with_run(Given { files: &[("club.go", &routes)], ..Given::default() }, |cx| {
            let file = cx.run.file("club.go").unwrap();
            let lines = |dropped: &[(FileId, u32)]| {
                let dispatch = Dispatch::new(cx, RESOLVERS, dropped);
                let members = Rc::clone(&dispatch.members);
                let cx = DispatchCx { run: cx.run, seen: dispatch.seen_by(GO), members, dropped_routes: Rc::clone(&dispatch.dropped_routes) };
                let lines = cx.routes_of(file).map(|route| route.line).collect::<Vec<_>>();
                lines
            };
            assert_eq!((lines(&[]), lines(&[(file, 0)])), (vec![1, 2], vec![2]));
        });
    }
}
