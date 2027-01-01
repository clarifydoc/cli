//! The components that JSX uses, and those that a file registers for every template.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::index::Index;
use crate::jsx::{attribute_name, attributes, is_component, jsx_kinds, tag_name};
use crate::records::{Import, NamespaceMember, SubComponent, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// What stands for `{...rest}` among the names of attributes.
const SPREAD: &str = "...spread";

/// Each component once, by its first tag.
// port: src/extractors/plugins/javascript/sub-components.ts#extractSubComponents@f60886bc7299
// port: src/extractors/plugins/javascript/sub-components.ts#walkForJsx@3b4bb067e40e
pub fn extract_sub_components<'t>(index: &Index<'t>, imports: &[Import<'t>]) -> Vec<SubComponent<'t>> {
    let mut components: Vec<SubComponent> = Vec::new();
    let mut known: LookupMap<&str, usize> = LookupMap::default();
    let sources = sources_of(imports);
    let namespaces = namespaces(imports);
    for tag in index.of_kinds(&[jsx_kinds().jsx_opening_element, jsx_kinds().jsx_self_closing_element]) {
        let Some(name) = tag_name(tag).filter(|name| is_component(name)) else { continue };
        let props = jsx_props(tag);
        let at = *known.entry(name).or_insert(components.len());
        if at == components.len() {
            components.push(SubComponent {
                name: name.into(),
                import_source: sources.get(name).cloned(),
                props,
                line: index.line(tag),
                namespace_member: namespace_member(name, &namespaces),
                ..Default::default()
            });
        } else if props.iter().any(|prop| prop == SPREAD) && !components[at].props.iter().any(|prop| prop == SPREAD) {
            // Of a later tag only that it hands on more than it says.
            components[at].props.push(SPREAD.into());
        }
        let refs = &mut components[at].refs;
        if let Some(name) = reference(tag).filter(|name| !refs.iter().any(|known| known == name)) {
            refs.push(name.into());
        }
    }
    if js_regex!(r"\.component\s*\(").test(index.text) {
        components.extend(global_registrations(index, &sources));
    }
    components
}

/// `<CarForm ref={form} />`, `ref={this.form}`.
// port: src/extractors/plugins/javascript/sub-components.ts#jsxRef@de2508c9f8f8
fn reference<'t>(tag: Node<'t>) -> Option<&'t str> {
    let written = js_regex!(r"^ref\s*=\s*\{\s*((?:this\.)?[A-Za-z_$][\w$]*)\s*\}$");
    attributes(tag).filter(|(name, _)| name.starts_with("ref")).find_map(|(_, attribute)| written.first_group(attribute.text()))
}

/// The names of what a tag says.
// port: src/extractors/plugins/javascript/sub-components.ts#extractJsxProps@490ba4dbf82b
pub fn jsx_props<'t>(tag: Node<'t>) -> Vec<Text<'t>> {
    let prop = |child: Node<'t>| {
        if child.is(kinds().jsx_expression) {
            child.text().contains("...").then_some(SPREAD)
        } else {
            attribute_name(child)
        }
    };
    tag.children().filter_map(prop).map(Into::into).collect()
}

/// The module that each name is loaded from. The last import of a name is the one.
// port: src/extractors/plugins/javascript/sub-components.ts#buildImportMap@49eee98f641c
fn sources_of<'t>(imports: &[Import<'t>]) -> LookupMap<Text<'t>, Text<'t>> {
    let mut sources = LookupMap::default();
    for import in imports {
        for name in &import.specifiers {
            sources.insert(name.clone(), import.source.clone());
        }
    }
    sources
}

/// Where the first name of a chain comes from.
struct Namespace<'t> {
    source: Text<'t>,
    /// What it is called in that module, where it is not the whole module.
    through: Option<Text<'t>>,
}

// port: src/extractors/plugins/javascript/sub-components.ts#namespaceMap@729394a3725d
fn namespaces<'t>(imports: &[Import<'t>]) -> LookupMap<Text<'t>, Namespace<'t>> {
    let mut found = LookupMap::default();
    for import in imports.iter().filter(|import| !import.is_type && !import.dynamic) {
        let is_module = import.is_namespace || import.common_js && import.is_default;
        if !is_module && !js_regex!(r"^\.{1,2}\/").test(&*import.source) {
            continue;
        }
        for name in &import.specifiers {
            let of_module = || import.aliases.get(name).cloned().unwrap_or_else(|| if import.is_default { "default".into() } else { name.clone() });
            found.insert(name.clone(), Namespace { source: import.source.clone(), through: (!is_module).then(of_module) });
        }
    }
    found
}

