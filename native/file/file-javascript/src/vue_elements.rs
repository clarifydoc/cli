//! What the template of a file of Vue binds: events, functions as properties, and what its slots are given.

use crate::node_utils::{is_capital, is_name};
use std::rc::Rc;

use js_regex::{built, dynamic, js_regex, JsRegex, Match};
use lookup::LookupSet;
use model::{split_top_level, trim, Split};

use crate::interactive_elements::{inline_callbacks_of, is_inline_function, literal_callbacks_of};
use crate::mentions::places;
use crate::records::{FunctionProp, InteractiveElement, ScopeName, SlotFunction, SlotSource, Text};
use crate::shared::text_scan::LineStarts;
use crate::template_scopes::{template_scopes, ScopeOf, Slot, TemplateScope};
use crate::template_tree::interactive_html;

/// The signs that open a text in a script.
pub const STRINGS: &str = "\"'`";

/// The tags of a template that open an element: the name, and what else the tag says.
pub fn opening_tags(template: &str) -> impl Iterator<Item = Match<'_>> {
    js_regex!(r#"<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>"#, "g").match_all(template)
}

/// The template of a file and where it stands in it.
#[derive(Clone, Copy)]
pub struct Template<'a, 't> {
    pub raw: &'t str,
    pub text: &'t str,
    pub start: usize,
    pub lines: &'a LineStarts,
}

impl Template<'_, '_> {
    /// The line on which a tag begins.
    pub fn line(&self, tag: &Match) -> u32 {
        self.lines.line(self.start + tag.start())
    }
}

