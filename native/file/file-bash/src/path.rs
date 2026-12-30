//! The programs that a test of bats finds through `PATH`: the test, or a helper that it loads, puts a folder in front of it,
//! and `run club-park` then starts the script of that name. Only folders that are said from the test's own one are known.

use file_core::File;
use js_regex::{js_regex, Match};
use lookup::{LookupMap, LookupSet};
use model::posix;

use crate::bats::is_bats;

// port: src/extractors/plugins/bash/bats-path.ts#MAX_HELPERS@c68076496c60
const MAX_HELPERS: usize = 8;

/// The files and folders that the reading of a file needs: the helpers first, for they say which folders there are.
pub fn needs(file: &File) -> Vec<String> {
    if is_bats(file.path) {
        scripts(file).err().unwrap_or_default()
    } else {
        Vec::new()
    }
}

/// The scripts by their names, each with its path in the project, or what is to be known first. The first folder of the
/// `PATH` wins, and a command that the test or a helper defines is none of a folder.
// port: src/extractors/plugins/bash/bats-path.ts#batsPathCommands@d0f5f8afdb55
pub fn scripts<'t>(file: &File<'t>) -> Result<LookupMap<&'t str, String>, Vec<String>> {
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
        let Some(names) = said(file, &asked) else {
            asks.push(asked);
            continue;
        };
        let path = posix::normalize(&folder.replace('\\', "/"));
        let path = path.strip_suffix('/').unwrap_or(&path);
        let path = if path == "." { "" } else { path };
        for name in names.unwrap_or("").split('\n').filter(|name| !name.is_empty() && !own.contains(name)) {
            scripts.entry(name).or_insert_with(|| [path, "/", name].concat());
        }
    }
    if asks.is_empty() {
        Ok(scripts)
    } else {
        Err(asks)
    }
}

/// The group of a match that is there, of several of which one is.
pub fn group_of<'t>(found: Match<'t>) -> Option<&'t str> {
    (1..=found.group_count()).find_map(|group| found.get(group))
}

/// What the project holds at a path: nothing is known yet, there is no such file, or its text.
fn said<'t>(file: &File<'t>, path: &str) -> Option<Option<&'t str>> {
    file.other_files.iter().find(|other| other.path == path).map(|other| other.text)
}

/// The texts of the helpers that a test loads, which lie beside it.
// port: src/extractors/plugins/bash/bats-path.ts#loadedHelpers@05408ab1b338
fn helpers<'t>(file: &File<'t>, test_folder: &str) -> Result<Vec<&'t str>, Vec<String>> {
    let (mut texts, mut asks) = (Vec::new(), Vec::new());
    for line in file.text.split('\n').filter(|line| line.contains("load")) {
        if texts.len() >= MAX_HELPERS {
            break;
        }
        let Some(name) = js_regex!(r#"^[ \t]*load[ \t]+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+))[ \t]*(?:#.*)?$"#).exec(line, 0).and_then(group_of)
        else {
            continue;
        };
        let path = posix::join(test_folder, name);
        let endings: &[&str] = if name.ends_with(".bash") || name.ends_with(".sh") { &[""] } else { &[".bash", ".sh"] };
        for ending in endings {
            let path = [&path, *ending].concat();
            match said(file, &path) {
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
// port: src/extractors/plugins/bash/bats-path.ts#pathFolders@974370c3915c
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
        let Some(value) = js_regex!(r#"^[ \t]*(?:export[ \t]+)?PATH=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;]+))"#).exec(line, 0).and_then(group_of) else { continue };
        let parts: Vec<&str> = value.split(':').collect();
        let Some(old) = parts.iter().position(|part| matches!(*part, "$PATH" | "${PATH" | "$PATH}" | "${PATH}")) else {
            folders.clear();
            continue;
        };
        let added = parts[..old].iter().filter_map(|part| {
            let own = js_regex!(r"^\$\{?BATS_TEST_DIRNAME\}?(?=\/|$)").exec(*part, 0)?;
            let below = &part[own.end()..];
            (!below.contains(['$', '`', '*', '?'])).then(|| posix::join(test_folder, below))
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
            if let Some(name) = js_regex!(r"^[ \t]*(?:function[ \t]+([\w.+-]+)|([\w.+-]+)[ \t]*\(\))").exec(line, 0).and_then(group_of) {
                names.insert(name);
            }
        }
    }
    names
}
