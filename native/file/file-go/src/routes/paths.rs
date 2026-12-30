//! The paths and the methods that a route is registered with.

use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;
use model::trim;

use file_core::is_http_verb;

use super::At;

/// One string. A sign of any quotes ends it.
// port: src/extractors/plugins/go/routes.ts#STRING_RE@286f2961ad07
pub fn string() -> &'static JsRegex {
    js_regex!(r#"^["'`]([^"'`]*)["'`]$"#)
}

/// A path under another one.
///
// port: src/extractors/plugins/go/routes.ts#joinPrefix@a8a9fca77fb6
pub fn join(prefix: &str, path: &str) -> String {
    // What begins with a dot goes on with the last part of what it stands under.
    if js_regex!(r"^\.\w").test(path) {
        return join(prefix, "") + path;
    }
    let parts: Vec<&str> = prefix.split('/').chain(path.split('/')).filter(|part| !part.is_empty()).collect();
    ["/", &parts.join("/")].concat()
}

/// What the paths of a file are made of.
pub struct Paths<'t> {
    pub constants: LookupMap<&'t str, &'t str>,
    /// The packages that the file knows by a name.
    pub packages: lookup::LookupSet<String>,
    /// The parts `{name}` that a call without arguments gives, in the paths of the line that is read.
    pub holes: Vec<String>,
}