/// The elements that an event, a function or a `v-model` is bound on.
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractVueInteractiveElements@cd0d7b7443f9
pub fn vue_interactive_elements<'t>(template: Template<'_, 't>) -> Vec<InteractiveElement<'t>> {
    let scopes = template_scopes(template.text);
    let mut elements = Vec::new();
    for tag in opening_tags(template.text) {
        let (name, attributes, line) = (tag.get(1).unwrap_or_default(), tag.get(2).unwrap_or_default(), template.line(&tag));
        let element = element_type(name);
        let component = (element == "custom").then(|| Text::from(name));
        let events = js_regex!(r#"@([a-zA-Z][a-zA-Z0-9.:-]*)(?:="([^"]*)"|='([^']*)')?"#, "g").match_all(attributes);
        let spelled = js_regex!(r#"v-on:([a-zA-Z][a-zA-Z0-9.:-]*)(?:="([^"]*)"|='([^']*)')?"#, "g").match_all(attributes);
        for event in events.chain(spelled) {
            let handler = event.first_of(2..=3).filter(|handler| !handler.is_empty());
            let scope = handler.zip(scopes.at.get(&tag.start())).map(|(handler, scopes)| scope_of(handler, scopes, template.raw));
            elements.push(InteractiveElement {
                element,
                event: ["@", event.get(1).unwrap_or_default()].concat().into(),
                handler: handler.map(Into::into),
                line,
                component: component.clone(),
                scope: scope.unwrap_or_default(),
                ..Default::default()
            });
        }
        if element == "custom" && attributes.contains("=>") {
            elements.extend(functions_given(attributes).into_iter().map(|(prop, handler)| InteractiveElement {
                element,
                event: prop.into(),
                handler: Some(handler),
                line,
                component: component.clone(),
                ..Default::default()
            }));
        }
        if attributes.contains("v-model") && (element == "custom" || matches!(&*name.to_lowercase(), "input" | "select" | "textarea")) {
            elements.push(InteractiveElement { element, event: "v-model".into(), line, ..Default::default() });
        }
    }
    elements
}

/// The functions that a component is given as properties: `:add="(club) => add(club)"`, each function of an object or of the
/// objects of an array (`:options.onClick`), and those of `v-bind="{ .. }"`.
fn functions_given(attributes: &str) -> Vec<(String, Text<'_>)> {
    let mut found = Vec::new();
    for bound in js_regex!(r#"(?:^|\s)(?::|v-bind:)([a-zA-Z][\w-]*)=(?:"([^"]*)"|'([^']*)')"#, "g").match_all(attributes) {
        let (prop, value) = (bound.get(1).unwrap_or_default(), trim(bound.first_of(2..=3).unwrap_or_default()));
        if RESERVED.contains(&prop) {
            continue;
        }
        if is_inline_function(value) {
            found.push((format!(":{prop}"), value.into()));
        } else if value.starts_with('[') {
            found.extend(array_arrows(value).into_iter().map(|(key, arrows)| (format!(":{prop}.{key}"), arrows.join("; ").into())));
        } else {
            found.extend(object_arrows(value).into_iter().map(|(key, arrow)| (format!(":{prop}.{key}"), arrow.into())));
        }
    }
    for object in js_regex!(r#"(?:^|\s)v-bind\s*=\s*(?:"([^"]*)"|'([^']*)')"#, "g").match_all(attributes) {
        let arrows = object_arrows(trim(object.first_of(1..=2).unwrap_or_default()));
        found.extend(arrows.into_iter().map(|(key, arrow)| (format!(":{key}"), arrow.into())));
    }
    found
}

fn has_function(text: &str) -> bool {
    text.contains("=>") || text.contains("function")
}

/// The functions under each key of the objects of an array.
// port: src/extractors/plugins/javascript/interactive-elements.ts#arrayArrows@ec932c711ec7
fn array_arrows(value: &str) -> Vec<(&str, Vec<&str>)> {
    let mut found: Vec<(&str, Vec<&str>)> = Vec::new();
    let Some(body) = value[1..].strip_suffix(']').filter(|_| has_function(value)) else { return found };
    for (key, arrow) in split_literal_items(body).into_iter().flat_map(|item| object_arrows(trim(item))) {
        match found.iter_mut().find(|(known, _)| *known == key) {
            Some((_, arrows)) => arrows.push(arrow),
            None => found.push((key, vec![arrow])),
        }
    }
    found
}

/// The functions of an object, each with its key.
// port: src/extractors/plugins/javascript/interactive-elements.ts#objectArrows@c49ea2cd1f22
fn object_arrows(value: &str) -> Vec<(&str, &str)> {
    let Some(body) = value.strip_prefix('{').and_then(|value| value.strip_suffix('}')).filter(|_| has_function(value)) else { return Vec::new() };
    let entry = js_regex!(r#"^\s*['"]?([A-Za-z_$][\w$-]*)['"]?\s*:\s*([\s\S]+?)\s*$"#);
    let entries = split_literal_items(body).into_iter().filter_map(|text| entry.exec(text, 0));
    entries.filter_map(|entry| entry.get(1).zip(entry.get(2))).filter(|(_, value)| is_inline_function(value)).collect()
}

/// The items of a list, without the blank ones.
// port: src/extractors/plugins/javascript/interactive-elements.ts#splitLiteralItems@5109ffd1bd2b
pub fn split_literal_items(text: &str) -> Vec<&str> {
    split_top_level(text, Split { escapes: STRINGS, drop_blank: true, ..Split::default() })
}

/// The names that a handler has from the loops and the slots around it. The nearest one that binds a name is the one.
// port: src/extractors/plugins/javascript/interactive-elements.ts#scopeOf@1bf9ba4f4efa
fn scope_of<'t>(handler: &str, scopes: &[Rc<TemplateScope<'t>>], raw: &str) -> Vec<ScopeName<'t>> {
    let mut found: Vec<ScopeName> = Vec::new();
    for scope in scopes.iter().rev() {
        for &name in &scope.names {
            // `(?<![\w$.])name(?![\w$])`
            if found.iter().any(|known| known.name == name) || !places(handler, name).any(|at| !handler[..at].ends_with('.')) {
                continue;
            }
            found.push(match &scope.of {
                ScopeOf::Slot(Slot { component, name: slot, props }) => {
                    let prop = props.as_ref().map_or("*", |props| props.get(name).copied().unwrap_or_default());
                    let slot = SlotSource { component: (*component).into(), name: (*slot).into(), prop: prop.into() };
                    ScopeName { name: name.into(), slot: Some(slot), ..Default::default() }
                }
                ScopeOf::Loop(source) if name == scope.names[0] => loop_name(name, source, raw),
                ScopeOf::Loop(_) => ScopeName { name: name.into(), ..Default::default() },
            });
        }
    }
    found
}

/// What the script says of the list that a loop goes over: the type of its items, the functions that they hold, or that it is
/// loaded from elsewhere. It may be a property of the component too.
fn loop_name<'t>(name: &'t str, source: &'t str, raw: &str) -> ScopeName<'t> {
    let of = element_type_of(source, raw);
    let callbacks = if of.is_none() { literal_callbacks_of(source, raw, 0).or_else(|| inline_callbacks_of(source)) } else { None };
    let is_plain = of.is_none() && callbacks.is_none();
    let element_of = Some(trim(source)).filter(|source| is_plain && is_imported(source, raw));
    let of_component = js_regex!(r"^(?:props\.|\$props\.|this\.)?[A-Za-z_$][\w$]*$");
    let from_prop = Some(trim(source)).filter(|source| callbacks.is_none() && element_of.is_none() && of_component.test(*source));
    let from_prop = from_prop.map(|source| js_regex!(r"^(?:props|\$props|this)\.").exec(source, 0).map_or(source, |owner| &source[owner.end()..]));
    ScopeName { name: name.into(), of, from_prop: from_prop.map(Into::into), element_of: element_of.map(Into::into), callbacks, ..Default::default() }
}

