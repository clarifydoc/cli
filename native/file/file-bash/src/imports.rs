//! What a script loads (`source lib/kit.sh`) and runs by its path (`./bin/kickoff.sh`, `bash kickoff.sh`).

use std::borrow::Cow;

use file_core::{Import, Runs};
use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use crate::commands::{operand_text, operands};
use crate::folders::{joined, Folders, Kind};
use crate::kinds::Kinds;
use crate::path::is_script;

/// The imports, in the order of the text. The nodes are given in that order.
#[derive(Default)]
pub struct Imports<'t> {
    pub found: Vec<Import<'t>>,
    folders: Folders<'t>,
    /// Where each scope around the node ends, by the places of nodes.
    scopes: Vec<usize>,
}

impl<'t> Imports<'t> {
    /// Takes in what a node does to the variables, and the scopes that begin and end before it.
    // port: src/extractors/plugins/bash/imports.ts#BashImportExtractor.collectImports@99e70b772892
    // port: src/extractors/plugins/bash/imports.ts#SCOPES@a115dee4de4d
    // port: src/extractors/plugins/bash/imports.ts#WAYS@a7a2c8c18e6b
    pub fn statement(&mut self, node: Node<'t>, kinds: &Kinds) {
        while self.scopes.pop_if(|end| *end <= node.index()).is_some() {
            self.folders.leave();
        }
        let kind = node.kind();
        // `a && b`: whether the second one runs is up to the first.
        let is_second = node.parent().filter(|parent| parent.kind() == kinds.list).is_some_and(|list| list.named_children().next() != Some(node));
        let scope = if [kinds.subshell, kinds.command_substitution, kinds.process_substitution].contains(&kind) {
            Some(Kind::Own)
        } else if kind == kinds.if_statement || kind == kinds.case_statement {
            Some(Kind::Choice)
        } else if kind == kinds.do_group {
            Some(Kind::Maybe)
        } else {
            (kind == kinds.function_definition).then_some(Kind::Function)
        };
        for scope in is_second.then_some(Kind::Maybe).into_iter().chain(scope) {
            self.scopes.push(node.end_index());
            self.folders.enter(scope);
        }
        if [kinds.elif_clause, kinds.else_clause, kinds.case_item].contains(&kind) {
            self.folders.next_way(kind == kinds.else_clause);
        }
        self.change_folders(node, kinds);
    }

    // port: src/extractors/plugins/bash/imports.ts#changeFolders@84ce3159cc20
    fn change_folders(&mut self, node: Node<'t>, kinds: &Kinds) {
        let kind = node.kind();
        if kind == kinds.variable_assignment {
            // `DIR=/opt wash` sets it for that command alone. The grammar takes in a command that stands in the next line, too.
            let before = node.parent().filter(|parent| parent.kind() == kinds.command).and_then(|command| command.child(kinds.name));
            let Some(name) = node.child(kinds.name).map(Node::text).filter(|name| !name.is_empty()) else { return };
            if before.is_some_and(|name| name.row() == node.end_row()) {
                return;
            }
            let text = node.child(kinds.value).map_or(Cow::Borrowed(""), |value| unquoted(value.text(), operand_text(value, kinds)));
            if node.text()[name.len()..].starts_with("+=") {
                self.folders.assign(name, &["$", name, &text].concat());
            } else {
                self.folders.assign(name, &text);
            }
        } else if kind == kinds.declaration_command {
            if !js_regex!(r"^(?:local|declare|typeset)\b").test(node.text()) {
                return;
            }
            for child in node.named_children() {
                let is_name = child.kind() == kinds.variable_name;
                let name = if child.kind() == kinds.variable_assignment { child.child(kinds.name) } else { is_name.then_some(child) };
                if name.is_some_and(|name| self.folders.declare_local(name.text())) && is_name {
                    self.folders.forget(child.text());
                }
            }
        } else if kind == kinds.for_statement {
            self.folders.forget(node.child(kinds.variable).map_or("", Node::text));
        } else if kind == kinds.unset_command {
            node.named_children().for_each(|child| self.folders.forget(child.text()));
        } else if kind == kinds.command && node.child(kinds.name).is_some_and(|name| name.text() == "read") {
            operands(node, kinds).for_each(|operand| self.folders.forget(operand.text()));
        }
    }

    /// `word` is what the command runs, as it is written.
    // port: src/extractors/plugins/bash/imports.ts#collectCommand@5ab95151c4a6
    pub fn command(&mut self, node: Node<'t>, word: Option<&'t str>, kinds: &Kinds) {
        let name = node.child(kinds.name).map_or("", Node::text);
        let line = node.row() as u32 + 1;
        let first = || operands(node, kinds).next().map(|operand| unquoted(operand.text(), operand_text(operand, kinds)));
        if let (true, Some(path)) = (matches!(name, "source" | "."), first()) {
            self.found.extend(self.path(path).map(|path| Import::new(path, line)));
            return;
        }
        let path = match first().filter(|_| matches!(name, "bash" | "sh" | "zsh" | "dash" | "ksh")).filter(|path| is_script(path)) {
            Some(path) => self.path(path),
            // `$DIR/wash.sh`, `./wash.sh`, `tools/wash.sh`: a name alone is looked for in the `PATH`.
            None => {
                let word = word.map(|word| unquoted(word, word)).filter(|word| js_regex!(r"^\$|^[.~]?\/|^[\w.-]+\/").test(&**word));
                word.and_then(|word| self.path(word)).filter(|path| is_script(path))
            }
        };
        self.found.extend(path.map(|path| Import { runs: Some(Runs::BehindTheLine), ..Import::new(path, line) }));
    }

    /// Where a path leads: from the folder of the script (`./lib/kit.sh`) where it says so, else from the folder the script
    /// is run in (`lib/kit.sh`). Nothing for a path from the root, and for one that the shell still has to work out.
    // port: src/extractors/plugins/bash/imports.ts#scriptPath@3191362af1d0
    fn path(&self, written: Cow<'t, str>) -> Option<Cow<'t, str>> {
        let known = self.folders.value_at(&written, 0).map(|(folder, end)| (folder, &written[end..]));
        let known = known.filter(|(folder, rest)| rest.is_empty() || rest.starts_with('/') || folder.ends_with('/'));
        let known = known.map(|(folder, rest)| joined(folder, rest));
        let path = known.as_deref().unwrap_or(&written);
        if js_regex!(r"[$`*?]").test(path) || path.starts_with(['/', '~']) || path.is_empty() {
            return None;
        }
        let path: Cow<str> = match known {
            None if !written.starts_with("./") => written,
            None => written[2..].to_string().into(),
            Some(path) if path.starts_with("./../") => path[2..].to_string().into(),
            Some(path) if js_regex!(r"^\.\.?(?:\/|$)").test(&*path) => path.into(),
            Some(path) => ["./", &path].concat().into(),
        };
        Some(path).filter(|path| !path.is_empty())
    }
}

/// An operand as the shell joins it: `"${DIR}"/wash.sh` is one path. Nothing where a `$` in single quotes is no variable.
/// `inner` is the operand without the quotes around it.
// port: src/extractors/plugins/bash/imports.ts#unquoted@eeb276d94c08
fn unquoted<'t>(text: &str, inner: &'t str) -> Cow<'t, str> {
    if text.contains('\'') && js_regex!(r"'[^'$`]*[$`][^']*'").test(text) {
        return "".into();
    }
    let inner = trim(inner);
    if inner.contains(['"', '\'']) {
        inner.replace(['"', '\''], "").into()
    } else {
        inner.into()
    }
}
