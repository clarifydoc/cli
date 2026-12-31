//! The programs that a test of bats finds through `PATH`: the test, or a helper that it loads, puts a folder in front of it,
//! and `run club-park` then starts the script of that name. Only folders that are said from the test's own one are known.

use file_core::File;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::posix;

// port: src/extractors/plugins/bash/bats-path.ts#MAX_HELPERS@c68076496c60
const MAX_HELPERS: usize = 8;

/// The scripts by their names, each with its path in the project, or what is to be known first. The first folder of the
/// `PATH` wins, and a command that the test or a helper defines is none of a folder.
// port: src/extractors/plugins/bash/bats-path.ts#batsPathCommands@cfd0c7959cc0
pub fn scripts<'t>(file: &File<'t>) -> Result<LookupMap<&'t str, &'t str>, Vec<String>> {
    let path = file.path.replace('\\', "/");
    let test_folder = Some(posix::dirname(&path)).filter(|folder| *folder != ".").unwrap_or("");
    let helpers = helpers(file, test_folder)?;
    let mut folders = Vec::new();
    for helper in &helpers {
        put_before(&mut folders, helper, test_folder, false);
    }
    put_before(&mut folders, file.text, test_folder, true);

    let mut scripts = LookupMap::new();
    if folders.is_empty() {
        return Ok(scripts);
    }
    let own = own_commands(helpers.iter().copied().chain([file.text]));
    let mut asks = Vec::new();
    for folder in &folders {
        // The path of a folder ends so.
        let asked = [folder, "/"].concat();
        let Some(found) = file.other(&asked) else {
            asks.push(asked);
            continue;
        };
        for path in found.unwrap_or("").split('\n').filter(|path| !path.is_empty()) {
            let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
            if !own.contains(name) {
                scripts.entry(name).or_insert(path);
            }
        }
    }
    if asks.is_empty() {
        Ok(scripts)
    } else {
        Err(asks)
    }
}

/// Whether a path is that of a script by its ending.
pub fn is_script(path: &str) -> bool {
    path.ends_with(".sh") || path.ends_with(".bash")
}

/// The texts of the helpers that a test loads, which lie beside it.
// port: src/extractors/plugins/bash/bats-path.ts#loadedHelpers@05408ab1b338
fn helpers<'t>(file: &File<'t>, test_folder: &str) -> Result<Vec<&'t str>, Vec<String>> {
    let (mut texts, mut asks) = (Vec::new(), Vec::new());
    for line in file.text.split('\n').filter(|line| line.contains("load")) {
        if texts.len() >= MAX_HELPERS {
            break;
        }
        let Some(name) = js_regex!(r#"^[ \t]*load[ \t]+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+))[ \t]*(?:#.*)?$"#)
            .exec(line, 0)
            .and_then(|load| load.first_of(1..=3))
        else {
            continue;
        };
        let path = posix::join(test_folder, name);
        let endings: &[&str] = if is_script(name) { &[""] } else { &[".bash", ".sh"] };
        for ending in endings {
            let path = [&path, *ending].concat();
            match file.other(&path) {
                Some(Some(text)) => {
                    texts.push(text);
                    break;
                }
                Some(None) => {}
                None => {
                    asks.push(path);
                    break;
                }
            }
        }
    }
    if asks.is_empty() {
        Ok(texts)
    } else {
        Err(asks)
    }
}

/// Puts the folders that a text names before the `PATH` in front of those known. One that drops the old `PATH` begins
/// again. What stands in the body of one test is that test's own and says nothing of the file.
// port: src/extractors/plugins/bash/bats-path.ts#pathFolders@c9e0362ba176
fn put_before(folders: &mut Vec<String>, text: &str, test_folder: &str, has_tests: bool) {
    let mut is_in_test = false;
    for line in text.split('\n') {
        if is_in_test {
            is_in_test = !line.starts_with('}');
            continue;
        }
        if has_tests && line.contains("@test") && js_regex!(r"^[ \t]*@test\b").test(line) {
            is_in_test = !line.trim_end_matches([' ', '\t']).ends_with('}');
            continue;
        }
        if !line.contains("PATH=") {
            continue;
        }
        let Some(value) =
            js_regex!(r#"^[ \t]*(?:export[ \t]+)?PATH=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;]+))"#).exec(line, 0).and_then(|path| path.first_of(1..=3))
        else {
            continue;
        };
        let parts: Vec<&str> = value.split(':').collect();
        let Some(old) = parts.iter().position(|part| matches!(*part, "$PATH" | "${PATH" | "$PATH}" | "${PATH}")) else {
            folders.clear();
            continue;
        };
        let added = parts[..old].iter().filter_map(|part| {
            let own = js_regex!(r"^\$\{?BATS_TEST_DIRNAME\}?(?=\/|$)").exec(*part, 0)?;
            let below = &part[own.end()..];
            (!below.contains(['$', '`', '*', '?'])).then(|| posix::join(if test_folder.is_empty() { "." } else { test_folder }, below))
        });
        folders.splice(0..0, added.collect::<Vec<_>>());
    }
}

/// The names of the functions and of the aliases that the texts define.
fn own_commands<'t>(texts: impl Iterator<Item = &'t str>) -> LookupSet<&'t str> {
    let mut names = LookupSet::default();
    for line in texts.flat_map(|text| text.split('\n')) {
        if line.contains("alias") {
            if let Some(name) = js_regex!(r"^[ \t]*alias[ \t]+([\w.+-]+)=").first_group(line) {
                names.insert(name);
            }
        }
        if line.contains("()") || line.contains("function") {
            if let Some(name) =
                js_regex!(r"^[ \t]*(?:function[ \t]+([\w.+-]+)|([\w.+-]+)[ \t]*\(\))").exec(line, 0).and_then(|function| function.first_of(1..=2))
            {
                names.insert(name);
            }
        }
    }
    names
}