/// `<UI.Card>` with `import * as UI from "./ui"`.
fn namespace_member<'t>(tag: &'t str, namespaces: &LookupMap<Text<'t>, Namespace<'t>>) -> Option<NamespaceMember<'t>> {
    let chain = js_regex!(r"^([A-Za-z_$][\w$]*)((?:\.[A-Za-z_$][\w$]*)*\.[A-Z][\w$]*)$").exec(tag, 0)?;
    let Namespace { source, through } = namespaces.get(chain.get(1)?)?;
    Some(NamespaceMember { source: source.clone(), member: chain.get(2)?[1..].into(), through: through.clone().filter(|name| !name.is_empty()) })
}

/// `app.component("ClubCard", ClubCard)`, by itself or in a loop over a list or an object of components.
// port: src/extractors/plugins/javascript/sub-components.ts#globalRegistrations@b2f54fccf5d6
fn global_registrations<'t>(index: &Index<'t>, sources: &LookupMap<Text<'t>, Text<'t>>) -> Vec<SubComponent<'t>> {
    let (k, f) = (kinds(), fields());
    let mut found = Vec::new();
    for call in index.of(k.call_expression) {
        if call.child_of(f.function, k.member_expression).and_then(|callee| callee.text_of(f.property)) != Some("component") {
            continue;
        }
        let mut arguments = call.child(f.arguments).into_iter().flat_map(Node::named_children);
        let (Some(name), value) = (arguments.next(), arguments.next()) else { continue };
        let line = index.line(call);
        let mut register = |name: Text<'t>, local: &str, registered_by_name: bool| {
            let import_source = sources.get(local).filter(|source| !source.is_empty()).cloned();
            if import_source.is_some() {
                found.push(SubComponent { name, import_source, line, is_global: true, registered_by_name, ..Default::default() });
            }
        };
        if name.is(k.string) {
            if let Some(value) = value.filter(|value| value.is(k.identifier)) {
                register(unquoted(name.text()).into(), value.text(), false);
            }
            continue;
        }
        let Some(value) = value else { continue };
        if let Some(listed) = registered_list(index, name, value) {
            listed.into_iter().for_each(|local| register(local.into(), local, true));
        } else if let Some((prefix, key)) = registered_name(name) {
            for (key, local) in registered_object(index, value, key).map(component_entries).unwrap_or_default() {
                register(if prefix.is_empty() { key.into() } else { [&*prefix, key].concat().into() }, local, false);
            }
        }
    }
    found
}

/// What the call of `forEach` goes over that a function is written in.
fn receiver_of_each<'t>(function: Node<'t>) -> Option<Node<'t>> {
    let call = function.parent()?.parent().filter(|call| call.is(kinds().call_expression))?;
    let callee = call.child_of(fields().function, kinds().member_expression)?;
    callee.child(fields().object).filter(|_| callee.text_of(fields().property) == Some("forEach"))
}

fn first_parameter<'t>(function: Node<'t>) -> Option<Node<'t>> {
    function.child(fields().parameters).and_then(|list| list.named_child(0)).or_else(|| function.child(fields().parameter))
}

fn is_expression_function(node: Node) -> bool {
    node.is_one_of(&[kinds().arrow_function, kinds().function_expression])
}

/// The value of the one variable of this name.
fn only_value<'t>(index: &Index<'t>, name: &str) -> Option<Node<'t>> {
    let mut variables = index.of(kinds().variable_declarator).filter(|variable| variable.text_of(fields().name) == Some(name));
    variables.next().filter(|_| variables.next().is_none())?.child(fields().value)
}

