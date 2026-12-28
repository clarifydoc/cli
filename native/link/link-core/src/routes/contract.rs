//! The code that serves a row of a contract. The contract holds none, so its rows are joined by what the code says of itself:
//! a class that implements the interface of the contract, a route with the operation's name, a function with it.

use super::by_name::{code_contract_routes, code_handler_routes, loose_name, method_leaf_index, HandlerRoute};
use super::frontend::frontend_project_ids;
use super::paths::{is_joinable_route, normalize_route_path};
use super::twins::CodeTwins;
use crate::basics::limits::MAX_BASE_DEPTH;
use crate::basics::names::after_last;
use crate::scopes::leaf_of_name;
use crate::tables::bare_class_name;
use crate::{Cx, Link, LinkForm, Res, SymbolDef, TypeRef};
use js_regex::js_regex;
use link_api::{ByText, Text};
use link_shared::services::bases_of;
use link_shared::written::before_angles;
use link_shared::{file_name, only};
use model::{said, ClassInfo, Confidence, DataSourceInfoKind, FileId, RouteInfo, RouteInfoKind, SymbolLinkStrategy};

/// The names that the function behind a row can have.
struct Names<'m> {
    /// The operation's own, as the contract writes it.
    operation: Option<&'m str>,
    /// It with a small first letter, as Java writes it.
    lowered: Option<String>,
    /// Both, and those that the path gives where no route of the code serves it. The surer one first.
    candidates: Vec<String>,
}

