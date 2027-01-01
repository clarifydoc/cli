//! The screens of React Navigation. Each is a route by its name, which is what `navigation.navigate("Profile")` goes to:
//! `<Stack.Screen name="Profile" component={ProfileScreen} />`, or a navigator that is made of `{ screens: { Home: HomeScreen } }`.

use file_tree::Node;
use js_regex::js_regex;

use crate::index::Index;
use crate::jsx::{attribute, is_element, is_tag, jsx_kinds, tag_of};
use crate::records::{Route, Text};
use crate::routes::objects::property;
use crate::shared::node_helpers::{given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/routes/react-navigation.ts#NAVIGATOR_FACTORY@3892536b9439
fn makes_navigator(text: &str) -> bool {
    js_regex!(r"\bcreate(?:NativeStack|Stack|BottomTab|MaterialTopTab|MaterialBottomTab|Drawer)Navigator\b").test(text)
}

// port: src/extractors/plugins/javascript/routes/react-navigation.ts#mayDeclareReactNavigation@b7f2801a687f
pub fn may_declare_react_navigation(text: &str) -> bool {
    text.contains("@react-navigation") || makes_navigator(text)
}

/// The value of an attribute, or its name where it has none.
///
// port: src/extractors/plugins/javascript/routes/react-navigation.ts#attr@cbe28bc659c4
fn value_of<'t>(tag: Node<'t>, name: &str) -> Option<Node<'t>> {
    attribute(tag, name)?.named_children().last()
}

// port: src/extractors/plugins/javascript/routes/react-navigation.ts#literal@0cd36efb14c4
fn literal(node: Option<Node<'_>>) -> Option<&str> {
    let node = node?.under(&[kinds().jsx_expression])?;
    let is_string = node.is(kinds().string) || (node.is(kinds().template_string) && !node.text().contains("${"));
    is_string.then(|| strip_quotes(node.text()))
}

/// An identifier, or a member of one.
fn reference(node: Option<Node<'_>>) -> Option<&str> {
    node.filter(|node| node.is_one_of(&[kinds().identifier, kinds().member_expression])).map(Node::text)
}

/// The component of a screen: that of `component={Profile}`, or what a function between its tags renders,
/// `{(props) => <Profile {...props} />}`.
///
// port: src/extractors/plugins/javascript/routes/react-navigation.ts#componentOf@e2be51df8cd5
fn component_of<'t>(tag: Node<'t>) -> Option<&'t str> {
    let k = kinds();
    let stated = value_of(tag, "component").and_then(|value| if value.is(k.jsx_expression) { value.named_child(0) } else { Some(value) });
    if let Some(name) = reference(stated) {
        return Some(name);
    }
    let element = tag.parent().filter(|element| element.is(jsx_kinds().jsx_element))?;
    let function = element.named_children().find(|child| child.is(k.jsx_expression))?.named_child(0)?;
    if !function.is_one_of(&[k.arrow_function, k.function_expression, k.generator_function]) {
        return None;
    }
    let rendered = function.child(fields().body).filter(|body| is_element(*body)).and_then(tag_of)?;
    rendered.text_of(fields().name).filter(|name| name.starts_with(|first: char| first.is_ascii_uppercase()))
}

// port: src/extractors/plugins/javascript/routes/react-navigation.ts#screenRoute@2aeb818687e5
fn screen_route<'t>(name: &'t str, component: Option<&'t str>, line: u32) -> Route<'t> {
    let component = component.map(Text::Borrowed);
    Route { path: name.into(), kind: "frontend", handler: component.clone(), component_path: Some(component), line, ..Route::default() }
}

// port: src/extractors/plugins/javascript/routes/react-navigation.ts#visitReactNavigationScreen@9f6773b24d0c
pub fn visit_react_navigation_screen<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    if !is_tag(node) || !js_regex!(r"^[\w$]+\.Screen$").test(node.text_of(fields().name).unwrap_or_default()) {
        return;
    }
    if let Some(name) = literal(value_of(node, "name")).filter(|name| !name.is_empty()) {
        routes.push(screen_route(name, component_of(node), index.line(node)));
    }
}

/// `createStackNavigator({ screens: { Home: HomeScreen, Details: { screen: DetailsScreen } } })`.
///
// port: src/extractors/plugins/javascript/routes/react-navigation.ts#visitStaticNavigator@f1afd058c7b9
pub fn visit_static_navigator<'t>(index: &Index<'t>, node: Node<'t>, routes: &mut Vec<Route<'t>>) {
    let (k, f) = (kinds(), fields());
    if !node.is(k.call_expression) || !node.text_of(f.function).is_some_and(makes_navigator) {
        return;
    }
    let config = given(node).next().filter(|config| config.is(k.object));
    let screens = config.and_then(|config| property(config, "screens")).filter(|screens| screens.is(k.object));
    for screen in screens.into_iter().flat_map(Node::named_children) {
        if screen.is(k.shorthand_property_identifier) {
            routes.push(screen_route(screen.text(), Some(screen.text()), index.line(screen)));
        } else if screen.is(k.pair) {
            let key = screen.child(f.key).map(|key| if key.is(k.string) { strip_quotes(key.text()) } else { key.text() });
            let (Some(name), Some(value)) = (key.filter(|name| !name.is_empty()), screen.child(f.value)) else { continue };
            let component = if value.is(k.object) { property(value, "screen") } else { Some(value) };
            routes.push(screen_route(name, reference(component), index.line(screen)));
        }
    }
}
