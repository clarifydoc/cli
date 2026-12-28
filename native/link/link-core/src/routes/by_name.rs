//! What serves an operation by the name that the contract gives it.

use crate::basics::names::{after_last, before_last};
use crate::Cx;
use link_api::{NumberTable, Run, Text};
use model::{FileAnalysis, FileId, RouteInfo, RouteInfoKind, Str};
use std::iter::once;

/// The routes of the code by their method and the name of their handler, both in small letters.
pub(super) type HandlerRoutes = NumberTable<(Text, Text), Vec<HandlerRoute>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct HandlerRoute {
    pub file: FileId,
    pub handler: Str,
    pub line: u32,
    /// Found by the name without its separators, which the handler is not written with: `get_club` for `getclub`.
    pub loose: bool,
}

/// The routes of the code that declare which operation of a contract they serve, by its type and its name in small letters.
pub(super) type ServedOperations = NumberTable<(Text, Text), Vec<ServedOperation>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ServedOperation {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
}

/// The methods of classes by their own name.
pub(super) type MethodLeaves = NumberTable<Text, Vec<MethodLeaf>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct MethodLeaf {
    pub file: FileId,
    pub symbol: Text,
    pub class: Text,
}

/// A name without its separators in small letters: `getClub`, `get_club` and `GetClub` are one.
// port: src/core/symbol-linker.ts#looseName@7f45a24759ae
pub(super) fn loose_name(name: &str) -> String {
    name.chars().filter(char::is_ascii_alphanumeric).map(|letter| letter.to_ascii_lowercase()).collect()
}

/// The own name of a handler: `list` of `ClubController#list`, `clubs.list` and `Clubs::list`.
pub(super) fn handler_leaf(handler: &str) -> &str {
    handler.rsplit(['.', '#', ':']).next().unwrap_or("")
}

/// The rows of an API that the code declares: a contract states them and serves none.
fn code_api_routes<'r, 'm: 'r>(run: &'r Run<'m>) -> impl Iterator<Item = (&'m FileAnalysis, &'m RouteInfo)> + 'r {
    let model = run.model();
    let code = run.files().iter().filter(|analysis| !run.states(analysis.language, |stated| stated.api_contract));
    code.flat_map(move |analysis| analysis.routes.of(model).iter().map(move |route| (analysis, route))).filter(|(_, route)| route.kind == RouteInfoKind::Api)
}

// port: src/core/symbol-linker.ts#codeHandlerRoutes@211f739aa74b
pub(super) fn code_handler_routes(run: &Run) -> HandlerRoutes {
    let mut routes = HandlerRoutes::default();
    for (analysis, route) in code_api_routes(run) {
        let (Some(handler), Some(method)) = (model::said(route.handler), model::said(route.http_method)) else { continue };
        let method = run.texts.keep(&run.text(method).to_lowercase());
        let leaf = handler_leaf(run.text(handler));
        let name = leaf.to_lowercase();
        let respelled = Some(loose_name(leaf)).filter(|respelled| *respelled != name);
        for (name, loose) in once((name, false)).chain(respelled.map(|name| (name, true))) {
            let row = HandlerRoute { file: analysis.file_path, handler, line: route.line, loose };
            routes.get_or_set((method, run.texts.keep(&name)), Vec::new).push(row);
        }
    }
    routes
}