/// A name between the braces of an import.
// port: src/extractors/plugins/javascript/interactive-elements.ts#importedCollection@5caa87566aac
fn is_imported(name: &str, script: &str) -> bool {
    // `\bimport\s+(?:[\w$]+\s*,\s*)?\{[^}]*(?<![\w$])name(?![\w$])[^}]*\}\s*from\b`
    let imports = built!(JsRegex::new(r"\bimport\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\b", "g"));
    is_name(name) && imports.match_all(script).any(|import| import.get(1).is_some_and(|names| places(names, name).next().is_some()))
}

/// The class of the items of a list, where the script states one: `ref<Club[]>([])`, `clubs: Club[]`, `PropType<Club[]>`.
// port: src/extractors/plugins/javascript/interactive-elements.ts#elementTypeOf@2a20968c22b1
fn element_type_of<'t>(source: &str, script: &str) -> Option<Text<'t>> {
    let name = js_regex!(r"^(?:(?:props|this)\.)?([A-Za-z_$][\w$]*)$").first_group(trim(source)).filter(|name| !name.contains('$'))?;
    let statements = [
        dynamic(&format!(r"\b(?:const|let|var)\s+{name}\s*:\s*([^=;\n]+)"), "g"),
        dynamic(&format!(r"\b(?:const|let|var)\s+{name}\s*=\s*[\w$]+\s*<([^()\n]+)>\s*\("), "g"),
        dynamic(&format!(r"(?<![\w$.]){name}\??\s*:\s*([^;,\n}}]+)"), "g"),
        dynamic(&format!(r"(?<![\w$.]){name}\s*:\s*\{{[^}}]*PropType<([^>]+(?:<[^>]*>)?)>"), "g"),
    ];
    let mut classes: LookupSet<&str> = LookupSet::default();
    for statement in statements.into_iter().flatten() {
        for class in statement.match_all(script).filter_map(|found| item_class(found.get(1)?)) {
            classes.insert(class);
        }
    }
    classes.into_only().map(|class| class.to_string().into())
}

/// `Club` of `Ref<Club[]>`, `readonly Club[]`, `Array<Club>`.
fn item_class(written: &str) -> Option<&str> {
    let list = trim(written);
    let list = js_regex!(r"^(?:Ref|ShallowRef|MaybeRef|ComputedRef)<(.+)>$").first_group(list).unwrap_or(list);
    let list = trim(js_regex!(r"^readonly\s+").exec(list, 0).map_or(list, |word| &list[word.end()..]));
    js_regex!(r"^([A-Z][\w$]*)\[\]$").first_group(list).or_else(|| js_regex!(r"^Array<([A-Z][\w$]*)>$").first_group(list))
}