/// `clubs.forEach((c) => app.component(c.name, c))`: the names in the list that a loop registers, each by what it calls itself.
// port: src/extractors/plugins/javascript/sub-components.ts#registeredFromArray@71ef7ead565c
fn registered_list<'t>(index: &Index<'t>, name: Node<'t>, value: Node<'t>) -> Option<Vec<&'t str>> {
    let (k, f) = (kinds(), fields());
    let item = value.text();
    if !name.is(k.member_expression) || !value.is(k.identifier) || name.text_of(f.property) != Some("name") || name.text_of(f.object) != Some(item) {
        return None;
    }
    let mut list = value.around().find_map(|around| {
        if around.is(k.for_in_statement) {
            let left = around.child(f.left)?;
            let binds = left.text() == item || index.below(left, k.identifier).any(|name| name.text() == item);
            return around.child(f.right).filter(|_| binds);
        }
        let binds = is_expression_function(around) && first_parameter(around).is_some_and(|parameter| parameter.text() == item);
        receiver_of_each(around).filter(|_| binds)
    });
    if let Some(name) = list.filter(|list| list.is(k.identifier)) {
        list = only_value(index, name.text());
    }
    let names: Vec<&str> = list.filter(|list| list.is(k.array))?.named_children().filter(|item| item.is(k.identifier)).map(Node::text).collect();
    (!names.is_empty()).then_some(names)
}

/// `` `club${key}` ``: what stands before the key, and the key.
// port: src/extractors/plugins/javascript/sub-components.ts#registeredName@aa610e10be80
fn registered_name<'t>(name: Node<'t>) -> Option<(String, &'t str)> {
    if name.is(kinds().identifier) {
        return Some((String::new(), name.text()));
    }
    let mut parts: Vec<Node> = Some(name).filter(|name| name.is(kinds().template_string))?.named_children().collect();
    let last = parts.pop().filter(|last| last.is(kinds().template_substitution))?;
    if !parts.iter().all(|part| part.is(jsx_kinds().string_fragment)) {
        return None;
    }
    Some((parts.into_iter().map(Node::text).collect(), last.named_child(0)?.text()))
}

/// The object that a loop takes the component of a key from: `kit[key]`, `this[key]`, or `component` of
/// `for (const [key, component] of Object.entries(kit))`.
// port: src/extractors/plugins/javascript/sub-components.ts#registeredObject@62c638d5bfc6
fn registered_object<'t>(index: &Index<'t>, value: Node<'t>, key: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    if value.is(k.subscript_expression) {
        return value.child(f.object).filter(|_| value.text_of(f.index) == Some(key)).and_then(|object| object_of(index, object, value));
    }
    if !value.is(k.identifier) {
        return None;
    }
    let entries = value.around().find_map(|around| {
        let (pattern, entries) = if around.is(k.for_in_statement) {
            (around.child(f.left), around.child(f.right))
        } else if is_expression_function(around) {
            (first_parameter(around), receiver_of_each(around))
        } else {
            return None;
        };
        let pattern = pattern.filter(|pattern| pattern.is(k.array_pattern))?;
        let is_of = |at: usize, text: &str| pattern.named_child(at).is_some_and(|name| name.text() == text);
        (is_of(0, key) && is_of(1, value.text())).then_some(entries)
    })??;
    let entries = Some(entries).filter(|call| call.is(k.call_expression) && call.text_of(f.function) == Some("Object.entries"))?;
    object_of(index, entries.child(f.arguments)?.named_child(0)?, value)
}

/// The object that `this` is in one of its methods, or that the one variable of a name holds.
// port: src/extractors/plugins/javascript/sub-components.ts#objectOf@ab47743d7aba
fn object_of<'t>(index: &Index<'t>, expression: Node<'t>, at: Node<'t>) -> Option<Node<'t>> {
    let k = kinds();
    let object = if expression.is(k.this) {
        let ends = [k.method_definition, k.function_expression, k.function_declaration, k.generator_function_declaration, k.class_body];
        let end = at.around().find(|around| around.is_one_of(&ends))?;
        if end.is(k.method_definition) {
            end.parent()
        } else {
            end.parent().filter(|pair| end.is(k.function_expression) && pair.is(k.pair))?.parent()
        }
    } else if expression.is(k.identifier) {
        only_value(index, expression.text())
    } else {
        None
    };
    object.filter(|object| object.is(k.object))
}

