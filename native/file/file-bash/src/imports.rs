//! What a script loads (`source lib/kit.sh`) and runs by its path (`./bin/kickoff.sh`, `bash kickoff.sh`).

use std::borrow::Cow;

use file_syntax::{Import, Runs};
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::trim;

use crate::commands::{operand_text, operands};
use crate::kinds::Kinds;

/// The imports, in the order of the text. Commands and assignments are given in that order.
#[derive(Default)]
pub struct Imports<'t> {
    pub found: Vec<Import<'t>>,
    /// The variables that hold the folder of the script.
    own_folder: LookupSet<&'t str>,
}

impl<'t> Imports<'t> {
    // port: src/extractors/plugins/bash/imports.ts#BashImportExtractor.collectImports@dc0e1d0de4da
    pub fn assignment(&mut self, node: Node<'t>, kinds: &Kinds) {
        let name = node.child(kinds.name).map_or("", Node::text);
        let of_script = |value: Node| own_folder(trim(operand_text(value, kinds))).is_some();
        if !name.is_empty() && node.child(kinds.value).is_some_and(of_script) {
            self.own_folder.insert(name);
        }
    }

    /// `program` is what the command runs.
    pub fn command(&mut self, node: Node<'t>, program: Option<&'t str>, kinds: &Kinds) {
        let name = node.child(kinds.name).map_or("", Node::text);
        let line = node.row() as u32 + 1;
        let first = || operands(node, kinds).next().map(|operand| operand_text(operand, kinds));
        let is_script = |path: &str| path.ends_with(".sh") || path.ends_with(".bash");
        if let (true, Some(path)) = (matches!(name, "source" | "."), first()) {
            self.found.extend(self.path(path).map(|path| Import::new(path, line)));
            return;
        }
        let path = match first().filter(|_| matches!(name, "bash" | "sh" | "zsh" | "dash" | "ksh")).filter(|path| is_script(path)) {
            Some(path) => self.path(path),
            None => program.filter(|program| program.contains('/')).and_then(|program| self.path(program)).filter(|path| is_script(path)),
        };
        self.found.extend(path.map(|path| Import { runs: Some(Runs::BehindTheLine), ..Import::new(path, line) }));
    }

    /// Where a path leads: from the folder of the script (`./lib/kit.sh`) where it says so, else from the folder the script
    /// is run in (`lib/kit.sh`). Nothing for a path from the root, and for one that the shell still has to work out.
    // port: src/extractors/plugins/bash/imports.ts#BashImportExtractor.scriptPath@66419f5fb293
    fn path(&self, raw: &'t str) -> Option<Cow<'t, str>> {
        let mut path = trim(raw);
        path = path.strip_prefix(['"', '\'']).unwrap_or(path);
        path = path.strip_suffix(['"', '\'']).unwrap_or(path);
        let mut is_own = false;
        // What stands behind the folder of the script; a point for that folder is to stand before it.
        let mut behind = Cow::Borrowed(path);
        if let Some(end) = own_folder(path) {
            behind = [".", &path[end..]].concat().into();
            is_own = true;
        }
        if let Some(variable) =
            js_regex!(r"^\$\{?(\w+)\}?(?=\/)").exec(path, 0).filter(|found| !is_own && found.get(1).is_some_and(|name| self.own_folder.contains(name)))
        {
            behind = [".", &path[variable.end()..]].concat().into();
            is_own = true;
        }
        if js_regex!(r"[$`*?]").test(&*behind) || behind.starts_with(['/', '~']) || behind.is_empty() {
            return None;
        }
        let from_here = behind.starts_with(if is_own { "./../" } else { "./" });
        let path = match behind {
            path if !from_here => path,
            Cow::Borrowed(path) => path[2..].into(),
            Cow::Owned(path) => path[2..].to_string().into(),
        };
        Some(path).filter(|path| !path.is_empty())
    }
}

/// The end of a spelling of the folder that the script lies in, where a text begins with one: `$(dirname "$0")`.
// port: src/extractors/plugins/bash/imports.ts#SCRIPT_DIR_RE@093f5a6fab88
fn own_folder(text: &str) -> Option<usize> {
    if !text.starts_with('$') {
        return None;
    }
    js_regex!(r#"^(?:\$\{?BATS_TEST_DIRNAME\}?|\$\(\s*dirname\s+["']?\$(?:0|\{?BASH_SOURCE(?:\[0\])?\}?)["']?\s*\)|\$\{BASH_SOURCE(?:\[0\])?%\/\*\}|\$\(\s*cd\s+["']?\$\(\s*dirname\s+[^)]*\)["']?\s*(?:&&|;)\s*pwd\s*\))"#).exec(text, 0).map(|found| found.end())
}
