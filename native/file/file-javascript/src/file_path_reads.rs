//! Files that the code opens by a path it writes out: `fs.readFileSync("./config/league.json")`, also with a `path.join(…)` or a
//! `path.resolve(…)` of literals in it. A path that starts at `__dirname` is one beside the file only.

use file_tree::Node;
use js_regex::{built, js_regex, JsRegex};
use model::without_space;

use crate::index::Index;
use crate::records::{FilePathRead, Text};
use crate::syntax::{fields, kinds, Steps};

/// A text with no hole in it.
// port: src/extractors/plugins/javascript/file-path-reads.ts#STRING@dc5cd3ade080
const STRING: &str = r#"(?:"[^"\\$]*"|'[^'\\$]*'|`[^`\\$]*`)"#;

// port: src/extractors/plugins/javascript/file-path-reads.ts#extractJavaScriptFilePathReads@e29e7fff521b
// port: src/extractors/plugins/javascript/file-path-reads.ts#ONE@6f3fe5114453
// port: src/extractors/plugins/javascript/file-path-reads.ts#JOINED@0de65dfe4f2b
pub fn extract_java_script_file_path_reads<'t>(index: &Index<'t>) -> Vec<FilePathRead<'t>> {
    if !js_regex!(r"\bfs\b|\bfsp\b").test(index.text) {
        return Vec::new();
    }
    let (k, f) = (kinds(), fields());
    let mut found = Vec::new();
    for call in index.of(k.call_expression) {
        let Some(arguments) = call.child(f.arguments).filter(|_| opens_a_file(call)) else { continue };
        let line = index.line(call);
        let one = built!(JsRegex::new(&[r"^\(\s*(", STRING, r")\s*[,)]"].concat(), ""));
        if let Some(path) = one.first_group(arguments.text()) {
            if path.len() > 2 {
                found.push(FilePathRead { parts: vec![inside(path)], line, anchor: None });
            }
            continue;
        }
        let Some(join) = arguments.named_child(0).filter(|first| first.is(k.call_expression) && joins(*first)) else { continue };
        let joined = built!(JsRegex::new(&[r"^\(\s*(__dirname\s*,\s*)?(", STRING, r"(?:\s*,\s*", STRING, r")*)\s*,?\s*\)$"].concat(), ""));
        let Some(joined) = join.child(f.arguments).and_then(|arguments| joined.exec(arguments.text(), 0)) else { continue };
        let parts: Vec<_> = built!(JsRegex::new(STRING, "g")).match_all(joined.get(2).unwrap_or_default()).map(|part| inside(part.as_str())).collect();
        if parts.first().is_some_and(|first| !first.is_empty()) {
            found.push(FilePathRead { parts, line, anchor: joined.get(1).map(|_| "file") });
        }
    }
    found
}

fn inside(literal: &str) -> Text<'_> {
    literal[1..literal.len() - 1].into()
}

/// What is called, without the space in it, and the name of its member. That is asked for first: a chain can be long.
fn callee<'t>(call: Node<'t>, has_name: impl Fn(&str) -> bool) -> Option<(Text<'t>, &'t str)> {
    let (k, f) = (kinds(), fields());
    let member = call.child_of(f.function, k.member_expression)?;
    let name = member.text_of(f.property).filter(|name| has_name(name))?;
    Some((without_space(member.text()), name))
}

// port: src/extractors/plugins/javascript/file-path-reads.ts#FS_METHODS@d68fc28ce690
// port: src/extractors/plugins/javascript/file-path-reads.ts#FS_RECEIVERS@764e2956554d
fn opens_a_file(call: Node) -> bool {
    let opened = callee(call, |name| matches!(name, "readFileSync" | "readFile" | "createReadStream" | "existsSync"));
    opened.is_some_and(|(callee, name)| {
        // A comment between the two is no part of either.
        let receiver = callee.strip_suffix(name).and_then(|before| before.strip_suffix('.'));
        matches!(receiver, Some("fs" | "fs.promises" | "fsp" | "promises"))
    })
}

// port: src/extractors/plugins/javascript/file-path-reads.ts#JOINERS@162a540472f3
fn joins(call: Node) -> bool {
    callee(call, |name| matches!(name, "join" | "resolve")).is_some_and(|(callee, _)| matches!(&*callee, "path.join" | "path.resolve"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_path_that_is_written_out_is_read() {
        let read = |text: &str| {
            with_tree(text, |index| {
                let told = |read: FilePathRead| format!("{}{}", read.anchor.map_or(String::new(), |anchor| format!("{anchor}: ")), read.parts.join(" + "));
                extract_java_script_file_path_reads(index).into_iter().map(told).collect::<Vec<_>>()
            })
        };
        let text = "fs.readFile('./club.json', show); fs . promises\n.readFile(path.join(__dirname, 'kits', `home.json`)); fsp.readFile('');
fs.readFile(name); fs.readFile(path.join(name, 'kits')); fs.writeFile('./out.json'); garage.readFile('./car.json');";
        assert_eq!(read(text), ["./club.json", "file: kits + home.json"]);
        assert_eq!(read("fs./* kit */readFile('./a.json'); fs /* kit */.readFile('./b.json')"), [""; 0]);
    }
}
