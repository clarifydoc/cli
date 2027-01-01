//! What a component is given in JSX and in a template.

use file_tree::Node;
use js_regex::{built, js_regex, JsRegex};
use lookup::LookupSet;
use model::trim;

use crate::arg_origins::{expression_origin, template_value_origin, FoundOrigin};
use crate::dispatch_map_props::{dispatch_map_at, project_import_of};
use crate::held_functions::held_function;
use crate::index::{Index, Names};
use crate::interactive_elements::{inline_callbacks_of, literal_callbacks_of};
use crate::library_callbacks::{
    default_import_source, derived_member_keys, derived_object_at, imported_binding, library_object_at, ImportedBinding, ITERATORS,
};
use crate::member_values::names_function;
use crate::node_utils::is_name;
use crate::reactive_cells::parts::arguments_of;
use crate::records::{Call, FunctionProp, Import, Imported, InteractiveElement, Origin, PropBinding, PropElement, Text, UnreadPropBinding};
use crate::shared::node_helpers::{strip_quotes, unquoted};
use crate::shared::text_scan::LineStarts;
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: interface_body, jsx_attribute, jsx_element, jsx_opening_element, jsx_self_closing_element, object_type, property_signature;
        fields: ;
    }
}

/// The values that the components of the file are given: those whose origin is known, and those that could not be read.
#[derive(Default)]
pub struct Given<'t> {
    bindings: Vec<PropBinding<'t>>,
    unread: Vec<UnreadPropBinding<'t>>,
}

/// Whether a file goes through the elements of anything.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#ITERATION@5373572c7a84
fn iterates(text: &str) -> bool {
    built!(JsRegex::new(&[r"\.(?:", &ITERATORS.join("|"), r")\("].concat(), "")).test(text)
}

/// Attributes of JSX that React itself takes.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#JSX_RESERVED@7ead94b1fa86
const JSX_RESERVED: [&str; 4] = ["key", "ref", "className", "children"];

/// Attributes that every tag of a template takes, never a property of a component.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#NOT_PROPS@35b68b727657
pub const NOT_PROPS: [&str; 7] = ["key", "ref", "class", "style", "is", "id", "slot"];

/// Whether a text is a name that a component acts by (`player`, `squad/fetchPlayers`), and no prose, number or value of a style.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#NAME_LITERAL@6c68fb787754
fn is_name_literal(text: &str) -> bool {
    js_regex!(r"^(?!(?:true|false|null|undefined)$)[A-Za-z_$][\w$]*(?:\/[A-Za-z_$][\w$]*)*$").test(text)
}

/// Whether a value of a template is a function that is written there.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#INLINE_FN@189a0ea56420
fn is_inline_function(text: &str) -> bool {
    js_regex!(r"^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:async\s+)?function\b").test(text)
}

/// A name with the names of members behind it.
fn is_chain(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[\w$]+)*$").test(text)
}

/// Whether anything in a text looks like the tag of a component.
fn has_component_tag(text: &str) -> bool {
    js_regex!(r"<[A-Z][\w.]*[\s/>]").test(text)
}

/// `club-id` as `clubId`.
fn camel(name: &str) -> String {
    js_regex!(r"-([a-z0-9])", "g").replace_with(name, |dash| dash.get(1).unwrap_or_default().to_ascii_uppercase())
}

/// The template of a component file with the byte that it begins at: from the first opening tag to the last closing one.
pub fn template_of(raw: &str) -> Option<(usize, &str)> {
    let start = js_regex!(r"<template\b", "i").exec(raw, 0)?.start();
    let end = raw.rfind("</template>")?;
    Some((start, raw.get(start..end)?))
}

/// What an attribute of a template binds to a value.
pub enum Bound<'t> {
    /// `:club-id="clubId"`, with the name of the property as the component has it.
    Value(String),
    /// `club-id="…"`, under the name that is written.
    Text(&'t str),
}

/// An attribute with a value at the tag of a component in a template.
pub struct Attached<'t> {
    pub component: &'t str,
    pub bound: Bound<'t>,
    pub value: &'t str,
    /// The byte of the template that the spaces before the attribute begin at.
    pub at: usize,
}

/// The attributes that the components of a template have. What is bound to a name that every tag takes is left out.
pub fn attached(template: &str) -> Vec<Attached<'_>> {
    let mut all = Vec::new();
    for tag in js_regex!(r"<([A-Z][\w]*|[a-z][\w]*-[\w-]*)(?=[\s/>])", "g").match_all(template) {
        let component = tag.get(1).unwrap_or_default();
        for Attribute { name, value, at } in attributes_after(template, tag.end()) {
            let bound = js_regex!(r"^(?::|v-bind:)([\w-]+)$").first_group(name).map(camel);
            if !bound.as_ref().is_some_and(|name| NOT_PROPS.contains(&&**name)) {
                all.push(Attached { component, bound: bound.map_or(Bound::Text(name), Bound::Value), value, at });
            }
        }
    }
    all
}

