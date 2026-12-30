//! What a file imports, and the scripts that it starts.

use std::borrow::Cow;

use file_program::Import;
use js_regex::{js_regex, JsRegex, Match};
use model::{is_space, trim_end};

use crate::text::Text;

/// One import: maybe a name for it (or `_`, `.`), and the path in quotes.
// port: src/extractors/plugins/go/imports.ts#SPEC@b92849b91f99
fn entry() -> &'static JsRegex {
    js_regex!(r#"^\s*(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"]+)""#)
}

/// The names that a path gives its package where the file has none for it: its last part, and the one before a version.
///
// port: src/extractors/plugins/go/imports.ts#packageNamesOfPath@e326cd27ab37
fn package_names(path: &str) -> Vec<Cow<'_, str>> {
    let (before, last) = path.rsplit_once('/').map_or((None, path), |(before, last)| (Some(before), last));
    if let Some(before) = before.filter(|_| js_regex!(r"^v(?:[2-9]|[1-9]\d+)$").test(last)) {
        return vec![before.rsplit('/').next().unwrap_or_default().into(), last.into()];
    }
    match js_regex!(r"\.v\d+$").exec(last, 0) {
        Some(version) => vec![last[..version.start()].into(), last.into()],
        None => vec![last.into()],
    }
}

fn import<'t>(found: &Match<'t>, row: usize) -> Import<'t> {
    let source = found.get(2).unwrap_or_default();
    let (specifiers, in_scope) = match found.get(1) {
        Some("_") => (Vec::new(), false),
        Some(".") => (package_names(source), true),
        Some(name) => (vec![name.into()], false),
        None => (package_names(source), false),
    };
    Import { source: source.into(), specifiers, line: row as u32 + 1, in_scope, ..Import::default() }
}

/// The imports of a file: only what stands in a declaration of them is one.
///
// port: src/extractors/plugins/go/imports.ts#extractGoImports@4249d22e6a10
// port: src/extractors/plugins/go/imports.ts#SINGLE@f870207715c4
// port: src/extractors/plugins/go/imports.ts#BLOCK_OPEN@9cfd127606ed
pub fn imports<'t>(text: &Text<'t>) -> Vec<Import<'t>> {
    imports_in((0..text.count()).map(|row| text.raw(row)))
}

/// The same of the lines of a file in one of their forms.
pub fn imports_in<'t>(lines: impl Iterator<Item = &'t str>) -> Vec<Import<'t>> {
    let mut all = Vec::new();
    let mut in_block = false;
    for (row, line) in lines.enumerate() {
        // A comment ends an import: what stands in quotes there is a path.
        let line = line.find("//").map_or(line, |comment| &line[..comment]);
        if in_block {
            if js_regex!(r"^\s*\)").test(line) {
                in_block = false;
            } else {
                all.extend(entry().exec(line, 0).map(|found| import(&found, row)));
            }
            continue;
        }
        if !line.contains("import") {
            continue;
        }
        if let Some(found) = js_regex!(r#"^\s*import\s+(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"]+)""#).exec(line, 0) {
            all.push(import(&found, row));
        } else if js_regex!(r"^\s*import\s*\(").test(line) {
            let rest = line.split_once('(').map_or("", |(_, rest)| rest);
            all.extend(entry().exec(rest, 0).map(|found| import(&found, row)));
            in_block = !trim_end(rest).ends_with(')');
        }
    }
    all
}