/// `:on-confirm="saveClub"`: the functions that a component is given by their names. Which names are functions the caller says.
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractVueFunctionProps@353cb13527f4
pub fn vue_function_props<'t>(template: Template<'_, 't>, hands_on: &dyn Fn(&str) -> bool) -> Vec<FunctionProp<'t>> {
    let mut props = Vec::new();
    if !js_regex!(r"(?:^|\s)(?::|v-bind:)[\w-]+=|(?:^|\s)v-bind=").test(template.text) {
        return props;
    }
    for tag in opening_tags(template.text) {
        let (component, attributes, line) = (tag.get(1).unwrap_or_default(), tag.get(2).unwrap_or_default(), template.line(&tag));
        if element_type(component) != "custom" {
            continue;
        }
        let mut add = |prop: Text<'t>, handler: &'t str| {
            if hands_on(handler) {
                props.push(FunctionProp { component: component.into(), prop, handler: handler.into(), line, ..Default::default() });
            }
        };
        let bound = js_regex!(r#"(?:^|\s)(?::|v-bind:)([a-zA-Z][\w-]*)=(?:"\s*([A-Za-z_$][\w$]*)\s*"|'\s*([A-Za-z_$][\w$]*)\s*')"#, "g");
        for (prop, handler) in bound.match_all(attributes).filter_map(|bound| bound.get(1).zip(bound.first_of(2..=3))) {
            if !RESERVED.contains(&prop) {
                add(camel_case(prop), handler);
            }
        }
        for entry in bound_objects(attributes) {
            let Some(entry) = js_regex!(r"^\s*(on[A-Z]\w*)\s*(?::\s*([A-Za-z_$][\w$]*)\s*)?$").exec(entry, 0) else { continue };
            let Some(prop) = entry.get(1) else { continue };
            add(prop.into(), entry.get(2).unwrap_or(prop));
        }
    }
    props
}

/// The entries of each `v-bind="{ onSave: saveClub, onClose }"`.
fn bound_objects(attributes: &str) -> impl Iterator<Item = &str> {
    let objects = js_regex!(r#"(?:^|\s)v-bind\s*=\s*(?:"\s*\{([^"]*)\}\s*"|'\s*\{([^']*)\}\s*')"#, "g").match_all(attributes);
    objects.flat_map(|object| object.first_of(1..=2).unwrap_or_default().split(','))
}

/// `<slot name="row" :save="saveAll" />`: the functions that what fills a slot is given.
// port: src/extractors/plugins/javascript/interactive-elements.ts#extractSlotFunctions@fe82129a0968
pub fn slot_functions<'t>(template: Template<'_, 't>, hands_on: &dyn Fn(&str) -> bool) -> Vec<SlotFunction<'t>> {
    let mut functions = Vec::new();
    for tag in js_regex!(r#"<slot\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>"#, "g").match_all(template.text) {
        let (attributes, line) = (tag.get(1).unwrap_or_default(), template.line(&tag));
        let slot = js_regex!(r#"(?:^|\s)name\s*=\s*"([^"]+)""#).first_group(attributes).unwrap_or("default");
        let mut add = |prop: Text<'t>, handler: &'t str| {
            if hands_on(handler) {
                functions.push(SlotFunction { slot: slot.into(), prop, handler: handler.into(), line });
            }
        };
        let bound = js_regex!(r#"(?:^|\s)(?::|v-bind:)([a-zA-Z][\w-]*)\s*=\s*"\s*([A-Za-z_$][\w$]*)\s*""#, "g");
        for (prop, handler) in bound.match_all(attributes).filter_map(|bound| bound.get(1).zip(bound.get(2))) {
            if prop != "name" {
                add(camel_case(prop), handler);
            }
        }
        for entry in bound_objects(attributes) {
            let Some(entry) = js_regex!(r"^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*)\s*)?$").exec(entry, 0) else { continue };
            let Some(prop) = entry.get(1) else { continue };
            add(prop.into(), entry.get(2).unwrap_or(prop));
        }
    }
    functions
}

/// `on-confirm` as `onConfirm`.
fn camel_case(prop: &str) -> Text<'_> {
    if !prop.contains('-') {
        return prop.into();
    }
    js_regex!(r"-([a-z\d])", "g").replace_with(prop, |letter| letter.get(1).unwrap_or_default().to_uppercase()).into()
}

/// What Vue takes itself and gives to no component.
// port: src/extractors/plugins/javascript/interactive-elements.ts#VUE_RESERVED_ATTRS@3b98309cb1bb
const RESERVED: [&str; 6] = ["ref", "key", "is", "class", "style", "slot"];

/// What a tag is. One with a capital in it or with a `-` is a component.
// port: src/extractors/plugins/javascript/interactive-elements.ts#resolveVueElementType@918ea3f5a75a
fn element_type(tag: &str) -> &'static str {
    let is_component = || tag == "component" || is_capital(tag) || tag.contains('-') || js_regex!(r"[a-z][A-Z]").test(tag);
    interactive_html(&tag.to_lowercase()).unwrap_or(if is_component() { "custom" } else { "button" })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = "<script>import { imported } from './kit';
const clubs = ref<Club[]>([]);
const items = [{ label: 'Sell', action: sellClub }, { action: this.buyClub, run: () => scout() }, ...more];
const more = [{ action: dropClub }];
</script>";

    fn elements(markup: &str) -> Vec<String> {
        let raw = [SCRIPT, markup].concat();
        let lines = LineStarts::of(&raw);
        let found = vue_interactive_elements(Template { raw: &raw, text: &raw[SCRIPT.len()..], start: SCRIPT.len(), lines: &lines });
        let say = |e: InteractiveElement| {
            let scope: Vec<String> = e.scope.iter().map(said).collect();
            format!(
                "{} {} {}{} [{}]",
                e.element,
                e.event,
                e.component.as_deref().map(|name| format!("{name} ")).unwrap_or_default(),
                e.handler.unwrap_or("-".into()),
                scope.join(", ")
            )
        };
        found.into_iter().map(say).collect()
    }

    fn said(name: &ScopeName) -> String {
        let mut text = name.name.to_string();
        let slot = name.slot.as_ref().map(|slot| format!("{}#{}.{}", slot.component, slot.name, slot.prop));
        for (of, value) in [("slot", slot.as_deref()), ("in", name.element_of.as_deref()), ("type", name.of.as_deref()), ("prop", name.from_prop.as_deref())] {
            text += &value.map(|value| format!(" {of}={value}")).unwrap_or_default();
        }
        let callbacks =
            name.callbacks.as_ref().map(|callbacks| callbacks.rows().iter().map(|(key, names)| format!(" {key}:{}", names.join("|"))).collect::<String>());
        text + &callbacks.unwrap_or_default()
    }

    #[test]
    fn events_functions_and_models() {
        assert_eq!(elements("<button @click='pick(\"striker\")'>"), ["button @click pick(\"striker\") []"]);
        assert_eq!(
            elements("<club-form v-on:save.once=\"save\" @close v-if=\"a > b\" v-model=\"club\"/>"),
            ["custom @close club-form - []", "custom @save.once club-form save []", "custom v-model - []"]
        );
        assert_eq!(elements("<ClubTable :add='() => add()' :key=\"() => 1\" :rows=\"[{ run: () => sell() }, { run: () => buy(), to: x }]\" :on=\"{ go: () => go() }\" v-bind=\"{ onEnd: function () {} }\">"), [
            "custom :add ClubTable () => add() []",
            "custom :rows.run ClubTable () => sell(); () => buy() []",
            "custom :on.go ClubTable () => go() []",
            "custom :onEnd ClubTable function () {} []"
        ]);
    }

    #[test]
    fn the_scope_of_a_handler() {
        assert_eq!(elements("<li v-for=\"(club, at) in clubs\" @click=\"open(club, at)\">"), ["button @click open(club, at) [club type=Club prop=clubs, at]"]);
        assert_eq!(
            elements("<a v-for=\"item in items\" @click=\"item.action()\">"),
            ["link @click item.action() [item action:sellClub|buyClub|dropClub run:<items[].run@]"]
        );
        assert_eq!(elements("<a v-for=\"item in imported\" @click=\"item.run()\">"), ["link @click item.run() [item in=imported]"]);
        assert_eq!(
            elements("<a v-for=\"item in [{ run: () => sell(), stop }, { run: buy }]\" @click=\"item.run()\">"),
            ["link @click item.run() [item run:sell|buy]"]
        );
        assert_eq!(elements("<a v-for=\"item in props.kits\" @click=\"x.item(item)\">"), ["link @click x.item(item) [item prop=kits]"]);
        let slots = elements("<Card v-slot:row=\"{ sell: drop, at }\"><b @click=\"drop(at)\"/></Card><Card v-slot=\"all\"><b @click=\"all.drop()\"/></Card>");
        assert_eq!(slots, ["button @click drop(at) [drop slot=Card#row.sell, at slot=Card#row.at]", "button @click all.drop() [all slot=Card#default.*]"]);
    }

    #[test]
    fn functions_by_their_names() {
        let text = "<ClubDialog :on-confirm=\"saveClub\" :ref=\"saveClub\" :club=\"club\" v-bind=\"{ onClose, onOpen: saveClub }\"/>\n<slot name=\"row\" :do-save=\"saveClub\" v-bind=\"{ saveClub, club }\"/>";
        let lines = LineStarts::of(text);
        let template = Template { raw: text, text, start: 0, lines: &lines };
        let hands_on = |name: &str| name == "saveClub" || name == "onClose";
        let props = vue_function_props(template, &hands_on);
        assert_eq!(
            props.iter().map(|p| format!("{} {} {} {}", p.component, p.prop, p.handler, p.line)).collect::<Vec<_>>(),
            ["ClubDialog onConfirm saveClub 1", "ClubDialog onClose onClose 1", "ClubDialog onOpen saveClub 1"]
        );
        let slots = slot_functions(template, &hands_on);
        assert_eq!(
            slots.iter().map(|s| format!("{} {} {} {}", s.slot, s.prop, s.handler, s.line)).collect::<Vec<_>>(),
            ["row doSave saveClub 2", "row saveClub saveClub 2"]
        );
    }
}