/// An attribute with its value without the quotes, and the byte that the spaces before it begin at.
struct Attribute<'t> {
    name: &'t str,
    value: &'t str,
    at: usize,
}

/// The attributes with a value from a byte up to the end of the tag.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#attributesAfter@a88909797953
fn attributes_after(text: &str, from: usize) -> Vec<Attribute<'_>> {
    let attribute = js_regex!(r#"\s*([^\s=/>"']+)(?:\s*=\s*("([^"]*)"|'([^']*)'))?|\s*\/?>"#, "y");
    let (mut attributes, mut at) = (Vec::new(), from);
    while let Some(read) = attribute.exec_at(text, at) {
        let Some(name) = read.get(1) else { break };
        if read.get(2).is_some() {
            attributes.push(Attribute { name, value: read.get(3).or(read.get(4)).unwrap_or_default(), at: read.start() });
        }
        at = read.end();
    }
    attributes
}

/// The values that components are given, where it is known what each comes from.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#propBindings@d47981b593b9
pub fn prop_bindings<'t>(index: &Index<'t>) -> Vec<PropBinding<'t>> {
    index.given_to_components().bindings.clone()
}

/// The values that components are given and that could not be read, once for a component and a property.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#unreadPropBindings@84587583dbba
// port: src/extractors/plugins/javascript/prop-bindings.ts#unreadOf@e9c074aa3c87
pub fn unread_prop_bindings<'t>(index: &Index<'t>) -> Vec<UnreadPropBinding<'t>> {
    let mut seen = LookupSet::default();
    index.given_to_components().unread.iter().filter(|unread| seen.insert((unread.component.clone(), unread.prop.clone()))).cloned().collect()
}

/// The table of the index that both are answered from.
pub fn given_to_components<'t>(index: &Index<'t>) -> Given<'t> {
    if index.file.path.ends_with(".vue") {
        return given_in_template(index);
    }
    let mut given = Given::default();
    if !has_component_tag(index.text) {
        return given;
    }
    let k = kinds();
    for (component, attribute) in attributes_of_components(index, |tag| tag.starts_with(|first: char| first.is_ascii_uppercase())) {
        let (Some(name), Some(value)) = (attribute.named_child(0), attribute.named_child(1)) else { continue };
        if !name.is(k.property_identifier) {
            continue;
        }
        let at = Place { component, prop: name.text().into(), line: index.line(attribute) };
        let reserved = JSX_RESERVED.contains(&name.text());
        if value.is(k.string) {
            // A literal is no value of the file, but a name that a choice by the values would miss.
            if !reserved && is_name_literal(unquoted(value.text())) {
                given.unread.push(at.unread());
            }
            continue;
        }
        let Some(value) = value.named_child(0).filter(|_| value.is(k.jsx_expression)) else { continue };
        let Some(found) = expression_origin(index, value) else {
            if is_chain(value.text()) && imports_name(index, value.text()) {
                given.bindings.push(at.constant(value.text()));
            } else if !reserved && !is_no_name(value) {
                given.unread.push(at.unread());
            }
            continue;
        };
        if found.origin.kind != "literal" {
            given.bindings.push(at.bound(found));
        } else if !reserved && is_name_literal(found.origin.value.as_deref().unwrap_or_default()) {
            given.unread.push(at.unread());
        }
    }
    given
}

/// The attributes of the components of JSX whose name is accepted, each with that name.
fn attributes_of_components<'t>(index: &Index<'t>, accepts: impl Fn(&str) -> bool) -> Vec<(&'t str, Node<'t>)> {
    let more = more::kinds();
    let mut attributes = Vec::new();
    for tag in index.of_kinds(&[more.jsx_opening_element, more.jsx_self_closing_element]) {
        let name = tag.text_of(fields().name).unwrap_or_default();
        if accepts(name) {
            attributes.extend(tag.named_children().filter(|attribute| attribute.is(more.jsx_attribute)).map(|attribute| (name, attribute)));
        }
    }
    attributes
}

/// Whether an expression is none that a choice could be made by: a function written in place, a number, a truth value, null.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#NOT_A_NAME@b333b80747df
fn is_no_name(node: Node) -> bool {
    let k = kinds();
    node.is_one_of(&[k.arrow_function, k.function_expression, k.number, k.true_word, k.false_word, k.null])
}

