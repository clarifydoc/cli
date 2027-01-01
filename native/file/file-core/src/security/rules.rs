//! The rules, each with the mark that its matches have and the pattern that tells one.

use std::sync::LazyLock;

use js_regex::{js_regex, JsRegex};
use model::{trim_end, SecurityCategory, SecuritySeverity};

use super::Finding;
use crate::marks::{Mark, Word, Words};

/// The pattern of a name of what must stay secret, for a rule that weakens only such a thing.
// port: src/extractors/plugins/shared/security-context.ts#CREDENTIAL_CONTEXT@a7e6c935f3f0
pub const CREDENTIAL_CONTEXT: &str =
    "(?:(?<![a-z])(?:[Pp]ass(?:word|wd|phrase)?|[Pp]wd|[Ss]ecret|[Tt]oken|[Ss]ign(?:ature|ed|ing)?|[Ss]alt|[Cc]redential|[Aa]uth(?!or))|PASSWORD|SECRET|TOKEN)";

/// What a second look at a match says of it: that it is none, or what it is instead.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Judgement {
    pub drop: bool,
    pub severity: Option<SecuritySeverity>,
    pub message: Option<String>,
}

/// What is found by a pattern: one of every text, or one that a language brings.
pub struct Rule {
    pub mark: Mark,
    pub category: SecurityCategory,
    pub severity: SecuritySeverity,
    /// Compiled when it is first asked for.
    pub pattern: fn() -> &'static JsRegex,
    pub message: &'static str,
    /// The findings of a rule with a lower one come first; at the same, those of a rule of every text do.
    pub priority: f64,
    /// Where it is not that of the category.
    pub cwe: Option<&'static str>,
    /// Whether it counts in test code.
    pub in_tests: bool,
    /// The files it is for, by their paths. None for all.
    pub files: Option<fn(&str) -> bool>,
    /// It reads the text as it is written, comments too.
    pub raw: bool,
    pub reads: Reads,
    /// Whether what every match holds, the end of it above all, is in what the pattern would read: a pattern that finds a
    /// beginning reads on for the end from each one.
    pub can_match: fn(&str) -> bool,
    /// Asked of the code before a match, without the white space between: a match behind a word that it finds is none. Only
    /// where lines are read.
    pub not_behind: Option<fn() -> &'static JsRegex>,
    /// Asked last, with the text and the byte that the match begins at.
    pub judge: Option<fn(&str, usize) -> Option<Judgement>>,
    /// Whether it finds a value that is put into a text, which a template that binds its values makes harmless
    /// ([`Search::bound_templates`]). Only where lines are read.
    pub interpolates: bool,
}

