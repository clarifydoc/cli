//! Watchers of the state of Vuex: in the options of a component, and in its code.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::component::{each_source, pattern_name};
use super::options::{computed_members, is_object_of_member, options_objects};
use super::parts::{
    arguments_of, callback_of, getter_of, import_sources, is_answer, is_deep, is_from_vue, is_function_value, is_option, member_key, read_path, top_member,
    whole, Callback, VUE_WATCH,
};
use super::store_reads::{getter_key, is_of_project, GETTER_READ, VUEX};
use super::{options_watchers, CellFacts, StoreTrigger, WatchCallback};
use crate::index::Index;
use crate::records::StoreRead;
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

/// The path in `$store.state.clubs.list`.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#VUEX_STATE_KEY@d76610eb8330
fn state_key(key: &str) -> Option<&str> {
    js_regex!(r"^\$store\.state\.([\w$]+(?:\.[\w$]+)*)$").first_group(key)
}

/// What a watcher of these paths reads: with `deep` all below them.
fn reads_of<'t>(paths: impl IntoIterator<Item = String>, deep: bool) -> Vec<StoreRead<'t>> {
    let paths = paths.into_iter().map(|path| if deep && !path.starts_with(GETTER_READ) { whole(&path) } else { path });
    paths.map(|path| StoreRead { factory: VUEX.into(), path: path.into() }).collect()
}

/// The paths that the members of something read, by their names. Of two with one name the last counts.
type Members<'t> = Vec<(&'t str, Vec<String>)>;

fn paths_of<'a>(members: &'a Members, name: &str) -> Option<&'a Vec<String>> {
    members.iter().rfind(|(member, _)| *member == name).map(|(_, paths)| paths)
}

/// The computed members of a component, and what each reads of the state.
struct Computed<'i, 't> {
    index: &'i Index<'t>,
    bodies: LookupMap<&'t str, Node<'t>>,
    mapped: Members<'t>,
    known: LookupMap<String, Vec<String>>,
}

impl<'t> Computed<'_, 't> {
    fn has(&self, name: &str) -> bool {
        self.bodies.contains_key(name) || paths_of(&self.mapped, name).is_some()
    }

    /// The paths that a member reads, also through the members it reads. One that is only answered is read as it stands.
    fn reads_of(&mut self, name: &str) -> Vec<String> {
        if let Some(known) = self.known.get(name) {
            return known.clone();
        }
        let mut paths: Vec<String> = Vec::new();
        let mut seen: LookupSet<&str> = LookupSet::from_iter([name]);
        let add = |paths: &mut Vec<String>, more: &[String]| {
            for path in more {
                if !paths.contains(path) {
                    paths.push(path.clone());
                }
            }
        };
        let places = |name: &str| {
            let body = self.bodies.get(name).copied();
            let places: Vec<Node> = body.into_iter().flat_map(|body| self.index.below(body, kinds().this)).collect();
            places.into_iter()
        };
        let mapped = |name: &str| paths_of(&self.mapped, name).map(Vec::as_slice).unwrap_or_default();
        add(&mut paths, mapped(name));
        let mut left = vec![places(name)];
        while let Some(rest) = left.last_mut() {
            let Some(this) = rest.next() else {
                left.pop();
                continue;
            };
            if !is_object_of_member(this) {
                continue;
            }
            let read = read_path(this);
            let getter = if read.path.starts_with(&["$store", "getters"]) { store_getter_key(this) } else { None };
            if let Some(getter) = getter {
                add(&mut paths, &[format!("{GETTER_READ}{getter}")]);
            } else if let Some(path) = read.path.strip_prefix(&["$store", "state"]).filter(|path| !path.is_empty()) {
                let path = path.join(".");
                add(&mut paths, &[if read.deep || !is_handed_back(top_member(this)) { path + "*" } else { path }]);
            } else if let Some(member) = read.path.first().copied().filter(|member| self.has(member)) {
                if let Some(known) = self.known.get(member) {
                    add(&mut paths, known);
                } else if seen.insert(member) {
                    add(&mut paths, mapped(member));
                    left.push(places(member));
                }
            }
        }
        self.known.insert(name.to_owned(), paths.clone());
        paths
    }
}