/// The property of a component that is given something.
struct Place<'t> {
    component: &'t str,
    prop: Text<'t>,
    line: u32,
}

impl<'t> Place<'t> {
    fn unread(self) -> UnreadPropBinding<'t> {
        UnreadPropBinding { component: self.component.into(), prop: self.prop, line: self.line }
    }

    fn of(self, origin: Origin<'t>) -> PropBinding<'t> {
        PropBinding { component: self.component.into(), prop: self.prop, line: self.line, origin, ..PropBinding::default() }
    }

    fn bound(self, found: FoundOrigin<'t>) -> PropBinding<'t> {
        PropBinding { transform: found.transform.filter(|transform| !transform.is_empty()), derivation: found.derivation, ..self.of(found.origin) }
    }

    /// A constant that another module declares.
    fn constant(self, name: &'t str) -> PropBinding<'t> {
        self.of(Origin { kind: "constant", constant: Some(name.into()), ..Origin::default() })
    }

    fn literal(self, value: &'t str) -> PropBinding<'t> {
        self.of(Origin { kind: "literal", value: Some(value.into()), ..Origin::default() })
    }

    fn function(&self, handler: Text<'t>) -> FunctionProp<'t> {
        FunctionProp { component: self.component.into(), prop: self.prop.clone(), handler, line: self.line, ..FunctionProp::default() }
    }

    /// A function that stands at a member of what the property is given.
    fn member(&self, member: &str, handler: Text<'t>) -> FunctionProp<'t> {
        FunctionProp { prop: [&self.prop, ".", member].concat().into(), ..self.function(handler) }
    }
}

/// `:club-id="clubId"` at the tag of a component, and a name that is handed as a literal: `fetch-key="squad/fetchPlayers"`.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#vueBindings@ec740c4e2c44
fn given_in_template<'t>(index: &Index<'t>) -> Given<'t> {
    let mut given = Given::default();
    let raw = index.file.text;
    let Some((start, template)) = template_of(raw) else { return given };
    let anchor = index.tree.root().named_children().find(|child| !child.is(kinds().comment));
    let mut declared: Option<Names<'t>> = None;
    let lines = LineStarts::of(raw);
    for Attached { component, bound, value, at } in attached(template) {
        let at = |prop: String| Place { component, prop: prop.into(), line: lines.line(start + at) };
        let at = match bound {
            Bound::Value(prop) => at(prop),
            Bound::Text(name) => {
                let plain = js_regex!(r"^[a-z][\w-]*$").test(name) && !js_regex!(r"^(?:v-|data-|aria-)").test(name);
                if plain && !NOT_PROPS.contains(&name) && is_name_literal(value) {
                    given.bindings.push(at(camel(name)).literal(value));
                }
                continue;
            }
        };
        let value = trim(value);
        if let Some(quoted) = js_regex!(r#"^(['"`])(.*)\1$"#).exec(value, 0) {
            let literal = quoted.get(2).unwrap_or_default();
            if is_name_literal(literal) {
                given.bindings.push(at.literal(literal));
            }
            continue;
        }
        let wrapped = js_regex!(r"^(Number|String|parseInt|encodeURIComponent)\(\s*(.*?)\s*\)$").exec(value, 0);
        let chain = wrapped.as_ref().map_or(value, |wrapped| wrapped.get(2).unwrap_or_default());
        // Nothing is asked of a value that is no chain of names, nor in a file without a script.
        let read = anchor.filter(|_| is_chain(chain)).map(|anchor| {
            let declared = declared.get_or_insert_with(|| declared_props(index).into_iter().collect());
            template_value_origin(index, anchor, &chain.split('.').map(Text::from).collect::<Vec<_>>(), declared)
        });
        match read {
            Some(Some(found)) if found.origin.kind != "literal" => {
                let transform = wrapped.as_ref().and_then(|wrapped| wrapped.get(1)).map(Text::from);
                given.bindings.push(PropBinding { transform, ..at.bound(found) });
                continue;
            }
            Some(Some(found)) if !is_name_literal(found.origin.value.as_deref().unwrap_or_default()) => continue,
            Some(None) if wrapped.is_none() && imports_name(index, chain) => {
                given.bindings.push(at.constant(chain));
                continue;
            }
            _ => {}
        }
        if !is_inline_function(value) && !js_regex!(r"^(?:-?\d[\d.]*|true|false|null|undefined)$").test(value) {
            given.unread.push(at.unread());
        }
    }
    given
}

/// Whether the file imports the name that a chain of members begins with. Without a member it must be written as a constant is.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#importsName@c185582d38cd
fn imports_name(index: &Index, chain: &str) -> bool {
    let k = kinds();
    if !chain.contains('.') && !js_regex!(r"^[A-Z][A-Z0-9_]*$").test(chain) {
        return false;
    }
    let head = chain.split('.').next();
    let imports = index.tree.root().named_children().filter(|child| child.is(k.import_statement));
    imports
        .filter(|import| !js_regex!(r"^import\s+type\b").test(import.text()))
        .any(|import| index.below(import, k.identifier).any(|name| Some(name.text()) == head))
}

/// The properties that a component of Vue declares: `defineProps<{ a: T }>()` or a named type, `defineProps({ a: … })`,
/// `['a']`, and `props:` in the options.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#declaredProps@897f65fd04b1
fn declared_props<'t>(index: &Index<'t>) -> Vec<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut names = Vec::new();
    for call in index.of(k.call_expression).filter(|call| call.text_of(f.function) == Some("defineProps")) {
        if let Some(of) = call.child(f.type_arguments).and_then(|arguments| arguments.named_child(0)) {
            members_of_type(index, of, &mut names);
        }
        if let Some(value) = arguments_of(call).next() {
            members_of_value(value, &mut names);
        }
    }
    for pair in index.of(k.pair).filter(|pair| pair.text_of(f.key) == Some("props")) {
        let of_property = pair.parent().and_then(|object| object.parent()).is_some_and(|around| around.is(k.pair));
        if let Some(value) = pair.child(f.value).filter(|_| !of_property) {
            members_of_value(value, &mut names);
        }
    }
    names.retain(|name| !name.is_empty());
    names
}

/// The members of a type. A name stands for each declaration of it in the file, which is read once.
fn members_of_type<'t>(index: &Index<'t>, of: Node<'t>, names: &mut Vec<Text<'t>>) {
    let (k, f, more) = (kinds(), fields(), more::kinds());
    let (mut open, mut read) = (vec![of], LookupSet::default());
    while let Some(of) = open.pop() {
        if of.is_one_of(&[more.object_type, more.interface_body]) {
            let members = of.named_children().filter(|member| member.is(more.property_signature));
            names.extend(members.map(|member| Text::from(member.text_of(f.name).unwrap_or_default())));
        } else if of.is(k.type_identifier) && read.insert(of.text()) {
            let declarations = index.of_kinds(&[k.interface_declaration, k.type_alias_declaration]).into_iter();
            for declaration in declarations.filter(|declaration| declaration.text_of(f.name) == Some(of.text())) {
                open.extend(declaration.child(if declaration.is(k.interface_declaration) { f.body } else { f.value }));
            }
        }
    }
}

