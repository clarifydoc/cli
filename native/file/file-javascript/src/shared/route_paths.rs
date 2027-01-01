//! Paths that are put together of parts.

/// A text with one `/` wherever there are several.
fn with_single_slashes(text: &str) -> String {
    let mut single = String::with_capacity(text.len());
    for piece in text.split_inclusive('/') {
        if piece != "/" || !single.ends_with('/') {
            single.push_str(piece);
        }
    }
    single
}

/// A path behind the one that it stands below: `/seller` and `kit-list` are `/seller/kit-list`. A lone `/` is the prefix itself.
///
// port: src/extractors/shared/route-paths.ts#joinRoutePath@46693a0f6a4b
pub fn join_route_path(prefix: &str, path: &str) -> String {
    let head = prefix.trim_end_matches('/');
    let tail = if path == "/" { "" } else { path };
    if head.is_empty() {
        return if tail.is_empty() { "/" } else { tail }.to_string();
    }
    let between = if tail.is_empty() || tail.starts_with('/') { "" } else { "/" };
    with_single_slashes(&[head, between, tail].concat())
}

/// Parts of a path behind a `/`, without the empty ones and without a `/` at the end. With `collapse` a `//` in the middle of a
/// part is one `/`, else it stays.
///
// port: src/extractors/shared/route-paths.ts#joinRootedPath@d43c2fecf013
pub fn join_rooted_path(parts: &[Option<&str>], collapse: bool) -> String {
    let given = parts.iter().map(|part| part.unwrap_or_default());
    let segments: Vec<&str> = if collapse { given.flat_map(|part| part.split('/')).collect() } else { given.map(|part| part.trim_matches('/')).collect() };
    let mut path = String::new();
    for segment in segments.into_iter().filter(|segment| !segment.is_empty()) {
        path.push('/');
        path.push_str(segment);
    }
    if path.is_empty() {
        path.push('/');
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::each_text;
    use js_regex::js_regex;

    #[test]
    fn a_path_stands_behind_its_prefix() {
        for (prefix, path, joined) in [
            ("/league", "/clubs", "/league/clubs"),
            ("/league//", "clubs", "/league/clubs"),
            ("league", "/", "league"),
            ("", "clubs//new", "clubs//new"),
            ("/", "/", "/"),
            ("/", "", "/"),
            ("/league", "/clubs/", "/league/clubs/"),
        ] {
            assert_eq!(join_route_path(prefix, path), joined, "{prefix} {path}");
        }
    }

    #[test]
    fn parts_are_joined_behind_a_slash() {
        let parts = [Some("/league/"), None, Some("clubs//new"), Some("")];
        assert_eq!(join_rooted_path(&parts, true), "/league/clubs/new");
        assert_eq!(join_rooted_path(&parts, false), "/league/clubs//new");
        assert_eq!((join_rooted_path(&[], true), join_rooted_path(&[Some("//")], false)), ("/".to_string(), "/".to_string()));
    }

    #[test]
    fn slashes_go_as_the_patterns_take_them() {
        each_text(&["/", "a", "é"], 6, |text| {
            assert_eq!(with_single_slashes(text), js_regex!(r"\/{2,}", "g").replace(text, "/"), "{text}");
            assert_eq!(text.trim_end_matches('/'), js_regex!(r"(?<!\/)\/+$").replace(text, ""), "{text}");
            assert_eq!(text.trim_matches('/'), js_regex!(r"^\/+|(?<!\/)\/+$", "g").replace(text, ""), "{text}");
        });
    }
}
