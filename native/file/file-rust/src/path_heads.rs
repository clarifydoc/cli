//! The crates that a file uses by a path and without a `use`: `serde_json::to_string(&club)`.

use file_program::Import;
use js_regex::js_regex;
use lookup::LookupSet;

/// Such a head is the language, the crate itself or a keyword.
// port: src/extractors/plugins/rust/source.ts#NOT_A_CRATE@035da8f67d87
fn is_crate(head: &str) -> bool {
    !matches!(head, "std" | "core" | "alloc" | "crate" | "self" | "super" | "proc_macro" | "test")
}

/// The names of the crates, sorted. One that the file declares or imports is none.
///
// port: src/extractors/plugins/rust/source.ts#rustPathHeads@c46a31cc538f
pub fn crates<'t>(text: &'t str, imports: &[Import<'t>]) -> Vec<&'t str> {
    if !text.contains("::") {
        return Vec::new();
    }
    let mut known: LookupSet<&str> = LookupSet::new();
    for pattern in [
        js_regex!(r"\bmod\s+([a-z_][a-z0-9_]*)", "g"),
        js_regex!(r"\bas\s+([a-z_][a-z0-9_]*)\s*[;,}]", "g"),
        js_regex!(r"\b(?:let|fn|const|static|enum|struct|trait|type)\s+(?:mut\s+)?([a-z_][a-z0-9_]*)", "g"),
    ] {
        pattern.match_all(text).filter_map(|found| found.get(1)).for_each(|name| {
            known.insert(name);
        });
    }
    for import in imports {
        let parts = import.source.split("::").next().into_iter().chain(import.source.rsplit("::").next());
        parts.chain(import.specifiers.iter().map(|name| &**name)).for_each(|name| {
            known.insert(name);
        });
    }
    let mut out: Vec<&str> = Vec::new();
    for line in text.split('\n') {
        let code = line.find("//").map_or(line, |comment| &line[..comment]);
        if !code.contains("::") {
            continue;
        }
        for found in js_regex!(r"(?<![\w:])([a-z_][a-z0-9_]*)::(?=[A-Za-z_{<*])", "g").match_all(code) {
            let Some(head) = found.get(1).filter(|head| is_crate(head) && !known.contains(head)) else { continue };
            if !js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?use\s").test(&code[..found.start()]) {
                out.push(head);
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crate_is_the_head_of_a_path() {
        let text = "use kit::{a, b};\npub(crate) use stand::*;\nmod pitch;\n#[derive(serde::Serialize)]\nstruct Club;\nlet mut ball = 1;\n\
                    ball::roll(); pitch::mow(); a::b(); crate::c(); tokio::spawn(x); kit::d(); std::mem::take(b); // old::rule()\n\
                    use anyhow::Context as _;\n csv::Reader; Club::play::now(); a::csv::b; tokio:: x;";
        let imports = [Import { source: "kit".into(), specifiers: vec!["a".into(), "b".into()], ..Import::default() }];
        assert_eq!(crates(text, &imports), ["csv", "serde", "tokio"]);
        assert_eq!(crates("tokio", &[]), [""; 0]);
    }
}
