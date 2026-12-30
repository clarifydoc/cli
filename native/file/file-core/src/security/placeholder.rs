//! Whether what is written where a credential would be is none: what people type to say that one goes here, and a key
//! that is looked up by.

use js_regex::js_regex;
use model::{is_space, trim, trim_end};

use super::rules::FORMATS;

/// The quoted text that `text` ends with, and where its first quote stands.
fn quoted(text: &str) -> Option<(usize, &str)> {
    const QUOTES: [char; 3] = ['\'', '"', '`'];
    let own = trim_end(text).strip_suffix(QUOTES)?;
    let open = own.rfind(QUOTES)?;
    Some((open, &own[open + 1..]))
}

/// The value of a match: its quoted text, else all of it.
// port: src/core/security-scanner.ts#isPlaceholderSecret@16286486dae3
pub(super) fn is_placeholder(text: &str) -> bool {
    let quoted = quoted(text);
    let value = trim(quoted.map_or(text, |(_, value)| value));
    let named = quoted.and_then(|(open, _)| name_before(&text[..open]));
    if named.is_some_and(|name| !value.is_empty() && fold_name(name) == fold_name(value)) {
        return true;
    }
    let secret = url_password(value).unwrap_or(value);
    js_regex!(r"\$\{|\$\(|\{\{|#\{|<%|%\(|%s\b").test(secret)
        || has_angle_hole(secret)
        || js_regex!(r"^(?:\*+|x+|\.+|-+|_+|0+|1234\d*)$", "i").test(secret)
        || js_regex!(r"0123456789|1234567890|abcdefghij|ABCDEFGHIJ").test(secret)
        || js_regex!(
            r"example|placeholder|changeme|change[-_]me|your[-_ ]|dummy|sample|redacted|replace[-_]?me|^pass(?:word)?$|^secret$|^(?:api[-_]?)?(?:token|key)$|^(?:test|fake|todo|none|null|undefined)$|here$",
            "i"
        )
        .test(secret)
}

/// Whether the quoted value is prose or a name with parts (`club.token`), and has no form of a credential.
// port: src/core/security-scanner.ts#isKeyShapedValue@38b03ac51648
pub(super) fn is_key_shaped(text: &str) -> bool {
    let Some((_, value)) = quoted(text) else { return false };
    let value = trim(value);
    if FORMATS.iter().any(|format| format().test(value)) || url_password(value).is_some() {
        return false;
    }
    value.contains(is_space) || is_namespaced(value)
}

/// A name with parts, which something is looked up by: `club.token`.
// port: src/core/security-scanner.ts#NAMESPACED_NAME@fb4212547182
pub(super) fn is_namespaced(value: &str) -> bool {
    js_regex!(r"^[A-Za-z_][\w-]*(?:[/.:][A-Za-z_][\w-]*)+$").test(value)
}

/// The password of the first `scheme://user:password@` of a value.
// port: src/core/security-scanner.ts#urlPassword@8bee0d548797
pub(super) fn url_password(value: &str) -> Option<&str> {
    let mut from = 0;
    loop {
        let start = from + value[from..].find("://")? + 3;
        let end = start + value[start..].find(|c| c == '@' || is_space(c))?;
        if !value[end..].starts_with('@') {
            from = end;
            continue;
        }
        match value[start..end].split_once(':') {
            Some((user, password)) if !user.is_empty() && !password.is_empty() => return Some(password),
            _ => {}
        }
        from = start - 2;
    }
}

/// `<club>`: a hole to be filled in.
// port: src/core/security-scanner.ts#angleHole@5c11fd40fd4a
fn has_angle_hole(text: &str) -> bool {
    text.split_once('<').is_some_and(|(_, rest)| rest.contains('>'))
}

/// A name without its case and separators: `API_KEY` and `apiKey` are one.
// port: src/core/security-scanner.ts#foldName@231e65f2da17
fn fold_name(name: &str) -> String {
    name.chars().flat_map(char::to_lowercase).filter(char::is_ascii_alphanumeric).collect()
}

/// The name of `name = ` or `name: ` that a text ends with, quoted or not.
// port: src/core/security-scanner.ts#nameBefore@149aae1d4090
fn name_before(text: &str) -> Option<&str> {
    let own = trim_end(trim_end(text).strip_suffix(['=', ':'])?);
    let own = own.strip_suffix(['\'', '"', '`']).unwrap_or(own);
    let name = &own[own.trim_end_matches(|c: char| c.is_ascii_alphanumeric() || "_$-".contains(c)).len()..];
    (!name.is_empty()).then_some(name)
}