fn members_of_value<'t>(value: Node<'t>, names: &mut Vec<Text<'t>>) {
    let (k, f) = (kinds(), fields());
    if value.is(k.array) {
        names.extend(value.named_children().filter(|name| name.is(k.string)).map(|name| Text::from(unquoted(name.text()))));
    } else if value.is(k.object) {
        for member in value.named_children() {
            if member.is(k.pair) {
                names.push(strip_quotes(member.text_of(f.key).unwrap_or_default()).into());
            } else if member.is(k.shorthand_property_identifier) {
                names.push(member.text().into());
            }
        }
    }
}

/// Functions of the file that a tag of JSX hands to a component under a property that no name of an event marks
/// (`<KitRow order={orderKit} />`). What is no function that the file declares is data.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#jsxFunctionProps@8595ff9e5da7
pub fn jsx_function_props<'t>(index: &Index<'t>, declared: &Names<'t>, imports: &[Import<'t>]) -> Vec<FunctionProp<'t>> {
    let k = kinds();
    let mut props = Vec::new();
    if !has_component_tag(index.text) {
        return props;
    }
    let iterates = iterates(index.text);
    for (component, attribute) in attributes_of_components(index, |tag| js_regex!(r"^[A-Z][\w$]*$").test(tag)) {
        let (Some(name), Some(value)) = (attribute.named_child(0), attribute.named_child(1)) else { continue };
        if !name.is(k.property_identifier) || js_regex!(r"^on[A-Z]").test(name.text()) {
            continue;
        }
        let Some(value) = value.named_child(0).filter(|_| value.is(k.jsx_expression)) else { continue };
        let at = Place { component, prop: name.text().into(), line: index.line(attribute) };
        let site = Site { index, node: attribute, declared, at };
        if value.is(k.array) {
            let elements = value.named_children().enumerate().flat_map(|(place, element)| site.held_in(place, element));
            props.extend(elements);
            props.extend(value.named_children().filter(|element| element.is(k.object)).flat_map(|object| site.callbacks_of(object)));
            continue;
        }
        if value.is(k.object) {
            props.extend(site.callbacks_of(value));
            continue;
        }
        if value.is(k.identifier) {
            if let Some(held) = site.held_by(value.text(), iterates) {
                props.extend(held);
                continue;
            }
            if !declared.contains(value.text()) {
                props.extend(site.imported_table(value.text(), imports));
            }
        }
        // `order={orderKit}`, `order={this.orderKit}`, or a function that passes it on: `order={(size) => orderKit(size)}`.
        let written = value.is_one_of(&[k.arrow_function, k.function_expression]);
        let handler = if written { first_callee(index, value) } else { Some(value) }.and_then(handed_function);
        let handler = handler.filter(|handler| site.is_declared(handler)).map(Text::from);
        let handler = handler.or_else(|| if written { held_function(index, value) } else { None });
        props.extend(handler.map(|handler| site.at.function(handler)));
    }
    props
}

