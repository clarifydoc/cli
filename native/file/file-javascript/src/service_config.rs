//! Where a base address is configured.

use js_regex::js_regex;
use model::trim;

use crate::records::{Base, Text};

/// What an expression for a base address reads: `process.env.CLUB_URL` and its like, one of them with an address for where
/// it is not set, or the address itself.
///
// port: src/extractors/plugins/javascript/service-config.ts#jsBaseRefOf@8b749ecf17f5
pub fn js_base_ref_of<'t>(expression: &str) -> Option<Base<'t>> {
    let mut written = trim(expression);
    while let Some(inner) = written.strip_prefix('(').and_then(|rest| rest.strip_suffix(')')) {
        written = trim(inner);
    }
    if let Some((first, second)) = either_of(written) {
        let first = js_base_ref_of(first)?;
        let fallback = literal(second).filter(|_| first.kind != "literal");
        return Some(Base { fallback: fallback.map(owned).or(first.fallback), ..first });
    }
    if let Some(address) = literal(written) {
        let is_address = js_regex!(r"^[a-z][a-z0-9+.-]*:\/\/", "i").test(address);
        return is_address.then(|| Base { kind: "literal", key: owned(address), ..Base::default() });
    }
    let name = js_regex!(r"^(?:process\.env|import\.meta\.env|Bun\.env)(?:\?\.|\.)([A-Za-z_]\w*)$")
        .first_group(written)
        .or_else(|| js_regex!(r#"^(?:process\.env|import\.meta\.env|Bun\.env)\[\s*['"]([A-Za-z_]\w*)['"]\s*\]$"#).first_group(written))
        .or_else(|| js_regex!(r#"^Deno\.env\.get\(\s*['"]([A-Za-z_]\w*)['"]\s*\)$"#).first_group(written))?;
    Some(Base { kind: "env", key: owned(name), ..Base::default() })
}

/// The two sides of `first || second` or `first ?? second`.
pub fn either_of(text: &str) -> Option<(&str, &str)> {
    let either = js_regex!(r"^([\s\S]+?)\s*(?:\|\||\?\?)\s*([\s\S]+)$").exec(text, 0)?;
    Some((either.get(1)?, either.get(2)?))
}

fn owned<'t>(text: &str) -> Text<'t> {
    text.to_string().into()
}

/// The text of a string without a hole and without an escape.
///
// port: src/extractors/plugins/javascript/service-config.ts#literal@dc7e4fc44ee4
fn literal(text: &str) -> Option<&str> {
    js_regex!(r#"^(['"`])([^'"`$\\]*)\1$"#).exec(trim(text), 0)?.get(2)
}

#[cfg(test)]
mod tests {
    use super::js_base_ref_of;

    fn read(expression: &str) -> String {
        js_base_ref_of(expression).map_or_else(String::new, |base| format!("{} {} {}", base.kind, base.key, base.fallback.as_deref().unwrap_or("-")))
    }

    #[test]
    fn an_address_comes_from_the_environment() {
        for expression in [
            "process.env.CLUB_URL",
            " (( import.meta.env.CLUB_URL ))",
            "Bun.env?.CLUB_URL",
            "process.env[ 'CLUB_URL' ]",
            "Deno.env.get(\"CLUB_URL\")",
            "process.env.CLUB_URL || other",
        ] {
            assert_eq!(read(expression), "env CLUB_URL -", "{expression}");
        }
    }

    #[test]
    fn an_address_can_stand_for_one_that_is_not_set() {
        assert_eq!(read("process.env.CLUB_URL ?? 'http://club:80'"), "env CLUB_URL http://club:80");
        assert_eq!(read("(process.env.CLUB_URL || '')"), "env CLUB_URL ");
        assert_eq!(read("process.env.CLUB_URL || process.env.CAR_URL || 'http://car'"), "env CLUB_URL -");
        assert_eq!(read("'http://club' || 'http://car'"), "literal http://club -");
    }

    #[test]
    fn an_address_can_be_written() {
        assert_eq!(read("`HTTP://club`"), "literal HTTP://club -");
        for expression in ["'/clubs'", "`http://${club}`", "club.url", "process.env", "process.env.CLUB_URL.trim()", "('a'", "()", "|| 'http://club'", ""] {
            assert_eq!(read(expression), "", "{expression}");
        }
    }
}
