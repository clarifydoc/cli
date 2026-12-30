//! What stands before a handler, and what its text says of who may pass.

use file_core::Guard;
use js_regex::js_regex;
use model::trim;

use crate::text::one_spaced;

/// Whether a name is one of a check of the caller.
///
// port: src/extractors/plugins/rust/routes.ts#AUTH_NAME_RE@ab9417e60079
fn is_check(name: &str) -> bool {
    js_regex!(r"auth|jwt|token|session|login|guard|protect|permission|role|admin|verify|require|bearer|basic|identity", "i").test(name)
}

/// A layer or a wrapper as it is written.
///
// port: src/extractors/plugins/rust/routes.ts#classifyGuard@2d979dea4af6
pub fn guard(written: &str) -> Guard {
    let text = one_spaced(written).into_owned();
    let (policies, schemes) = asks(&text);
    Guard { text, policies, schemes, ..Guard::default() }
}

/// The policies and the schemes that a text names.
fn asks(text: &str) -> (Vec<String>, Vec<String>) {
    const NONE: Vec<String> = Vec::new();
    // `HttpAuthentication::bearer(check)`
    if let Some(scheme) = js_regex!(r"::(bearer|basic|digest|jwt|oauth2?)\s*\(([^)]*)\)", "i").exec(text, 0) {
        let check = js_regex!(r"^(?:\w+::)*([a-z_]\w*)$").first_group(trim(scheme.get(2).unwrap_or_default()));
        return (check.map(str::to_string).into_iter().collect(), vec![scheme.get(1).unwrap_or_default().to_ascii_lowercase()]);
    }
    // `middleware::from_fn_with_state(state, require_coach)`: the function is the check.
    if let Some(arguments) = js_regex!(r"\bfrom_fn(?:_with_state)?\s*\(([^)]*)\)").first_group(text) {
        let last = arguments.split(',').map(trim).rfind(|argument| !argument.is_empty()).unwrap_or_default();
        let name = js_regex!(r"^(?:\w+::)*").exec(last, 0).map_or(last, |path| &last[path.end()..]);
        return (if is_check(name) { vec![name.to_string()] } else { NONE }, NONE);
    }
    // `permission_required!(Backend, "coach")`
    if let Some(made) = js_regex!(r"(?:\w+::)*(\w+)!\s*\(([^)]*)\)").exec(text, 0) {
        let name = made.get(1).unwrap_or_default();
        if is_check(name) {
            let written = js_regex!(r#""([^"]+)""#, "g").match_all(made.get(2).unwrap_or_default()).filter_map(|found| found.get(1));
            return ([name].into_iter().chain(written).map(str::to_string).collect(), NONE);
        }
    }
    let name = js_regex!(r"^(?:\w+::)*(\w+)").first_group(text).unwrap_or(text);
    // port: src/extractors/plugins/rust/routes.ts#SCHEME_RE@86e32f5616d0
    match is_check(name) {
        true if js_regex!(r"\b(bearer|basic|digest|jwt|oauth2?)\b", "i").test(name) => (NONE, vec![name.to_string()]),
        true => (vec![name.to_string()], NONE),
        false => (NONE, NONE),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_guard_names_what_it_asks_for() {
        for (written, policies, schemes) in [
            ("HttpAuthentication::Bearer(league::check)", &["check"][..], &["bearer"][..]),
            ("ValidateRequestHeaderLayer::basic(\"a\", \"b\")", &[], &["basic"]),
            ("middleware::from_fn_with_state(\n  state.clone(\n), auth)", &[], &[]),
            ("from_fn_with_state(state, league::require_coach, )", &["require_coach"], &[]),
            ("from_fn(count)", &[], &[]),
            ("axum_login::permission_required!(Backend, \"coach\", \"\")", &["permission_required", "coach"], &[]),
            ("told!(auth)", &[], &[]),
            ("league::RequireAuth", &["RequireAuth"], &[]),
            ("jwt", &[], &["jwt"]),
            ("Logger::default()", &[], &[]),
            ("|auth| 1", &["|auth| 1"], &[]),
            ("", &[], &[]),
        ] {
            let guard = guard(written);
            assert_eq!(
                (guard.policies, guard.schemes),
                (policies.iter().map(ToString::to_string).collect(), schemes.iter().map(ToString::to_string).collect()),
                "{written}"
            );
        }
        assert_eq!(guard(" Logger::new( \n  \"a\" ) ").text, "Logger::new( \"a\" )");
    }
}