/// An attribute of JSX, the property that it is, and the functions that the file declares.
struct Site<'i, 't> {
    index: &'i Index<'t>,
    node: Node<'t>,
    declared: &'i Names<'t>,
    at: Place<'t>,
}

impl<'t> Site<'_, 't> {
    fn is_declared(&self, handler: &str) -> bool {
        self.declared.contains(handler.strip_prefix("this.").unwrap_or(handler))
    }

    /// The functions behind the members of an object of a library that a name is. `before` stands before each member.
    fn library(&self, name: &str, before: &str) -> Option<Vec<FunctionProp<'t>>> {
        let index = self.index;
        let members = library_object_at(index, self.node, name, &|node| held_function(index, node), &|site, name| names_function(index, site, name))?;
        Some(members.into_iter().map(|member| self.at.member(&[before, &member.method].concat(), member.name)).collect())
    }

    /// The functions of a table that a name is. `before` stands before each key.
    fn table(&self, name: &str, before: &str) -> Option<Vec<FunctionProp<'t>>> {
        let held = dispatch_map_at(self.index, self.node, name)?;
        let prop = |held: crate::dispatch_map_props::MapHeld<'t>| FunctionProp {
            handler_import: held.handler_import,
            ..self.at.member(&[before, &held.key].concat(), held.name)
        };
        Some(held.into_iter().map(prop).collect())
    }

    /// What a name holds as an object: of a library, made of one inside an iteration, or a table of functions.
    fn held_by(&self, name: &str, iterates: bool) -> Option<Vec<FunctionProp<'t>>> {
        let index = self.index;
        let derived = || {
            let members = derived_object_at(index, self.node, name, &|node| held_function(index, node), &|site, name| names_function(index, site, name))?;
            let mut props = Vec::new();
            for member in members {
                let keys = derived_member_keys(&self.at.prop, &member.method).into_iter();
                props.extend(keys.map(|prop| FunctionProp { prop, ..self.at.function(member.name.clone()) }));
            }
            Some(props)
        };
        self.library(name, "").or_else(|| if iterates { derived() } else { None }).or_else(|| self.table(name, ""))
    }

    /// A name of a module of the project, which may be a table there.
    fn imported_table(&self, name: &'t str, imports: &[Import<'t>]) -> Option<FunctionProp<'t>> {
        let whole = || default_import_source(self.index, name).map(|source| ImportedBinding { imported: "default", source });
        let imported = imported_binding(self.index, name).or_else(whole)?;
        let source = project_import_of(imports, name)?.source.clone();
        Some(FunctionProp { map_import: Some(Imported { source, name: imported.imported.into() }), ..self.at.function(name.into()) })
    }

    /// The functions that an object literal holds under each key: declared ones by name, and those written in place.
    ///
    // port: src/extractors/plugins/javascript/prop-bindings.ts#objectCallbacksOf@bfefe6d17739
    // port: src/extractors/plugins/javascript/prop-bindings.ts#arrayCallbacksOf@cdd1d0a55155
    fn callbacks_of(&self, object: Node<'t>) -> Vec<FunctionProp<'t>> {
        let (k, f) = (kinds(), fields());
        let held = |member: Node<'t>| {
            if member.is(k.shorthand_property_identifier) {
                return self.declared.contains(member.text()).then(|| self.at.member(member.text(), member.text().into()));
            }
            let key = strip_quotes(member.text_of(f.key).filter(|_| member.is(k.pair))?);
            let value = member.child(f.value).filter(|_| is_name(key))?;
            let name = if value.is_one_of(&[k.arrow_function, k.function_expression]) {
                held_function(self.index, value)?
            } else {
                handed_function(value).filter(|named| self.is_declared(named))?.into()
            };
            Some(self.at.member(key, name))
        };
        object.named_children().filter_map(held).collect()
    }

    /// The functions that one element of an array literal holds: itself, or those behind the members of the object that it names.
    ///
    // port: src/extractors/plugins/javascript/prop-bindings.ts#elementHeldAt@e96e8dcce806
    fn held_in(&self, place: usize, element: Node<'t>) -> Vec<FunctionProp<'t>> {
        let k = kinds();
        let place = place.to_string();
        if element.is_one_of(&[k.arrow_function, k.function_expression]) {
            return held_function(self.index, element).map(|name| self.at.member(&place, name)).into_iter().collect();
        }
        let name = element.text();
        if !element.is(k.identifier) {
            return Vec::new();
        }
        if self.declared.contains(name) {
            return vec![self.at.member(&place, name.into())];
        }
        let before = [&place, "."].concat();
        self.library(name, &before).or_else(|| self.table(name, &before)).unwrap_or_default()
    }
}