impl Rule {
    /// A rule for the lines with a mark, outside of test code. One names what is different.
    pub const fn new(mark: Mark, category: SecurityCategory, severity: SecuritySeverity, pattern: fn() -> &'static JsRegex, message: &'static str) -> Rule {
        Rule {
            mark,
            category,
            severity,
            pattern,
            message,
            priority: 0.0,
            cwe: None,
            in_tests: false,
            files: None,
            raw: false,
            reads: Reads::Lines,
            can_match: |_| true,
            not_behind: None,
            judge: None,
            interpolates: false,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reads {
    /// Each line with a mark. A match on a line is one in the text too.
    Lines,
    /// The text as a whole.
    Text,
}

/// Whether a byte of a text is in one of its parts of some kind.
pub type Holds = Box<dyn Fn(usize) -> bool>;

/// A finding of all lines of a text.
pub type OfLines = fn(&[&str]) -> Option<Finding>;

/// What the scans of a text look for: the words, and the rules in the order in which their findings are listed.
pub struct Search {
    pub(crate) words: Words,
    pub(super) rules: Vec<&'static Rule>,
    /// Reads where a text has data: what begins there is no code, so it is no match but for a rule that is `raw`.
    pub literals: Option<fn(&str) -> Holds>,
    /// Reads the templates of a text that bind their values: a match of a rule that `interpolates` is none where it ends in one.
    pub bound_templates: Option<fn(&str) -> Holds>,
    /// Looks at all lines at once, after the rules.
    pub whole: Option<OfLines>,
}

impl Search {
    /// The words and rules of every text with those of a language.
    // port: src/core/security-scanner.ts#rulesFor@0259ed7e51d6
    pub fn new(words: &[Word], rules: &'static [Rule]) -> Search {
        let mut rules: Vec<_> = RULES.iter().chain(rules).collect();
        rules.sort_by(|one, next| one.priority.total_cmp(&next.priority));
        Search { words: Words::new(words), rules, literals: None, bound_templates: None, whole: None }
    }

    /// The one of a language that adds nothing.
    pub fn shared() -> &'static Search {
        static SHARED: LazyLock<Search> = LazyLock::new(|| Search::new(&[], &[]));
        &SHARED
    }
}

/// The weakness that a finding of a category is one of, by its number in the CWE list.
// port: src/core/security-scanner.ts#CATEGORY_CWE@62c2a600b330
pub(super) fn weakness(category: SecurityCategory) -> Option<&'static str> {
    Some(match category {
        SecurityCategory::HardcodedSecret => "CWE-798",
        SecurityCategory::SqlInjection => "CWE-89",
        SecurityCategory::Xss => "CWE-79",
        SecurityCategory::EvalExec => "CWE-95",
        SecurityCategory::CommandInjection | SecurityCategory::SubprocessShell => "CWE-78",
        SecurityCategory::DebugStatement => "CWE-489",
        SecurityCategory::Pickle | SecurityCategory::Deserialization => "CWE-502",
        SecurityCategory::Xxe => "CWE-611",
        SecurityCategory::WeakCrypto => "CWE-327",
        SecurityCategory::BareExcept => "CWE-396",
        SecurityCategory::InsecureConfig => "CWE-16",
        SecurityCategory::MissingAuth => "CWE-306",
        SecurityCategory::PathTraversal => "CWE-22",
        SecurityCategory::Ssrf => "CWE-918",
        SecurityCategory::OpenRedirect => "CWE-601",
        SecurityCategory::SafeMethodWrite => "CWE-650",
        SecurityCategory::WebhookUnverified => "CWE-345",
        SecurityCategory::MissingRateLimit => "CWE-770",
        SecurityCategory::MissingCsrf => "CWE-352",
        SecurityCategory::TodoFixme | SecurityCategory::External => return None,
    })
}

const HIGH: SecuritySeverity = SecuritySeverity::High;

const fn secret(mark: Mark, pattern: fn() -> &'static JsRegex, message: &'static str, priority: f64) -> Rule {
    Rule { priority, ..Rule::new(mark, SecurityCategory::HardcodedSecret, HIGH, pattern, message) }
}

/// A credential that its form tells.
const fn leaked(mark: Mark, form: usize, message: &'static str) -> Rule {
    Rule { raw: true, ..secret(mark, FORMATS[form], message, 10.1 + form as f64 / 100.0) }
}

const fn injection(mark: Mark, pattern: fn() -> &'static JsRegex, message: &'static str, priority: f64) -> Rule {
    Rule { priority, ..Rule::new(mark, SecurityCategory::SqlInjection, HIGH, pattern, message) }
}

/// Whether a quoted text is followed by a `+`.
fn has_quote_plus(text: &str) -> bool {
    text.match_indices('+').any(|(at, _)| trim_end(&text[..at]).ends_with(['"', '\'', '`']))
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
// port: src/core/security-scanner.ts#GENERIC_RULES@e6d697196810
static RULES: [Rule; 12] = [
    secret(
        Mark::ASSIGNMENT,
        || js_regex!(r#"(?:password|passwd|pwd|secret|api_key|apikey|token|auth_token|private_key)\s*[=:]\s*['"](?![\s./+])[^'"]{4,}['"]"#, "i"),
        "Hardcoded secret detected. Use environment variables or a secrets manager.",
        10.0,
    ),
    leaked(Mark::CLOUD_KEY, 0, leaked!("AWS access key")),
    leaked(Mark::CODE_HOST_TOKEN, 1, leaked!("GitHub token")),
    leaked(Mark::CODE_LAB_TOKEN, 2, leaked!("GitLab token")),
    leaked(Mark::PAYMENT_KEY, 3, leaked!("Stripe live key")),
    leaked(Mark::CHAT_TOKEN, 4, leaked!("Slack token")),
    leaked(Mark::MAPS_KEY, 5, leaked!("Google API key")),
    leaked(Mark::PRIVATE_KEY, PRIVATE_KEY, leaked!("private key")),
    leaked(Mark::CONNECTION, 7, leaked!("database password in a connection URL")),
    Rule {
        reads: Reads::Text,
        can_match: has_quote_plus,
        ..injection(
            Mark::QUERY,
            || {
                js_regex!(
                    r#"\b(?:query|execute|executeQuery|executeUpdate|createQuery|createNativeQuery|prepareStatement|rawQuery|SqlCommand|FromSqlRaw|ExecuteSqlRaw)\s*\(\s*(["'`])(?=(?:\\.|(?!\1)[^\\])*?\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|FROM|INTO|VALUES|SET)\b)(?:\\.|(?!\1)[^\\])*\1\s*\+"#,
                    "gi"
                )
            },
            "Possible SQL injection via string concatenation. Use parameterized queries.",
            11.0,
        )
    },
    Rule {
        can_match: |line| line.contains("${"),
        interpolates: true,
        ..injection(
            Mark::STATEMENT,
            || {
                js_regex!(
                    r"\b(?:SELECT\s[\w*,\s]+?FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^`\n]*\$\{|\$\{[^}\n]*\}[^`\n]*\b(?:SELECT\s[\w*,\s]+?FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b",
                    "i"
                )
            },
            "Possible SQL injection via template literal. Use parameterized queries.",
            12.0,
        )
    },
    Rule {
        priority: 30.0,
        not_behind: Some(|| js_regex!(r"\b(?:def|function|func|fun|fn|sub|private|public|protected|internal|static|async|override|abstract|readonly)$")),
        ..Rule::new(
            Mark::EVAL,
            SecurityCategory::EvalExec,
            SecuritySeverity::Medium,
            || js_regex!(r"(?:(?<![.\w$>:])|(?<=\b(?:window|globalThis|self|global|Kernel|builtins|binding)\.))eval\s*\("),
            "eval() executes arbitrary code. Avoid or validate input strictly.",
        )
    },
];
