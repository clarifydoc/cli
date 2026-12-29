//! The rules, each with the mark that its matches have and the pattern that tells one.

use js_regex::{js_regex, JsRegex};
use model::{is_space, SecurityCategory, SecuritySeverity};

use crate::Mark;

pub(super) struct Rule {
    pub mark: Mark,
    pub category: SecurityCategory,
    pub severity: SecuritySeverity,
    /// Compiled when it is first asked for.
    pub pattern: fn() -> &'static JsRegex,
    pub message: &'static str,
    pub cwe: &'static str,
    /// It reads the text as it is written, comments too.
    pub raw: bool,
    pub reads: Reads,
    /// Whether what every match holds, the end of it above all, is in what the pattern would read: a pattern that finds a
    /// beginning reads on for the end from each one.
    pub can_match: fn(&str) -> bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Reads {
    /// Each line with a mark. A match on a line is one in the text too.
    Lines,
    /// Each line with a mark, when there is a match in the text: the pattern looks behind, and there the line before counts.
    LinesOfMatch,
    /// The text as a whole.
    Text,
}

const HIGH: SecuritySeverity = SecuritySeverity::High;

const fn secret(mark: Mark, pattern: fn() -> &'static JsRegex, message: &'static str, raw: bool) -> Rule {
    Rule { mark, category: SecurityCategory::HardcodedSecret, severity: HIGH, pattern, message, cwe: "CWE-798", raw, reads: Reads::Lines, can_match: |_| true }
}

const fn injection(mark: Mark, pattern: fn() -> &'static JsRegex, message: &'static str, reads: Reads, can_match: fn(&str) -> bool) -> Rule {
    Rule { mark, category: SecurityCategory::SqlInjection, severity: HIGH, pattern, message, cwe: "CWE-89", raw: false, reads, can_match }
}

/// Whether a quoted text is followed by a `+`.
fn has_quote_plus(text: &str) -> bool {
    text.match_indices('+').any(|(at, _)| text[..at].trim_end_matches(is_space).ends_with(['"', '\'', '`']))
}

/// The credentials that their form tells, whatever they are called.
// port: src/core/security-scanner.ts#SECRET_FORMATS@35c15cacda10
pub(super) const FORMATS: [fn() -> &'static JsRegex; 8] = [
    || js_regex!(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "g"),
    || js_regex!(r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b", "g"),
    || js_regex!(r"\bglpat-[A-Za-z0-9_-]{20,}\b", "g"),
    || js_regex!(r"\b[sr]k_live_[A-Za-z0-9]{20,}\b", "g"),
    || js_regex!(r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b", "g"),
    || js_regex!(r"\bAIza[0-9A-Za-z_-]{35}\b", "g"),
    || js_regex!(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----", "g"),
    || js_regex!(r#"\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver):\/\/[^\s:@/'"`]+:[^\s@/'"`]{3,}@"#, "g"),
];

/// The place of the private key among them.
pub(super) const PRIVATE_KEY: usize = 6;

macro_rules! leaked {
    ($name:literal) => {
        concat!("Hardcoded ", $name, ". Revoke it, and load it from the environment or a secrets manager.")
    };
}

// port: src/core/security-scanner.ts#(map)@72e87b0c77eb
// port: src/core/security-scanner.ts#GENERIC_RULES@89cad8d8e5ac
// port: src/core/security-scanner.ts#CATEGORY_CWE@62c2a600b330
pub(super) static RULES: [Rule; 12] = [
    secret(
        Mark::Assignment,
        || js_regex!(r#"(?:password|passwd|pwd|secret|api_key|apikey|token|auth_token|private_key)\s*[=:]\s*['"](?![\s./+])[^'"]{4,}['"]"#, "i"),
        "Hardcoded secret detected. Use environment variables or a secrets manager.",
        false,
    ),
    secret(Mark::CloudKey, FORMATS[0], leaked!("AWS access key"), true),
    secret(Mark::CodeHostToken, FORMATS[1], leaked!("GitHub token"), true),
    secret(Mark::CodeLabToken, FORMATS[2], leaked!("GitLab token"), true),
    secret(Mark::PaymentKey, FORMATS[3], leaked!("Stripe live key"), true),
    secret(Mark::ChatToken, FORMATS[4], leaked!("Slack token"), true),
    secret(Mark::MapsKey, FORMATS[5], leaked!("Google API key"), true),
    secret(Mark::PrivateKey, FORMATS[PRIVATE_KEY], leaked!("private key"), true),
    secret(Mark::Connection, FORMATS[7], leaked!("database password in a connection URL"), true),
    injection(
        Mark::Query,
        || {
            js_regex!(
                r#"\b(?:query|execute|executeQuery|executeUpdate|createQuery|createNativeQuery|prepareStatement|rawQuery|SqlCommand|FromSqlRaw|ExecuteSqlRaw)\s*\(\s*(["'`])(?=(?:\\.|(?!\1)[^\\])*?\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|FROM|INTO|VALUES|SET)\b)(?:\\.|(?!\1)[^\\])*\1\s*\+"#,
                "gi"
            )
        },
        "Possible SQL injection via string concatenation. Use parameterized queries.",
        Reads::Text,
        has_quote_plus,
    ),
    injection(
        Mark::Statement,
        || {
            js_regex!(
                r"\b(?:SELECT\s+[\w*,\s]+?\s*FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^`\n]*\$\{|\$\{[^}\n]*\}[^`\n]*\b(?:SELECT\s+[\w*,\s]+?\s*FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b",
                "i"
            )
        },
        "Possible SQL injection via template literal. Use parameterized queries.",
        Reads::Lines,
        |line| line.contains("${"),
    ),
    Rule {
        mark: Mark::Eval,
        category: SecurityCategory::EvalExec,
        severity: SecuritySeverity::Medium,
        pattern: || {
            js_regex!(
                r"(?:(?<![.\w$>:])(?<!\b(?:def|function|func|fun|fn|sub|private|public|protected|internal|static|async|override|abstract|readonly)\s+)|(?<=\b(?:window|globalThis|self|global|Kernel|builtins|binding)\.))eval\s*\("
            )
        },
        message: "eval() executes arbitrary code. Avoid or validate input strictly.",
        cwe: "CWE-95",
        raw: false,
        reads: Reads::LinesOfMatch,
        can_match: |_| true,
    },
];