/// A function that is named by a word or by `this.member`, as it is written.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#handedFunction@7ca01d972a40
fn handed_function(node: Node<'_>) -> Option<&str> {
    let k = kinds();
    let named = node.is(k.identifier) || node.is(k.member_expression) && js_regex!(r"^this\.[A-Za-z_$][\w$]*$").test(node.text());
    named.then(|| node.text())
}

/// What the first call in the body of a function calls.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#firstCallee@0165a438515f
fn first_callee<'t>(index: &Index<'t>, function: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    index.below(function.child(f.body)?, k.call_expression).next()?.child(f.function)
}

/// `actions.map((a) => <button onClick={() => a.run()} />)` over what a component is given: the first parameter of the
/// function holds each element, so that its `a.run()` is `actions.run` of the property. A file without JSX tells none.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#jsxPropElements@912dc0340c57
pub fn jsx_prop_elements<'t>(index: &Index<'t>) -> Vec<PropElement<'t>> {
    let (k, f, more) = (kinds(), fields(), more::kinds());
    if !iterates(index.text) || !js_regex!(r"<\/|\/>").test(index.text) || !(index.has(more.jsx_element) || index.has(more.jsx_self_closing_element)) {
        return Vec::new();
    }
    let element = |call: Node<'t>| {
        let callee = call.child(f.function).filter(|callee| callee.is(k.member_expression))?;
        let source = callee.text_of(f.object).filter(|_| callee.text_of(f.property).is_some_and(|method| ITERATORS.contains(&method)))?;
        if !js_regex!(r"^(?:this\.props\.|props\.)?[A-Za-z_$][\w$]*$").test(source) {
            return None;
        }
        let function = call.child(f.arguments)?.named_children().find(|argument| argument.is_one_of(&[k.arrow_function, k.function_expression]))?;
        let first = function.child(f.parameters).and_then(|parameters| parameters.named_child(0)).or_else(|| function.child(f.parameter))?;
        let local = if first.is(k.required_parameter) { first.child(f.pattern)? } else { first };
        let (line, end_line) = (index.line(function), index.end_line(function));
        local.is(k.identifier).then(|| PropElement { source: source.into(), local: local.text().into(), line, end_line })
    };
    index.of(k.call_expression).filter_map(element).collect()
}

/// `<Toolbar :extra="[{ label: 'Archive', run: archive }]" />`, or an array that the script declares: the functions that its
/// objects hold under each key are handed to the component as `extra.run`.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#vueArrayFunctionProps@68f962a518cb
pub fn vue_array_function_props<'t>(
    template: &'t str,
    raw: &str,
    script: &str,
    hands_on: &dyn Fn(&str) -> bool,
    held_names: &[Text<'t>],
) -> Vec<FunctionProp<'t>> {
    let mut props = Vec::new();
    if !js_regex!(r#"(?:^|\s)(?::|v-bind:)[\w-]+=""#).test(template) {
        return props;
    }
    let (start, lines) = (raw.find(template).unwrap_or_default(), LineStarts::of(raw));
    for tag in js_regex!(r#"<([A-Z][\w]*|[a-z][\w]*-[\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>"#, "g").match_all(template) {
        let (component, attributes) = (tag.get(1).unwrap_or_default(), tag.get(2).unwrap_or_default());
        for bound in js_regex!(r#"(?:^|\s)(?::|v-bind:)([a-zA-Z][\w-]*)="([^"]*)""#, "g").match_all(attributes) {
            let value = trim(bound.get(2).unwrap_or_default());
            let found = if value.starts_with('[') {
                inline_callbacks_of(value)
            } else if is_name(value) {
                literal_callbacks_of(value, script, 0)
            } else {
                None
            };
            let Some(found) = found else { continue };
            let prop = camel(bound.get(1).unwrap_or_default());
            let at = Place { component, prop: prop.into(), line: lines.line(start + tag.start()) };
            for (key, names) in found.rows() {
                for name in names {
                    if name.ends_with('@') {
                        // A function that is written in the array is named up to its line.
                        props.extend(held_names.iter().filter(|held| held.starts_with(&**name)).map(|held| at.member(key, held.clone())));
                    } else if hands_on(name) {
                        props.push(at.member(key, name.clone()));
                    }
                }
            }
        }
    }
    props
}

