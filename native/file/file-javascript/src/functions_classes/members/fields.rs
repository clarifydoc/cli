//! The fields of a class: those it declares, those its constructor is given or assigns, and those a method makes.

use file_tree::Node;

use super::by_field::ByField;
use super::own;
use super::signatures::type_behind;
use crate::di::{initializer_type, injection_of, restates_type, InjectedType, Injection};
use crate::functions_classes::origins::{child_decorators, has_optional_marker, type_parameter_bound};
use crate::functions_classes::reader::jsdoc_of;
use crate::index::Index;
use crate::jsdoc::js_doc_type_tag;
use crate::node_utils::is_name;
use crate::records::{Param, Property, Text};
use crate::shared::node_helpers::get_visibility;
use crate::syntax::{fields, kinds, Steps};

/// Whether a member of a class is marked with a word.
pub fn has_word(member: Node, word: &str) -> bool {
    member.children().any(|child| child.is_word(word))
}

/// A text where there is one.
pub fn said(text: Text<'_>) -> Option<Text<'_>> {
    Some(text).filter(|text| !text.is_empty())
}

/// A field as the grammar of TypeScript has it, or as that of JavaScript.
pub fn is_field(member: Node) -> bool {
    member.is_one_of(&[kinds().public_field_definition, kinds().field_definition])
}

pub fn field_name<'t>(member: Node<'t>) -> Option<&'t str> {
    let f = fields();
    member.text_of(if member.is(kinds().field_definition) { f.property } else { f.name })
}

/// A field that a class declares. Its type is the one written, else that of a `@type`, else what a decorator that injects or the first value
/// states: `inject(ClubService)`, `new Stadium()`, `x as Club`. Its token is that of the decorator or of the lookup.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parseField@c5a92faeeb40
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.getVisibility@d87f26d80d3a
pub fn parse_field<'t>(index: &Index<'t>, member: Node<'t>) -> Property<'t> {
    let f = fields();
    let is_static = if member.is(kinds().field_definition) { has_word(member, "static") } else { member.text().contains("static ") };
    let declared = type_parameter_bound(index, member, type_behind(member.child(f.type_name))).and_then(said);
    let declared = declared.or_else(|| js_doc_type_tag(jsdoc_of(index, Some(member))?));
    let decorators = child_decorators(member);
    let injected = if decorators.is_empty() { Injection::default() } else { injection_of(index, member, declared.as_deref()) };
    let value = member.child(f.value);
    let initial = value.and_then(|value| initializer_type(index, value));
    let (initial, token) = initial.map_or((None, None), |initial| (said(initial.of), initial.qualifier.and_then(said)));
    let of = declared.or(injected.of).or(initial);
    let restates = |token: &Text| of.as_deref().is_some_and(|of| !of.is_empty() && restates_type(token, of));
    let qualifier = injected.qualifier.or_else(|| token.filter(|token| !restates(token))).and_then(said);
    let is_private = || member.child(f.name).or_else(|| member.child(f.property)).is_some_and(|name| name.is(own().private_property_identifier));
    Property {
        name: field_name(member).unwrap_or("unknown").into(),
        of,
        visibility: if is_private() { Some("private") } else { get_visibility(index, member) },
        is_static,
        sees_outer_type_parameters: is_static.then_some(false),
        is_readonly: member.text().contains("readonly "),
        decorators: Some(decorators),
        // A caller need not send one that may be missing or has a value.
        is_required: Some(!has_optional_marker(member) && value.is_none()),
        column: None,
        qualifier,
    }
}

/// The fields that the parameters of a constructor declare: `@Inject(CLUBS) private readonly clubs: Clubs` is a field `clubs` with
/// the type and the token of the parameter.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.parameterProperties@da7714e2351b
pub fn parameter_properties<'t>(index: &Index<'t>, list: Option<Node<'t>>, params: &[Param<'t>]) -> Vec<Property<'t>> {
    let (k, f) = (kinds(), fields());
    let mut properties = Vec::new();
    let parameters = list.into_iter().flat_map(Node::named_children).filter(|parameter| parameter.is_one_of(&[k.required_parameter, k.optional_parameter]));
    for parameter in parameters {
        let modifier = parameter.children().find(|child| child.is(own().accessibility_modifier)).map(Node::text).filter(|modifier| !modifier.is_empty());
        let is_readonly = has_word(parameter, "readonly");
        if modifier.is_none() && !is_readonly {
            continue;
        }
        let Some(name) = parameter.text_of(f.pattern).filter(|name| is_name(name)) else { continue };
        let known = params.iter().find(|known| known.name == name);
        properties.push(Property {
            name: name.into(),
            of: known.and_then(|known| known.of.clone()).or_else(|| type_parameter_bound(index, parameter, type_behind(parameter.child(f.type_name)))),
            visibility: Some(["private", "protected"].into_iter().find(|word| modifier == Some(word)).unwrap_or("public")),
            is_readonly,
            decorators: Some(child_decorators(parameter)),
            is_required: Some(!has_optional_marker(parameter) && parameter.child(f.value).is_none()),
            qualifier: known.and_then(|known| known.qualifier.clone()).and_then(said),
            ..Property::default()
        });
    }
    properties
}

