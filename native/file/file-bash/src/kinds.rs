//! The numbers that the grammar gives what is read here.

use std::sync::LazyLock;

use file_syntax::{Complexity, Decisions};
use file_tree::Reader;

use crate::GRAMMAR;

pub struct Kinds {
    pub command: u16,
    pub file_redirect: u16,
    pub function_definition: u16,
    pub heredoc_body: u16,
    pub herestring_redirect: u16,
    pub raw_string: u16,
    pub redirected_statement: u16,
    pub string: u16,
    pub variable_assignment: u16,
    pub word: u16,
    /// Fields.
    pub body: u16,
    pub name: u16,
    pub value: u16,
}

struct Grammar {
    kinds: Kinds,
    complexity: Complexity,
}

static OF_GRAMMAR: LazyLock<Grammar> = LazyLock::new(|| {
    let reader = Reader::new(GRAMMAR).expect("the runtime knows the version of the grammar");
    let kind = |name| reader.kind(name).unwrap_or_else(|| panic!("the grammar has no {name}"));
    let field = |name| reader.field(name).unwrap_or_else(|| panic!("the grammar has no field {name}"));
    let kinds = Kinds {
        command: kind("command"),
        file_redirect: kind("file_redirect"),
        function_definition: kind("function_definition"),
        heredoc_body: kind("heredoc_body"),
        herestring_redirect: kind("herestring_redirect"),
        raw_string: kind("raw_string"),
        redirected_statement: kind("redirected_statement"),
        string: kind("string"),
        variable_assignment: kind("variable_assignment"),
        word: kind("word"),
        body: field("body"),
        name: field("name"),
        value: field("value"),
    };
    Grammar { kinds, complexity: Complexity::new(&reader, &DECISIONS) }
});

// port: src/extractors/plugins/bash/meta.ts#bashMeta@489bfe186993
const DECISIONS: Decisions = Decisions {
    branches: &["if_statement", "elif_clause", "while_statement", "for_statement", "c_style_for_statement", "case_item", "ternary_expression"],
    operators: &["&&", "||"],
    chains: &["list"],
    nested: &["subshell", "command_substitution"],
};

pub fn kinds() -> &'static Kinds {
    &OF_GRAMMAR.kinds
}

pub fn complexity() -> &'static Complexity {
    &OF_GRAMMAR.complexity
}
