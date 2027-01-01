//! What only states members and runs nothing: interfaces, object types that have a name, and enumerations.

use file_tree::Node;
use model::trim_start;

use super::own;
use crate::functions_classes::origins::{bare_type_name, function_type_of, has_optional_marker, interface_info, span_columns};
use crate::functions_classes::reader::extract_js_params;
use crate::index::Index;
use crate::records::{Class, Function, Property, Text};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};
use crate::type_aliases::MEMBER_PRESERVING_WRAPPERS;
use crate::type_binders::function_type_names;

/// The type that stands behind a colon.
pub fn type_behind<'t>(annotation: Option<Node<'t>>) -> Option<&'t str> {
    annotation.map(|annotation| behind(annotation.text(), ":"))
}

/// A text without this sign at its start and the white space behind the sign.
fn behind<'t>(text: &'t str, sign: &str) -> &'t str {
    text.strip_prefix(sign).map_or(text, trim_start)
}

/// An interface: its signatures of methods are methods without a body, and those of properties are properties.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseTsInterface@c3dcd2b96560
pub fn parse_ts_interface<'t>(index: &Index<'t>, node: Node<'t>, is_exported: bool) -> Class<'t> {
    let f = fields();
    let clauses = node.children().filter(|child| child.is(own().extends_type_clause));
    let bases = clauses.flat_map(Node::named_children).map(|base| bare_type_name(base.text())).filter(|base| !base.is_empty()).collect();
    let mut members = Members::default();
    members.read(index, node.child(f.body), false);
    members.stated_by(index, node, node.text_of(f.name).unwrap_or("anonymous"), bases, is_exported)
}

/// What an object type states.
#[derive(Default)]
struct Members<'t> {
    methods: Vec<Function<'t>>,
    properties: Vec<Property<'t>>,
}

impl<'t> Members<'t> {
    /// Reads the signatures of a body. With `functions` a property whose type is a function is a method too
    /// (`kick: (ball: Ball) => void`). That of an interface stays a property: an untyped `match.onEnd()` would be linked to it by
    /// its name, and the callbacks of the properties of a component would all be methods.
    ///
    // port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.tsSignatureMembers@ea1ec4768c26
    fn read(&mut self, index: &Index<'t>, body: Option<Node<'t>>, functions: bool) {
        let f = fields();
        for member in body.into_iter().flat_map(Node::named_children) {
            if member.is(own().method_signature) {
                let name = member.text_of(f.name).unwrap_or("anonymous");
                self.methods.push(signature(index, name, member.child(f.parameters), type_behind(member.child(f.return_type)), member));
            } else if member.is(own().property_signature) {
                let name = member.text_of(f.name).unwrap_or("unknown");
                self.properties.push(Property {
                    name: name.into(),
                    of: type_behind(member.child(f.type_name)).map(Text::Borrowed),
                    is_readonly: member.text().contains("readonly "),
                    is_required: Some(!has_optional_marker(member)),
                    ..Property::default()
                });
                if let Some(function) = functions.then(|| function_type_of(member)).flatten() {
                    let returned = function.text_of(f.return_type).map(|text| behind(text, "=>"));
                    self.methods.push(signature(index, name, function.child(f.parameters), returned, member));
                }
            }
        }
    }

    fn stated_by(self, index: &Index<'t>, node: Node<'t>, name: &'t str, bases: Vec<Text<'t>>, is_exported: bool) -> Class<'t> {
        let mut bases = bases.into_iter();
        let written = Class {
            name: name.into(),
            extends: bases.next(),
            implements: bases.collect(),
            methods: self.methods,
            properties: self.properties,
            is_exported,
            line: index.line(node),
            end_line: index.end_line(node),
            kind: Some("interface"),
            ..Class::default()
        };
        interface_info(index, written, node)
    }
}

/// A function that has no body.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.signatureFn@70d7d7a3c54c
fn signature<'t>(index: &Index<'t>, name: &'t str, params: Option<Node<'t>>, returned: Option<&'t str>, at: Node<'t>) -> Function<'t> {
    let (column, end_column) = span_columns(index, at);
    let mut function = Function {
        name: name.into(),
        params: extract_js_params(index, params, None),
        return_type: returned.map(Text::Borrowed),
        line: index.line(at),
        end_line: index.end_line(at),
        column: Some(column),
        end_column: Some(end_column),
        type_parameter_names: function_type_names(index, at),
        ..Function::default()
    };
    if !function.type_parameter_names.is_empty() {
        function.order.push(("typeParameterNames", ""));
    }
    function
}

