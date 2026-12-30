//! The calls and settings of Go that weaken what a program protects.

use std::sync::LazyLock;

use file_core::{Mark, Rule, Search, Word};
use js_regex::js_regex;
use model::{SecurityCategory, SecuritySeverity};

const NO_CHECK: Mark = Mark::own(0);
const WEAK: Mark = Mark::own(1);
const SHELL: Mark = Mark::own(2);

/// A word that every match of a rule holds.
const fn word(text: &'static str, mark: Mark) -> Word {
    Word { text, mark, counts: |_, _| true }
}

/// The rules of every text with those of Go.
///
// port: src/extractors/plugins/go/security-rules.ts#GO_SECURITY_RULES@65267861be7f
pub fn search() -> &'static Search {
    static SEARCH: LazyLock<Search> = LazyLock::new(|| Search::new(&WORDS, &RULES));
    const WORDS: [Word; 6] = [
        word("des.new", WEAK),
        word("exec.command", SHELL),
        word("insecureskipverify", NO_CHECK),
        word("md5.", WEAK),
        word("rc4.new", WEAK),
        word("sha1.", WEAK),
    ];
    static RULES: [Rule; 3] = [
        Rule {
            cwe: Some("CWE-295"),
            priority: 50.0,
            ..Rule::new(
                NO_CHECK,
                SecurityCategory::InsecureConfig,
                SecuritySeverity::High,
                || js_regex!(r"InsecureSkipVerify\s*:\s*true\b"),
                "TLS certificate verification is turned off (InsecureSkipVerify).",
            )
        },
        // port: src/extractors/plugins/shared/security-context.ts#CREDENTIAL_CONTEXT@a7e6c935f3f0
        Rule {
            priority: 51.0,
            ..Rule::new(
                WEAK,
                SecurityCategory::WeakCrypto,
                SecuritySeverity::Medium,
                || {
                    built!(
                        [
                            r"\b(?:md5|sha1)\.(?:New|Sum)\s*\((?=.*",
                            "(?:(?<![a-z])(?:[Pp]ass(?:word|wd|phrase)?|[Pp]wd|[Ss]ecret|[Tt]oken|[Ss]ign(?:ature|ed|ing)?|[Ss]alt|[Cc]redential|[Aa]uth(?!or))|PASSWORD|SECRET|TOKEN)",
                            r")|\bdes\.New(?:TripleDES)?Cipher\s*\(|\brc4\.NewCipher\s*\(",
                        ]
                        .concat(),
                        ""
                    )
                },
                "Broken or weak cryptography (MD5/SHA-1, DES/RC4). Use SHA-256+ and AES-GCM.",
            )
        },
        Rule {
            priority: 52.0,
            ..Rule::new(
                SHELL,
                SecurityCategory::CommandInjection,
                SecuritySeverity::Medium,
                || js_regex!(r#"exec\.Command(?:Context)?\s*\((?:[^,]*,\s*)?"(?:ba|z)?sh"\s*,\s*"-c""#),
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
        values(&json_of(&crate::LANGUAGES, "go", &format!("package league\n\nfunc Kickoff() {{\n\t{line}\n}}\n")), "cwe")
    }

    #[test]
    fn each_rule_finds_its_line() {
        assert_eq!(found("open(&tls.Config{InsecureSkipVerify: true})"), ["CWE-295"]);
        assert_eq!(found("sum := md5.Sum([]byte(club.Password))"), ["CWE-327"]);
        assert_eq!(found("block, _ := des.NewTripleDESCipher(key)"), ["CWE-327"]);
        assert_eq!(found("exec.CommandContext(ctx, \"bash\", \"-c\", line)"), ["CWE-78"]);
    }

    #[test]
    fn what_weakens_nothing_is_none() {
        assert_eq!(found("open(&tls.Config{InsecureSkipVerify: false})"), [""; 0]);
        assert_eq!(found("etag := md5.Sum(page)"), [""; 0]);
        assert_eq!(found("exec.Command(\"ls\", \"-c\")"), [""; 0]);
    }
}