/// Whether a function answers this and does nothing else with it.
fn is_handed_back(node: Node) -> bool {
    is_answer(node) || is_returned(node)
}

/// A watcher of the state in the options of a component: its key names the state, or a computed member that reads it.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#withVuexOptions@e42e76c43483
pub fn add_vuex_options<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>) {
    if !index.text.contains("watch") || !js_regex!(r"\$store\b|mapState|mapGetters").test(index.text) {
        return;
    }
    for options in options_objects(index) {
        let mut computed = Computed { index, bodies: computed_members(options), mapped: mapped_members(options), known: LookupMap::new() };
        for watch in options_watchers(index, options) {
            let paths = match state_key(&watch.path) {
                Some(path) => vec![path.to_owned()],
                None if is_plain(&watch.path) && computed.has(&watch.path) => computed.reads_of(&watch.path),
                None => continue,
            };
            let reads = reads_of(paths, watch.deep);
            for WatchCallback { node, callee, .. } in watch.callbacks {
                if !reads.is_empty() && (node.is_some() || callee.is_some()) {
                    let (reads, runs) = (reads.clone(), Callback { node, callee });
                    facts.store_triggers.push(StoreTrigger { reads, runs, at: watch.member, immediate: watch.immediate, truthy_only: false });
                }
            }
        }
    }
}

/// The getter in `this.$store.getters.total` or `this.$store.getters['clubs/total']`.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#storeGetterKey@a9b0c1227463
fn store_getter_key(this: Node<'_>) -> Option<&str> {
    let getters = this.parent()?.parent().filter(|getters| getters.text() == "this.$store.getters")?;
    getter_key(getters).filter(|key| !key.is_empty())
}

/// What the helpers of Vuex bind among a component's computed members (`...mapState('clubs', ['list'])`).
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#mapStateMembers@273661350a24
fn mapped_members<'t>(options: Node<'t>) -> Members<'t> {
    let k = kinds();
    let groups = options.named_children().filter(|member| member.is(k.pair) && member_key(*member) == Some("computed"));
    let mut members = Members::new();
    for group in groups.filter_map(|member| member.child(fields().value)) {
        if group.is(k.call_expression) {
            members.extend(mapped_by(group));
        } else if group.is(k.object) {
            let spread = group.named_children().filter(|member| member.is(k.spread_element)).filter_map(|member| member.named_child(0));
            members.extend(spread.filter(|call| call.is(k.call_expression)).flat_map(mapped_by));
        }
    }
    members
}

/// What one call of `mapState` or `mapGetters` binds: each name with the paths it reads, or the getter.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#mapStateCall@f1257137e3b3
fn mapped_by<'t>(call: Node<'t>) -> Members<'t> {
    let (k, f) = (kinds(), fields());
    let mut members = Members::new();
    let helper = call.child(f.function).and_then(|callee| match callee.kind() {
        kind if kind == k.identifier => Some(callee.text()),
        kind if kind == k.member_expression => callee.text_of(f.property),
        _ => None,
    });
    let is_getters = match helper {
        Some("mapState") => false,
        Some("mapGetters") => true,
        _ => return members,
    };
    let given: Vec<Node> = arguments_of(call).collect();
    let (space, table) = match given.as_slice() {
        [space, table, ..] if space.is(k.string) => (unquoted(space.text()), Some(*table)),
        given => ("", given.first().copied()),
    };
    let separator = if is_getters { "/" } else { "." };
    let mut prefix = if is_getters { GETTER_READ.to_owned() } else { String::new() };
    space.split('/').filter(|part| !part.is_empty()).for_each(|part| prefix += &[part, separator].concat());
    let at = |rest: &str| prefix.clone() + rest;
    for entry in table.filter(|table| table.is_one_of(&[k.array, k.object])).into_iter().flat_map(Node::named_children) {
        if table.is_some_and(|table| table.is(k.array)) {
            if entry.is(k.string) {
                members.push((unquoted(entry.text()), vec![at(unquoted(entry.text()))]));
            }
        } else if entry.is(k.shorthand_property_identifier) {
            members.push((entry.text(), vec![at(entry.text())]));
        } else if let (true, Some(key), Some(value)) = (entry.is(k.pair), member_key(entry).filter(|key| !key.is_empty()), entry.child(f.value)) {
            let paths = if value.is(k.string) {
                vec![at(unquoted(value.text()))]
            } else if is_getters {
                Vec::new()
            } else {
                state_param_reads(value, 0).iter().map(|path| at(path)).collect()
            };
            if !paths.is_empty() {
                members.push((key, paths));
            }
        }
    }
    members
}

