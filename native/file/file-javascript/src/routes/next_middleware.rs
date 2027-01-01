//! What runs before the requests of a Next.js application, `middleware.ts` or `proxy.ts`. It is a guard if it checks the caller,
//! for the paths that its `config.matcher` names.

use js_regex::js_regex;
use model::{trim, trim_start, Writer};

use crate::index::Index;
use crate::records::{Json, RouteFact};
use crate::routes::file_routes::Place;
use crate::shared::guard_words::names_caller_check;

// port: src/extractors/plugins/javascript/routes/next-middleware.ts#defaultExportName@1ee8db90e62a
fn default_export_name(text: &str) -> Option<&str> {
    js_regex!(r"\bexport\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)").first_group(text)
}

/// Whether the code checks who is calling: with a library for that, by its own name, or by what it reads and that it turns
/// callers away.
///
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#checksCaller@26738c58ecb4
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#READS_CALLER@f7e56a78c390
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#DENIES@28235d7e70b9
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#GUARD_LIBRARY@daeb3520ff18
fn checks_caller(text: &str) -> bool {
    let library = js_regex!(
        r#"next-auth\/middleware|\bwithAuth\s*\(|\bauthMiddleware\s*\(|@clerk\/nextjs[^'"]*['"][\s\S]*\bauth\.protect\b|\bauth\.protect\s*\(|\bexport\s*\{[^}]*\bauth\s+as\s+(?:middleware|proxy)\b|\bexport\s+default\s+auth\s*\("#
    );
    if library.test(text) || default_export_name(text).is_some_and(names_caller_check) {
        return true;
    }
    let reads = js_regex!(
        r#"\bgetToken\s*\(|\bauth\s*\(|\bgetSession\s*\(|\bgetServerSession\s*\(|\bgetIronSession\s*\(|\bjwtVerify\s*\(|\bverifyJwt\s*\(|\bjwt\.verify\s*\(|\bauth\.getUser\s*\(|\bupdateSession\s*\(|cookies\s*\.\s*(?:get|has)\s*\(\s*['"`][^'"`]*(?:session|token|auth|jwt|sid)[^'"`]*['"`]|headers\s*\.\s*get\s*\(\s*['"`]authorization['"`]"#,
        "i"
    );
    let denies = js_regex!(
        r"NextResponse\s*\.\s*redirect\s*\(|\bredirect\s*\(|\bstatus\s*:\s*40[13]\b|\bResponse\s*\.\s*json\s*\([^)]*40[13]|new\s+(?:Next)?Response\s*\([^)]*40[13]|\.protect\s*\("
    );
    reads.test(text) && denies.test(text)
}

/// What tells a sign of a string from one of the code, while a text is read.
#[derive(Default)]
struct Strings {
    quote: Option<u8>,
    skips: bool,
}

impl Strings {
    /// Whether the next byte stands in a string or is one of its quotes.
    fn holds(&mut self, byte: u8) -> bool {
        if std::mem::take(&mut self.skips) {
            return true;
        }
        match self.quote {
            Some(_) if byte == b'\\' => self.skips = true,
            Some(quote) => self.quote = Some(quote).filter(|quote| *quote != byte),
            None if matches!(byte, b'\'' | b'"' | b'`') => self.quote = Some(byte),
            None => return false,
        }
        true
    }
}

/// The value in quotes or brackets at the start of a text, behind space.
///
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#valueAt@3f77a6babbb2
fn value_at(text: &str) -> Option<&str> {
    let text = trim_start(text);
    let open = text.bytes().next()?;
    if matches!(open, b'\'' | b'"' | b'`') {
        let end = text[1..].find(char::from(open))?;
        return Some(&text[..end + 2]);
    }
    if !matches!(open, b'[' | b'{') {
        return None;
    }
    let (mut depth, mut strings) = (0, Strings::default());
    for (at, byte) in text.bytes().enumerate() {
        if strings.holds(byte) {
            continue;
        }
        match byte {
            b'[' | b'{' => depth += 1,
            b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[..=at]);
                }
            }
            _ => {}
        }
    }
    None
}