/// `type ClubApi = { sign(player: string): void }`, also with data only: a class of the kind of an interface, so that a call or a read of
/// a value of that type reaches its member.
///
/// The members are those of the object type, under `Readonly`, `Partial` and `Required` too, and of each such part of an
/// intersection. A part with a name is a base (`Club & { … }`). All else is no object: a union, a function, a plain name.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseTsTypeAlias@0488302743d0
pub fn parse_ts_type_alias<'t>(index: &Index<'t>, node: Node<'t>, is_exported: bool) -> Option<Class<'t>> {
    let (k, f) = (kinds(), fields());
    let name = node.text_of(f.name).filter(|name| !name.is_empty())?;
    let top = unwrapped(node, node.child(f.value)?);
    if !top.is_one_of(&[own().object_type, own().intersection_type]) {
        return None;
    }
    let (mut parts, mut bases) = (Vec::new(), Vec::new());
    let mut open = vec![top];
    while let Some(part) = open.pop().map(|part| unwrapped(node, part)) {
        if part.is(own().object_type) {
            parts.push(part);
        } else if part.is(own().intersection_type) {
            open.extend(part.named_children().collect::<Vec<_>>().into_iter().rev());
        } else if part.is_one_of(&[k.type_identifier, k.generic_type]) {
            bases.push(Some(bare_type_name(part.text())).filter(|base| !base.is_empty())?);
        } else {
            return None;
        }
    }
    if parts.is_empty() {
        return None;
    }
    let mut members = Members::default();
    for part in parts {
        members.read(index, Some(part), true);
    }
    Some(Class { structural: true, ..members.stated_by(index, node, name, bases, is_exported) })
}

/// A type without parentheses and without the library's wrappers that keep its members.
fn unwrapped<'t>(alias: Node<'t>, of: Node<'t>) -> Node<'t> {
    let f = fields();
    let mut node = of;
    loop {
        if node.is(own().parenthesized_type) {
            let Some(inner) = node.named_child(0) else { return node };
            node = inner;
            continue;
        }
        let wrapper = node.text_of(f.name).filter(|name| node.is(kinds().generic_type) && MEMBER_PRESERVING_WRAPPERS.contains(name));
        let argument = node.child(f.type_arguments).and_then(|arguments| arguments.named_child(0));
        match wrapper.zip(argument) {
            Some((name, argument)) if !is_declared_beside(alias, name) => node = argument,
            _ => return node,
        }
    }
}

/// Whether an alias has a type parameter of this name, or a type of the name stands beside it: then it is not the library's.
fn is_declared_beside(alias: Node, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    let is_named = |node: Node| node.text_of(f.name) == Some(name);
    if alias.child(f.type_parameters).into_iter().flat_map(Node::named_children).any(is_named) {
        return true;
    }
    let scope = alias.parent().and_then(|around| if around.is(k.export_statement) { around.parent() } else { Some(around) });
    let beside = scope.into_iter().flat_map(Node::named_children);
    let mut declared = beside.filter_map(|node| if node.is(k.export_statement) { node.child(f.declaration) } else { Some(node) });
    declared.any(|node| node.is_one_of(&[k.type_alias_declaration, k.interface_declaration]) && is_named(node))
}

