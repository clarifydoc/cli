//! What the directives of a field or a type say of who may ask for it: `@hasRole(role: COACH)`.

use file_core::{split_list, Guard};
use js_regex::js_regex;
use model::trim;

/// The directives behind a field or a type, by what they are read for.
#[derive(Debug, Default)]
pub struct Directives {
    pub guards: Vec<Guard>,
    /// Those that say it is on its way out, as they are written.
    pub deprecated: Vec<String>,
}

impl Directives {
    // port: src/extractors/plugins/shared/graphql-sdl.ts#parseDirectives@85f2431a4892
    // port: src/extractors/plugins/shared/graphql-sdl.ts#guardsOf@9bda48586446
    pub fn of(text: &str) -> Directives {
        let mut directives = Directives::default();
        if !text.contains('@') {
            return directives;
        }
        for found in js_regex!(r#"@([A-Za-z_]\w*)(\((?:[^()"]|"[^"]*"|\([^)]*\))*\))?"#, "g").match_all(text) {
            let directive = js_regex!(r"\s+", "g").replace(found.as_str(), " ");
            directives.guards.extend(guard(&directive));
            if found.get(1) == Some("deprecated") {
                directives.deprecated.push(directive);
            }
        }
        directives
    }
}

/// The names that say who may come in, over the libraries that declare such directives.
// port: src/extractors/plugins/shared/graphql-sdl.ts#AUTH_DIRECTIVES@ae8a393b7730
const GUARDS: [&str; 22] = [
    "auth",
    "authorize",
    "authorized",
    "authenticated",
    "isAuthenticated",
    "requireAuth",
    "requiresAuth",
    "hasRole",
    "hasRoles",
    "hasPermission",
    "hasScope",
    "hasScopes",
    "requireRole",
    "requiresRole",
    "permission",
    "permissions",
    "protected",
    "secured",
    "roles",
    "role",
    "guard",
    "access",
];
// port: src/extractors/plugins/shared/graphql-sdl.ts#ANONYMOUS_DIRECTIVES@fcad025f224c
const OPEN: [&str; 5] = ["public", "anonymous", "skipAuth", "allowAnonymous", "noAuth"];
// port: src/extractors/plugins/shared/graphql-sdl.ts#ROLE_ARGS@4127d82100bd
const ROLE_ARGUMENTS: [&str; 6] = ["requires", "role", "roles", "hasRole", "requiredRole", "requiredRoles"];

/// The guard that a directive, `@name` or `@name(arguments)`, stands for.
// port: src/extractors/plugins/shared/graphql-sdl.ts#guardOfDirective@16fbe31f7330
fn guard(directive: &str) -> Option<Guard> {
    let (name, arguments) = directive[1..].split_once('(').map_or((&directive[1..], ""), |(name, rest)| (name, &rest[..rest.len() - 1]));
    let text = directive.to_string();
    if OPEN.contains(&name) {
        return Some(Guard { text, anonymous: true, ..Guard::default() });
    }
    if !GUARDS.contains(&name) {
        return None;
    }
    let mut guard = Guard { text, ..Guard::default() };
    if !trim(arguments).is_empty() {
        for argument in split_list(arguments) {
            let Some(found) = js_regex!(r"^\s*([A-Za-z_]\w*)\s*:\s*(.*)$", "s").exec(argument, 0) else { continue };
            let (key, values) = (found.get(1).unwrap_or_default(), values(found.get(2).unwrap_or_default()));
            if ROLE_ARGUMENTS.contains(&key) {
                guard.roles.extend(values.map(str::to_string));
            } else {
                guard.policies.extend(values.map(|value| format!("{key}:{value}")));
            }
        }
    }
    if guard.roles.is_empty() && guard.policies.is_empty() {
        guard.policies.push(name.into());
    }
    Some(guard)
}

/// The names in `ADMIN` or `["COACH", "REFEREE"]`.
// port: src/extractors/plugins/shared/graphql-sdl.ts#argValues@b511ee4ffdea
fn values(text: &str) -> impl Iterator<Item = &str> {
    js_regex!(r#""([^"]*)"|\b([A-Z][A-Z0-9_]*)\b"#, "g").match_all(text).filter_map(|found| found.get(1).or(found.get(2))).filter(|value| !value.is_empty())
}
