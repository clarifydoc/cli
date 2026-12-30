//! Whether a text that an analysis would keep under a name is a credential.

use js_regex::{js_regex, units};
use model::is_space;

use super::placeholder::{is_namespaced, is_placeholder, url_password};
use super::rules::FORMATS;

/// Whether a constant holds a credential: its value has the form of one, or its name says so and the value is no
/// placeholder, no address and no name with parts. Of a name with parts the last one counts.
///
// port: src/core/security-scanner.ts#isSecretConstant@868c4c2d0512
// port: src/core/security-scanner.ts#SECRET_NAME@c8de63efd5d6
// port: src/core/security-scanner.ts#ENDPOINT_VALUE@b132f5dc095a
pub fn is_secret_constant(name: &str, value: &str) -> bool {
    if units(value) < 4 {
        return false;
    }
    let leaf = name.rsplit('.').next().unwrap_or_default();
    let is_real = || !is_placeholder(&[leaf, " = \"", &value.replace('"', ""), "\""].concat());
    if FORMATS.iter().any(|format| format().test(value)) && is_real() {
        return true;
    }
    if url_password(value).is_some() {
        return is_real();
    }
    if !js_regex!(r"(?:password|passwd|pwd|secret|api[_-]?key|apikey|token|auth[_-]?token|private[_-]?key|client[_-]?secret)$", "i").test(leaf)
        || value.contains(is_space)
        || value.starts_with(['.', '+'])
        || js_regex!(r"^(?:[a-z][a-z0-9+.-]*:\/\/|\/)", "i").test(value)
        || is_namespaced(value)
    {
        return false;
    }
    // A short word is a key that something is looked up by: `const TOKEN = "pitch"`.
    let is_word = value.len() < 16 && value.bytes().all(|byte| byte.is_ascii_alphabetic() || byte == b'_' || byte == b'-');
    !is_word && is_real()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_and_a_value_tell_a_credential() {
        let live = ["sk_live_", "51H9aBcDeFgHiJkLmNoPqRs"].concat();
        let address = ["amqp://club:", "Zx9qLmw83kd@league:5672"].concat();
        for (name, value, told) in [
            ("stripe", live.as_str(), true),
            ("broker", &address, true),
            ("broker", "amqp://club:changeme@league:5672", false),
            ("db_password", "Zx9!qLmw83kd", true),
            ("League.apiKey", "Zx9!qLmw83kd", true),
            ("League.apiKey.name", "Zx9!qLmw83kd", false),
            ("TOKEN_URL", "Zx9!qLmw83kd", false),
            ("authToken", "/api/token1", false),
            ("authToken", "https://league/1", false),
            ("authToken", "club.token", false),
            ("authToken", "club 1 token", false),
            ("authToken", "+Zx9!qLmw83kd", false),
            ("authToken", "pitch", false),
            ("authToken", "a-word_of-letters", true),
            ("authToken", "authToken", false),
            ("authToken", "a1b", false),
            ("authToken", "${authToken}1", false),
        ] {
            assert_eq!(is_secret_constant(name, value), told, "{name} {value}");
        }
    }
}
