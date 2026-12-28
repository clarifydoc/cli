//! The routes of the code that can be what a row of a contract describes.

use super::paths::{normalize_route_path, route_url, PARAMETER};
use super::versions::of_contract_version;
use link_api::{NumberTable, Run, Text};
use model::{FileId, Id, RouteInfo};
use std::sync::LazyLock;

/// The paths that a proxy or a server puts before those of its routes. The longer one comes first.
const DEFAULT_BASE_PREFIXES: [&str; 4] = ["/api/v1", "/api", "/rest", "/v1"];

/// They as every path is compared, so that the first stands for each version.
static BASES: LazyLock<[String; 4]> = LazyLock::new(|| DEFAULT_BASE_PREFIXES.map(normalize_route_path));

/// A route with its file.
pub(super) type FiledRoute = (FileId, Id<RouteInfo>);

/// The routes of the code by method and path.
#[derive(Default)]
pub(super) struct CodeTwins {
    by_key: NumberTable<(Text, Text), Vec<FiledRoute>>,
    /// By the method, each with its path.
    by_method: NumberTable<Text, Vec<(FiledRoute, Text)>>,
    /// Those with a parameter in their path.
    with_parameter: NumberTable<Shape, Vec<Fillable>>,
}

/// The method, the number of segments, and the first segment that is no parameter with its place: what the paths have in
/// common that one row can describe.
type Shape = (Text, u32, Option<(u32, Text)>);

struct Fillable {
    route: FiledRoute,
    /// Its place among the routes that have a method.
    order: usize,
    path: Text,
}

impl CodeTwins {
    // port: src/core/route-linker.ts#codeTwinsIndex@1aa8e43e0026
    pub(super) fn of(run: &Run, code: impl IntoIterator<Item = FiledRoute>) -> Self {
        let texts = &run.texts;
        let mut index = Self::default();
        let stated = code.into_iter().filter_map(|filed| Some((filed, method_of(run, filed.1.of(run.model()))?)));
        for (order, (filed, method)) in stated.enumerate() {
            let written = normalize_route_path(route_url(run, filed.1.of(run.model())));
            let (method, path) = (texts.keep(&method), texts.keep(&written));
            index.by_key.get_or_set((method, path), Vec::new).push(filed);
            index.by_method.get_or_set(method, Vec::new).push((filed, path));
            if !written.split('/').any(|segment| segment == PARAMETER) {
                continue;
            }
            let first = (0..).zip(written.split('/')).find(|(_, segment)| is_word(segment)).map(|(at, segment)| (at, texts.keep(segment)));
            index.with_parameter.get_or_set((method, count(&written), first), Vec::new).push(Fillable { route: filed, order, path });
        }
        index
    }

    /// The routes that can implement the row: those of its method and path, in the version that the path names. Where there is
    /// none and `loose` asks for more, those that a call of the path would reach: under a base that one of the two leaves out,
    /// or with a parameter where the row names a word.
    pub(super) fn of_contract(&self, run: &Run, contract: &RouteInfo, loose: bool) -> Vec<FiledRoute> {
        let texts = &run.texts;
        let Some(method) = method_of(run, contract) else { return Vec::new() };
        let Some(method) = texts.find(&method) else { return Vec::new() };
        let path = normalize_route_path(route_url(run, contract));
        let of_version = |rows: Vec<FiledRoute>| of_contract_version(run, contract, rows, |(_, route)| route);
        let exact = of_version(texts.find(&path).and_then(|path| self.by_key.get((method, path))).cloned().unwrap_or_default());
        if !exact.is_empty() || !loose {
            return exact;
        }
        let rows = self.by_method.get(method).map_or(&[][..], Vec::as_slice);
        let named = |paths: Vec<Text>| of_version(rows.iter().filter(|(_, path)| paths.contains(path)).map(|(filed, _)| *filed).collect());
        let added = named(BASES.iter().filter_map(|base| texts.find(&format!("{base}{path}"))).collect());
        if !added.is_empty() {
            return added;
        }
        let without = |base: &String| path.strip_prefix(base.as_str()).filter(|rest| rest.starts_with('/'));
        let stripped = named(BASES.iter().filter_map(without).filter_map(|rest| texts.find(rest)).collect());
        if !stripped.is_empty() {
            return stripped;
        }
        of_version(self.filled(run, method, &path))
    }

