//! The path of a route: the parameters that it names, and what stands before it.

use std::borrow::Cow;

use js_regex::js_regex;

use crate::routes::RouteParam;

/// The names of the parameters in a path, each once and in small letters: `{id}`, `{id:int}`, `:id`, `<int:id>`.
// port: src/extractors/shared/route-metadata.ts#pathParamTokens@cd1f57298ca0
// port: src/extractors/shared/route-metadata.ts#pathParamNames@7beb25d794b7
pub fn path_param_names(path: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut add = |name: Option<&str>| {
        let name = name.unwrap_or_default().to_lowercase();
        if !names.contains(&name) {
            names.push(name);
        }
    };
    js_regex!(r"\{\*{0,2}([\p{ID_Start}_][\p{ID_Continue}-]*)[^}]*\}", "gu").match_all(path).for_each(|found| add(found.get(1)));
    // Inside brackets a colon begins what the parameter has to be.
    let outside = js_regex!(r"\{[^}]*\}|<[^>]*>", "g").replace(path, " ");
    js_regex!(r":([\p{ID_Start}_]\p{ID_Continue}*)", "gu").match_all(&*outside).for_each(|found| add(found.get(1)));
    js_regex!(r"<(?:[\w.]+:)?([\p{ID_Start}_]\p{ID_Continue}*)>", "gu").match_all(path).for_each(|found| add(found.get(1)));
    names
}

/// A parameter of which nothing says where it is read from: from the path where that has its name, else from `fallback`.
// port: src/extractors/shared/route-metadata.ts#inferredParam@40dd286146ad
pub fn inferred_param<'t>(name: &'t str, kind: Option<Cow<'t, str>>, path: &str, fallback: Option<&'static str>) -> RouteParam<'t> {
    let binding = if path_param_names(path).contains(&name.to_lowercase()) { Some("route") } else { fallback };
    RouteParam { name, kind, binding, inferred: binding.is_some(), ..RouteParam::default() }
}

/// A path behind a prefix, with one `/` wherever there are several and none at its end. An empty one is `/`.
///
/// The TypeScript has two more ways to join them. This is `collapse`.
// port: src/extractors/shared/route-paths.ts#joinTrimmedPath@953cd60e9111
pub fn joined_path(prefix: &str, path: &str) -> String {
    let mut joined = String::with_capacity(prefix.len() + path.len() + 1);
    for piece in [prefix, "/", path].into_iter().flat_map(|text| text.split_inclusive('/')) {
        if piece != "/" || !joined.ends_with('/') {
            joined.push_str(piece);
        }
    }
    if joined.ends_with('/') {
        joined.pop();
    }
    if joined.is_empty() {
        joined.push('/');
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    #[test]
    fn a_path_names_its_parameters() {
        assert_eq!(path_param_names("/clubs/{Club-Id}/{**rest}/{n:int}/:kit/<int:bay>/<car>/{club-id}"), ["club-id", "rest", "n", "kit", "bay", "car"]);
        assert_eq!(path_param_names("/clubs/{ćlub}/:żona"), ["ćlub", "żona"]);
        assert_eq!(path_param_names("/clubs/{1}/<a b>/<x:9>"), [""; 0]);
    }

    #[test]
    fn a_parameter_is_read_from_the_path_that_names_it() {
        let of = |name, fallback| inferred_param(name, Some("u8".into()), "/clubs/{club}", fallback);
        assert_eq!(of("Club", None), RouteParam { name: "Club", kind: Some("u8".into()), binding: Some("route"), declared_in: None, inferred: true });
        assert_eq!((of("kit", Some("query")).binding, of("kit", Some("query")).inferred), (Some("query"), true));
        assert_eq!((of("kit", None).binding, of("kit", None).inferred), (None, false));
    }

    #[test]
    fn a_path_is_joined_as_the_patterns_do_it() {
        each_text(&["/", "a", "é"], 6, |text| {
            for cut in text.char_indices().map(|(at, _)| at).chain([text.len()]) {
                let (prefix, path) = text.split_at(cut);
                let joined = js_regex!(r"\/{2,}", "g").replace(&*format!("{prefix}/{path}"), "/");
                let joined = js_regex!(r"(?<!\/)\/+$").replace(&*joined, "");
                assert_eq!(joined_path(prefix, path), if joined.is_empty() { "/" } else { &joined }, "{prefix:?} {path:?}");
            }
        });
    }
}
