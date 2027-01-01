//! The scripts of the project that a file runs as processes of their own (`process-spawns.ts`).

use std::borrow::Cow;

use js_regex::{js_regex, JsRegex};
use model::{closing, is_space, Hidden, BRACKETS};

/// The paths that are given to the calls a pattern finds, up to their bracket, each once and with the place of its call. If one of
/// them is told from the folder of the file, the others of the call are none: `./` stands before it.
///
// port: src/extractors/plugins/shared/process-spawns.ts#spawnedScripts@fe7111b2f1b6
pub fn spawned_scripts<'t>(text: &'t str, calls: &JsRegex) -> Vec<(Cow<'t, str>, usize)> {
    let mut all: Vec<(Cow<str>, usize)> = Vec::new();
    for call in calls.match_all(text) {
        let mut add = |path: Cow<'t, str>| {
            let path = if path.starts_with("./../") { path.strip_prefix("./").map_or_else(String::new, str::to_owned).into() } else { path };
            if is_script(from_here(&path)) && !path.starts_with('/') && !all.iter().any(|(known, _)| *known == path) {
                all.push((path, call.start()));
            }
        };
        let arguments = argument_text(text, call.end() - 1);
        let beside = beside_file(arguments);
        if !beside.is_empty() {
            beside.into_iter().for_each(add);
            continue;
        }
        for literal in js_regex!(r#"["'`]([^"'`$]+)["'`]"#, "g").match_all(arguments) {
            let words = literal.get(1).unwrap_or_default().split(is_space);
            words.filter(|word| is_script(from_here(word))).for_each(|word| add(word.into()));
        }
    }
    all
}

/// The paths from the folder of the file: `path.join(__dirname, "jobs", "nightly.js")`, `new URL("./resize.js", import.meta.url)`.
///
// port: src/extractors/plugins/shared/process-spawns.ts#anchoredJoins@2d25b5b78690
fn beside_file(arguments: &str) -> Vec<Cow<'_, str>> {
    let joined = js_regex!(
        r#"(?:path\.)?(?:join|resolve)\(\s*(?:__dirname|import\.meta\.dirname|os\.path\.dirname\(\s*(?:os\.path\.(?:abspath|realpath)\(\s*)?__file__\s*\)?\s*\))\s*,\s*((?:(?:"[^"']+"|'[^"']+')\s*(?:,\s*)?)+)\)"#,
        "g"
    );
    let address = js_regex!(r#"new\s+URL\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]\s*,\s*import\.meta\.url"#, "g");
    let joined = joined.match_all(arguments).map(|joined| {
        let parts = js_regex!(r#"["']([^"']+)["']"#, "g").match_all(joined.get(1).unwrap_or_default());
        let path = parts.filter_map(|part| part.get(1)).collect::<Vec<_>>().join("/");
        ["./", path.strip_prefix("./").unwrap_or(&path)].concat().into()
    });
    joined.chain(address.match_all(arguments).filter_map(|address| address.get(1)).map(Cow::from)).collect()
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
    // No character takes more than three bytes a unit.
    let text = &text[..text.floor_char_boundary(open + 3 * LONGEST)];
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
        let found = |text: &'static str| spawned_scripts(text, &calls).into_iter().map(|(path, at)| (path.into_owned(), at)).collect::<Vec<_>>();
        let rows = [("./a.py", 0), ("../b.sh", 22), ("a.py", 22)].map(|(path, at)| (path.to_owned(), at));
        assert_eq!(found("kick('./a.py --all'); kick(\"./../b.sh\", \"a.py\", './a.py', '/c.rb')"), rows);
        assert_eq!((found("kick('a.txt', a.js)"), found("kick('a.js'")), (vec![], vec![]));
        for (blank, count) in [(" ", 1992), ("\u{3000}", 1992), ("é", 1992)] {
            let text = |count| format!("kick('a.js'{})", blank.repeat(count)).leak() as &'static str;
            assert_eq!((found(text(count)).len(), found(text(count + 1)).len()), (1, 0), "{blank}");
        }
    }

    #[test]
    fn a_path_from_the_folder_of_the_file_stands_alone() {
        let calls = JsRegex::new(r"\bkick\(", "g").unwrap();
        let found = |text: &'static str| spawned_scripts(text, &calls).into_iter().map(|(path, _)| path.into_owned()).collect::<Vec<_>>();
        assert_eq!(found("kick('a.js', path.join(__dirname, './jobs', \"b.js\"), new URL('../c.js', import.meta.url))"), ["./jobs/b.js", "../c.js"]);
        assert_eq!(found("kick([os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gen.py')])"), ["./gen.py"]);
        assert_eq!(found("kick(resolve(__dirname, '..', 'd.js')); kick(join(__dirname, name, 'e.js'))"), ["../d.js", "e.js"]);
    }
}
