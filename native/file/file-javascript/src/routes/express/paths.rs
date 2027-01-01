//! The paths of routes: written, as a constant, and as a pattern.

use file_tree::Node;
use js_regex::js_regex;

use crate::records::Text;
use crate::routes::path_helpers::is_constant_name;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// A path begins with `/` or is `*`: `.get('minSpotColor')` asks for a value.
///
// port: src/extractors/plugins/javascript/routes/express.ts#isRoutePath@1c605d18e7f8
pub fn is_route_path(path: &str) -> bool {
    path == "*" || path.starts_with('/')
}

/// The path of a constant whose name says that it holds one: `ROUTES.CARS` is `${ROUTES.CARS}`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#constantRoutePath@8de105efe838
fn constant_path(given: Node<'_>) -> Option<String> {
    if !given.is_one_of(&[kinds().member_expression, kinds().identifier]) || !is_constant_name(given.text()) {
        return None;
    }
    let says_path = |part: &str| js_regex!(r"(?:paths?|routes?|urls?|endpoints?)$", "i").test(part);
    given.text().split('.').any(says_path).then(|| ["${", given.text(), "}"].concat())
}

/// The path of a hole: that of a parameter or of a constant.
pub(super) fn path_of_name(given: Node<'_>, is_parameter: bool) -> Option<String> {
    if is_parameter {
        Some(["${", given.text(), "}"].concat())
    } else {
        constant_path(given)
    }
}

/// The paths of what is written as the first argument. A hole that works out a value is that of a client who asks for one:
/// `/clubs/${encodeURIComponent(club)}`.
pub(super) fn written_paths<'t>(given: Node<'t>, is_use: bool) -> Vec<Text<'t>> {
    let k = kinds();
    if given.is_one_of(&[k.string, k.template_string]) {
        let path = strip_quotes(given.text());
        let is_path = is_route_path(path) && !js_regex!(r"\$\{[^}]*[(\[]").test(given.text());
        return if is_path { vec![path.into()] } else { Vec::new() };
    }
    if given.is(k.regex) && !is_use {
        return regex_route_paths(given.text_of(fields().pattern).unwrap_or_default()).into_iter().map(Text::from).collect();
    }
    Vec::new()
}

/// Whether every hole of a path is a name, which the project can fill.
///
// port: src/extractors/plugins/javascript/routes/express.ts#NAME_HOLES@01df800e4dbe
pub(super) fn has_named_holes(path: &str) -> bool {
    path.contains("${") && js_regex!(r"^(?:[^$]|\$(?!\{)|\$\{\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\})*$").test(path)
}

/// `/api` and `/users` are `/api/users`, and `/api` and `/` are `/api`.
///
// port: src/extractors/plugins/javascript/routes/express.ts#joinPrefix@082c149850ec
pub fn join_prefix(prefix: &str, path: &str) -> String {
    if prefix.is_empty() {
        return path.to_string();
    }
    let head = prefix.trim_end_matches('/');
    match path {
        "/" | "" if head.is_empty() => "/".to_string(),
        "/" | "" => head.to_string(),
        path => [head, "/", path.trim_start_matches('/')].concat(),
    }
}

/// The paths that a pattern stands for, part by part: a written part stays, a group is a parameter, a group of written ones is
/// a path for each. What cannot be followed ends the path as `*`. A pattern that begins anywhere stands for none.
///
// port: src/extractors/plugins/javascript/routes/express.ts#regexRoutePaths@65f1f8d17a83
pub fn regex_route_paths(pattern: &str) -> Vec<String> {
    if !pattern.starts_with("^\\/") {
        return Vec::new();
    }
    let mut paths = vec![String::new()];
    let mut rest = &pattern[1..];
    let mut is_open = false;
    let mut parts = 0;
    while rest.starts_with("\\/") && !rest[2..].starts_with('?') && parts < 12 {
        parts += 1;
        rest = &rest[2..];
        let written = js_regex!(r"^(?:[\w~-]|\\[.-])+").exec(rest, 0).and_then(|found| found.get(0));
        let group = js_regex!(r"^\(([^()]*)\)(?![?*+])").exec(rest, 0).and_then(|found| Some((found.get(0)?, found.get(1)?)));
        let part: Vec<String> = if let Some(written) = written {
            rest = &rest[written.len()..];
            vec![written.replace('\\', "")]
        } else if let Some((whole, inside)) = group.filter(|(_, inside)| !js_regex!(r"\\\/|\$|^\?").test(*inside)) {
            rest = &rest[whole.len()..];
            let choices: Vec<&str> = inside.split('|').collect();
            let are_written = choices.len() > 1 && choices.iter().all(|choice| js_regex!(r"^[\w-]+$").test(*choice));
            if are_written {
                choices.into_iter().map(str::to_string).collect()
            } else {
                vec![":param".to_string()]
            }
        } else {
            is_open = true;
            break;
        };
        paths = paths.iter().flat_map(|path| part.iter().map(move |part| [path, "/", part].concat())).collect();
        if paths.len() > 8 {
            return Vec::new();
        }
    }
    // Behind an end that is not said anything may follow.
    is_open |= !js_regex!(r"^(?:\\\/\?)?\$$").test(rest);
    if paths[0].is_empty() {
        return Vec::new();
    }
    if is_open {
        paths.iter_mut().for_each(|path| path.push_str("/*"));
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_stands_behind_a_prefix() {
        let of = |(prefix, path): (&str, &str)| join_prefix(prefix, path);
        let given = [("", "clubs"), ("/api//", "//clubs"), ("/api", "/"), ("/", ""), ("//", "*"), ("/api", "*"), ("/api", "clubs/")];
        assert_eq!(given.map(of), ["clubs", "/api/clubs", "/api", "/", "/*", "/api/*", "/api/clubs/"]);
    }

    #[test]
    fn a_pattern_stands_for_paths() {
        for (pattern, paths) in [
            (r"^\/(clubs|leagues)\/([^/]+)$", vec!["/clubs/:param", "/leagues/:param"]),
            (r"^\/clubs\/(\d+)\/?$", vec!["/clubs/:param"]),
            (r"^\/v1\.0\/clubs", vec!["/v1.0/clubs/*"]),
            (r"^\/clubs\/(?:a|b)$", vec!["/clubs/*"]),
            (r"^\/clubs\/(\d+)?$", vec!["/clubs/*"]),
            (r"^\/(a|b|c)\/(a|b|c)$", vec![]),
            (r"^\/?$", vec![]),
            (r"^\/.*", vec![]),
            (r"\/clubs", vec![]),
        ] {
            assert_eq!(regex_route_paths(pattern), paths, "{pattern}");
        }
        let many = ["^", &r"\/a".repeat(13), "$"].concat();
        assert_eq!(regex_route_paths(&many), [["/a".repeat(12).as_str(), "/*"].concat()]);
    }

    #[test]
    fn the_holes_of_a_path_are_names() {
        let named = |path: &str| has_named_holes(path);
        assert_eq!(
            ["/${SEASON}/clubs", "${ ROUTES.CARS }", "/a$b/${C}", "/clubs", "/${a.b()}", "/${a", "/${}"].map(named),
            [true, true, true, false, false, false, false]
        );
    }
}
