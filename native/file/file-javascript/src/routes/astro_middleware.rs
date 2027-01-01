//! What runs before each page and endpoint of Astro, `src/middleware.ts`. It is a guard if it checks the caller.

use crate::node_utils::is_name;
use js_regex::js_regex;
use model::{trim, Writer};

use crate::index::Index;
use crate::records::{Json, RouteFact};
use crate::routes::file_routes::Place;
use crate::shared::guard_words::names_caller_check;

// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#exportsOnRequest@5e71692cf459
fn exports_on_request(text: &str) -> bool {
    js_regex!(r"\bexport\s+(?:async\s+)?function\s+onRequest\b").test(text)
        || js_regex!(r"\bexport\s+const\s+onRequest\b").test(text)
        || js_regex!(r"\bexport\s*\{[^}]*\bonRequest\b").test(text)
}

/// The functions that `onRequest` is made of: `sequence(requireLogin, addHeaders)`, `onRequest = requireLogin`.
///
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#namedChecks@43f673ccdfba
fn named_checks(text: &str) -> impl Iterator<Item = &str> {
    let listed = js_regex!(r"\bsequence\s*\(\s*([^)]*)\)").first_group(text).into_iter().flat_map(|names| names.split(',').map(trim));
    let alias = js_regex!(r"\bexport\s+const\s+onRequest\s*=\s*([A-Za-z_$][\w$]*)\s*;").first_group(text);
    listed.filter(|name| is_name(name)).chain(alias)
}

/// Whether the code checks who is calling, by the name of a function or by what it reads, and turns callers away.
///
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#checksCaller@7323c26f3035
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#READS_CALLER@974553fcfdf2
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#DENIES@35dcfa6893f0
fn checks_caller(text: &str) -> bool {
    let reads = js_regex!(
        r#"\bcookies\s*\.\s*(?:get|has)\s*\(\s*['"`][^'"`]*(?:session|token|auth|jwt|sid)[^'"`]*['"`]|\blocals\s*\.\s*(?:user|session|auth|token)\b|\bgetToken\s*\(|\bauth\s*\(|\bgetSession\s*\(|\bgetServerSession\s*\(|\bjwtVerify\s*\(|\bverifyJwt\s*\(|\bjwt\.verify\s*\(|\bauth\.getUser\s*\(|headers\s*\.\s*get\s*\(\s*['"`]authorization['"`]"#,
        "i"
    );
    let denies = js_regex!(
        r"\b(?:context\.)?redirect\s*\(|\bResponse\s*\.\s*redirect\s*\(|\bstatus\s*:\s*40[13]\b|\b(?:new\s+)?Response\s*\([^)]*40[13]|\.protect\s*\("
    );
    exports_on_request(text) && (named_checks(text).any(names_caller_check) || (reads.test(text) && denies.test(text)))
}

// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#inferAstroMiddlewareFacts@06c90cc1c98b
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#MIDDLEWARE_FILE@193aa5f8abaa
// port: src/extractors/plugins/javascript/routes/astro-middleware.ts#ASTRO_MIDDLEWARE@f8e7d80c5806
pub fn astro_middleware_fact<'t>(index: &Index<'t>, place: Place) -> Option<RouteFact<'t>> {
    let is_middleware = place.is_in("astro") && js_regex!(r"^src\/middleware(?:\/index)?\.[jt]s$").test(place.path);
    if !is_middleware || !checks_caller(index.text) {
        return None;
    }
    let data = Writer::text_of(|out| {
        out.object(|out| out.key("guard").object(|out| out.key("text").text("onRequest")));
    });
    Some(RouteFact { kind: "astro-middleware", line: 1, owner: None, data: Json(data) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_middleware_checks_who_calls() {
        assert!(checks_caller("export const onRequest = sequence(log, requirePlayer, kit());"));
        assert!(checks_caller("const checkAuth = kit;\nexport const onRequest = checkAuth;"));
        assert!(checks_caller("export async function onRequest({ locals }) { if (!locals.user) return new Response(null, { status: 401 }); }"));
        assert!(checks_caller("const onRequest = (c) => c.cookies.get('club-session') || c.redirect('/login');\nexport { onRequest };"));
    }

    #[test]
    fn one_that_turns_nobody_away_does_not() {
        assert!(!checks_caller("const onRequest = sequence(requirePlayer);"));
        assert!(!checks_caller("export const onRequest = sequence(log, kit(requirePlayer));"));
        assert!(!checks_caller("export const onRequest = ({ locals }, next) => { locals.user = 1; return next(); };"));
        assert!(!checks_caller("export const onRequest = (c) => c.redirect('/clubs');"));
    }
}