// port: src/core/symbol-linker.ts#codeContractRoutes@6c3b3a45f52a
pub(super) fn code_contract_routes(cx: Cx) -> ServedOperations {
    let run = cx.run;
    let mut routes = ServedOperations::default();
    for (analysis, route) in code_api_routes(run) {
        let Some(contract) = route.contract(run.model()).map(|contract| contract.of(run.model())) else { continue };
        let key = (run.texts.keep(after_last(run.text(contract.r#type), ".")), run.texts.keep(&run.text(contract.method).to_lowercase()));
        let row = ServedOperation { file: analysis.file_path, symbol: cx.route_symbol_name(route), line: route.line };
        routes.get_or_set(key, Vec::new).push(row);
    }
    routes
}

// port: src/core/symbol-linker.ts#methodLeafIndex@26b8b9c4df63
pub(super) fn method_leaf_index(cx: Cx) -> MethodLeaves {
    let texts = &cx.run.texts;
    let mut methods = MethodLeaves::default();
    for ((file, symbol), _) in cx.tables.symbols.definitions.own.rows() {
        let name = texts.get(*symbol);
        let class = Some(before_last(name, ".")).filter(|class| !class.is_empty()).and_then(|class| texts.find(class));
        let Some(class) = class.filter(|class| cx.tables.class_at.has(*file, *class)) else { continue };
        methods.get_or_set(texts.keep(after_last(name, ".")), Vec::new).push(MethodLeaf { file: *file, symbol: *symbol, class });
    }
    methods
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{handler, operation, route, routes, with_project};
    use crate::tests::{class, classes, functions, method};

    #[test]
    fn a_name_is_one_with_and_without_separators() {
        for name in ["getClub", "get_club", "Get-Club", "get.club()"] {
            assert_eq!(loose_name(name), "getclub");
        }
        assert_eq!(loose_name("éclair2"), "clair2");
        assert_eq!(["Club#list", "a.b.list", "Club::list", "list", "list."].map(handler_leaf), ["list", "list", "list", "list", ""]);
    }

    #[test]
    fn a_handler_is_found_by_its_name_and_by_the_one_without_separators() {
        let contract = [routes(&[route("GET /a", 1, &handler("list"))])];
        let page = route("GET /b", 2, &handler("list")).replace(r#""api""#, r#""frontend""#);
        let code = [routes(&[page, route("Get /c", 3, &handler("Club#list_All")), route("GET /d", 4, ""), route("- /e", 5, &handler("list"))])];
        with_project(&[("api/club.yaml", &contract), ("api/Clubs.java", &code)], |cx| {
            let texts = &cx.run.texts;
            let rows = code_handler_routes(cx.run);
            let shown = rows.rows().iter().map(|((method, name), rows)| {
                let [row] = rows[..] else { panic!("one row") };
                format!("{} {} {} {} {}", texts.get(*method), texts.get(*name), cx.run.text(row.handler), row.line, row.loose)
            });
            assert_eq!(shown.collect::<Vec<_>>(), ["get list_all Club#list_All 3 false", "get listall Club#list_All 3 true"]);
        });
    }

    #[test]
    fn a_route_states_the_operation_by_its_type_without_the_package() {
        let contract = [routes(&[route("GET /a", 1, &operation("Clubs", "list"))])];
        let code = [routes(&[route("GET /b", 2, &operation("league.Clubs", "List")), route("GET /c", 3, "")])];
        with_project(&[("api/club.yaml", &contract), ("api/Clubs.java", &code)], |cx| {
            let rows = code_contract_routes(cx);
            assert_eq!(rows.rows().len(), 1, "a contract serves nothing, and a route can state none");
            let [row] = rows.get((cx.name("Clubs"), cx.name("list"))).unwrap()[..] else { panic!("one row") };
            assert_eq!((row.line, cx.run.texts.get(row.symbol)), (2, "route:GET /b"));
        });
    }

    #[test]
    fn a_method_is_found_by_its_own_name() {
        let code = [functions(&["list"]), classes(&[class("Clubs", [5, 9], &[method("list", 6)], "")])];
        with_project(&[("api/Clubs.java", &code)], |cx| {
            let methods = method_leaf_index(cx);
            let [method] = methods.get(cx.name("list")).unwrap()[..] else { panic!("one method") };
            assert_eq!([method.symbol, method.class].map(|text| cx.run.texts.get(text)), ["Clubs.list", "Clubs"]);
        });
    }
}
