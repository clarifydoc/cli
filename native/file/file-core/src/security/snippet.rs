//! The line that a finding quotes.

use js_regex::js_regex;
use model::{cut_text, trim};

use super::rules::{FORMATS, PRIVATE_KEY};
use super::SNIPPET;

const MASK: &str = "********";

/// The line without the space around it, cut. Of a credential's line every value is masked: what is put out goes on, and
/// nobody may read a credential from it.
// port: src/core/security-scanner.ts#snippetOf@e02c23a26916
pub(super) fn of(line: &str, secret: bool) -> String {
    let line = trim(line);
    if !secret {
        return cut_text(line, SNIPPET).to_string();
    }
    let mut text = js_regex!(r#"(:\/\/[^\s:@/'"`]+:)([^\s@/'"`]+)@"#, "g").replace(line, &format!("$1{MASK}@"));
    for (n, format) in FORMATS.iter().enumerate() {
        if n != PRIVATE_KEY {
            text = format().replace(&*text, MASK);
        }
    }
    let masked = js_regex!(r#"(['"`])((?:\\.|(?!\1)[^\\])+)\1"#, "g").replace(&*text, &format!("$1{MASK}$1"));
    cut_text(&masked, SNIPPET).to_string()
}