/// What stands between the commas of a list.
fn entries(list: &str) -> Vec<&str> {
    let (mut entries, mut start) = (Vec::new(), 0);
    let (mut depth, mut strings) = (0, Strings::default());
    for (at, byte) in list.bytes().enumerate() {
        if strings.holds(byte) {
            continue;
        }
        match byte {
            b'{' | b'[' | b'(' => depth += 1,
            b'}' | b']' | b')' => depth -= 1,
            b',' if depth == 0 => {
                entries.push(&list[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    entries.push(&list[start..]);
    entries
}

/// The paths that `export const config = { matcher: … }` names.
#[derive(Debug, PartialEq)]
enum Matchers<'t> {
    /// None is declared: every request.
    All,
    These(Vec<&'t str>),
    /// Something that is not written there.
    Unknown,
}

/// An entry that counts only under a condition (`has`, `missing`) is left out.
///
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#readMatchers@77083dc157b9
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#STRING@24604e954818
fn read_matchers(text: &str) -> Matchers<'_> {
    let Some(config) = js_regex!(r"\bexport\s+const\s+config\b[^=]*=\s*\{").exec(text, 0) else { return Matchers::All };
    let Some(body) = value_at(&text[config.end() - 1..]) else { return Matchers::Unknown };
    let Some(key) = js_regex!(r"\bmatcher\s*:").exec(body, 0) else { return Matchers::All };
    let Some(value) = value_at(&body[key.end()..]) else { return Matchers::Unknown };
    if !value.starts_with(['[', '{']) {
        let written = js_regex!(r#"(['"`])((?:\\.|(?!\1)[^\\])*)\1"#, "g").match_all(value).next();
        return Matchers::These(written.and_then(|written| written.get(2)).into_iter().collect());
    }
    let mut matchers = Vec::new();
    for entry in entries(&value[1..value.len() - 1]).into_iter().map(trim).filter(|entry| !entry.is_empty()) {
        let source = if entry.starts_with('{') {
            if js_regex!(r"\b(?:has|missing)\s*:").test(entry) {
                continue;
            }
            js_regex!(r#"\bsource\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1"#).exec(entry, 0)
        } else {
            js_regex!(r#"^(['"`])((?:\\.|(?!\1)[^\\])*)\1$"#).exec(entry, 0)
        };
        let Some(source) = source.and_then(|source| source.get(2)) else { return Matchers::Unknown };
        matchers.push(source);
    }
    Matchers::These(matchers)
}

// port: src/extractors/plugins/javascript/routes/next-middleware.ts#inferNextMiddlewareFacts@9d040addf4af
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#MIDDLEWARE_FILE@7a43064bfec1
// port: src/extractors/plugins/javascript/routes/next-middleware.ts#NEXT_MIDDLEWARE@5bb99c503376
pub fn next_middleware_fact<'t>(index: &Index<'t>, place: Place) -> Option<RouteFact<'t>> {
    if !place.is_in("nextjs") {
        return None;
    }
    let found = js_regex!(r"^(src\/)?(middleware|proxy)\.[jt]s$").exec(place.path, 0)?;
    if !checks_caller(index.text) {
        return None;
    }
    let matchers = match read_matchers(index.text) {
        Matchers::All => None,
        Matchers::These(matchers) => Some(matchers),
        Matchers::Unknown => return None,
    };
    let data = Writer::text_of(|out| {
        out.object(|out| {
            out.key("guard").object(|out| out.key("text").text(place.path.rsplit('/').next().unwrap_or_default()));
            match matchers {
                Some(matchers) => out.key("matchers").list(matchers, |out, matcher| out.text(matcher)),
                None => out.key("matchers").null(),
            }
            out.key("dir").text(if found.get(1).is_some() { "src" } else { "" });
        });
    });
    Some(RouteFact { kind: "next-middleware", line: 1, owner: None, data: Json(data) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_matchers_of_a_configuration_are_read() {
        assert_eq!(read_matchers("export const league = 1"), Matchers::All);
        assert_eq!(read_matchers("export const config = { runtime: 'edge' }"), Matchers::All);
        let typed = "export const config: Config = { matcher: '/clubs/:path*' }";
        assert_eq!(read_matchers(typed), Matchers::These(vec!["/clubs/:path*"]));
        let listed = "export const config = { matcher: ['/clubs', { source: \"/cars/(a|b,c)\" }, { source: '/x', has: [] }, ] }";
        assert_eq!(read_matchers(listed), Matchers::These(vec!["/clubs", "/cars/(a|b,c)"]));
    }

    #[test]
    fn a_matcher_that_is_not_written_there_is_unknown() {
        for config in ["matcher: PATHS }", "matcher: ['/clubs', ...PATHS] }", "matcher: { source: '/x' } }", "matcher: [", "matcher: [{ from: 1 }] }"] {
            assert_eq!(read_matchers(&["export const config = { ", config].concat()), Matchers::Unknown, "{config}");
        }
    }
}
