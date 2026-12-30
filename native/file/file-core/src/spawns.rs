//! The scripts of the project that a file runs as processes of their own (`process-spawns.ts`).

use js_regex::{js_regex, JsRegex};
use model::{closing, is_space, Hidden, BRACKETS};

/// The paths that are given to the calls a pattern finds, up to their bracket, each once and with the place of its call.
///
// port: src/extractors/plugins/shared/process-spawns.ts#spawnedScripts@fe7111b2f1b6
pub fn spawned_scripts<'t>(text: &'t str, calls: &JsRegex) -> Vec<(&'t str, usize)> {
    let mut all: Vec<(&str, usize)> = Vec::new();
    for call in calls.match_all(text) {
        for literal in js_regex!(r#"["'`]([^"'`$]+)["'`]"#, "g").match_all(argument_text(text, call.end() - 1)) {
            for word in literal.get(1).unwrap_or_default().split(is_space) {
                if !is_script(from_here(word)) {
                    continue;
                }
                let path = word.strip_prefix("./").filter(|rest| rest.starts_with("../")).unwrap_or(word);
                if is_script(from_here(path)) && !path.starts_with('/') && !all.iter().any(|(known, _)| *known == path) {
                    all.push((path, call.start()));
                }
            }
        }
    }
    all
}

/// A path without its first step, where that is `./` or `../`.
fn from_here(path: &str) -> &str {
    path.strip_prefix("../").or_else(|| path.strip_prefix("./")).unwrap_or(path)
}

// port: src/extractors/plugins/shared/process-spawns.ts#SCRIPT@a8495063c695
fn is_script(path: &str) -> bool {
    js_regex!(r"^[\w./@-]+\.(?:js|mjs|cjs|ts|mts|py|sh|bash|rb|pl|php|ps1)$").test(path)
}

/// The arguments of the call whose bracket opens at a place. Empty where it does not end soon.
///
// port: src/extractors/plugins/shared/process-spawns.ts#argText@e9afa4ef1529
fn argument_text(text: &str, open: usize) -> &str {
    const LONGEST: usize = 2000;
    let end = closing(text, open, Hidden::strings("\"'`", ""), BRACKETS);
    let near = end.filter(|end| end - open < LONGEST || js_regex::units(&text[open..*end]) < LONGEST);
    near.map_or("", |end| &text[open + 1..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_script_is_found_once() {
        let calls = JsRegex::new(r"\bkick\(", "g").unwrap();
        let found = |text| spawned_scripts(text, &calls);
        assert_eq!(found("kick('./a.py --all'); kick(\"./../b.sh\", \"a.py\", './a.py', '/c.rb')"), [("./a.py", 0), ("../b.sh", 22), ("a.py", 22)]);
        assert_eq!((found("kick('a.txt', a.js)"), found("kick('a.js'")), (vec![], vec![]));
    }
}