/// The scripts of the project that a file runs as processes of their own, each once.
///
// port: src/extractors/plugins/shared/process-spawns.ts#spawnedScripts@fe7111b2f1b6
// port: src/extractors/plugins/shared/process-spawns.ts#spawnImports@c8b77594f453
pub fn spawned<'t>(text: &Text<'t>) -> Vec<Import<'t>> {
    let mut all: Vec<Import> = Vec::new();
    let source = text.forms.text;
    if !source.contains("exec.Command") || !js_regex!(r"\bexec\.Command").test(source) {
        return all;
    }
    for found in js_regex!(r"\bexec\.Command(?:Context)?\s*\(", "g").match_all(source) {
        let row = text.forms.row_of(found.start());
        for literal in js_regex!(r#"["'`]([^"'`$]+)["'`]"#, "g").match_all(argument_text(source, found.end() - 1)) {
            for word in literal.get(1).unwrap_or_default().split(is_space) {
                if !is_script(word.strip_prefix("../").or_else(|| word.strip_prefix("./")).unwrap_or(word)) {
                    continue;
                }
                let path = word.strip_prefix("./").filter(|rest| rest.starts_with("../")).unwrap_or(word);
                let is_path = is_script(path.strip_prefix("../").or_else(|| path.strip_prefix("./")).unwrap_or(path)) && !path.starts_with('/');
                if is_path && !all.iter().any(|import| import.source == path) {
                    all.push(Import { source: path.into(), line: row as u32 + 1, runs: true, ..Import::default() });
                }
            }
        }
    }
    all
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
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0i32, open);
    while at < bytes.len() {
        match bytes[at] {
            quote @ (b'"' | b'\'' | b'`') => match text[at + 1..].find(quote as char) {
                Some(end) => at += 1 + end,
                None => break,
            },
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    let is_near = at - open < LONGEST || js_regex::units(&text[open..at]) < LONGEST;
                    return if is_near { &text[open + 1..at] } else { "" };
                }
            }
            _ => {}
        }
        at += 1;
    }
    ""
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn read(source: &str) -> Vec<(String, String, u32)> {
        with_text(source, |text| {
            let all = imports(text).into_iter().chain(spawned(text));
            all.map(|import| (import.source.to_string(), import.specifiers.join(" ") + if import.in_scope { "." } else { "" }, import.line)).collect()
        })
    }

    fn row(source: &str, names: &str, line: u32) -> (String, String, u32) {
        (source.into(), names.into(), line)
    }

    #[test]
    fn lines_have_their_imports() {
        let all: Vec<_> = imports_in(["import (", "\t\"a/club\"", ")"].into_iter()).iter().map(|import| (import.source.to_string(), import.line)).collect();
        assert_eq!(all, [("a/club".to_owned(), 2)]);
    }

    #[test]
    fn an_import_has_the_name_of_its_package() {
        let text = "import \"fmt\"\nimport k \"kit/match\"\nimport (\n\t. \"a/club\"\n\t_ \"b\"\n\t\"g/cli/v2\" // \"no\"\n\t\"g/yaml.v3\"\n)\n\"c\"";
        let all = [
            row("fmt", "fmt", 1),
            row("kit/match", "k", 2),
            row("a/club", "club.", 4),
            row("b", "", 5),
            row("g/cli/v2", "cli v2", 6),
            row("g/yaml.v3", "yaml yaml.v3", 7),
        ];
        assert_eq!(read(text), all);
        assert_eq!(read("import (\"a\")\n\"b\"\nimport ( \"v2\"\n\"c/v1\" )"), [row("a", "a", 1), row("v2", "v2", 3), row("c/v1", "v1", 4)]);
    }

    #[test]
    fn a_script_that_is_run_is_one() {
        let text = "exec.Command(\"python3\", \"tools/kick.py --all\")\nexec.CommandContext(ctx,\n \"./run.sh\", `./../a.rb`, \"/b.sh\", \"git\")\nmyexec.Command(\"y.js\")\nexec.Command(\"tools/kick.py\", \"x.js\")";
        assert_eq!(read(text), [row("tools/kick.py", "", 1), row("./run.sh", "", 2), row("../a.rb", "", 2), row("x.js", "", 5)]);
        assert_eq!(read(&format!("exec.Command(\"{}\", \"a.sh\")", "x".repeat(1989))).len(), 0);
        assert_eq!(read(&format!("exec.Command(\"{}\", \"a.sh\")", "x".repeat(1988))).len(), 1);
    }
}