/// The paths that a function reads of the parameter with this number: of the first one, the state, in `(state) =>
/// state.clubs.rows`. One that it does more with than answer is read with all below it.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#stateParamReads@3bac53fc2085
pub fn state_param_reads(function: Node, number: usize) -> Vec<String> {
    let (k, f) = (kinds(), fields());
    if !is_function_value(function) && !(number > 0 && function.is(k.method_definition)) {
        return Vec::new();
    }
    let parameter = function.child(f.parameters).and_then(|parameters| parameters.named_child(number));
    let parameter = parameter.or(function.child(f.parameter).filter(|_| number == 0));
    let name = parameter.and_then(|parameter| if parameter.is(k.required_parameter) { parameter.child(f.pattern) } else { Some(parameter) });
    let (Some(name), Some(body)) = (name.map(Node::text).filter(|name| !name.is_empty()), function.child(f.body)) else { return Vec::new() };
    let mut paths = Vec::new();
    for place in body.of_kinds(&[k.identifier]).filter(|place| place.text() == name && is_object_of_member(*place)) {
        let read = read_path(place);
        if !read.path.is_empty() {
            let is_whole = read.deep || !read.returned && !is_returned(top_member(place));
            paths.push(read.path.join(".") + if is_whole { "*" } else { "" });
        }
    }
    paths
}

fn is_returned(node: Node) -> bool {
    node.parent().is_some_and(|around| around.is(kinds().return_statement))
}

/// What a watcher in the code runs. It may be a method of the component.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#callbackFor@dd12b4074c76
fn callback_for(given: Option<Node<'_>>) -> Callback<'_> {
    let method = given.filter(|given| given.is(kinds().member_expression) && given.child_of(fields().object, kinds().this).is_some());
    match method {
        Some(method) => Callback { node: None, callee: method.text_of(fields().property).filter(|name| !name.is_empty()) },
        None => callback_of(given),
    }
}

/// The path in `() => this.$store.state.clubs.list`.
fn answered_state<'t>(getter: Option<Node<'t>>) -> Option<&'t str> {
    let body = getter_of(getter).filter(|body| body.is(kinds().member_expression))?;
    let path = body.text().strip_prefix("this.$store.state.")?;
    path.split('.').all(is_plain).then_some(path)
}

fn is_plain(step: &str) -> bool {
    js_regex!(r"^[\w$]+$").test(step)
}

