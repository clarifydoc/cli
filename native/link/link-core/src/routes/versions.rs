//! Which version of an API a path names and a route serves. Two versions of an endpoint have one path once it is made ready
//! to be compared, so who finds several of them asks here.

use super::paths::{route_url, without_host};
use js_regex::js_regex;
use link_api::Run;
use model::{trim, Id, RouteInfo};

/// A version as it is compared: `v3`, `3` and `3.0` are one, `2.1` is another.
// port: src/core/route-linker.ts#canonicalApiVersion@0e61eb10933f
fn canonical_api_version(version: &str) -> &str {
    let version = trim(version);
    let version = version.strip_prefix(['v', 'V']).unwrap_or(version);
    version.strip_suffix(".0").unwrap_or(version)
}

/// The version that a URL names, in its path (`/api/v5/clubs`) or as `?api-version=5`.
// port: src/core/route-linker.ts#callApiVersion@977c718aa9bd
fn call_api_version(url: &str) -> Option<&str> {
    let mut parts = without_host(url).split('?');
    let (path, query) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let asked = || js_regex!(r"(?:^|&)api-version=(\d+(?:\.\d+)*)", "i").first_group(query);
    version_in(path).or_else(asked).map(canonical_api_version)
}

/// The first segment of a path that is a version, without its `v`.
fn version_in(path: &str) -> Option<&str> {
    path.split('/').find_map(|segment| js_regex!(r"^v(\d+(?:\.\d+)*)$", "i").first_group(segment))
}

/// The versions that a route states, or the one that its path is written with.
// port: src/core/route-linker.ts#declaredVersions@c614508e160e
fn declared_versions<'m>(run: &Run<'m>, route: &RouteInfo) -> Vec<&'m str> {
    let stated = route.versions(run.model()).map_or(&[][..], |versions| versions.of(run.model()));
    if stated.is_empty() {
        return version_in(run.text(route.path)).into_iter().collect();
    }
    stated.iter().map(|version| run.text(*version)).collect()
}

/// Whether the version of a call was held against the routes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outcome {
    /// The routes left serve it.
    Matched,
    /// All of them state versions, and none this one.
    Mismatch,
    /// The call names none, or a route that states none is left: that one is unknown, not wrong.
    Unchecked,
}

/// The routes that serve the version, or those that can.
// port: src/core/route-linker.ts#narrowByVersion@eeae7b1fc180
fn narrow_by_version<T: Copy>(run: &Run, candidates: Vec<T>, version: Option<&str>, route_of: impl Fn(T) -> Id<RouteInfo>) -> (Vec<T>, Outcome) {
    let route_of = |candidate: &T| route_of(*candidate).of(run.model());
    let states = |candidate: &T| !declared_versions(run, route_of(candidate)).is_empty();
    let Some(version) = version.filter(|_| candidates.iter().any(states)) else { return (candidates, Outcome::Unchecked) };
    // The path of a route outweighs what its document states, which is the version of the document.
    let serves = |candidate: &T| {
        let route = route_of(candidate);
        call_api_version(run.text(route.path)) == Some(version) || declared_versions(run, route).into_iter().any(|own| canonical_api_version(own) == version)
    };
    let left = |test: &dyn Fn(&T) -> bool| candidates.iter().copied().filter(test).collect::<Vec<_>>();
    let serving = left(&serves);
    if !serving.is_empty() {
        return (serving, Outcome::Matched);
    }
    let unversioned = left(&|candidate| !states(candidate));
    if !unversioned.is_empty() {
        return (unversioned, Outcome::Unchecked);
    }
    (candidates, Outcome::Mismatch)
}

/// The routes of the code that serve the version that the path of a contract's row names; none where they state others only.
// port: src/core/route-linker.ts#ofContractVersion@e9ccd136b2e0
pub(super) fn of_contract_version<T: Copy>(run: &Run, contract: &RouteInfo, rows: Vec<T>, route_of: impl Fn(T) -> Id<RouteInfo>) -> Vec<T> {
    let Some(own) = call_api_version(route_url(run, contract)) else { return rows };
    match narrow_by_version(run, rows, Some(own), route_of) {
        (_, Outcome::Mismatch) => Vec::new(),
        (rows, _) => rows,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::tests::{route, routes, with_project};
    use model::{FileAnalysis, RouteInfo};

    #[test]
    fn a_version_is_one_however_it_is_written() {
        let cases = [(" v3 ", "3"), ("V3", "3"), ("3.0", "3"), ("2.1", "2.1"), ("vv3", "v3"), ("v", ""), ("3.0.0", "3.0"), (".0", "")];
        for (written, version) in cases {
            assert_eq!(canonical_api_version(written), version, "{written:?}");
        }
    }

    #[test]
    fn a_url_names_its_version_in_a_segment_or_in_the_query() {
        let cases = [
            ("/api/v5/clubs", Some("5")),
            ("https://v9/V2.0/clubs", Some("2")),
            ("/clubs?api-version=2.0", Some("2")),
            ("/clubs?x=1&API-VERSION=3.1", Some("3.1")),
            ("/v3/v4?api-version=5", Some("3")),
            ("/v2.0.0", Some("2.0")),
            ("/clubs?my-api-version=3", None),
            ("/clubs?a?api-version=1", None),
            ("/v5x/clubs", None),
            ("/v5.x", None),
            ("clubs", None),
        ];
        for (url, version) in cases {
            assert_eq!(call_api_version(url), version, "{url:?}");
        }
    }

    /// The paths of the rows that a row of a contract leaves.
    fn left(contract: &str, rows: &[(&str, &str)]) -> Vec<String> {
        let row = |(path, versions): &(&str, &str)| route(&format!("GET {path}"), 1, &format!(r#""versions":[{versions}]"#));
        let rows: Vec<String> = [&(contract, r#""9""#)].into_iter().chain(rows).map(row).collect();
        with_project(&[("api/Clubs.java", &[routes(&rows)])], |cx| {
            let file: &FileAnalysis = &cx.run.files()[0];
            let ids: Vec<Id<RouteInfo>> = file.routes.ids().collect();
            let model = cx.run.model();
            let left = of_contract_version(cx.run, ids[0].of(model), ids[1..].to_vec(), |id| id);
            left.into_iter().map(|id| cx.run.text(id.of(model).path).to_owned()).collect()
        })
    }

    #[test]
    fn a_contract_takes_the_routes_of_the_version_in_its_path() {
        let both = [("/v1/clubs", ""), ("/v2/clubs", "")];
        assert_eq!(left("/clubs", &both), ["/v1/clubs", "/v2/clubs"], "what the document states of itself is no version of the path");
        assert_eq!(left("/v2/clubs", &both), ["/v2/clubs"]);
        assert_eq!(left("/v3/clubs", &both), [""; 0], "both serve another one");
        assert_eq!(left("/v3/clubs", &[("/v1/clubs", ""), ("/a", ""), ("/b", "")]), ["/a", "/b"], "what states none is unknown, not wrong");
        assert_eq!(left("/v3/clubs", &[("/a", ""), ("/b", "")]), ["/a", "/b"]);
        assert_eq!(left("/v3/clubs", &[("/a", r#""1","v3.0""#), ("/b", ""), ("/v3/c", r#""7""#)]), ["/a", "/v3/c"], "the path outweighs what the route states");
    }
}
