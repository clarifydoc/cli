//! The paths that a proxy hands on, and where to.

use std::borrow::Cow;

use js_regex::js_regex;
use model::trim;

/// The beginning of a path that a pattern of a proxy stands for: `/api`, `^/api`, `/api/*` and `^/api/.*` are `/api`, `/` and
/// `**` are any. Nothing where a pattern is more than that.
///
// port: src/extractors/plugins/shared/proxy-kit.ts#prefixOfPattern@fee144358b68
pub fn prefix_of_pattern(pattern: &str) -> Option<String> {
    let pattern = trim(pattern);
    let mut path = pattern.strip_prefix('^').unwrap_or(pattern).replace("\\/", "/");
    if path.ends_with('$') {
        path.pop();
    }
    let path = js_regex!(r"\/?(?:\.\*|\*\*?)$").replace(&*path, "");
    if path.contains(['(', ')', '[', ']', '|', '+', '?', '*', '\\', '{', '}']) {
        return None;
    }
    let path = if path.is_empty() || path.starts_with('/') { path } else { format!("/{path}") };
    Some(without_last_slashes(&path).to_string())
}

/// `replace(/(?<!\/)\/+$/, "")`.
pub fn without_last_slashes(path: &str) -> &str {
    path.trim_end_matches('/')
}

/// The beginning of a path after a rewrite of it. Nothing where the pattern does not fit it: the path stays then.
///
// port: src/extractors/plugins/shared/proxy-kit.ts#rewritePrefix@f61524289624
pub fn rewrite_prefix(prefix: &str, pattern: &str, replacement: &str) -> Option<String> {
    let from = prefix_of_pattern(pattern)?;
    let rest = prefix.strip_prefix(&*from).filter(|rest| rest.is_empty() || from.is_empty() || rest.starts_with('/'))?;
    let to = js_regex!(r"\/{2,}", "g").replace(&*[replacement, rest].concat(), "/");
    Some(without_last_slashes(&to).to_string())
}

/// Whether it is a whole address, the only thing that can stand behind a proxy.
///
// port: src/extractors/plugins/shared/proxy-kit.ts#isHttpTarget@b6d998557ee1
pub fn is_http_target(target: &str) -> bool {
    js_regex!(r"^https?:\/\/[^/\s]+", "i").test(trim(target))
}

/// A text as JSON has it.
pub fn quoted(text: &str) -> Cow<'static, str> {
    model::Writer::text_of(|out| out.text(text)).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pattern_stands_for_the_beginning_of_a_path() {
        for pattern in ["/api", "^/api", "^\\/api", "/api/*", " /api/** ", "^/api/.*", "api", "/api$", "/api//"] {
            assert_eq!(prefix_of_pattern(pattern).as_deref(), Some("/api"), "{pattern}");
        }
        for pattern in ["/", "**", "", "/*"] {
            assert_eq!(prefix_of_pattern(pattern).as_deref(), Some(""), "{pattern}");
        }
        assert_eq!([prefix_of_pattern("/(home|away)"), prefix_of_pattern("/clubs/{id}")], [None, None]);
    }

    #[test]
    fn a_prefix_is_rewritten_where_the_pattern_fits() {
        let rewritten = |prefix, pattern, to| rewrite_prefix(prefix, pattern, to);
        assert_eq!(rewritten("/api/clubs", "^/api", "").as_deref(), Some("/clubs"));
        assert_eq!(rewritten("/api", "^/api", "/v2/").as_deref(), Some("/v2"));
        assert_eq!(rewritten("/api", "/api", "/").as_deref(), Some(""));
        assert_eq!(rewritten("/api", "/", "/v2").as_deref(), Some("/v2/api"));
        assert_eq!([rewritten("/apis", "/api", ""), rewritten("/api", "/(a)", "")], [None, None]);
        assert!(is_http_target(" HTTPS://league:80") && !is_http_target("http:///league") && !is_http_target("/league"));
    }
}
