//! The calls of Rust that weaken what a program protects.

use std::sync::LazyLock;

use file_core::{Mark, Reads, Rule, Search, Word, CREDENTIAL_CONTEXT};
use js_regex::{built, js_regex, JsRegex};
use model::{SecurityCategory, SecuritySeverity};

const NO_CHECK: Mark = Mark::own(0);
const WEAK: Mark = Mark::own(1);
const SHELL: Mark = Mark::own(2);

/// A word that every match of a rule holds.
const fn word(text: &'static str, mark: Mark) -> Word {
    Word { text, mark, counts: |_, _| true }
}

/// The rules of every text with those of Rust.
///
// port: src/extractors/plugins/rust/security-rules.ts#RUST_SECURITY_RULES@40475e6f5b75
pub fn search() -> &'static Search {
    static SEARCH: LazyLock<Search> = LazyLock::new(|| Search::new(&WORDS, &RULES));
    const WORDS: [Word; 4] = [word("command::new", SHELL), word("danger_accept_invalid_", NO_CHECK), word("md5::", WEAK), word("sha1::", WEAK)];
    static RULES: [Rule; 3] = [
        Rule {
            cwe: Some("CWE-295"),
            priority: 50.0,
            ..Rule::new(
                NO_CHECK,
                SecurityCategory::InsecureConfig,
                SecuritySeverity::High,
                || js_regex!(r"\.danger_accept_invalid_(?:certs|hostnames)\s*\(\s*true\s*\)"),
                "TLS certificate or host name verification is turned off (danger_accept_invalid_*).",
            )
        },
        Rule {
            priority: 51.0,
            ..Rule::new(
                WEAK,
                SecurityCategory::WeakCrypto,
                SecuritySeverity::Medium,
                || built!(JsRegex::new(&[r"(?:\bmd5::compute|\b(?:Md5|Sha1)::(?:new|digest))\s*\((?=.*", CREDENTIAL_CONTEXT, ")"].concat(), "")),
                "Broken cryptography (MD5/SHA-1) on a credential. Use a password hash (argon2, bcrypt) or SHA-256+.",
            )
        },
        Rule {
            priority: 52.0,
            reads: Reads::Text,
            can_match: |text| text.contains("\"-c\""),
            ..Rule::new(
                SHELL,
                SecurityCategory::CommandInjection,
                SecuritySeverity::Medium,
                || {
                    js_regex!(
                        r#"Command::new\s*\(\s*"(?:\/bin\/)?(?:ba|z)?sh"\s*\)\s*\.\s*args?\s*\(\s*(?:\[\s*|&\s*\[\s*|vec!\s*\[\s*)?"-c"(?:\s*\)\s*\.\s*args?\s*\(|\s*,)\s*(?!["\s])"#,
                        "g"
                    )
                },
                "A command runs through the shell (sh -c). Never build it from request data; pass arguments directly.",
            )
        },
    ];
    &SEARCH
}

#[cfg(test)]
mod tests {
    use file_core::pieces::{json_of, values};

    fn found(line: &str) -> Vec<String> {
        values(&json_of(&crate::LANGUAGES, "rust", &format!("fn kickoff() {{\n    {line}\n}}\n")), "cwe")
    }

    #[test]
    fn each_rule_finds_its_line() {
        assert_eq!(found("client.danger_accept_invalid_certs(true);"), ["CWE-295"]);
        assert_eq!(found("let sum = md5::compute(club.password);"), ["CWE-327"]);
        assert_eq!(found("Command::new(\"/bin/bash\")\n        .arg(\"-c\")\n        .arg(line);"), ["CWE-78"]);
    }

    #[test]
    fn what_weakens_nothing_is_none() {
        assert_eq!(found("client.danger_accept_invalid_certs(false);"), [""; 0]);
        assert_eq!(found("let etag = md5::compute(page);"), [""; 0]);
        assert_eq!(found("Command::new(\"sh\").arg(\"-c\").arg(\"command -v cargo\");"), [""; 0]);
    }
}
