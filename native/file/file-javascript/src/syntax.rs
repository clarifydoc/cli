//! The kinds and fields of the trees, and the steps from node to node that several readers take.

use file_tree::Node;

mod kind_names {
    file_tree::kinds! {
        crate::family();
        kinds: abstract_class_declaration, ambient_declaration, arguments, array, array_pattern, arrow_function, as_expression, assignment_expression, assignment_pattern, augmented_assignment_expression, await_expression, binary_expression, break_statement, call_expression, catch_clause, class, class_body, class_declaration, class_static_block, comment, computed_property_name, continue_statement, decorator, enum_declaration, export_clause, export_specifier, export_statement, expression_statement, false_word = "false", field_definition, for_in_statement, for_statement, formal_parameters, function_declaration, function_expression, function_signature, generator_function, generator_function_declaration, generic_type, html_comment, identifier, if_statement, implements_clause, import, import_alias, import_clause, import_require_clause, import_specifier, import_statement, infer_type, interface_declaration, jsx_expression, labeled_statement, lexical_declaration, mapped_type_clause, member_expression, method_definition, named_imports, namespace_export, namespace_import, nested_type_identifier, new_expression, non_null_expression, null, number, object, object_assignment_pattern, object_pattern, optional_parameter, pair, pair_pattern, parenthesized_expression, program, property_identifier, public_field_definition, regex, required_parameter, rest_pattern, return_statement, satisfies_expression, sequence_expression, shorthand_property_identifier, shorthand_property_identifier_pattern, spread_element, statement_block, string, subscript_expression, switch_body, switch_case, switch_default, template_string, template_substitution, ternary_expression, this = "this", throw_statement, true_word = "true", type_alias_declaration, type_annotation, type_arguments, type_assertion, type_identifier, type_parameter, type_parameters, type_query, unary_expression, undefined, union_type, update_expression, variable_declaration, variable_declarator;
        fields: ;
    }
}

mod field_names {
    file_tree::kinds! {
        crate::family();
        kinds: program;
        fields: alias, alternative, argument, arguments, body, condition, consequence, constructor, declaration, decorator, function, index, initializer, key, left, name, object, operator, parameter, parameters, pattern, property, return_type, right, source, type_name = "type", type_arguments, type_parameters, value;
    }
}

pub use field_names::kinds as fields;
pub use kind_names::kinds;

/// The kinds of named nodes whose name says so.
pub fn kinds_where(holds: impl Fn(&str) -> bool) -> Vec<u16> {
    crate::family().names().kinds().filter(|(_, name, is_named)| *is_named && holds(name)).map(|(kind, _, _)| kind).collect()
}

/// Steps in a tree by the names that TypeScript has for them.
pub trait Steps<'t>: Copy {
    fn is(self, kind: u16) -> bool;
    fn is_one_of(self, kinds: &[u16]) -> bool;
    /// `namedChild(at)`.
    fn named_child(self, at: usize) -> Option<Node<'t>>;
    /// A sign or a word that the grammar only quotes.
    fn is_word(self, word: &str) -> bool;
    /// The first child of this field, where it is of this kind.
    fn child_of(self, field: u16, kind: u16) -> Option<Node<'t>>;
    /// The text of the first child of this field.
    fn text_of(self, field: u16) -> Option<&'t str>;
    /// The nodes around it, the nearest one first.
    fn around(self) -> impl Iterator<Item = Node<'t>>;
    /// What stands under wrappers of these kinds: the first named child of each, and nothing where one has none.
    fn under(self, wrappers: &[u16]) -> Option<Node<'t>>;
}

impl<'t> Steps<'t> for Node<'t> {
    fn is(self, kind: u16) -> bool {
        self.kind() == kind
    }

    fn is_one_of(self, kinds: &[u16]) -> bool {
        kinds.contains(&self.kind())
    }

    fn named_child(self, at: usize) -> Option<Node<'t>> {
        self.named_child_at(at)
    }

    fn is_word(self, word: &str) -> bool {
        !self.is_named() && self.text() == word
    }

    fn child_of(self, field: u16, kind: u16) -> Option<Node<'t>> {
        self.child(field).filter(|child| child.is(kind))
    }

    fn text_of(self, field: u16) -> Option<&'t str> {
        self.child(field).map(Node::text)
    }

    fn around(self) -> impl Iterator<Item = Node<'t>> {
        self.ancestors()
    }

    fn under(self, wrappers: &[u16]) -> Option<Node<'t>> {
        let mut node = self;
        while node.is_one_of(wrappers) {
            node = node.named_child(0)?;
        }
        Some(node)
    }
}
