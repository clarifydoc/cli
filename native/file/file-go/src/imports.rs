//! What a file imports, and the scripts that it starts.

use std::borrow::Cow;

use file_core::spawned_scripts;
use file_program::Import;
use js_regex::{js_regex, JsRegex, Match};
use model::{is_word, trim_end};

use crate::syntax::cut_at_slashes;
use crate::text::Text;

/// One import: maybe a name for it (or `_`, `.`), and the path in quotes.
// port: src/extractors/plugins/go/imports.ts#SPEC@b92849b91f99
fn entry() -> &'static JsRegex {
    js_regex!(r#"^\s*(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"]+)""#)
}

/// The name that a package is taken to have by a part of its path: without a leading `go-`, up to the first character that no
/// name has.
///
// port: src/extractors/plugins/go/imports.ts#assumedName@17fd0d3adfd3
fn assumed_name(part: &str) -> &str {
    let named = part.strip_prefix("go-").unwrap_or(part);
    let end = named.find(|c| !is_word(c)).unwrap_or(named.len());
    if end == 0 {
        part
    } else {
        &named[..end]
    }
}

/// The names that a path gives its package where the file has none for it: its last part and what that is taken to mean, and
/// those of the part before a version.
///
// port: src/extractors/plugins/go/imports.ts#packageNamesOfPath@79b7f0a8163a
fn package_names(path: &str) -> Vec<Cow<'_, str>> {
    let (before, last) = path.rsplit_once('/').map_or((None, path), |(before, last)| (Some(before), last));
    let versioned = before.filter(|_| js_regex!(r"^v(?:[2-9]|[1-9]\d+)$").test(last));
    let named = versioned.map_or(last, |before| before.rsplit('/').next().unwrap_or_default());
    let mut names: Vec<Cow<str>> = Vec::with_capacity(3);
    for name in [assumed_name(named), named, last] {
        if !names.iter().any(|known| known == name) {
            names.push(name.into());
        }
    }
    names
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
        let line = cut_at_slashes(line);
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
// port: src/extractors/plugins/shared/process-spawns.ts#spawnImports@c8b77594f453
pub fn spawned<'t>(text: &Text<'t>) -> Vec<Import<'t>> {
    let source = text.forms.text;
    if !source.contains("exec.Command") || !js_regex!(r"\bexec\.Command").test(source) {
        return Vec::new();
    }
    let scripts = spawned_scripts(source, js_regex!(r"\bexec\.Command(?:Context)?\s*\(", "g")).into_iter();
    scripts.map(|(path, at)| Import { source: path.into(), line: text.forms.row_of(at) as u32 + 1, runs: true, ..Import::default() }).collect()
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
    fn a_directory_may_be_named_around_its_package() {
        let names = |path: &str| read(&format!("import \"{path}\"")).remove(0).1;
        let found = ["a/go-pitch", "a/lineup.go", "a/go-turf/v2", "a/whistle-go", "a/go"].map(names);
        assert_eq!(found, ["pitch go-pitch", "lineup lineup.go", "turf go-turf v2", "whistle whistle-go", "go"]);
    }

    #[test]
    fn a_script_that_is_run_is_one() {
        let text = "exec.Command(\"python3\", \"tools/kick.py --all\")\nexec.CommandContext(ctx,\n \"./run.sh\", `./../a.rb`, \"/b.sh\", \"git\")\nmyexec.Command(\"y.js\")\nexec.Command(\"tools/kick.py\", \"x.js\")";
        assert_eq!(read(text), [row("tools/kick.py", "", 1), row("./run.sh", "", 2), row("../a.rb", "", 2), row("x.js", "", 5)]);
        assert_eq!(read(&format!("exec.Command(\"{}\", \"a.sh\")", "x".repeat(1989))).len(), 0);
        assert_eq!(read(&format!("exec.Command(\"{}\", \"a.sh\")", "x".repeat(1988))).len(), 1);
    }
}
