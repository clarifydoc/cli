//! The words on a line, or on the one above it, that say a finding there is none.

use js_regex::js_regex;
use model::{is_space, Literal, SecurityCategory};

// port: src/core/security-rules.ts#isSuppressed@e2c69f6412a9
pub(super) fn is_suppressed(category: SecurityCategory, line: &str, above: &str) -> bool {
    silences(line, category) || js_regex!(r"\bclarifydoc-ignore-next-line\b(.*)$").first_group(above).is_some_and(|names| covers(names, category))
}

// port: src/core/security-rules.ts#suppressionOf@85bc1752e897
fn silences(line: &str, category: SecurityCategory) -> bool {
    if let Some(names) = js_regex!(r"\bclarifydoc-ignore(?!-next-line)\b(.*)$").first_group(line) {
        return covers(names, category);
    }
    js_regex!(r"\b(?:nosec|NOSONAR)\b").test(line) || (category == SecurityCategory::HardcodedSecret && js_regex!(r"#\s*noqa\b[^#\n]*\bS10[567]\b").test(line))
}

/// Whether the words behind the mark name the rule, or none at all: prose is no name.
fn covers(names: &str, category: SecurityCategory) -> bool {
    let mut named = names.split(|c: char| is_space(c) || ",:;".contains(c)).filter_map(category_named).peekable();
    named.peek().is_none() || named.any(|named| named == category)
}

/// The rule that a word names, with or without the name of the tool before it and signs behind it.
// port: src/core/security-rules.ts#ruleCategory@612a0b614349
// port: src/core/security-rules.ts#SECURITY_CATEGORIES@abe586419370
fn category_named(word: &str) -> Option<SecurityCategory> {
    let name = word.trim_end_matches(|c: char| !c.is_ascii_alphanumeric() && !"_/-".contains(c));
    let name = name.strip_prefix("clarifydoc/").unwrap_or(name);
    // `external` is the finding of another tool, not a rule.
    SecurityCategory::ALL.iter().copied().find(|own| *own != SecurityCategory::External && matches!(own.literal(), Literal::Text(text) if text == name))
}
