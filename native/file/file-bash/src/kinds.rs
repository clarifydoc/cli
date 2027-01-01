//! What is read here of the grammar.

use file_syntax::Decisions;

use crate::GRAMMAR;

file_tree::kinds! {
    GRAMMAR;
    kinds: case_item, case_statement, command, command_substitution, declaration_command, do_group, elif_clause, else_clause, file_redirect,
        for_statement, function_definition, heredoc_body, herestring_redirect, if_statement, list, process_substitution, raw_string,
        redirected_statement, string, subshell, unset_command, variable_assignment, variable_name, word;
    fields: body, name, value, variable;
}

// port: src/extractors/plugins/bash/meta.ts#bashMeta@489bfe186993
pub const DECISIONS: Decisions = Decisions {
    branches: &["if_statement", "elif_clause", "while_statement", "for_statement", "c_style_for_statement", "case_item", "ternary_expression"],
    operators: &["&&", "||"],
    chains: &["list"],
    nested: &["subshell", "command_substitution"],
    parameters: &[],
};
