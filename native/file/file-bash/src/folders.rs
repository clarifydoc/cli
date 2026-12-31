//! The variables of a script that hold a path known from the script's own folder.

use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::posix;

/// The script itself: a file in its own folder. No path that holds a `$` leads anywhere.
// port: src/extractors/plugins/bash/folders.ts#SCRIPT@13283a1c7d0a
const SCRIPT: &str = "./$0";
/// What a variable holds that is a different folder in each way through the script.
// port: src/extractors/plugins/bash/folders.ts#SEVERAL@c2b770acaf3e
const SEVERAL: &str = "";
/// How many commands may stand in one another in a value.
// port: src/extractors/plugins/bash/folders.ts#MAX_DEPTH@7993159086d5
const MAX_DEPTH: usize = 8;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// What is set there is gone behind it.
    Own,
    /// One of its ways runs.
    Choice,
    /// It runs or it does not.
    Maybe,
    Function,
}

/// A part of the script that has its own variables, or that may not run.
struct Scope<'t> {
    kind: Kind,
    /// Where its changes begin in the list of all.
    start: usize,
    /// The ways through it that are read.
    ways: usize,
    /// What each changed variable holds at the end of the ways that change it, and how many these are.
    ends: Vec<(&'t str, usize, Option<String>)>,
    places: LookupMap<&'t str, usize>,
    /// One of the ways is always taken.
    is_whole: bool,
    locals: Vec<&'t str>,
}

/// `.` is the folder of the script, `./kits` one below it, `..` the one above. What is set where the script may not come
/// by leaves the path that was known before it.
pub struct Folders<'t> {
    known: LookupMap<&'t str, String>,
    /// What each change since the first open scope replaced.
    changes: Vec<(&'t str, Option<String>)>,
    scopes: Vec<Scope<'t>>,
}

impl Default for Folders<'_> {
    fn default() -> Self {
        let mut known = LookupMap::new();
        for (name, path) in [("0", SCRIPT), ("BASH_SOURCE", SCRIPT), ("BATS_TEST_DIRNAME", ".")] {
            known.insert(name, path.to_string());
        }
        Folders { known, changes: Vec::new(), scopes: Vec::new() }
    }
}

impl<'t> Folders<'t> {
    /// The variable holds what `text` says from here on.
    // port: src/extractors/plugins/bash/folders.ts#Folders.assign@a28dff9bb88b
    pub fn assign(&mut self, name: &'t str, text: &str) {
        let path = self.path_at(text, 0).and_then(|(path, end)| (end == text.len()).then_some(path));
        self.set(name, path);
    }

    /// The variable holds something that is not known.
    // port: src/extractors/plugins/bash/folders.ts#Folders.forget@a016b89e8d26
    pub fn forget(&mut self, name: &'t str) {
        self.set(name, None);
    }

    /// `local DIR`: what the function sets it to is gone behind the function. Whether there is one around.
    // port: src/extractors/plugins/bash/folders.ts#Folders.declareLocal@74dd7c1f120e
    pub fn declare_local(&mut self, name: &'t str) -> bool {
        let function = self.scopes.iter_mut().rfind(|scope| scope.kind == Kind::Function);
        function.map(|function| function.locals.push(name)).is_some()
    }

    // port: src/extractors/plugins/bash/folders.ts#Folders.enter@5803f7a6778e
    pub fn enter(&mut self, kind: Kind) {
        let start = self.changes.len();
        self.scopes.push(Scope { kind, start, ways: 0, ends: Vec::new(), places: LookupMap::new(), is_whole: false, locals: Vec::new() });
    }

    /// The next way through a choice begins (`elif`, `else`, a case).
    // port: src/extractors/plugins/bash/folders.ts#Folders.nextWay@9bd2512e0544
    pub fn next_way(&mut self, is_last: bool) {
        let Some(mut scope) = self.scopes.pop() else { return };
        if scope.kind == Kind::Choice {
            self.end_way(&mut scope);
            scope.is_whole = is_last;
        }
        self.scopes.push(scope);
    }

    // port: src/extractors/plugins/bash/folders.ts#Folders.leave@253373c6a7bc
    pub fn leave(&mut self) {
        let Some(mut scope) = self.scopes.pop() else { return };
        self.end_way(&mut scope);
        if scope.kind == Kind::Own {
            return;
        }
        for (name, ways, path) in scope.ends {
            if scope.locals.contains(&name) {
                continue;
            }
            let is_always_set = scope.is_whole && ways == scope.ways;
            let path = if is_always_set { path } else { either(self.known.get(name).cloned(), path) };
            self.set(name, path);
        }
    }