impl Names<'_> {
    /// Whether the contract itself gives the name, not the path of the row alone.
    fn states(&self, name: &str) -> bool {
        self.operation == Some(name) || self.lowered.as_deref() == Some(name)
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The link of a row to the one function, method or route that serves it. There is none where several could.
    // port: src/core/symbol-linker.ts#specRouteHandlerLink@1c5f2ddf2281
    pub(crate) fn contract_link(self, file: FileId, route: &'m RouteInfo) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let texts = &run.texts;
        // The route of the code that serves the method and the path. Where there is one, only the operation's own name leads to
        // a function, and only to one of that file.
        let twin = self.code_twin_file(route);
        let verb = route.http_method.map_or("", |method| run.text(method)).to_lowercase();
        let contract = route.contract(model).map(|contract| contract.of(model));
        let names = self.names_of(route, &verb, twin.is_some());
        let link = |name: &str, target: (FileId, SymbolDef)| self.contract_route_link(file, route, texts.keep(name), target);

        // A class or a route that states the contract comes first: a function that only has the name can be a client.
        let service = contract.map(|contract| (after_last(run.text(contract.r#type), "."), run.text(contract.method))).filter(|(of, _)| !of.is_empty());
        if names.candidates.is_empty() {
            return Ok(None);
        }
        if let Some((service, method)) = service {
            let operations = self.caches.routes.operations.get_or_init(|| code_contract_routes(self));
            let key = texts.find(service).zip(texts.find(&method.to_lowercase()));
            let mut served = key.and_then(|key| operations.get(key)).into_iter().flatten().filter(|row| !self.never_serves(row.file));
            if let Some(row) = served.next() {
                let here = (row.file, SymbolDef::new(row.symbol, row.line, 0));
                return Ok(served.next().is_none().then(|| link(texts.get(row.symbol), here)));
            }
        }
        if let (Some((service, _)), Some(_)) = (service, names.operation) {
            for name in names.candidates.iter().take(2) {
                let methods = self.caches.routes.methods.get_or_init(|| method_leaf_index(self));
                let mut serving = Vec::new();
                for method in methods.get_text(texts, name).into_iter().flatten() {
                    let states_an_api = || run.states(run.language_of(method.file), |stated| stated.api_contract);
                    if self.never_serves(method.file) || states_an_api() {
                        continue;
                    }
                    if self.states_through(TypeRef { file: method.file, name: method.class }, service)? {
                        serving.push(method);
                    }
                }
                match serving[..] {
                    [] => {}
                    [method] => {
                        if let Some(def) = self.tables.symbols.get(method.file, method.symbol) {
                            return Ok(Some(link(name, (method.file, *def))));
                        }
                    }
                    // The source does not say which, and a function of the name is no better answer.
                    _ => return Ok(None),
                }
            }
        }
        if service.is_some() && run.states(run.language_of(file), |stated| stated.handler_by_service_tie) {
            return Ok(None);
        }
        // The contract that is made from the code names an operation after its handler.
        if let Some(operation) = names.operation.filter(|_| !verb.is_empty()) {
            let own_name = js_regex!(r"^[A-Za-z0-9]+$").test(operation);
            let name = if own_name { loose_name(operation) } else { operation.to_lowercase() };
            // A handler that is spelled otherwise counts only beside the contract: another service's is none of it.
            let beside = |row: &HandlerRoute| !row.loose || top_folder(run.path(row.file)) == top_folder(run.path(file));
            let is_meant = |row: &&HandlerRoute| !self.never_serves(row.file) && beside(row) && twin.is_none_or(|twin| row.file == twin);
            let mut served = self.handlers_of(&verb, &name).iter().filter(is_meant);
            if let Some(row) = served.next() {
                if served.next().is_some() {
                    return Ok(None);
                }
                let handler = row.handler.into();
                let def = self.tables.symbols.get(row.file, handler).copied().unwrap_or_else(|| SymbolDef::new(handler, row.line, 0));
                let same = leaf_of_name(run.text(row.handler)).to_lowercase() == operation.to_lowercase();
                let strategy = if same { SymbolLinkStrategy::SpecJoin } else { SymbolLinkStrategy::SpecJoinLoose };
                return Ok(Some(Link { strategy, ..link(operation, (row.file, def)) }));
            }
        }
        for name in &names.candidates {
            let Some(key) = texts.find(name) else { continue };
            let files = self.tables.class_name_index.get(key).into_iter().flatten().copied();
            let Some(target) = only(files.filter(|file| !self.never_serves(*file))) else { continue };
            if twin.is_some_and(|twin| twin != target) {
                continue;
            }
            // The name leads to a client or to a function of a page, so a weaker name does not stand in for it.
            if self.is_frontend_file(target) {
                return Ok(None);
            }
            let Some(def) = self.tables.symbols.get(target, key).copied() else { continue };
            if self.sends_request_to(target, def, run.text(route.path)) || (!names.states(name) && !self.serves_routes(target, def, file, name, &verb)) {
                continue;
            }
            return Ok(Some(link(name, (target, def))));
        }
        Ok(None)
    }

    /// The names of the row: `getUser` and `GetUser` of its operation, `getClubTypes` and `clubTypes` of `GET /club-types/{id}`.
    fn names_of(self, route: &RouteInfo, verb: &str, has_twin: bool) -> Names<'m> {
        let run = self.run;
        let named = |segment: &&str| !segment.is_empty() && !segment.contains(['{', ':', '}']);
        let last = run.text(route.path).split('/').rfind(named).unwrap_or("");
        let mut words = last.split(['-', '_']).filter(|word| !word.is_empty());
        let camel = words.next().map(|first| words.fold(first.to_owned(), |name, word| name + &capitalized(word)));
        let operation = match said(route.handler) {
            Some(handler) => Some(after_last(run.text(handler), ".")),
            None => route.contract(run.model()).map(|contract| run.text(contract.of(run.model()).method)),
        };
        let operation = operation.filter(|operation| !operation.is_empty());
        let lowered = operation.map(|operation| with_first(operation, |first| first.to_lowercase().collect()));
        let of_path = camel.filter(|_| !has_twin);
        let of_verb = of_path.as_ref().filter(|_| !verb.is_empty()).map(|camel| format!("{verb}{}", capitalized(camel)));
        let other_form = lowered.clone().filter(|lowered| operation != Some(lowered));
        let candidates = operation.map(str::to_owned).into_iter().chain(other_form).chain(of_verb).chain(of_path).collect();
        Names { operation, lowered, candidates }
    }

    /// The link that a row of a contract makes. It has no column: a document calls nothing.
    fn contract_route_link(self, file: FileId, route: &RouteInfo, name: Text, (target_file, def): (FileId, SymbolDef)) -> Link {
        let source = (file, self.route_symbol_name(route), route.line);
        let link = Link::between(source, name, (target_file, def.name, def.line).into()).by(SymbolLinkStrategy::SpecJoin);
        Link { confidence: Some(Confidence::Inferred), form: LinkForm::Made, ..link }
    }

    /// Whether the file never implements a row: a test, or a file of a language that only ever asks (`isSpecJoinExcluded`).
    fn never_serves(self, file: FileId) -> bool {
        let run = self.run;
        *self.caches.routes.excluded.of(run, file, || {
            js_regex!(r"(Test|Tests|Spec|IT)\.\w+$").test(run.path(file))
                || self.is_test_file(file)
                || run.states(run.language_of(file), |stated| stated.client_only)
        })
    }

    /// Whether the file is of a frontend: it asks for an endpoint and serves none (`isFrontendFile`).
    fn is_frontend_file(self, file: FileId) -> bool {
        self.caches.routes.frontends.get_or_init(|| frontend_project_ids(self.run)).contains(&self.run.analysis(file).project_id)
    }

    /// The file of the one route of the code that is what the row describes (`codeTwinFile`).
    fn code_twin_file(self, route: &RouteInfo) -> Option<FileId> {
        let (run, model) = (self.run, self.run.model());
        if !is_joinable_route(run, route) {
            return None;
        }
        let twins = self.caches.routes.twins.get_or_init(|| {
            let is_code = |file: FileId| !run.states(run.language_of(file), |stated| stated.api_contract) && !self.never_serves(file);
            let files = run.files().iter().filter(|analysis| is_code(analysis.file_path));
            let filed = files.flat_map(|analysis| analysis.routes.ids().map(|route| (analysis.file_path, route)));
            CodeTwins::of(run, filed.filter(|(_, route)| route.of(model).kind == RouteInfoKind::Api && is_joinable_route(run, route.of(model))))
        });
        only(twins.of_contract(run, route, true)).map(|(file, _)| file)
    }

    /// The routes of the code with the method and a handler of the name, both in small letters.
    fn handlers_of(self, verb: &str, name: &str) -> &'r [HandlerRoute] {
        let texts = &self.run.texts;
        let handlers = self.caches.routes.handlers.get_or_init(|| code_handler_routes(self.run));
        texts.find(verb).zip(texts.find(name)).and_then(|key| handlers.get(key)).map_or(&[], Vec::as_slice)
    }

    /// Whether the class, or one that it extends in the project, states the service of the contract: it implements the interface
    /// of the name, or a base that a generator made for the service.
    // port: src/core/symbol-linker.ts#statesThrough@fd058ad8034f
    fn states_through(self, class: TypeRef, service: &str) -> Res<bool> {
        let run = self.run;
        let mut class = class;
        for _ in 0..MAX_BASE_DEPTH {
            let info = self.class_info(class);
            if info.map_or(Ok(false), |info| self.states_service(class.file, info, service))? {
                return Ok(true);
            }
            let base = info.and_then(|info| info.extends).map(|base| bare_class_name(run.text(base)));
            let Some(name) = base.filter(|base| !base.is_empty()).and_then(|base| run.texts.find(base)) else { return Ok(false) };
            let entry = self.class_entry_for(self.tables.class_catalog.get(name), class.file, None);
            let Some(entry) = entry.filter(|entry| entry.count == 1) else { return Ok(false) };
            class = TypeRef { file: entry.file, name };
        }
        Ok(false)
    }

    fn states_service(self, file: FileId, class: &ClassInfo, service: &str) -> Res<bool> {
        let run = self.run;
        if class.implements.of(run.model()).iter().any(|base| after_last(before_angles(run.text(*base)), ".") == service) {
            return Ok(true);
        }
        let service_of = run.ask(run.language_of(file)).grpc_service_of()?;
        Ok(service_of.is_some_and(|service_of| service_of(class, run) == Some(service)))
    }

    /// Whether the function asks for the path itself: it calls the endpoint and does not serve it.
    // port: src/core/symbol-linker.ts#sendsRequestTo@323ab457a29a
    fn sends_request_to(self, file: FileId, def: SymbolDef, path: &str) -> bool {
        let run = self.run;
        let rows = run.analysis(file).data_sources.of(run.model());
        if rows.is_empty() {
            return false;
        }
        let path = normalize_route_path(path);
        let lines = def.line..=self.rest_of(def).end_line;
        let mut asked = rows.iter().filter(|row| row.kind == DataSourceInfoKind::ApiCall && lines.contains(&row.line)).filter_map(|row| said(row.target));
        asked.any(|target| normalize_route_path(run.text(target)) == path)
    }

    /// Whether the definition is code of a service. A name that the path alone gives joins nothing else: a model, a record or a
    /// client that a generator made has it too. The file declares a route, or the class of the method has a supertype that is
    /// named like the contract's file, or a route of the method names it as its handler.
    // port: src/core/symbol-linker.ts#servesRoutes@5d6f54d9531b
    fn serves_routes(self, file: FileId, def: SymbolDef, contract_file: FileId, name: &str, verb: &str) -> bool {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        if analysis.generated(model).is_some() {
            return false;
        }
        if analysis.routes.of(model).iter().any(|route| route.kind == RouteInfoKind::Api) {
            return true;
        }
        let symbol = run.texts.get(def.name);
        let owner = symbol.split_once('.').map(|(owner, _)| owner).filter(|owner| !owner.is_empty());
        let class = owner.and_then(|owner| analysis.classes.of(model).iter().find(|class| run.text(class.name) == owner));
        if class.is_some_and(|class| self.has_base_like(class, run.path(contract_file))) {
            return true;
        }
        if verb.is_empty() {
            return false;
        }
        let leaf = after_last(symbol, ".").to_lowercase();
        self.handlers_of(verb, &name.to_lowercase()).iter().any(|row| {
            if row.file == file {
                return true;
            }
            let parts: Vec<&str> = js_regex!("[.#:]+").split(run.text(row.handler), None).into_iter().flatten().collect();
            match parts[..] {
                [] | [_] => owner.is_none(),
                [.., of, own] => owner == Some(of) && own.to_lowercase() == leaf,
            }
        })
    }

    /// Whether a supertype of the class has the name of the file: `ClubUiApi` for `club-ui-api.jsight`.
    fn has_base_like(self, class: &ClassInfo, file: &str) -> bool {
        let run = self.run;
        let base = file_name(file);
        let stem = loose_name(base.rfind('.').map_or(base, |dot| &base[..dot]));
        let is_like = |base: &str| loose_name(after_last(before_angles(base), ".")) == stem;
        !stem.is_empty() && bases_of(class, run).any(is_like)
    }
}

/// The folder of a path that stands at the top; none for a file that stands there itself.
// port: src/core/symbol-linker.ts#topFolder@97b1760580f2
fn top_folder(path: &str) -> &str {
    path.split_once('/').map_or("", |(folder, _)| folder)
}

/// `name[0].toUpperCase() + name.slice(1)`.
fn capitalized(name: &str) -> String {
    with_first(name, |first| first.to_uppercase().collect())
}

/// The text with its first character changed. JavaScript changes the first half of a character that has two, which is itself.
fn with_first(text: &str, change: impl Fn(char) -> String) -> String {
    let mut rest = text.chars();
    match rest.next() {
        Some(first) if first.len_utf16() == 1 => change(first) + rest.as_str(),
        _ => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{asks, handler, link_of, operation, route, routes, with_project};
    use crate::tests::{class, classes, fields, method, named_functions};

    const CONTRACT: &str = "api/clubs-api.yaml";
    const CODE: &str = "api/Clubs.java";

    /// The link of the first row of the file, beside code.
    fn link_in(file: &str, row: String, code: &[(&str, &[String])]) -> String {
        let contract = [routes(&[row])];
        let files: Vec<_> = [(file, &contract[..])].into_iter().chain(code.iter().copied()).collect();
        with_project(&files, |cx| link_of(cx, file))
    }

    fn link(row: String, code: &[(&str, &[String])]) -> String {
        link_in(CONTRACT, row, code)
    }

    #[test]
    fn the_operation_names_the_one_function() {
        let code: &[(&str, &[String])] = &[(CODE, &[named_functions(&["getClub", "clubs"])])];
        let found = "getClub > api/Clubs.java#getClub:1 spec-join";
        assert_eq!(link(route("GET /x", 7, &handler("getClub")), code), found);
        assert_eq!(link(route("GET /x", 7, &handler("league.ClubPort.GetClub")), code), found, "Java writes it with a small letter");
        assert_eq!(link(route("GET /x", 7, &operation("", "getClub")), code), found);
        let handled = fields(&[&handler("getClub"), &operation("", "clubs")]);
        assert_eq!(link(route("GET /x", 7, &handled), code), found, "the handler before the operation");
        assert_eq!(link(route("GET /x", 7, &handler("getCar")), code), "none");
        assert_eq!(link(route("GET /x", 7, &handler("Clubs.")), code), "none", "a handler that ends without a name");
        assert_eq!(link(route("- /", 7, ""), code), "none", "a row without any name");
    }

    #[test]
    fn of_several_functions_none_is_meant() {
        let named = [named_functions(&["getClub"])];
        let row = || route("GET /x", 7, &handler("getClub"));
        assert_eq!(link(row(), &[(CODE, &named), ("api/Cars.java", &named)]), "none");
        for never in ["api/ClubsTest.java", "api/ClubsIT.java", "api/ClubsSpec.java", "api/Client.elm"] {
            assert_eq!(link(row(), &[(CODE, &named), (never, &named)]), "getClub > api/Clubs.java#getClub:1 spec-join", "{never}");
            assert_eq!(link(row(), &[(never, &named)]), "none", "{never}");
        }
    }

    #[test]
    fn the_path_names_a_function_where_the_code_serves_routes() {
        let row = |written| route(written, 7, "");
        let served = |name: &str| [named_functions(&[name]), routes(&[route("GET /cars", 9, "")])];
        let by_verb = "getClubTypes > api/Clubs.java#getClubTypes:1 spec-join";
        assert_eq!(link(row("GET /league/club-types/{id}"), &[(CODE, &served("getClubTypes"))]), by_verb);
        assert_eq!(link(row("GET /club_types/:id/"), &[(CODE, &served("getClubTypes"))]), by_verb);
        assert_eq!(link(row("GET /club-types"), &[(CODE, &served("clubTypes"))]), "clubTypes > api/Clubs.java#clubTypes:1 spec-join");
        assert_eq!(link(row("- /club-types"), &[(CODE, &served("clubTypes"))]), "clubTypes > api/Clubs.java#clubTypes:1 spec-join");
        assert_eq!(link(row("- /club-types"), &[(CODE, &served("getClubTypes"))]), "none", "without a method there is no verb");
        assert_eq!(link(row("GET /club-types"), &[(CODE, &[named_functions(&["getClubTypes"])])]), "none", "a model has such a name too");
        let generated = [named_functions(&["getClubTypes"]), routes(&[route("GET /cars", 9, "")]), r#""generated":true"#.to_owned()];
        assert_eq!(link(row("GET /club-types"), &[(CODE, &generated)]), "none", "what is made from the contract is a client");
    }

    #[test]
    fn a_supertype_named_like_the_contract_serves_it() {
        let holds = |more: &str| [classes(&[class("Impl", [1, 9], &[method("getClubs", 2)], more)])];
        let row = || route("GET /clubs", 7, "");
        let found = "getClubs > api/Clubs.java#Impl.getClubs:2 spec-join";
        assert_eq!(link(row(), &[(CODE, &holds(r#""implements":["league.ClubsApi<Club>"]"#))]), found);
        assert_eq!(link(row(), &[(CODE, &holds(r#""extends":"Clubs_Api""#))]), found);
        assert_eq!(link(row(), &[(CODE, &holds(r#""extends":"CarsApi""#))]), "none");
        assert_eq!(link_in("api/-.yaml", row(), &[(CODE, &holds(r#""extends":"<A>""#))]), "none", "a file without a name is like nothing");
    }

    #[test]
    fn a_route_of_the_verb_can_name_the_method_as_its_handler() {
        let impl_class = [classes(&[class("Impl", [1, 9], &[method("clubs", 2)], "")])];
        let plain = [named_functions(&["clubs"])];
        let link = |written: &str, code: &[String], named: &str| {
            let elsewhere = [routes(&[route(written, 3, &handler(named))])];
            link(route("GET /clubs", 7, ""), &[(CODE, code), ("api/Routes.java", &elsewhere)])
        };
        assert_eq!(link("GET /a", &impl_class, "Impl#Clubs"), "clubs > api/Clubs.java#Impl.clubs:2 spec-join");
        assert_eq!(link("GET /a", &impl_class, "league::Impl.clubs"), "clubs > api/Clubs.java#Impl.clubs:2 spec-join");
        assert_eq!(link("GET /a", &impl_class, "Other#clubs"), "none", "another class");
        assert_eq!(link("GET /a", &impl_class, "clubs"), "none", "a plain function");
        assert_eq!(link("POST /a", &impl_class, "Impl#clubs"), "none", "another method");
        assert_eq!(link("GET /a", &plain, "clubs"), "clubs > api/Clubs.java#clubs:1 spec-join");
        assert_eq!(link("GET /a", &plain, "Impl#clubs"), "none");
        assert_eq!(link("GET /a", &impl_class, "Impl#clu_bs"), "none", "a method that is only like it");
    }

    #[test]
    fn the_route_that_serves_the_row_says_the_file() {
        let row = |name: &str| route("GET /cars", 7, name);
        let twin = [named_functions(&["listCars", "getCars"]), routes(&[route("GET /api/cars", 9, "")])];
        let other = [named_functions(&["drive"])];
        let code: &[(&str, &[String])] = &[("api/Cars.java", &twin), (CODE, &other)];
        assert_eq!(link(row(&handler("listCars")), code), "listCars > api/Cars.java#listCars:1 spec-join");
        assert_eq!(link(row(&handler("drive")), code), "none", "a function of another file");
        assert_eq!(link(row(""), code), "none", "the path names nothing where a route serves it");
        let twice: &[(&str, &[String])] = &[("api/Cars.java", &twin), ("api/B.java", &[routes(&[route("GET /cars", 1, ""), route("GET /cars", 2, "")])])];
        assert_eq!(link(row(""), twice), "getCars > api/Cars.java#getCars:2 spec-join", "of two routes none is the one");
        let tested: &[(&str, &[String])] = &[("api/Cars.java", &twin), ("api/CarsTest.java", &[routes(&[route("GET /cars", 1, "")])])];
        assert_eq!(link(row(&handler("getCars")), tested), "getCars > api/Cars.java#getCars:2 spec-join", "a test serves nothing");
        let page = [routes(&[route("GET /cars", 1, "").replace(r#""api""#, r#""frontend""#)])];
        let shown: &[(&str, &[String])] = &[("web/Page.java", &page), (CODE, &[named_functions(&["getCar"])])];
        assert_eq!(link(row(&handler("getCar")), shown), "getCar > api/Clubs.java#getCar:1 spec-join", "a page serves nothing");
    }

    #[test]
    fn a_route_that_states_the_operation_serves_it() {
        let row = |of: &str| route("GET /x", 7, &operation(of, "ListClubs"));
        let stated = |line| route("POST /y", line, &fields(&[&operation("cup.ClubService", "listclubs"), &handler("serve")]));
        let code: &[(&str, &[String])] = &[(CODE, &[named_functions(&["listClubs"]), routes(&[stated(9)])])];
        let found = "route:POST /y > api/Clubs.java#route:POST /y:9 spec-join";
        assert_eq!(link(row("league.ClubService"), code), found);
        assert_eq!(link(row("CarService"), code), "listClubs > api/Clubs.java#listClubs:1 spec-join");
        assert_eq!(link(row("ClubService"), &[(CODE, &[named_functions(&["listClubs"]), routes(&[stated(9), stated(10)])])]), "none", "one of two");
        let tested: &[(&str, &[String])] = &[(CODE, &[routes(&[stated(9)])]), ("api/ClubsTest.java", &[routes(&[stated(3)])])];
        assert_eq!(link(row("ClubService"), tested), found);
    }

    #[test]
    fn a_class_of_the_service_serves_the_operation() {
        let row = || route("GET /x", 7, &operation("league.ClubService", "GetClub"));
        let holds = |name: &str, more: &str| class(name, [1, 9], &[method("getClub", 2)], more);
        let one = |more: &str| [classes(&[holds("Impl", more)]), named_functions(&["GetClub"])];
        let found = "getClub > api/Clubs.java#Impl.getClub:2 spec-join";
        assert_eq!(link(row(), &[(CODE, &one(r#""implements":["Other","cup.ClubService<Club>"]"#))]), found, "before a function of the name");
        assert_eq!(link(row(), &[(CODE, &one(r#""extends":"ClubServiceBase""#))]), found, "a base that a generator made");
        assert_eq!(link(row(), &[(CODE, &one(r#""implements":["CarService"]"#))]), "GetClub > api/Clubs.java#GetClub:1 spec-join");
        let copy = one(r#""extends":"ClubServiceBase""#);
        assert_eq!(link(row(), &[(CODE, &copy[..1]), ("api/ClubsTest.java", &copy)]), found, "a test does not serve");
        assert_eq!(link(row(), &[(CODE, &copy[..1]), ("api/other.yaml", &one(r#""implements":["ClubService"]"#))]), found, "nor does a contract");
        let base = class("Base", [20, 29], &[], r#""extends":"ClubServiceBase""#);
        let through = [classes(&[holds("Impl", r#""extends":"Base<Club>""#), base.clone()])];
        assert_eq!(link(row(), &[(CODE, &through)]), found, "through a base of the project");
        let round = [classes(&[holds("Impl", r#""extends":"Round""#), class("Round", [20, 29], &[], r#""extends":"Impl""#)])];
        assert_eq!(link(row(), &[(CODE, &round)]), "getClub > api/Clubs.java#Impl.getClub:2 spec-join", "by its name alone");
        let by_path = |own: &str| [classes(&[class("Impl", [1, 9], &[method(own, 2)], r#""extends":"ClubServiceBase""#)])];
        let named = || route("GET /cars", 7, &operation("ClubService", "drive"));
        assert_eq!(link(named(), &[(CODE, &by_path("getCars"))]), "getCars > api/Clubs.java#Impl.getCars:2 spec-join", "the second name");
        assert_eq!(link(named(), &[(CODE, &by_path("cars"))]), "none", "the third is too weak");
        let two =
            [classes(&[holds("Impl", r#""extends":"ClubServiceBase""#), holds("Other", r#""extends":"ClubServiceBase""#)]), named_functions(&["GetClub"])];
        assert_eq!(link(row(), &[(CODE, &two)]), "none", "one of two");
    }

    #[test]
    fn a_base_that_several_files_declare_is_not_known() {
        let row = || route("GET /x", 7, &operation("ClubService", "getClub"));
        let own = [classes(&[class("Impl", [1, 9], &[method("getClub", 2)], r#""extends":"Base""#)])];
        let base = |more: &str| [classes(&[class("Base", [1, 9], &[], more)])];
        let made = base(r#""extends":"ClubServiceBase""#);
        let link = |code: &[(&str, &[String])]| link_in("api/club.proto", row(), code);
        assert_eq!(link(&[(CODE, &own), ("api/Base.java", &made)]), "getClub > api/Clubs.java#Impl.getClub:2 spec-join");
        assert_eq!(link(&[(CODE, &own), ("api/Base.java", &made), ("cup/Base.java", &base(""))]), "none");
        assert_eq!(link(&[(CODE, &own)]), "none", "no file declares it");
    }

    #[test]
    fn some_contracts_are_served_by_a_class_of_the_service_alone() {
        let tied = |of: &str, more: &str| {
            let holds = [classes(&[class("Impl", [1, 9], &[method("getClub", 2)], more)])];
            link_in("api/club.proto", route("GET /x", 7, &operation(of, "getClub")), &[(CODE, &holds)])
        };
        let found = "getClub > api/Clubs.java#Impl.getClub:2 spec-join";
        assert_eq!(tied("ClubService", r#""extends":"ClubServiceBase""#), found);
        assert_eq!(tied("ClubService", ""), "none", "a method of the name is not one of the service");
        assert_eq!(tied("", ""), found, "a row without a service");
    }

    #[test]
    fn the_handler_of_a_route_has_the_name_of_the_operation() {
        let row = |name: &str| route("GET /x", 7, &handler(name));
        let serves = |written: &str, named: &str| routes(&[route(written, 9, &handler(named))]);
        let exact = "GetClub > api/Clubs.java#Cup#getClub:9 spec-join";
        assert_eq!(link(row("GetClub"), &[(CODE, &[serves("get /y", "Cup#getClub"), named_functions(&["GetClub"])])]), exact, "before a function");
        let defined = [serves("GET /y", "getClub"), named_functions(&["list", "getClub"])];
        assert_eq!(link(row("GetClub"), &[(CODE, &defined)]), "GetClub > api/Clubs.java#getClub:2 spec-join", "where the function is");
        let respelled = [serves("GET /y", "get_club")];
        assert_eq!(link(row("getClub"), &[(CODE, &respelled)]), "getClub > api/Clubs.java#get_club:9 spec-join-loose");
        assert_eq!(link(row("getClub"), &[("cup/Clubs.java", &respelled)]), "none", "a handler of another service");
        assert_eq!(link(row("getClub"), &[("Clubs.java", &respelled)]), "none", "no folder is not the folder of the contract");
        assert_eq!(link(row("get-club"), &[(CODE, &[serves("GET /y", "getClub")])]), "none", "an operation with separators is itself");
        assert_eq!(link(row("get_club"), &[(CODE, &respelled)]), "get_club > api/Clubs.java#get_club:9 spec-join");
        assert_eq!(link(row("getClub"), &[(CODE, &[serves("POST /y", "getClub")])]), "none");
        assert_eq!(link(row("getClub"), &[("api/ClubsTest.java", &[serves("GET /y", "getClub")])]), "none", "a test does not serve");
        assert_eq!(link(row("getClub"), &[(CODE, &[serves("GET /y", "getClub")]), ("cup/B.java", &[serves("GET /z", "getClub")])]), "none", "one of two");
        let twin = [serves("GET /x", "show"), named_functions(&["getClub"])];
        let code: &[(&str, &[String])] = &[(CODE, &twin), ("cup/B.java", &[serves("GET /z", "getClub")])];
        assert_eq!(link(row("getClub"), code), "getClub > api/Clubs.java#getClub:1 spec-join", "the route of the path is in another file");
    }

    #[test]
    fn a_client_does_not_serve_what_it_asks_for() {
        let row = || route("GET /clubs/{id}", 7, &handler("getClub"));
        let holds = |asked: String| [list_of(3), asked];
        let found = "getClub > api/Clubs.java#getClub:1 spec-join";
        assert_eq!(link(row(), &[(CODE, &holds(asks("https://cup.example/clubs/${id}?full=1", 2)))]), "none");
        assert_eq!(link(row(), &[(CODE, &holds(asks("/clubs/${id}", 4)))]), found, "behind the function");
        assert_eq!(link(row(), &[(CODE, &holds(asks("/cars/${id}", 2)))]), found, "another endpoint");
        assert_eq!(link(row(), &[(CODE, &holds(asks("", 2)))]), found);
        assert_eq!(link(row(), &[(CODE, &holds(asks("/clubs/1", 2).replace("api-call", "database")))]), found, "no request");
    }

    fn list_of(end: u32) -> String {
        crate::tests::list("functions", &[crate::tests::function("getClub", [1, end], "")])
    }

    #[test]
    fn a_function_of_a_frontend_is_a_client_and_no_weaker_name_stands_in_for_it() {
        let row = || route("GET /clubs", 7, &handler("GetClub"));
        let page = [named_functions(&["GetClub"]), routes(&[route("GET /", 1, "").replace(r#""api""#, r#""frontend""#)])];
        let code = [named_functions(&["getClub"])];
        assert_eq!(link(row(), &[("web/Page.java", &page), (CODE, &code)]), "none");
        assert_eq!(link(row(), &[(CODE, &code)]), "getClub > api/Clubs.java#getClub:1 spec-join");
    }

    #[test]
    fn the_first_letter_alone_changes() {
        assert_eq!(capitalized("clubTypes"), "ClubTypes");
        assert_eq!(capitalized("ßa"), "SSa");
        assert_eq!(capitalized("𐐨a"), "𐐨a", "half of it is no letter");
        assert_eq!(capitalized(""), "");
        assert_eq!(top_folder("api/two/club.yaml"), "api");
        assert_eq!(top_folder("club.yaml"), "");
    }
}