/// The field and the value of `this.club = club`.
pub fn assigned_to_this<'t>(assignment: Node<'t>) -> Option<(&'t str, Option<Node<'t>>)> {
    let (k, f) = (kinds(), fields());
    let left = assignment.child_of(f.left, k.member_expression).filter(|_| assignment.is(k.assignment_expression))?;
    left.child_of(f.object, k.this)?;
    let field = left.text_of(f.property).filter(|field| !field.is_empty())?;
    Some((field, assignment.child(f.right)))
}

/// The fields that a constructor assigns at its top: `this.clubs = clubs` has the type and the token of the parameter,
/// `this.home = new Stadium()` what the value states, and a `@type` before the statement wins. A declared field gets the type and
/// the token that it lacks; another one is added where something is known of it. Two assignments of a field that differ state
/// nothing.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.constructorAssignments@d6e270456ccb
pub fn constructor_assignments<'t>(
    index: &Index<'t>,
    body: Node<'t>,
    params: &[Param<'t>],
    properties: &mut Vec<Property<'t>>,
    mut set_value: impl FnMut(&'t str, Node<'t>),
) {
    let k = kinds();
    let mut assigned: ByField<InjectedType> = ByField::default();
    for statement in body.named_children().filter(|statement| statement.is(k.expression_statement)) {
        let Some((field, Some(right))) = statement.named_child(0).and_then(assigned_to_this) else { continue };
        set_value(field, right);
        let mut found = if right.is(k.identifier) {
            let given = params.iter().find(|param| param.name == right.text());
            given
                .map(|param| InjectedType { of: param.of.clone().unwrap_or_default(), qualifier: param.qualifier.clone().and_then(said) })
                .filter(|given| !given.of.is_empty() || given.qualifier.is_some())
        } else {
            initializer_type(index, right)
        };
        if let Some(stated) = jsdoc_of(index, Some(statement)).and_then(js_doc_type_tag) {
            found = Some(InjectedType { of: stated, qualifier: found.and_then(|found| found.qualifier) });
        }
        assigned.state(field.into(), found);
    }
    for (field, found) in assigned.known() {
        let (of, qualifier) = (said(found.of), found.qualifier.and_then(said));
        if of.is_none() && qualifier.is_none() {
            continue;
        }
        if let Some(known) = properties.iter_mut().find(|known| known.name == field) {
            if known.of.as_deref().is_none_or(str::is_empty) && of.is_some() {
                known.of = of;
            }
            if known.qualifier.as_deref().is_none_or(str::is_empty) && qualifier.is_some() {
                known.qualifier = qualifier;
            }
        } else {
            properties.push(made(field, of, qualifier));
        }
    }
}

/// A field that no declaration names.
fn made<'t>(field: Text<'t>, of: Option<Text<'t>>, qualifier: Option<Text<'t>>) -> Property<'t> {
    Property { visibility: field.starts_with('#').then_some("private"), name: field, of, qualifier, ..Property::default() }
}