    /// The routes that the path is one case of, in their order. Two segments at least are the same words, the empty one before
    /// the first `/` among them.
    fn filled(&self, run: &Run, method: Text, path: &str) -> Vec<FiledRoute> {
        let texts = &run.texts;
        let words = (0..).zip(path.split('/')).filter(|(_, segment)| is_word(segment)).filter_map(|(at, segment)| Some(Some((at, texts.find(segment)?))));
        let of_shape = |first| self.with_parameter.get((method, count(path), first)).into_iter().flatten();
        let fits = |row: &&Fillable| {
            let pairs = || texts.get(row.path).split('/').zip(path.split('/'));
            pairs().all(|(own, asked)| own == asked || (own == PARAMETER && !asked.is_empty()))
                && pairs().filter(|(own, asked)| *own != PARAMETER && own == asked).count() >= 2
        };
        let mut rows: Vec<&Fillable> = std::iter::once(None).chain(words).flat_map(of_shape).filter(fits).collect();
        rows.sort_by_key(|row| row.order);
        rows.iter().map(|row| row.route).collect()
    }
}

/// The method of a route in capitals; none where it states none.
fn method_of(run: &Run, route: &RouteInfo) -> Option<String> {
    model::said(route.http_method).map(|method| run.text(method).to_uppercase())
}

fn is_word(segment: &str) -> bool {
    segment != PARAMETER && !segment.is_empty()
}

fn count(path: &str) -> u32 {
    path.split('/').map(|_| 1).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{route, routes, with_project};

    /// The rows of the code that can implement the first row of the contract, exact or loose, by their paths.
    fn twins(contract: &str, code: &[&str], loose: bool) -> String {
        let code: Vec<String> = code.iter().map(|written| route(written, 1, "")).collect();
        with_project(&[("api/club.yaml", &[routes(&[route(contract, 1, "")])]), ("api/Clubs.java", &[routes(&code)])], |cx| {
            let (run, model) = (cx.run, cx.run.model());
            let [contract, code] = run.files() else { unreachable!() };
            let twins = CodeTwins::of(run, code.routes.ids().map(|id| (code.file_path, id)));
            let found = twins.of_contract(run, &contract.routes.of(model)[0], loose);
            assert!(found.iter().all(|(file, _)| *file == code.file_path));
            found.iter().map(|(_, id)| run.text(id.of(model).path)).collect::<Vec<_>>().join(" ")
        })
    }

    #[test]
    fn a_twin_has_the_method_and_the_path() {
        let code = ["GET /clubs", "get /Clubs/", "POST /clubs", "- /clubs", "GET /clubs/{id}"];
        assert_eq!(twins("get /clubs", &code, false), "/clubs /Clubs/");
        assert_eq!(twins("PUT /clubs", &code, true), "", "no route has the method");
        assert_eq!(twins("- /clubs", &code, true), "", "the row states no method");
        assert_eq!(twins("GET /clubs/{club}", &code, false), "/clubs/{id}");
        assert_eq!(twins("GET /v2/clubs", &["GET /v1/clubs", "GET /v2/clubs"], false), "/v2/clubs");
    }

    #[test]
    fn a_base_can_be_missing_on_either_side() {
        let code = ["GET /rest/clubs", "GET /api/v2/clubs", "GET /api/clubs", "GET /club/clubs"];
        assert_eq!(twins("GET /clubs", &code, false), "", "only who asks for more gets it");
        assert_eq!(twins("GET /clubs", &code, true), "/rest/clubs /api/v2/clubs /api/clubs", "in the order of the routes");
        assert_eq!(twins("GET /api/v1/clubs", &["GET /v1/clubs", "GET /clubs", "GET /x"], true), "/v1/clubs", "the version of the path");
        assert_eq!(twins("GET /rest/clubs", &["GET /clubs", "GET /restclubs"], true), "/clubs");
        assert_eq!(twins("GET /restclubs", &["GET /clubs"], true), "", "a word that begins like a base is none");
        assert_eq!(twins("GET /api/clubs", &["GET /clubs", "GET /api/api/clubs"], true), "/api/api/clubs", "what a base leads to comes first");
    }

    #[test]
    fn a_parameter_takes_a_word_where_two_segments_are_the_same() {
        let code = ["GET /{of}/cars", "GET /garage/{name}", "POST /garage/{name}", "GET /garage/{name}/cars", "GET /{of}/{name}"];
        assert_eq!(twins("GET /garage/cars", &code, true), "/{of}/cars /garage/{name}", "in the order of the routes");
        assert_eq!(twins("GET /league/table", &code, true), "", "the empty segment alone is no agreement");
        assert_eq!(twins("GET /garage/red/cars", &code, true), "/garage/{name}/cars");
        assert_eq!(twins("GET /garage/red/wheels", &code, true), "");
        assert_eq!(twins("GET /garage/{id}/wheels", &["GET /garage/{id}/{part}"], true), "/garage/{id}/{part}", "a parameter of the row is no word");
        assert_eq!(twins("GET /{id}", &["GET /{of}/{name}"], true), "", "another number of segments");
    }
}
