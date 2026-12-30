//! What is read here of the grammar.

use file_syntax::Decisions;

use crate::GRAMMAR;

file_tree::kinds! {
    GRAMMAR;
    kinds: command, file_redirect, function_definition, heredoc_body, herestring_redirect, raw_string, redirected_statement, string,
        variable_assignment, word;
    fields: body, name, value;
}

// port: src/extractors/plugins/bash/meta.ts#bashMeta@489bfe186993
pub const DECISIONS: Decisions = Decisions {
    branches: &["if_statement", "elif_clause", "while_statement", "for_statement", "c_style_for_statement", "case_item", "ternary_expression"],
    operators: &["&&", "||"],
    chains: &["list"],
    nested: &["subshell", "command_substitution"],
};