/// The keys of an object that have a name as their value, each with that name.
// port: src/extractors/plugins/javascript/sub-components.ts#componentEntries@fb9479a2ec90
fn component_entries<'t>(object: Node<'t>) -> Vec<(&'t str, &'t str)> {
    let (k, f) = (kinds(), fields());
    let entry = |member: Node<'t>| {
        if member.is(k.shorthand_property_identifier) {
            return Some((member.text(), member.text()));
        }
        let key = Some(member).filter(|member| member.is(k.pair))?.child(f.key)?;
        let key = if key.is(k.property_identifier) { key.text() } else { Some(key).filter(|key| key.is(k.string)).map(|key| unquoted(key.text()))? };
        Some((key, member.child_of(f.value, k.identifier)?.text())).filter(|(key, _)| !key.is_empty())
    };
    object.named_children().filter_map(entry).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn import<'t>(source: &'t str, names: &[&'t str]) -> Import<'t> {
        Import { source: source.into(), specifiers: names.iter().map(|name| (*name).into()).collect(), ..Default::default() }
    }

    fn components(text: &str) -> Vec<String> {
        let mut imports = vec![import("./cards", &["ClubCard", "TeamCard"]), import("./kit", &["Kit"]), import("ui", &["UI"]), import("./all", &["All"])];
        imports[2].is_namespace = true;
        imports[3].is_default = true;
        with_tree(text, |index| {
            let say = |c: SubComponent| {
                let member = c.namespace_member.map(|m| format!(" {}#{}~{}", m.source, m.member, m.through.unwrap_or_default())).unwrap_or_default();
                let kind = [if c.is_global { " global" } else { "" }, if c.registered_by_name { " by-name" } else { "" }].concat();
                format!("{} {} [{}] [{}]{member}{kind}", c.name, c.import_source.unwrap_or("-".into()), c.props.join(","), c.refs.join(","))
            };
            extract_sub_components(index, &imports).into_iter().map(say).collect()
        })
    }

    #[test]
    fn a_component_is_told_once() {
        assert_eq!(
            components("<div><ClubCard club={club} ref={card} /><ClubCard {...rest} ref={this.other} at='x'>a</ClubCard><Own/></div>"),
            ["ClubCard ./cards [club,ref,...spread] [card,this.other]", "Own - [] []"]
        );
        assert_eq!(
            components("<><UI.Card.Head/><Kit.Badge/><All.Badge/></>"),
            ["UI.Card.Head - [] [] ui#Card.Head~", "Kit.Badge - [] [] ./kit#Badge~Kit", "All.Badge - [] [] ./all#Badge~default"]
        );
    }

    #[test]
    fn a_registration_is_one_for_every_template() {
        assert_eq!(components("app.component('club-card', ClubCard); app.component('other', Other)"), ["club-card ./cards [] [] global"]);
        let kit = "const kit = { ClubCard, 'Team': TeamCard, size: 3 };";
        for registered in
            ["Object.keys(kit).forEach((k) => Vue.component(`club${k}`, kit[k]));", "for (const [k, v] of Object.entries(kit)) app.component(`club${k}`, v);"]
        {
            assert_eq!(components(&[kit, registered].concat()), ["clubClubCard ./cards [] [] global", "clubTeam ./cards [] [] global"], "{registered}");
        }
        let install = "export default { ClubCard, install(app) { for (const k in this) app.component(k, this[k]) } }";
        assert_eq!(components(install), ["ClubCard ./cards [] [] global"]);
        let list = "const list = [ClubCard, Own]; list.forEach((c) => app.component(c.name, c))";
        assert_eq!(components(list), ["ClubCard ./cards [] [] global by-name"]);
        assert_eq!(components("for (const c of [TeamCard]) app.component(c.name, c)"), ["TeamCard ./cards [] [] global by-name"]);
        // In TypeScript a pattern that is a parameter stands in a node of its own, and is not seen.
        assert!(components(&[kit, "Object.entries(kit).forEach(([k, v]) => app.component(`club${k}`, v))"].concat()).is_empty());
        assert!(components("Object.keys(kit).forEach((k) => app.component(`${k}Card`, kit[k]))").is_empty());
    }

    #[test]
    fn a_name_without_its_second_quote_is_one_sign_shorter() {
        assert_eq!(components("app.component(\"clubé\n, ClubCard)"), ["club ./cards [] [] global"]);
    }
}