/// The state that is watched in the code: `this.$watch(…)`, `store.watch((state) => state.clubs.list, run)`, and `watch(list, run)`
/// where `list` is made of what `mapState` answers.
///
// port: src/extractors/plugins/javascript/vuex-state-reads.ts#withVuexCalls@01c5a4f278de
pub fn add_vuex_calls<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>) {
    let (k, f) = (kinds(), fields());
    let text = index.text;
    if !js_regex!(r"\$watch|\.watch\s*\(|mapState|mapGetters").test(text) || !js_regex!(r"vuex|\$store|[sS]tore").test(text) {
        return;
    }
    let sources = import_sources(index);
    let is_of_vuex = |name: &str| sources.get(name) == Some(&"vuex");
    let made = |local: Node<'t>| Some((local.child(f.name)?, local.child_of(f.value, k.call_expression)?));
    let locals: Vec<(Node, Node)> = index.of(k.variable_declarator).filter_map(made).collect();
    let is_named = |name: &Node| name.is(k.identifier);
    let is_store_made = |value: &Node| value.text_of(f.function) == Some("useStore") && is_of_vuex("useStore");
    let stores: LookupSet<&str> = locals.iter().filter(|(name, value)| is_named(name) && is_store_made(value)).map(|(name, _)| name.text()).collect();
    let is_store = |node: Node| {
        if !node.is(k.identifier) {
            return node.is(k.member_expression) && node.child_of(f.object, k.this).is_some() && node.text_of(f.property) == Some("$store");
        }
        let name = node.text();
        let is_imported = || js_regex!(r"^(?:store|[\w$]*Store)$").test(name) && sources.get(name).is_some_and(|source| is_of_project(source));
        stores.contains(name) || name != "useStore" && is_imported()
    };
    let derived = derived_of_state(&locals, is_of_vuex("mapState") || is_of_vuex("mapGetters"));
    let mut found: Vec<StoreTrigger> = Vec::new();
    for call in index.of(k.call_expression) {
        let Some(callee) = call.child(f.function) else { continue };
        let given: Vec<Node> = arguments_of(call).collect();
        let [source, runs, ..] = given[..] else { continue };
        let method = callee.text_of(f.property).filter(|_| callee.is(k.member_expression));
        let (paths, runs): (Vec<String>, _) = if method == Some("$watch") && callee.child_of(f.object, k.this).is_some() {
            let path = if source.is(k.string) { state_key(unquoted(source.text())) } else { answered_state(Some(source)) };
            (path.map(str::to_owned).into_iter().collect(), callback_for(Some(runs)))
        } else if method == Some("watch") && callee.child(f.object).is_some_and(is_store) {
            (state_param_reads(source, 0), callback_for(Some(runs)))
        } else if callee.is(k.identifier) && VUE_WATCH.contains(&callee.text()) && is_from_vue(&sources, callee.text()) {
            (watched_of(&derived, source), callback_of(Some(runs)))
        } else {
            continue;
        };
        if !paths.is_empty() && (runs.node.is_some() || runs.callee.is_some()) {
            let options = given.get(2).copied();
            let reads = reads_of(paths, is_deep(options));
            found.push(StoreTrigger { reads, runs, at: call, immediate: is_option(options, "immediate"), truthy_only: false });
        }
    }
    found.iter().filter_map(|trigger| trigger.runs.node).for_each(|callback| facts.hold("watch", callback));
    facts.store_triggers.extend(found);
}

/// The locals that are a computed of what a helper of Vuex answers (`computed(mapped.list.bind({ $store: store }))`), each with
/// the paths it reads.
fn derived_of_state<'t>(locals: &[(Node<'t>, Node<'t>)], has_helpers: bool) -> LookupMap<&'t str, Vec<String>> {
    let (k, f) = (kinds(), fields());
    let mut derived = LookupMap::new();
    let mut tables: LookupMap<&str, Members> = LookupMap::new();
    let mut members: LookupMap<&str, Vec<String>> = LookupMap::new();
    for (name, value) in locals.iter().filter(|_| has_helpers) {
        let table = mapped_by(*value);
        if table.is_empty() {
            continue;
        }
        if name.is(k.identifier) {
            tables.insert(name.text(), table);
        } else if name.is(k.object_pattern) {
            for member in name.named_children() {
                let local = if member.is(k.pair_pattern) { member.text_of(f.value) } else { pattern_name(member).map(|(local, _)| local) };
                let key = if member.is(k.pair_pattern) { member.text_of(f.key) } else { local };
                if let (Some(local), Some(paths)) = (local.filter(|local| !local.is_empty()), key.and_then(|key| paths_of(&table, key))) {
                    members.insert(local, paths.clone());
                }
            }
        }
    }
    for (name, value) in locals.iter().filter(|(name, value)| name.is(k.identifier) && value.text_of(f.function) == Some("computed")) {
        let bound = arguments_of(*value).next().filter(|bound| bound.is(k.call_expression)).and_then(|bound| bound.child_of(f.function, k.member_expression));
        let Some(target) = bound.filter(|bound| bound.text_of(f.property) == Some("bind")).and_then(|bound| bound.child(f.object)) else { continue };
        let paths = if target.is(k.identifier) {
            members.get(target.text())
        } else {
            let table = target.child_of(f.object, k.identifier).filter(|_| target.is(k.member_expression)).and_then(|table| tables.get(table.text()));
            table.and_then(|table| paths_of(table, target.text_of(f.property).unwrap_or_default()))
        };
        if let Some(paths) = paths {
            derived.insert(name.text(), paths.clone());
        }
    }
    derived
}

