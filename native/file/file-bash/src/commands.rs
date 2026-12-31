//! A `command` of the grammar: the program that it runs and what that is given.

use file_tree::Node;
use js_regex::js_regex;

use crate::kinds::Kinds;

/// What a shell does itself: it runs like a program and calls nothing of the project.
// port: src/extractors/plugins/bash/commands.ts#SHELL_BUILTINS@b07d36885ed9
#[rustfmt::skip]
const BUILTINS: [&str; 60] = [
    ".", ":", "[", "[[", "alias", "bg", "bind", "break", "builtin", "caller", "cd", "command", "compgen", "complete",
    "continue", "declare", "dirs", "disown", "echo", "enable", "eval", "exec", "exit", "export", "false", "fc", "fg",
    "getopts", "hash", "help", "history", "jobs", "kill", "let", "local", "logout", "mapfile", "popd", "printf",
    "pushd", "pwd", "read", "readarray", "readonly", "return", "set", "shift", "shopt", "source", "test", "times",
    "trap", "true", "type", "typeset", "ulimit", "umask", "unalias", "unset", "wait",
];

/// The programs that run the one named by their first operand (`sudo docker`, `env CUP=1 make`).
// port: src/extractors/plugins/bash/commands.ts#WRAPPERS@ed806198a88b
const WRAPPERS: [&str; 10] = ["sudo", "env", "nohup", "time", "exec", "command", "xargs", "nice", "timeout", "stdbuf"];

/// Whether a command is a call of something that can be a function: no script run by its path, which is an import.
// port: src/extractors/plugins/bash/call-hooks.ts#bashCallHooks@9180dec0c173
pub fn is_call(name: &str) -> bool {
    !name.contains('/') && !BUILTINS.contains(&name)
}

/// The operands: every named node behind the name, but no assignment and no redirect.
// port: src/extractors/plugins/bash/commands.ts#commandArgs@5654c5050327
pub fn operands<'t>(command: Node<'t>, kinds: &Kinds) -> impl Iterator<Item = Node<'t>> + use<'t> {
    let name = command.child(kinds.name);
    let (assignment, redirect, here_string) = (kinds.variable_assignment, kinds.file_redirect, kinds.herestring_redirect);
    command.named_children().filter(move |child| name.is_none_or(|name| name != *child) && ![assignment, redirect, here_string].contains(&child.kind()))
}

/// An operand as the shell hands it on, without its quotes. What it is to replace stays as it is written.
// port: src/extractors/plugins/bash/commands.ts#operandText@f0b0ac9e3e77
pub fn operand_text<'t>(node: Node<'t>, kinds: &Kinds) -> &'t str {
    let text = node.text();
    if node.kind() != kinds.string && node.kind() != kinds.raw_string {
        return text;
    }
    let mut inner = text.chars();
    if inner.next().is_some() && inner.next_back().is_some() {
        inner.as_str()
    } else {
        text
    }
}

/// What a command runs as it is written, behind a wrapper the operand that it wraps.
// port: src/extractors/plugins/bash/commands.ts#commandWord@3819762c4dd7
pub fn word<'t>(command: Node<'t>, kinds: &Kinds) -> Option<&'t str> {
    let name = command.child(kinds.name)?.text();
    if !WRAPPERS.contains(&name) {
        return Some(name);
    }
    operands(command, kinds).map(Node::text).find(|text| !js_regex!(r"^-|^\w+=|^\d+[smhd]?$").test(*text))
}

/// The program that a command with this word runs. Nothing where the shell works the name out.
// port: src/extractors/plugins/bash/commands.ts#commandName@0b9467e2c29a
pub fn program(name: &str) -> Option<&str> {
    js_regex!(r"^[A-Za-z_][\w.+-]*$|^[.~]?\/|^[\w.-]+\/").test(name).then_some(name)
}