impl<'t> Paths<'t> {
    /// The path that an argument is: a string, with what the file knows of a name before it, or with `{name}` for a value.
    pub fn literal(&mut self, argument: Option<&'t str>, at: At<'t, '_>) -> Option<&'t str> {
        let argument = argument?;
        // port: src/extractors/plugins/go/routes.ts#CONST_PLUS_PATH_RE@cc863cd95588
        if let Some(found) = js_regex!(r#"^([A-Za-z_]\w*)(?:\s*\+\s*["'`]([^"'`]*)["'`])?$"#).exec(trim(argument), 0) {
            if let Some(base) = found.get(1).and_then(|name| self.constants.get(name)).filter(|base| base.starts_with('/')) {
                return Some(found.get(2).map_or(*base, |path| at.hold(join(base, path))));
            }
        }
        // What stands before the path is where the project is served, and no part of the route.
        // port: src/extractors/plugins/go/routes.ts#BASE_PLUS_PATH_RE@cee9945d00ba
        let under_a_value = || js_regex!(r#"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\+\s*["'`](\/[^"'`]*)["'`]$"#).first_group(argument);
        // port: src/extractors/plugins/go/routes.ts#BASE_WRAPPED_RE@dbf1bf469d10
        let given_to_a_base = || js_regex!(r#"^[A-Za-z_][\w.]*\.(?:Base\w*|\w*Prefix\w*)\s*\(\s*["'`](\/[^"'`]*)["'`]\s*\)$"#).first_group(argument);
        if let Some(path) = string().first_group(argument).or_else(under_a_value).or_else(given_to_a_base) {
            return Some(path);
        }
        // port: src/extractors/plugins/go/routes.ts#PATH_PLUS_VAR_RE@1486d32f55a7
        if let Some(found) = js_regex!(r#"^["'`](\/[^"'`]*\/)["'`]\s*\+\s*([A-Za-z_]\w*)$"#).exec(argument, 0) {
            return Some(at.hold([found.get(1)?, "{", found.get(2)?, "}"].concat()));
        }
        self.joined(argument).map(|path| at.hold(path))
    }

    /// The path that strings and values make which are put together with `+`, the first one a string.
    ///
    // port: src/extractors/plugins/go/routes.ts#concatenatedPath@719bab3ed293
    fn joined(&mut self, argument: &str) -> Option<String> {
        if !argument.contains('+') {
            return None;
        }
        let parts = summands(argument);
        if parts.len() < 2 || !js_regex!(r#"^["'`]\/"#).test(parts[0]) {
            return None;
        }
        let mut path = String::new();
        let mut called = Vec::new();
        for part in parts {
            if let Some(text) = string().first_group(part) {
                path.push_str(text);
                continue;
            }
            let value = js_regex!(r"^[A-Za-z_][\w.]*?(?:\.([A-Za-z_]\w*))?(?:\(\))?$").exec(part, 0)?;
            let call = part.strip_suffix("()");
            let hole = ["{", value.get(1).or(call).unwrap_or(part), "}"].concat();
            path.push_str(&hole);
            if value.get(1).is_some() && call.is_some() {
                called.push(hole);
            }
        }
        for hole in called {
            if !self.holes.contains(&hole) {
                self.holes.push(hole);
            }
        }
        Some(path)
    }

    /// A constant of another package that a path begins with, as `${package.name}`, and what stands behind it.
    pub fn of_a_package(&self, argument: Option<&'t str>) -> Option<String> {
        let mut argument = trim(argument?);
        if let Some(inner) = js_regex!(r"^[A-Za-z_][\w.]*\.(?:Base\w*|\w*Prefix\w*)\s*\(\s*([\s\S]+?)\s*\)$").first_group(argument) {
            argument = inner;
        }
        let found = js_regex!(r#"^([A-Za-z_]\w*)\.([A-Za-z_]\w*)(?:\s*\+\s*["'`](\/[^"'`]*)["'`])?$"#).exec(argument, 0)?;
        let package = found.get(1).filter(|package| self.packages.contains(*package))?;
        Some(["${", package, ".", found.get(2)?, "}", found.get(3).unwrap_or_default()].concat())
    }
}

/// What stands between the `+` of a text that are in no brackets and no quotes. A backslash is a sign like any other.
fn summands(text: &str) -> Vec<&str> {
    let (mut parts, mut start, mut depth, mut quote) = (Vec::new(), 0, 0i32, None);
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            _ if quote.is_some() => quote = quote.filter(|quote| *quote != byte),
            b'"' | b'`' | b'\'' => quote = Some(byte),
            b'(' => depth += 1,
            b')' => depth -= 1,
            b'+' if depth == 0 => {
                parts.push(trim(&text[start..at]));
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(trim(&text[start..]));
    parts
}

/// The words that an argument names methods with, in capitals: strings and the constants of `net/http`.
pub fn method_words(text: &str) -> Vec<String> {
    let word = js_regex!(r#"["'`](\w+)["'`]|\bhttp\.Method([A-Z][a-z]+)\b"#, "g");
    word.match_all(text).filter_map(|found| found.first_of(1..=2)).map(str::to_uppercase).collect()
}

/// The methods among them.
///
// port: src/extractors/plugins/go/routes.ts#verbsNamed@7914c06d7c6c
pub fn verbs_named(text: &str) -> Vec<String> {
    method_words(text).into_iter().filter(|word| is_http_verb(word)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_path_stands_under_another_one() {
        for (prefix, path, whole) in
            [("", "", "/"), ("/api//v1", "clubs/", "/api/v1/clubs"), ("/api", ".rss", "/api.rss"), ("", ".x", "/.x"), ("/a", "./b", "/a/./b")]
        {
            assert_eq!(join(prefix, path), whole);
        }
    }

    #[test]
    fn an_argument_is_a_path() {
        with_text("", |text| {
            let mut paths = Paths { constants: LookupMap::new(), packages: lookup::LookupSet::new(), holes: Vec::new() };
            paths.constants.insert("base", "/league");
            paths.constants.insert("word", "league");
            let mut read = |argument| paths.literal(Some(argument), At { text, row: 0 }).map(str::to_owned);
            for (argument, path) in [
                ("\"/clubs\"", "/clubs"),
                ("base", "/league"),
                ("base + \"clubs\"", "/league/clubs"),
                ("cfg.Path+\"/clubs\"", "/clubs"),
                ("cfg.BaseUri(\"/clubs\")", "/clubs"),
                ("\"/clubs/\" + id", "/clubs/{id}"),
                ("\"/\"+m.Name()+\"/kit\"", "/{Name}/kit"),
                ("\"/x/\"+id()+\"/y\"", "/x/{id}/y"),
                ("\"/x\\\" + a", "/x\\{a}"),
            ] {
                assert_eq!(read(argument).as_deref(), Some(path), "{argument}");
            }
            for argument in ["word", "cfg.Path", "\"/a\" + b[0]", "a + b", "\"/a\" + f(b + c)", "word + \"/a\" + \"b\""] {
                assert_eq!(read(argument), None, "{argument}");
            }
            assert_eq!(paths.holes, ["{Name}"]);
        });
    }

    #[test]
    fn a_path_can_begin_in_another_package() {
        let mut packages = lookup::LookupSet::new();
        packages.insert("config".to_owned());
        let paths = Paths { constants: LookupMap::new(), packages, holes: Vec::new() };
        let of = |argument| paths.of_a_package(Some(argument));
        assert_eq!(of("config.Api").as_deref(), Some("${config.Api}"));
        assert_eq!(of("app.BaseUri( config.Api + \"/v1\" )").as_deref(), Some("${config.Api}/v1"));
        assert_eq!((of("league.Api"), of("config"), paths.of_a_package(None)), (None, None, None));
    }

    #[test]
    fn methods_are_named_in_two_ways() {
        assert_eq!(verbs_named("\"get\", `POST`, http.MethodPut, http.MethodTrace, 'kick'"), ["GET", "POST", "PUT"]);
        assert_eq!(method_words("\"kick\", http.MethodTrace"), ["KICK", "TRACE"]);
    }
}