/// Takes from a loop the mark of the property that it goes through, where the component declares none of that name.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#keepPropLoops@890a5c6c6388
pub fn keep_prop_loops<'t>(elements: &mut Vec<InteractiveElement<'t>>, props: Option<&[Text<'t>]>) {
    for name in elements.iter_mut().flat_map(|element| &mut element.scope) {
        name.from_prop.take_if(|prop| !props.is_some_and(|props| props.contains(prop)));
    }
}

/// `:on-confirm="saveClub"` in a template hands a function of the page on: a call that the page makes itself. A member of
/// a table and what another module holds is none.
///
// port: src/extractors/plugins/javascript/prop-bindings.ts#vuePassedFunctionProps@84e3b01b35be
pub fn vue_passed_function_props<'t>(bindings: &[FunctionProp<'t>]) -> Vec<Call<'t>> {
    let mut seen = LookupSet::default();
    let mut calls = Vec::new();
    for binding in bindings {
        let of_module =
            binding.map_import.is_some() || binding.handler_import.is_some() || binding.import_source.as_ref().is_some_and(|source| !source.is_empty());
        let name = binding.handler.strip_prefix("this.").unwrap_or(&binding.handler);
        if binding.prop.contains('.') || of_module || !is_name(name) || !seen.insert((binding.line, name)) {
            continue;
        }
        calls.push(Call {
            name: name.to_string().into(),
            line: binding.line,
            column: Some(0),
            passed: Some("attribute"),
            from_template: true,
            ..Call::default()
        });
    }
    calls
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::ScopeName;
    use crate::testkit::with_tree;

    fn told(props: &[FunctionProp]) -> Vec<String> {
        let import = |of: &Option<Imported>| of.as_ref().map(|from| format!(" {}#{}", from.source, from.name)).unwrap_or_default();
        props.iter().map(|of| format!("{} {} {} {}{}", of.component, of.prop, of.handler, of.line, import(&of.map_import))).collect()
    }

    fn unread(text: &str) -> Vec<String> {
        with_tree(text, |index| unread_prop_bindings(index).iter().map(|of| format!("{} {} {}", of.component, of.prop, of.line)).collect())
    }

    #[test]
    fn attributes_are_read_up_to_the_end_of_a_tag() {
        let text = "<ClubCard :club-id = \"id\"\n v-if='open' wide note=\"a > b\" :key=\"id\"/> x=\"1\"";
        let read = |of: &Attached| {
            let name = match &of.bound {
                Bound::Value(name) => [":", name].concat(),
                Bound::Text(name) => (*name).to_string(),
            };
            format!("{} {name} {} {}", of.component, of.value, of.at)
        };
        assert_eq!(attached(text).iter().map(read).collect::<Vec<_>>(), ["ClubCard :clubId id 9", "ClubCard v-if open 25", "ClubCard note a > b 43"]);
        assert!(attached("<club :id=\"1\"><Club1x.y :id=\"1\">").is_empty());
        assert_eq!(template_of("é<Template a><p></template></template> "), Some((2, "<Template a><p></template>")));
        assert_eq!(template_of("</template><template>"), None);
    }

    #[test]
    fn a_constant_of_another_module_is_known_and_a_name_is_not() {
        let text = "import { Kind, KIND, Badge } from './kinds';\nimport type { Only } from './only';\n\
            const page = <ClubCard a={Kind.Club} b={KIND} c={Badge} d={Only.One} e='player' f='The club' key='player' g={7} h={() => {}} c={Badge}>\n\
            <League.Table a={Kind.Club} /><b a={Kind.Club} /></ClubCard>;";
        with_tree(text, |index| {
            let told: Vec<_> =
                prop_bindings(index).iter().map(|of| format!("{} {} {} {:?}", of.component, of.prop, of.line, of.origin.constant.as_deref())).collect();
            assert_eq!(told, ["ClubCard a 3 Some(\"Kind.Club\")", "ClubCard b 3 Some(\"KIND\")", "League.Table a 4 Some(\"Kind.Club\")"]);
        });
        let read = unread(text);
        assert!(read.iter().any(|row| row == "ClubCard e 3") && !read.iter().any(|row| row == "ClubCard f 3" || row == "ClubCard key 3"), "{read:?}");
    }

    #[test]
    fn functions_that_a_tag_hands_on() {
        let text = "const page = <KitRow order={orderKit} drop={this.dropKit} wrapped={(size) => orderKit(size)} club={club} onOrder={orderKit}\n\
            pair={[orderKit, club]} rows={[{ run: orderKit, 'drop': this.dropKit, club }, 7, { orderKit }]} action={{ run: orderKit, 'a b': orderKit }} />;";
        let declared: Names = ["orderKit", "dropKit"].into_iter().map(Text::from).collect();
        let props = with_tree(text, |index| told(&jsx_function_props(index, &declared, &[])));
        let expected = [
            "order orderKit 1",
            "drop this.dropKit 1",
            "wrapped orderKit 1",
            "pair.0 orderKit 2",
            "rows.run orderKit 2",
            "rows.drop this.dropKit 2",
            "rows.orderKit orderKit 2",
            "action.run orderKit 2",
        ];
        assert_eq!(props, expected.map(|row| format!("KitRow {row}")));
    }

    #[test]
    fn a_loop_over_a_property_names_its_element() {
        let text = "const a = props.clubs.map((club) => <Club />);\nclubs.some(function (one) {});\nclubs.find(({ id }) => id); load().map(one => one);\nclubs.map(one =>\n one)";
        let rows = |text| {
            with_tree(text, |index| {
                jsx_prop_elements(index).iter().map(|of| format!("{} {} {} {}", of.source, of.local, of.line, of.end_line)).collect::<Vec<_>>()
            })
        };
        assert_eq!(rows(text), ["props.clubs club 1 1", "clubs one 2 2", "clubs one 4 5"]);
        assert!(rows("clubs.map((club) => '</b>')").is_empty());
    }

    #[test]
    fn a_component_declares_its_properties_in_many_ways() {
        let names = |text: &str| {
            with_tree(text, |index| {
                let mut names = declared_props(index);
                names.sort();
                names.join(" ")
            })
        };
        assert_eq!(names("interface Club { id: string; name?: string }\ntype Props = Club;\ndefineProps<Props>()"), "id name");
        assert_eq!(names("type A = B; type B = A; defineProps<A>()"), "");
        assert_eq!(names("defineProps(/* the club */ ['id', 'name', other])"), "id name");
        assert_eq!(names("export default { props: { 'id': String, name }, data: { props: ['no'] } }"), "id name");
    }

    #[test]
    fn functions_of_a_template_are_calls_of_the_page() {
        let prop = |prop: &'static str, handler: &'static str| FunctionProp {
            component: "Dialog".into(),
            prop: prop.into(),
            handler: handler.into(),
            line: 3,
            ..FunctionProp::default()
        };
        let of_module = FunctionProp { import_source: Some("./clubs".into()), ..prop("load", "loadClub") };
        let calls = vue_passed_function_props(&[
            prop("onConfirm", "this.saveClub"),
            prop("onSave", "saveClub"),
            prop("actions.save", "dropClub"),
            prop("x", "a.b"),
            of_module,
        ]);
        assert_eq!(calls.iter().map(|call| (&*call.name, call.line, call.passed)).collect::<Vec<_>>(), [("saveClub", 3, Some("attribute"))]);
    }

    #[test]
    fn a_loop_over_no_property_loses_its_mark() {
        let scope = |prop: &'static str| ScopeName { name: "club".into(), from_prop: Some(prop.into()), ..ScopeName::default() };
        let mut elements = vec![InteractiveElement { scope: vec![scope("clubs"), scope("rows")], ..InteractiveElement::default() }];
        keep_prop_loops(&mut elements, Some(&["clubs".into()]));
        assert_eq!(elements[0].scope.iter().map(|name| name.from_prop.as_deref()).collect::<Vec<_>>(), [Some("clubs"), None]);
        keep_prop_loops(&mut elements, None);
        assert_eq!(elements[0].scope[0].from_prop, None);
    }
}