/// An enumeration: its members are the properties, and those that a text or a number is given to have a value
/// (`Asset = 'assets'`), which `@Controller(RouteKey.Asset)` asks for.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#parseTsEnum@7c688af31e58
pub fn parse_ts_enum<'t>(index: &Index<'t>, node: Node<'t>, is_exported: bool) -> Class<'t> {
    let (k, f) = (kinds(), fields());
    let mut class = Class {
        name: node.text_of(f.name).unwrap_or("anonymous").into(),
        is_exported,
        line: index.line(node),
        end_line: index.end_line(node),
        kind: Some("enum"),
        order: vec![("fieldValues", "properties"), ("kind", "isExported")],
        ..Class::default()
    };
    for member in node.child(f.body).into_iter().flat_map(Node::named_children) {
        let is_assigned = member.is(own().enum_assignment);
        let name = if is_assigned {
            member.child(f.name).or_else(|| member.named_child(0))
        } else {
            Some(member).filter(|member| member.is_one_of(&[k.property_identifier, k.string]))
        };
        let Some(name) = name.map(Node::text).filter(|name| !name.is_empty()).map(strip_quotes) else { continue };
        class.properties.push(Property { name: name.into(), visibility: Some("public"), is_static: true, is_readonly: true, ..Property::default() });
        let Some(value) = is_assigned.then(|| member.child(f.value).or_else(|| member.named_child(1))).flatten() else { continue };
        if value.is(k.string) {
            class.field_values.set(name, strip_quotes(value.text()).into());
        } else if value.is(k.number) {
            class.field_values.set(name, value.text().into());
        }
    }
    class
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_grammar};
    use crate::Grammar;

    fn alias(text: &str) -> Option<String> {
        with_grammar(Grammar::TypeScript, text, |index| {
            let class = parse_ts_type_alias(index, first(index, kinds().type_alias_declaration), true)?;
            assert!(class.structural && class.is_exported && class.kind == Some("interface"));
            let methods = class.methods.iter().map(|method| format!("{}()", method.name));
            Some(methods.chain(class.properties.iter().map(|property| property.name.to_string())).collect::<Vec<_>>().join(" "))
        })
    }

    #[test]
    fn a_type_with_members_is_like_an_interface() {
        assert_eq!(alias("type Club = { sign(player: string): void; name: string };").as_deref(), Some("sign() name"));
        assert_eq!(alias("type Club = (Readonly<Partial<{ name: string }>>);").as_deref(), Some("name"));
        assert_eq!(alias("type Club = { name: string } & ({ stand: Stand } & { sell(): void });").as_deref(), Some("sell() name stand"));
        assert_eq!(alias("type Club = {};").as_deref(), Some(""));
    }

    #[test]
    fn a_type_without_members_of_its_own_is_none() {
        for text in [
            "type Club = string;",
            "type Club = { a: 1 } | { b: 2 };",
            "type Club = () => void;",
            "type Club = Pick<{ a: 1 }, 'a'>;",
            "type Club = { a: 1 } & (() => void);",
        ] {
            assert_eq!(alias(text), None, "{text}");
        }
    }

    #[test]
    fn a_wrapper_that_the_file_declares_is_not_the_one_of_the_library() {
        assert_eq!(alias("type Club<Partial> = Partial<{ name: string }>;"), None);
        assert_eq!(alias("export type Club = Partial<{ name: string }>; export type Partial<T> = T[];"), None);
        assert_eq!(alias("export type Club = Partial<{ name: string }>; interface Partial<T> {}"), None);
        assert_eq!(alias("export type Club = Partial<{ name: string }>; interface Whole<T> {}").as_deref(), Some("name"));
    }

    #[test]
    fn an_interface_has_signatures_and_properties() {
        with_grammar(
            Grammar::TypeScript,
            "interface Club {\n  sign<P>(player: P): Fee;\n  readonly name: string;\n  onEnd: () => void;\n  4: string\n}",
            |index| {
                let club = parse_ts_interface(index, first(index, kinds().interface_declaration), false);
                assert_eq!((&*club.name, club.kind, club.line, club.end_line, club.is_exported), ("Club", Some("interface"), 1, 6, false));
                let methods: Vec<_> = club.methods.iter().map(|method| (&*method.name, method.return_type.as_deref(), method.line)).collect();
                assert_eq!(methods, [("sign", Some("Fee"), 2)]);
                let properties: Vec<_> = club.properties.iter().map(|property| (&*property.name, property.of.as_deref(), property.is_readonly)).collect();
                assert_eq!(properties, [("name", Some("string"), true), ("onEnd", Some("() => void"), false), ("4", Some("string"), false)]);
            },
        );
    }

    #[test]
    fn a_member_of_an_enumeration_can_have_a_value() {
        with_grammar(Grammar::TypeScript, "enum Stand { North = 'north', 'South' = 4, East, West = 1 << 2, 'Main' }", |index| {
            let stand = parse_ts_enum(index, first(index, kinds().enum_declaration), true);
            let names: Vec<_> = stand.properties.iter().map(|property| &*property.name).collect();
            assert_eq!(names, ["North", "South", "East", "West", "Main"]);
            let values: Vec<_> = ["North", "South", "East", "West"].map(|name| stand.field_values.get(name).map(|value| value.to_string())).into();
            assert_eq!(values, [Some("north".to_string()), Some("4".to_string()), None, None]);
            assert_eq!((stand.kind, stand.is_exported), (Some("enum"), true));
        });
    }

    #[test]
    fn a_type_is_read_behind_its_sign() {
        assert_eq!([behind(": \u{a0}Club", ":"), behind("Club", ":"), behind("=>\n Fee", "=>")], ["Club", "Club", "Fee"]);
        assert_eq!(type_behind(None), None);
    }
}