/// The paths behind the source of a watcher: such a local, several in an array, or a getter that reads their values.
fn watched_of(derived: &LookupMap<&str, Vec<String>>, source: Node) -> Vec<String> {
    let mut paths: Vec<String> = Vec::new();
    for node in each_source(Some(source)) {
        let body = node.child(fields().body).filter(|_| is_function_value(node));
        let read = body.into_iter().flat_map(|body| body.and_below()).filter(|name| name.is(kinds().identifier) && is_object_of_member(*name));
        for name in read.chain(Some(node).filter(|node| node.is(kinds().identifier))) {
            for path in derived.get(name.text()).into_iter().flatten() {
                if !paths.contains(path) {
                    paths.push(path.clone());
                }
            }
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{lines, stores};

    #[test]
    fn a_component_watches_the_state_that_it_maps() {
        let text = r#"import { mapState, mapGetters } from "vuex";
export default {
  computed: {
    ...mapState("clubs", ["list", "a-b"]),
    ...mapState({ rows: (state) => state.clubs.rows.length, named: "named", bare: state => state.count, all(state) { return state.a + state.b; } }),
    ...mapGetters("clubs/deep", { total: "sum", other: (state) => state.x }),
    ...mapGetters(["size"]),
    own() { return this.$store.state.clubs.own; },
    getter() { return this.$store.getters.goals + this.$store.getters["cars/speed"]; },
    chain() { return this.own + this.list.length + this.cycle; },
    cycle() { return this.chain; },
    plain() { return 1; },
  },
  watch: {
    list() { this.load(); },
    rows: "load",
    named: { handler: "load", immediate: true },
    bare: { handler() {}, deep: true },
    all: "load",
    total: "load",
    other: "load",
    size: "load",
    own: { handler: "load", deep: true },
    getter: "load",
    chain: "load",
    plain: "load",
    "$store.state.direct": "load",
    "$store.state.a.b": { handler: "load", deep: true },
    "$store.getters.x": "load",
  },
  methods: { load() {} },
};
"#;
        let functions = [lines("list", 15, 15), lines("<watch@18>", 18, 18), lines("load", 32, 32)];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"$vuex","path":"clubs.list"}],"function":"list","line":15},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.rows*"}],"function":"load","line":16},{"reads":[{"factory":"$vuex","path":"named"}],"#,
            r#""function":"load","line":17,"immediate":true},{"reads":[{"factory":"$vuex","path":"count*"}],"function":"<watch@18>","line":18},"#,
            r#"{"reads":[{"factory":"$vuex","path":"@getter:clubs/deep/sum"}],"function":"load","line":20},"#,
            r#"{"reads":[{"factory":"$vuex","path":"@getter:size"}],"function":"load","line":22},{"reads":[{"factory":"$vuex","path":"clubs.own*"}],"#,
            r#""function":"load","line":23},{"reads":[{"factory":"$vuex","path":"@getter:goals"},{"factory":"$vuex","path":"@getter:cars/speed"}],"#,
            r#""function":"load","line":24},{"reads":[{"factory":"$vuex","path":"clubs.own"},{"factory":"$vuex","path":"clubs.list"}],"#,
            r#""function":"load","line":25},{"reads":[{"factory":"$vuex","path":"direct"}],"function":"load","line":27},"#,
            r#"{"reads":[{"factory":"$vuex","path":"a.b*"}],"function":"load","line":28}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }

    #[test]
    fn a_call_watches_the_state_of_a_store() {
        let text = r#"import store from "../store";
import { clubStore } from "@/stores";
import { otherStore } from "vuex-more";
export default {
  mounted() {
    this.$watch("$store.state.clubs.list", this.load);
    this.$watch(() => this.$store.state.clubs.list, () => { this.go(); }, { deep: true, immediate: true });
    this.$watch(() => this.$store.state.clubs.list.length, () => { this.go(); });
    this.$watch("other", this.load);
    this.$store.watch((state) => state.clubs.rows, this.load);
    this.$store.watch((state) => state.clubs.rows.length, () => { go(); });
    store.watch(state => state.page, load);
    clubStore.watch((state) => state.seats, load, { deep: true });
    otherStore.watch((state) => state.lost, load);
    this.$store.watch((state, getters) => getters.total, load);
  },
};
"#;
        let functions = [lines("mounted", 5, 16), lines("<watch@7>", 7, 7), lines("<watch@8>", 8, 8), lines("<watch@11>", 11, 11), lines("load", 20, 20)];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"$vuex","path":"clubs.list"}],"function":"load","line":6},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.list*"}],"function":"<watch@7>","line":7,"immediate":true},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.list.length"}],"function":"<watch@8>","line":8},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.rows"}],"function":"load","line":10},{"reads":[{"factory":"$vuex","path":"clubs.rows*"}],"#,
            r#""function":"<watch@11>","line":11},{"reads":[{"factory":"$vuex","path":"page"}],"function":"load","line":12},"#,
            r#"{"reads":[{"factory":"$vuex","path":"seats*"}],"function":"load","line":13}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }

    #[test]
    fn a_setup_watches_what_it_maps() {
        let text = r#"import { mapState, mapGetters, useStore } from "vuex";
const store = useStore();
const mapped = mapState("clubs", ["list", "rows"]);
const { total, list: only } = mapGetters(["total", "list"]);
const { page } = mapState(["page"]);
const list = computed(mapped.list.bind({ $store: store }));
const size = computed(total.bind({ $store: store }));
const given = computed(page.bind({ $store: store }));
const other = computed(mapped.other.bind({ $store: store }));
const league = computed(() => store.state.league.name);
watch(list, load);
watch([given, size], () => { load(); }, { deep: true });
watch(() => list.value.length, () => load(), { immediate: true });
watch(other, () => load());
watch(league, () => load());
watch(() => store.state.clubs.name, () => load());
store.watch((state) => state.clubs.open, () => load());
store.state.clubs.page = 1;
"#;
        let functions = [
            lines("<watch@12>", 12, 12),
            lines("<watch@13>", 13, 13),
            lines("<watch@14>", 14, 14),
            lines("<watch@15>", 15, 15),
            lines("<watch@16>", 16, 16),
            lines("<watch@17>", 17, 17),
            lines("load", 20, 20),
        ];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"$vuex","path":"league.name"}],"function":"<watch@15>","line":15},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.name"}],"function":"<watch@16>","line":16},"#,
            r#"{"reads":[{"factory":"$vuex","path":"clubs.list"}],"function":"load","line":11},{"reads":[{"factory":"$vuex","path":"page*"},"#,
            r#"{"factory":"$vuex","path":"@getter:total"}],"function":"<watch@12>","line":12},{"reads":[{"factory":"$vuex","path":"clubs.list"}],"#,
            r#""function":"<watch@13>","line":13,"immediate":true},{"reads":[{"factory":"$vuex","path":"clubs.open"}],"#,
            r#""function":"<watch@17>","line":17}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }
}
