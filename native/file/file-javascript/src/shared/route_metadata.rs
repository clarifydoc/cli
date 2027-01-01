//! What the guards of a route say, and what it takes.

use std::borrow::Cow;

use file_core::{disables_filter, path_param_names, Guard};
use model::Literal;

use crate::records::{Auth, Filter, RequestParam, Route, Text};

/// What asks a guard: `KitGuard.canActivate`, each once.
///
// port: src/extractors/shared/route-metadata.ts#guardMiddlewareCalls@9b1f2d5ebdd6
pub fn guard_middleware_calls<'t>(guards: &[Guard]) -> Vec<Text<'t>> {
    let mut calls: Vec<Text> = Vec::new();
    for class in guards.iter().flat_map(|guard| &guard.classes) {
        let call = [class, ".canActivate"].concat();
        if !calls.contains(&Cow::Borrowed(&*call)) {
            calls.push(call.into());
        }
    }
    calls
}

/// Who may call what these guards stand before. Without a guard nothing is said.
///
// port: src/extractors/shared/route-metadata.ts#buildAuth@3411c6472c4a
pub fn auth_of<'t>(inherited: &[Guard], own: &[Guard]) -> Option<Auth<'t>> {
    let auth = file_core::Auth::of(inherited, own)?.into_owned();
    Some(Auth { policies: auth.policies, roles: auth.roles, schemes: auth.schemes, anonymous: auth.anonymous, inherited: auth.inherited })
}

/// What a guard or a middleware filters, by its name.
///
// port: src/extractors/shared/route-metadata.ts#routeFilters@3e9a852bd990
pub fn filter_of<'t>(guard: Guard, inherited: bool) -> Option<Filter<'t>> {
    let Literal::Text(kind) = guard.kind?.literal() else { return None };
    let enabled = disables_filter(&guard.text).then_some(false);
    Some(Filter { text: guard.text.into(), kind, inherited, enabled })
}

/// A route with the guards of what it is declared in and its own ones.
///
// port: src/extractors/shared/route-metadata.ts#applyRouteMeta@d4ebb285d996
pub fn apply_route_meta<'t>(mut route: Route<'t>, inherited: Vec<Guard>, own: Vec<Guard>) -> Route<'t> {
    route.middleware.extend(inherited.iter().chain(&own).map(|guard| Text::from(guard.text.clone())));
    route.auth = auth_of(&inherited, &own).or(route.auth);
    let filters = inherited.into_iter().map(|guard| (guard, true)).chain(own.into_iter().map(|guard| (guard, false)));
    route.filters.extend(filters.filter_map(|(guard, inherited)| filter_of(guard, inherited)));
    route
}

/// A parameter that says where it is read from.
///
// port: src/extractors/shared/route-metadata.ts#boundParam@4bcdfa281db0
pub fn bound_param<'t>(name: Text<'t>, of: Option<Text<'t>>, binding: Option<&'static str>) -> RequestParam<'t> {
    RequestParam { name, of, binding, ..RequestParam::default() }
}

/// One of which nothing says it: from the path where that has its name, else from `fallback`.
///
// port: src/extractors/shared/route-metadata.ts#inferredParam@40dd286146ad
pub fn inferred_param<'t>(name: Text<'t>, of: Option<Text<'t>>, path: &str, fallback: Option<&'static str>) -> RequestParam<'t> {
    let binding = if path_param_names(path).contains(&name.to_lowercase()) { Some("route") } else { fallback };
    RequestParam { name, of, binding, inferred: binding.is_some() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guard(text: &str, policies: &[&str]) -> Guard {
        Guard { policies: policies.iter().map(|text| text.to_string()).collect(), ..Guard::of(text) }
    }

    #[test]
    fn a_route_has_the_guards_around_it_and_its_own() {
        let inherited = vec![guard("requireCoach", &["requireCoach"]), guard("rateLimit()", &[])];
        let route = Route { middleware: vec!["kit".into()], ..Route::default() };
        let route = apply_route_meta(route, inherited, vec![guard("skipRateLimit", &["requireCoach"])]);
        assert_eq!(route.middleware, ["kit", "requireCoach", "rateLimit()", "skipRateLimit"]);
        assert_eq!(route.auth.map(|auth| (auth.policies, auth.inherited)), Some((vec!["requireCoach".into()], false)));
        let filters: Vec<_> = route.filters.iter().map(|filter| (&*filter.text, filter.kind, filter.inherited, filter.enabled)).collect();
        assert_eq!(filters, [("rateLimit()", "rate-limit", true, None), ("skipRateLimit", "rate-limit", false, Some(false))]);
        assert_eq!(apply_route_meta(Route::default(), Vec::new(), Vec::new()), Route::default());
    }

    #[test]
    fn a_guard_is_asked_once() {
        let asks = |classes: &[&str]| Guard { classes: classes.iter().map(|class| class.to_string()).collect(), ..Guard::default() };
        assert_eq!(guard_middleware_calls(&[asks(&["KitGuard", "ClubGuard"]), asks(&["KitGuard"])]), ["KitGuard.canActivate", "ClubGuard.canActivate"]);
    }

    #[test]
    fn a_parameter_says_where_it_is_read_from() {
        let of = |name: &'static str, fallback| inferred_param(name.into(), None, "/clubs/:clubId", fallback);
        assert_eq!((of("ClubID", None).binding, of("ClubID", None).inferred), (Some("route"), true));
        assert_eq!((of("kit", Some("query")).binding, of("kit", None).inferred), (Some("query"), false));
        assert_eq!(bound_param("kit".into(), Some("Kit".into()), Some("body")).binding, Some("body"));
    }
}