/// The fields that other methods than the constructor make: `init() { this.clubs = new Clubs(); }`. One that neither its declaration nor
/// the constructor gave a type has the type that all such values agree on. One that the constructor sets from something unknown has
/// none; that a method sets it to `null` or to something unknown says nothing.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#methodAssignedTypes@e17ed784eef4
// port: src/extractors/plugins/javascript/functions-classes.ts#OWN_THIS_SCOPES@842b91c1520d
pub fn method_assigned_types<'t>(index: &Index<'t>, bodies: &[Node<'t>], constructor: Option<Node<'t>>, properties: &mut Vec<Property<'t>>) {
    let k = kinds();
    let own_this = [k.function_expression, k.function_declaration, k.generator_function, k.generator_function_declaration, k.class, k.class_declaration];
    let mut assigned: ByField<InjectedType> = ByField::default();
    for body in constructor.iter().chain(bodies) {
        let mut below = body.and_below();
        while let Some(node) = below.next() {
            if node != *body && node.is_one_of(&own_this) {
                below.pass(node);
                continue;
            }
            let Some((field, right)) = assigned_to_this(node) else { continue };
            let found = right
                .and_then(|right| initializer_type(index, right))
                .filter(|found| !found.of.is_empty() || found.qualifier.as_deref().is_some_and(|token| !token.is_empty()));
            if found.is_some() {
                assigned.state(field.into(), found);
            } else if Some(*body) == constructor && right.is_some_and(|right| !right.is_one_of(&[k.null, k.undefined])) {
                assigned.state(field.into(), None);
            }
        }
    }
    for (field, found) in assigned.known() {
        let (of, qualifier) = (said(found.of), found.qualifier.and_then(said));
        let Some(known) = properties.iter_mut().find(|known| known.name == field) else {
            properties.push(made(field, of, qualifier));
            continue;
        };
        if known.of.as_deref().is_none_or(str::is_empty) && known.qualifier.as_deref().is_none_or(str::is_empty) {
            known.of = of.or(known.of.take());
            known.qualifier = qualifier.or(known.qualifier.take());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{at, first, with_grammar};
    use crate::Grammar;

    #[test]
    fn a_field_says_who_sees_it() {
        with_grammar(Grammar::TypeScript, "class Club { private static readonly a = 1; #b = 2; protected c; d = new Stadium(); }", |index| {
            let fields: Vec<_> = index.of(kinds().public_field_definition).map(|member| parse_field(index, member)).collect();
            let shown: Vec<_> = fields.iter().map(|field| (&*field.name, field.visibility, field.is_static, field.is_readonly, field.of.as_deref())).collect();
            assert_eq!(
                shown,
                [
                    ("a", Some("private"), true, true, None),
                    ("#b", Some("private"), false, false, None),
                    ("c", Some("protected"), false, false, None),
                    ("d", None, false, false, Some("Stadium")),
                ]
            );
            assert_eq!(fields.iter().map(|field| field.is_required).collect::<Vec<_>>(), [Some(false), Some(false), Some(true), Some(false)]);
        });
        with_grammar(Grammar::JavaScript, "class Club { static home = new Stadium(); }", |index| {
            let field = parse_field(index, first(index, kinds().field_definition));
            assert_eq!((&*field.name, field.is_static, field.sees_outer_type_parameters, field.of.as_deref()), ("home", true, Some(false), Some("Stadium")));
        });
    }

    #[test]
    fn a_parameter_with_a_word_before_it_is_a_field() {
        let text = "class Club { constructor(private readonly kits: Kits, public stand, readonly fans = 4, coach: Coach, private { a }: Bag) {} }";
        with_grammar(Grammar::TypeScript, text, |index| {
            let known = [Param { name: "kits".into(), of: Some("Kits".into()), qualifier: Some("KITS".into()), ..Param::default() }];
            let found = parameter_properties(index, Some(first(index, kinds().formal_parameters)), &known);
            let shown: Vec<_> = found.iter().map(|field| (&*field.name, field.visibility, field.is_readonly, field.is_required, field.of.as_deref())).collect();
            assert_eq!(
                shown,
                [
                    ("kits", Some("private"), true, Some(true), Some("Kits")),
                    ("stand", Some("public"), false, Some(true), None),
                    ("fans", Some("public"), true, Some(false), None),
                ]
            );
            assert_eq!(found[0].qualifier.as_deref(), Some("KITS"));
        });
    }

    fn shown(properties: &[Property]) -> String {
        let shown = properties.iter().map(|field| format!("{}:{}", field.name, field.of.as_deref().unwrap_or("-")));
        shown.collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn a_constructor_gives_its_fields_a_type() {
        let text = "class Club { constructor(kits) { this.kits = kits; this.home = new Stadium(); this.away = new Stadium(); this.away = new Pitch(); this.size = 4; other.car = new Car(); if (x) { this.late = new Car(); } } }";
        with_grammar(Grammar::TypeScript, text, |index| {
            let given = [Param { name: "kits".into(), of: Some("Kits".into()), ..Param::default() }];
            let mut properties = vec![Property { name: "home".into(), ..Property::default() }];
            let mut values = Vec::new();
            constructor_assignments(index, first(index, kinds().statement_block), &given, &mut properties, |field, _| values.push(field));
            assert_eq!(shown(&properties), "home:Stadium kits:Kits");
            assert_eq!(values, ["kits", "home", "away", "away", "size"]);
        });
    }

    #[test]
    fn a_method_can_make_a_field() {
        let text =
            "{ this.home = new Stadium(); this.fans = load(); this.#bus = new Bus(); this.known = new Car(); this.cup = new Cup(); this.van = new Van(); \
                    function later() { this.car = new Car(); } () => { this.coach = new Coach(); }; } \
                    { this.home = null; this.cup = given; this.van = null; this.van = new Truck(); }";
        with_grammar(Grammar::TypeScript, text, |index| {
            let bodies: Vec<Node> = index.tree.root().named_children().collect();
            let mut properties = vec![Property { name: "known".into(), of: Some("Vehicle".into()), ..Property::default() }];
            method_assigned_types(index, &bodies[..1], Some(bodies[1]), &mut properties);
            assert_eq!(shown(&properties), "known:Vehicle home:Stadium #bus:Bus coach:Coach");
            assert_eq!(properties[2].visibility, Some("private"));
        });
    }

    #[test]
    fn only_a_field_of_the_object_itself_is_assigned() {
        with_grammar(Grammar::TypeScript, "this.club = 4; this.club.name = 5; this[club] = 6;", |index| {
            let of = |text: &str| {
                let statement = index.tree.nodes().find(|node| node.is(kinds().assignment_expression) && node.text() == text).expect("an assignment");
                assigned_to_this(statement).map(|(field, value)| (field, value.map(Node::text)))
            };
            assert_eq!(of("this.club = 4"), Some(("club", Some("4"))));
            assert_eq!((of("this.club.name = 5"), of("this[club] = 6")), (None, None));
            assert!(assigned_to_this(at(index, "4")).is_none());
        });
    }
}