    /// The path that `text` starts with, as far as it is a known value, and where that ends.
    // port: src/extractors/plugins/bash/folders.ts#Folders.valueAt@4fca97a4907d
    // port: src/extractors/plugins/bash/folders.ts#OPENING_RE@cf4a5f3adbac
    // port: src/extractors/plugins/bash/folders.ts#CLOSING_RE@bc9b27ada2ef
    // port: src/extractors/plugins/bash/folders.ts#VARIABLE_RE@59c507ab0201
    pub fn value_at(&self, text: &str, depth: usize) -> Option<(String, usize)> {
        if !text.starts_with('$') {
            return None;
        }
        if let Some(opening) = js_regex!(r"^\$\(\s*(dirname|cd(?:\s+-P)?|readlink\s+-f|realpath)\s+(?:--\s+)?").exec(text, 0) {
            if depth >= MAX_DEPTH {
                return None;
            }
            let program = opening.get(1).unwrap_or_default();
            let (path, end) = self.path_at(&text[opening.end()..], depth + 1)?;
            let end = opening.end() + end;
            let closing = js_regex!(r"^\s*(?:[&\d]?>\s*(?:\/dev\/null|&\d)\s*)*((?:&&|;)\s*pwd(?:\s+-P)?\s*)?\)").exec(&text[end..], 0)?;
            let is_cd = program.starts_with("cd");
            if closing.get(1).is_some() != is_cd || is_cd && path.contains('$') {
                return None;
            }
            let path = path.strip_suffix('/').unwrap_or(&path);
            let path = if program == "dirname" { folder_of(path) } else { posix::normalize(path) };
            return Some((path, end + closing.end()));
        }
        // `$DIR`, `${DIR}`, `${DIR%/*}`, `${BASH_SOURCE[0]:-$0}`.
        let variable = js_regex!(r"^\$(?:BASH_SOURCE\[0\]|(\w+)|\{(\w+)(?:\[0\])?(%\/\*|:?-(?:\$\{\w+\}|[^(){}])*)?\})").exec(text, 0)?;
        let path = self.known.get(variable.first_of(1..=2).unwrap_or("BASH_SOURCE")).filter(|path| *path != SEVERAL)?;
        // `${DIR%/*}` takes no more than the slash from `./kits/`.
        let folder = || path.strip_suffix('/').map_or_else(|| folder_of(path), str::to_string);
        let path = if variable.get(3) == Some("%/*") { folder() } else { path.clone() };
        Some((path, variable.end()))
    }

    /// A known value and the plain path behind it. Behind a file there is none.
    // port: src/extractors/plugins/bash/folders.ts#Folders.pathAt@3d36f06f0693
    // port: src/extractors/plugins/bash/folders.ts#PLAIN_RE@a5f580d96884
    fn path_at(&self, text: &str, depth: usize) -> Option<(String, usize)> {
        let (path, end) = self.value_at(text, depth)?;
        let rest = js_regex!(r"^(?:\/[\w.-]+)*\/?").exec(&text[end..], 0).map_or(0, |rest| rest.end());
        let rest = &text[end..end + rest];
        if !rest.is_empty() && path.contains('$') {
            return None;
        }
        Some((joined(path, rest), end + rest.len()))
    }

    // port: src/extractors/plugins/bash/folders.ts#Folders.set@05f0c50d1995
    fn set(&mut self, name: &'t str, path: Option<String>) {
        if self.known.get(name) == path.as_ref() {
            return;
        }
        let before = self.put(name, path);
        if !self.scopes.is_empty() {
            self.changes.push((name, before));
        }
    }

    // port: src/extractors/plugins/bash/folders.ts#Folders.put@dcb445db35c3
    fn put(&mut self, name: &'t str, path: Option<String>) -> Option<String> {
        match path {
            Some(path) => self.known.insert(name, path),
            None => self.known.remove(name),
        }
    }

    /// Keeps what the way that ends here changed, and takes the changes back.
    // port: src/extractors/plugins/bash/folders.ts#Folders.endWay@532a2710f9cb
    fn end_way(&mut self, scope: &mut Scope<'t>) {
        let mut seen = LookupSet::new();
        scope.ways += 1;
        for (name, before) in self.changes.split_off(scope.start).into_iter().rev() {
            let last = self.put(name, before);
            if !seen.insert(name) {
                continue;
            }
            match scope.places.get(name).map(|place| &mut scope.ends[*place]) {
                Some((_, ways, path)) => {
                    *ways += 1;
                    *path = either(path.take(), last);
                }
                None => {
                    scope.places.insert(name, scope.ends.len());
                    scope.ends.push((name, 1, last));
                }
            }
        }
    }
}

/// What a variable holds behind two ways. One that sets it to something unknown is the way out for a rare case.
// port: src/extractors/plugins/bash/folders.ts#either@dfbf3b5bf990
fn either(one: Option<String>, other: Option<String>) -> Option<String> {
    match (one, other) {
        (Some(one), Some(other)) if one != other => Some(SEVERAL.to_string()),
        (one, other) => one.or(other),
    }
}

/// Two parts of a path with one slash between them, where the second one begins with it.
// port: src/extractors/plugins/bash/folders.ts#joined@ce87ce174739
pub fn joined(folder: String, rest: &str) -> String {
    let rest = if folder.ends_with('/') { rest.strip_prefix('/').unwrap_or(rest) } else { rest };
    folder + rest
}

/// The folder a file or a folder is in.
// port: src/extractors/plugins/bash/folders.ts#folderOf@abb707bb5a89
fn folder_of(path: &str) -> String {
    if path == "." {
        return "..".to_string();
    }
    if path.split('/').all(|part| part == "..") {
        return [path, "/.."].concat();
    }
    path.rsplit_once('/').map_or(".", |(folder, _)| folder).to_string()
}
