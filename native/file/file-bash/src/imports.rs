//! What a script loads (`source lib/kit.sh`) and runs by its path (`./bin/kickoff.sh`, `bash kickoff.sh`).

use std::borrow::Cow;

use file_core::{Import, Runs};
use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use crate::commands::{operand_text, operands};
use crate::kinds::Kinds;
use crate::path::is_script;

/// The imports, in the order of the text. Commands and assignments are given in that order.
#[derive(Default)]
pub struct Imports<'t> {
    pub found: Vec<Import<'t>>,
    /// The variables that hold a folder or a file known from the folder of the script (`.`, `./..`).
    folders: LookupMap<&'t str, String>,
}

impl<'t> Imports<'t> {
    /// What a variable holds from here on. One that is set to something else is known no more, unless that is made from
    /// itself.
    // port: src/extractors/plugins/bash/imports.ts#BashImportExtractor.collectImports@9809c9fea6cf
    // port: src/extractors/plugins/bash/imports.ts#setFolder@a475922490a6
    pub fn assignment(&mut self, node: Node<'t>, kinds: &Kinds) {
        // `DIR=/opt wash` sets it for that command alone. The grammar takes in a command that stands in the next line, too.
        let before = node.parent().filter(|parent| parent.kind() == kinds.command).and_then(|command| command.child(kinds.name));
        if before.is_some_and(|name| name.row() == node.end_row()) {
            return;
        }
        let (name, value) = (node.child(kinds.name).map_or("", Node::text), node.child(kinds.value));
        let Some(value) = value.filter(|_| !name.is_empty()).map(|value| unquoted(operand_text(value, kinds))) else { return };
        let known = self.folder_at(&value).map(|(folder, end)| (folder, &value[end..]));
        if let Some((folder, rest)) = known.filter(|(_, rest)| js_regex!(r"^(?:\/[\w.-]+)*\/?$").test(*rest)) {
            self.folders.insert(name, folder + rest.strip_suffix('/').unwrap_or(rest));
        } else if !value.contains(&["$", name].concat()) && !value.contains(&["${", name].concat()) {
            self.folders.remove(name);
        }
    }

    /// `word` is what the command runs, as it is written.
    pub fn command(&mut self, node: Node<'t>, word: Option<&'t str>, kinds: &Kinds) {
        let name = node.child(kinds.name).map_or("", Node::text);
        let line = node.row() as u32 + 1;
        let first = || operands(node, kinds).next().map(|operand| operand_text(operand, kinds));
        if let (true, Some(path)) = (matches!(name, "source" | "."), first()) {
            self.found.extend(self.path(path).map(|path| Import::new(path, line)));
            return;
        }
        let path = match first().filter(|_| matches!(name, "bash" | "sh" | "zsh" | "dash" | "ksh")).filter(|path| is_script(path)) {
            Some(path) => self.path(path),
            // `$DIR/wash.sh`, `./wash.sh`, `tools/wash.sh`: a name alone is looked for in the `PATH`.
            None => {
                word.filter(|word| js_regex!(r"^\$|^[.~]?\/|^[\w.-]+\/").test(&*unquoted(word))).and_then(|word| self.path(word)).filter(|path| is_script(path))
            }
        };
        self.found.extend(path.map(|path| Import { runs: Some(Runs::BehindTheLine), ..Import::new(path, line) }));
    }

    /// The known folder that a path starts with, from that of the script, and where it ends.
    // port: src/extractors/plugins/bash/imports.ts#folderAt@d1764b3f1d7a
    // port: src/extractors/plugins/bash/imports.ts#FOLDER_RE@219ba6df301a
    // port: src/extractors/plugins/bash/imports.ts#DIRNAME@1a703c2efdc6
    fn folder_at(&self, path: &str) -> Option<(String, usize)> {
        if !path.starts_with('$') {
            return None;
        }
        let spelled = js_regex!(
            r"^(?:\$\{?BATS_TEST_DIRNAME\b\}?|\$\{(?:0|BASH_SOURCE(?:\[0\])?)%\/\*\}|\$\(\s*dirname\s+(?:--\s+)?\$\{?(?:0|BASH_SOURCE)\b[^()]*\)|\$\(\s*cd\s+(?:-P\s+)?(?:--\s+)?(?:\$\(\s*dirname\s+(?:--\s+)?\$\{?(?:0|BASH_SOURCE)\b[^()]*\)|\$\{?(\w+)\}?)((?:\/[\w.-]+)*)\/?\s*(?:[&\d]?>\s*(?:\/dev\/null|&\d)\s*)*(?:&&|;)\s*pwd(?:\s+-P)?\s*\))"
        );
        if let Some(found) = spelled.exec(path, 0) {
            let from = found.get(1).map_or(Some("."), |variable| self.folders.get(variable).map(String::as_str))?;
            return Some(([from, found.get(2).unwrap_or_default()].concat(), found.end()));
        }
        let variable = js_regex!(r"^\$\{?(\w+)\}?(?=\/|$)").exec(path, 0)?;
        Some((self.folders.get(variable.get(1)?)?.clone(), variable.end()))
    }

    /// Where a path leads: from the folder of the script (`./lib/kit.sh`) where it says so, else from the folder the script
    /// is run in (`lib/kit.sh`). Nothing for a path from the root, and for one that the shell still has to work out.
    // port: src/extractors/plugins/bash/imports.ts#scriptPath@36cf9a4b5004
    fn path(&self, raw: &'t str) -> Option<Cow<'t, str>> {
        let written = unquoted(raw);
        let known = self.folder_at(&written).map(|(folder, end)| folder + &written[end..]);
        let is_known = known.is_some();
        let path = known.map_or(written, Cow::Owned);
        if js_regex!(r"[$`*?]").test(&*path) || path.starts_with(['/', '~']) || path.is_empty() {
            return None;
        }
        let from_here = path.starts_with(if is_known { "./../" } else { "./" });
        let path = match path {
            path if !from_here => path,
            Cow::Borrowed(path) => path[2..].into(),
            Cow::Owned(path) => path[2..].to_string().into(),
        };
        Some(path).filter(|path| !path.is_empty())
    }
}

/// The text as the shell joins it: `"${DIR}"/wash.sh` is one path.
// port: src/extractors/plugins/bash/imports.ts#unquoted@8ab5021984a2
fn unquoted(text: &str) -> Cow<'_, str> {
    let text = trim(text);
    if text.contains(['"', '\'']) {
        text.replace(['"', '\''], "").into()
    } else {
        text.into()
    }
}
