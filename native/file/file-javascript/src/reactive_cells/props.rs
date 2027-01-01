//! Watchers of the component's own properties. The cell is another component's, so nothing in this file gives it a value: the
//! callback is a function of its own all the same.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::component::{each_source, pattern_names};
use super::parts::{callback_of, getter_of, import_sources, is_from_vue, VUE_EFFECT, VUE_WATCH};
use super::{CellFacts, PropTrigger};
use crate::index::Index;
use crate::shared::node_helpers::{arguments_of, first_argument, is_function_expression, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// The names under which a script has its properties.
#[derive(Default)]
struct Props<'t> {
    /// What holds all of them.
    all: LookupSet<&'t str>,
    /// The property that a local is.
    single: LookupMap<&'t str, &'t str>,
    /// The property that a local is a ref of.
    refs: LookupMap<&'t str, &'t str>,
}

impl<'t> Props<'t> {
    /// `const props = defineProps<…>()`, `const { page } = toRefs(props)`, `const size = toRef(props, "size")`.
    fn of(index: &Index<'t>, sources: &LookupMap<&str, &str>) -> Self {
        let (k, f) = (kinds(), fields());
        let mut props = Props::default();
        let named_call = |local: Node<'t>| Some((local.child(f.name)?, local.child_of(f.value, k.call_expression)?));
        for (name, value) in index.of(k.variable_declarator).filter_map(named_call) {
            let inner = if value.text_of(f.function) == Some("withDefaults") { first_argument(value) } else { Some(value) };
            if !inner.is_some_and(|value| value.is(k.call_expression) && value.text_of(f.function) == Some("defineProps")) {
                continue;
            }
            if name.is(k.identifier) {
                props.all.insert(name.text());
            } else if name.is(k.object_pattern) {
                pattern_names(name).for_each(|(local, key)| _ = props.single.insert(local, key.unwrap_or_default()));
            }
        }
        for (name, value) in index.of(k.variable_declarator).filter_map(named_call) {
            let mut given = arguments_of(value);
            let is_of_props = given.next().is_some_and(|given| given.is(k.identifier) && props.all.contains(given.text()));
            let hook = value.child_of(f.function, k.identifier).map(Node::text).filter(|hook| is_of_props && is_from_vue(sources, hook));
            match hook {
                Some("toRefs") if name.is(k.object_pattern) => {
                    pattern_names(name).for_each(|(local, key)| _ = props.refs.insert(local, key.unwrap_or_default()));
                }
                Some("toRef") if name.is(k.identifier) => {
                    if let Some(key) = given.next().filter(|key| key.is(k.string)) {
                        props.refs.insert(name.text(), unquoted(key.text()));
                    }
                }
                _ => {}
            }
        }
        props
    }

    fn referred(&self, name: &str) -> Option<&'t str> {
        self.refs.get(name).copied().filter(|key| !key.is_empty())
    }

    /// The properties that an expression reads, each once.
    fn read_in(&self, expression: Option<Node<'t>>) -> Vec<&'t str> {
        let (k, f) = (kinds(), fields());
        let mut read: Vec<&str> = Vec::new();
        for node in expression.into_iter().flat_map(Node::and_below) {
            let is_member = node.is(k.member_expression) && node.child_of(f.object, k.identifier).is_some_and(|object| self.all.contains(object.text()));
            let property = if is_member {
                node.text_of(f.property).filter(|property| !property.is_empty())
            } else if node.is(k.identifier) {
                self.referred(node.text()).or(self.single.get(node.text()).copied())
            } else {
                None
            };
            read.extend(property.filter(|property| !read.contains(property)));
        }
        read
    }

    /// The properties that the source of a watcher reads.
    fn watched(&self, source: Option<Node<'t>>) -> Vec<&'t str> {
        let of_node = |node: Node<'t>| {
            if is_function_expression(node) {
                self.read_in(node.child(fields().body))
            } else {
                self.referred(node.text()).filter(|_| node.is(kinds().identifier)).into_iter().collect()
            }
        };
        each_source(source).into_iter().flat_map(of_node).collect()
    }
}

// port: src/extractors/plugins/javascript/reactive-cells.ts#withPropWatchers@da7f6cb68668
pub fn add_prop_watchers<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>) {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\bdefineProps\b").test(index.text) || !js_regex!(r"\b(?:watch\w*|whenever|\w+Watch)\s*\(").test(index.text) {
        return;
    }
    let sources = import_sources(index);
    let props = Props::of(index, &sources);
    for call in index.of(k.call_expression) {
        let Some(hook) = call.child_of(f.function, k.identifier).map(Node::text).filter(|hook| is_from_vue(&sources, hook)) else { continue };
        let given: Vec<Node> = arguments_of(call).collect();
        let first = given.first().copied();
        let (read, runs) = if VUE_WATCH.contains(&hook) && given.len() >= 2 {
            (props.watched(first), callback_of(given.get(1).copied()))
        } else if VUE_EFFECT.contains(&hook) {
            (props.read_in(getter_of(first)), callback_of(first))
        } else {
            continue;
        };
        if !read.is_empty() {
            let held_here = runs.node.is_some_and(|callback| !facts.held.contains_key(&callback.index()));
            facts.prop_triggers.push(PropTrigger { props: read, hook, runs, at: call, held_here });
        }
    }
    // A callback of two watchers is held here for both.
    for at in 0..facts.prop_triggers.len() {
        let PropTrigger { hook, runs, .. } = &facts.prop_triggers[at];
        if let (hook, Some(callback)) = (*hook, runs.node) {
            facts.hold(hook, callback);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::testkit::with_tree;

    /// The properties that each watcher reads, what runs it, and the function it names, `@` for one written in place that is a
    /// function for this alone.
    fn watched(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let shown = index.cells().prop_triggers.iter().map(|trigger| {
                let runs = trigger.runs.callee.unwrap_or(if trigger.held_here { "@" } else { "" });
                format!("{} {} {} {runs}", index.line(trigger.at), trigger.hook, trigger.props.join(","))
            });
            shown.collect()
        })
    }

    #[test]
    fn a_watcher_of_a_property_runs_when_the_component_is_given_another() {
        let text = r#"import { watch, watchEffect } from "vue";
const props = defineProps({ club: Object });
const { club, page: given } = toRefs(props);
const goals = toRef(props, "goals");
watch(() => props.club, () => load());
watch(props, load);
watch([club, given, () => props.car.speed, goals], () => load());
watchEffect(() => { load(props.club, props.page); });
watch(() => props["seats"], load);
watch(other, load);
watch(() => props.club);
"#;
        assert_eq!(watched(text), ["5 watch club @", "7 watch club,page,car,goals @", "8 watchEffect club,page @"]);
        assert_eq!(watched(&text.replace("defineProps", "define")), [""; 0]);
    }

    #[test]
    fn a_property_is_read_by_the_name_it_was_taken_under() {
        let text = r#"const { club, page: given = 1, ...rest } = withDefaults(defineProps<{ club: Club; page?: number }>(), {});
watch(() => club, load);
watch(() => given + club.name, () => load());
watch(club, load);
whenever(() => rest.car, load);
"#;
        assert_eq!(watched(text), ["2 watch club load", "3 watch club @"]);
    }
}
