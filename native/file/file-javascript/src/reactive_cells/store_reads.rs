//! Watchers of what a store holds, and what a component writes there. The store is of another file: a read names what builds
//! the store as it is written (`useClubStore`), and the path below the store.

use std::cell::RefCell;
use std::rc::Rc;

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::{LookupMap, LookupSet};

use super::component::{each_source, pattern_name};
use super::options::is_falsy_write;
use super::parts::{
    callback_of, chain_of, getter_of, import_sources, is_deep, is_from_vue, is_object_of, is_option, is_scope, is_truthy_only, read_path, scope_of, steps_path,
    whole, MUTATORS, VUE_EFFECT, VUE_WATCH,
};
use super::{CellFacts, StoreTrigger, StoreValue, TemplateStatement};
use crate::index::Index;
use crate::records::StoreRead;
use crate::shared::node_helpers::{arguments_of, first_argument, is_function_expression, unquoted, without_quote_marks, written_target};
use crate::syntax::{fields, kinds, Steps};

/// What stands for the store of Vuex, which no name of the project can be. Its paths begin at the root state.
///
// port: src/extractors/plugins/javascript/store-reads.ts#VUEX_FACTORY@799edcff5a5a
pub const VUEX: &str = "$vuex";
/// Before the key of a getter of Vuex, where a path stands otherwise.
///
// port: src/extractors/plugins/javascript/store-reads.ts#GETTER_READ@33484d7a2e4c
pub const GETTER_READ: &str = "@getter:";

// port: src/extractors/plugins/javascript/store-reads.ts#STORE_FACTORY@a37cdb98d20f
fn is_store_factory(name: &str) -> bool {
    js_regex!(r"^use[A-Z][\w$]*Store$").test(name)
}

/// Whether a module is a file of the project.
///
// port: src/extractors/plugins/javascript/store-reads.ts#PROJECT_SOURCE@8d9ff9d12bd5
pub fn is_of_project(source: &str) -> bool {
    js_regex!(r"^(?:\.|@\/|~\/|~~\/|@@\/|src\/)").test(source)
}

/// Whether Nuxt or the router gives a composable to every component.
///
// port: src/extractors/plugins/javascript/store-reads.ts#AUTO_IMPORTED_BUILTIN@06067acd3c86
fn is_built_in(name: &str) -> bool {
    js_regex!(r"^use(?:Route|Router|State|Fetch|LazyFetch|AsyncData|LazyAsyncData|Head|SeoMeta|ServerSeoMeta|Cookie|NuxtApp|NuxtData|Nuxt|RuntimeConfig|AppConfig|Error|Link|Id|Hydration|PreviewMode|TransitionState|LoadingIndicator|RequestHeaders|RequestHeader|RequestEvent|RequestURL|RequestFetch|Attrs|Slots|Model|TemplateRef|CssModule|I18n|LocalePath|SwitchLocalePath)$").test(name)
}

/// Whether the file has a function or a variable of this name.
///
// port: src/extractors/plugins/javascript/store-reads.ts#declaresName@087cc7986aee
fn declares_name(text: &str, name: &str) -> bool {
    let name = escape(name);
    let pattern = [r"(?:\bfunction\*?\s+", &name, r"\b|\b(?:const|let|var)\s+", &name, r"(?![\w$]))"].concat();
    dynamic(&pattern, "").expect("a name is a pattern").test(text)
}

/// What a local is.
enum Local<'t> {
    Store(&'t str),
    /// A ref of a member of a store.
    Member(&'t str, &'t str),
    Derived(Vec<StoreRead<'t>>),
}

/// Adds the reads that are not there yet.
fn add_reads<'t>(all: &mut Vec<StoreRead<'t>>, more: impl IntoIterator<Item = StoreRead<'t>>) {
    for read in more {
        if !all.contains(&read) {
            all.push(read);
        }
    }
}

/// The key a getter of Vuex is asked for by, in `getters.total` or `getters['clubs/total']`.
pub fn getter_key(getters: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let wanted = getters.parent().filter(|wanted| is_object_of(getters, *wanted))?;
    if wanted.is(k.subscript_expression) {
        return wanted.child_of(f.index, k.string).map(|key| unquoted(key.text())).filter(|key| !key.is_empty());
    }
    wanted.text_of(f.property).filter(|_| wanted.is(k.member_expression))
}

/// The getter that `store.getters.total` names.
///
// port: src/extractors/plugins/javascript/store-reads.ts#vuexGetterKey@212eab5f5dde
fn vuex_getter_key(store: Node<'_>) -> Option<&str> {
    let getters = store.parent().filter(|getters| getters.is(kinds().member_expression) && is_object_of(store, *getters))?;
    getter_key(getters).filter(|key| !key.is_empty() && getters.text_of(fields().property) == Some("getters"))
}

struct Stores<'i, 't> {
    index: &'i Index<'t>,
    sources: LookupMap<&'t str, &'t str>,
    locals: LookupMap<usize, LookupMap<&'t str, Rc<Local<'t>>>>,
    /// Whether the file has a function or variable, for each name that was asked for.
    declares: RefCell<LookupMap<&'t str, bool>>,
}

impl<'t> Stores<'_, 't> {
    fn declare(&mut self, at: Node<'t>, name: &'t str, local: Local<'t>) {
        self.locals.entry(scope_of(self.index, at).index()).or_default().insert(name, Rc::new(local));
    }

    fn resolve(&self, name: Node<'t>) -> Option<&Local<'t>> {
        let scopes = std::iter::once(name).chain(name.ancestors()).filter(|around| is_scope(*around));
        scopes.filter_map(|scope| self.locals.get(&scope.index())).find_map(|names| names.get(name.text())).map(|local| &**local)
    }

    /// The composable of the project that is called: one that is imported from there, or one that Nuxt finds by its name.
    ///
    // port: src/extractors/plugins/javascript/store-reads.ts#COMPOSABLE@a26b65ba93e9
    fn composable(&self, callee: Option<Node<'t>>) -> Option<&'t str> {
        let name = callee.filter(|callee| callee.is(kinds().identifier)).map(Node::text).filter(|name| js_regex!(r"^use[A-Z][\w$]*$").test(*name))?;
        let is_known = match self.sources.get(name) {
            Some(source) => is_of_project(source),
            None => !is_built_in(name) && !*self.declares.borrow_mut().entry(name).or_insert_with(|| declares_name(self.index.text, name)),
        };
        is_known.then_some(name)
    }

    /// What builds the store that an expression is.
    fn factory(&self, expression: Option<Node<'t>>) -> Option<&'t str> {
        let (k, f) = (kinds(), fields());
        let expression = expression?;
        if expression.is(k.identifier) {
            return match self.resolve(expression)? {
                Local::Store(factory) => Some(factory),
                _ => None,
            };
        }
        let callee = expression.child(f.function).filter(|_| expression.is(k.call_expression))?;
        let name = (callee.is(k.identifier) && arguments_of(expression).count() <= 1).then(|| callee.text());
        match name {
            Some("useStore") if self.sources.get("useStore") == Some(&"vuex") => Some(VUEX),
            Some(name) if is_store_factory(name) => Some(name),
            _ => self.composable(Some(callee)),
        }
    }

    /// What an expression reads of stores.
    fn reads_of(&self, expression: Option<Node<'t>>) -> Vec<StoreRead<'t>> {
        let k = kinds();
        let mut reads = Vec::new();
        let Some(expression) = expression else { return reads };
        let mut walk = expression.and_below();
        while let Some(node) = walk.next() {
            let local = Some(node).filter(|node| node.is(k.identifier)).and_then(|name| self.resolve(name));
            let factory = match local {
                Some(Local::Derived(of)) => {
                    add_reads(&mut reads, of.iter().cloned());
                    continue;
                }
                Some(Local::Member(factory, member)) => {
                    // The value of a ref is read as it stands where a getter only answers it, and else with all below it.
                    let read = read_path(node);
                    if let ["value", rest @ ..] = read.path.as_slice() {
                        let path: Vec<&str> = std::iter::once(*member).chain(rest.iter().copied()).collect();
                        add_reads(&mut reads, store_read(factory, &path, read.deep || rest.is_empty() && !read.returned));
                    }
                    continue;
                }
                Some(Local::Store(factory)) => *factory,
                None => {
                    let Some(factory) = Some(node).filter(|node| node.is(k.call_expression)).and_then(|call| self.factory(Some(call))) else { continue };
                    walk.pass(node);
                    factory
                }
            };
            if let Some(key) = vuex_getter_key(node).filter(|_| factory == VUEX && node.is(k.identifier)) {
                add_reads(&mut reads, [StoreRead { factory: VUEX.into(), path: format!("{GETTER_READ}{key}").into() }]);
                continue;
            }
            let read = read_path(node);
            add_reads(&mut reads, store_read(factory, &read.path, read.deep || !read.returned));
        }
        reads
    }

    /// What the source of a watcher reads. A store, and what a member of it holds, is watched with all below it.
    fn source_reads(&self, source: Option<Node<'t>>) -> Vec<StoreRead<'t>> {
        let k = kinds();
        let mut reads = Vec::new();
        for node in each_source(source) {
            if node.is(k.identifier) {
                match self.resolve(node) {
                    Some(Local::Store(factory)) => add_reads(&mut reads, [StoreRead { factory: (*factory).into(), path: "*".into() }]),
                    Some(Local::Member(factory, member)) => {
                        add_reads(&mut reads, [StoreRead { factory: (*factory).into(), path: (*member).into() }]);
                    }
                    Some(Local::Derived(of)) => add_reads(&mut reads, of.iter().cloned()),
                    None => {}
                }
            } else if is_function_expression(node) {
                add_reads(&mut reads, self.reads_of(node.child(fields().body)));
            } else if node.is(k.member_expression) {
                add_reads(&mut reads, self.reads_of(Some(node)).into_iter().map(all_below));
            }
        }
        reads
    }

    /// The locals that are stores, refs of their members, or computed of either. A computed reads the ones above it.
    fn read_declarations(&mut self) {
        let (k, f) = (kinds(), fields());
        let calls = self.index.of(k.call_expression).filter(|call| call.text_of(f.function) == Some("storeToRefs"));
        // What is given to `storeToRefs` is a store, whatever builds it.
        let given_to_refs: LookupSet<&str> = calls.filter_map(|call| first_argument(call)).filter(|given| given.is(k.identifier)).map(Node::text).collect();
        for local in self.index.of(k.variable_declarator) {
            let (Some(name), Some(value)) = (local.child(f.name), local.child_of(f.value, k.call_expression)) else { continue };
            let callee = value.child(f.function);
            let hook = callee.filter(|callee| callee.is(k.identifier)).map(Node::text).unwrap_or_default();
            let given: Vec<Node> = arguments_of(value).collect();
            let first = given.first().copied();
            if name.is(k.identifier) {
                let name = name.text();
                let unnamed = Some(hook).filter(|hook| given_to_refs.contains(name) && !hook.is_empty() && given.len() <= 1);
                if let Some(factory) = self.factory(Some(value)).or(unnamed) {
                    self.declare(local, name, Local::Store(factory));
                } else if hook == "computed" && is_from_vue(&self.sources, hook) {
                    let reads = self.reads_of(getter_of(first));
                    if !reads.is_empty() {
                        self.declare(local, name, Local::Derived(reads));
                    }
                } else if let ("toRef", [store, member]) = (hook, given.as_slice()) {
                    if let Some(factory) = self.factory(Some(*store)).filter(|_| member.is(k.string)) {
                        self.declare(local, name, Local::Member(factory, unquoted(member.text())));
                    }
                }
            } else if name.is(k.object_pattern) {
                // `const { total, load } = useClubs()`: each name is a member of what the composable answers.
                let factory = if hook == "storeToRefs" {
                    self.factory(first).filter(|_| given.len() == 1)
                } else {
                    self.composable(callee).filter(|_| !is_store_factory(hook))
                };
                let Some(factory) = factory else { continue };
                for member in name.named_children() {
                    let preset = member.child_of(f.left, k.shorthand_property_identifier_pattern).filter(|_| member.is(k.object_assignment_pattern));
                    let named = pattern_name(member).or(preset.map(|name| (name.text(), Some(name.text()))));
                    let Some((name, key)) = named else { continue };
                    if let Some(member) = key.filter(|key| !key.is_empty()) {
                        self.declare(local, name, Local::Member(factory, member));
                    }
                }
            }
        }
    }

    /// The store that a chain of members begins at, and the members.
    fn chain(&self, target: Option<Node<'t>>) -> Option<(&'t str, Vec<Option<&'t str>>)> {
        let (root, mut steps) = chain_of(target?);
        let root = root?;
        if let Some(Local::Member(factory, member)) = Some(root).filter(|root| root.is(kinds().identifier)).and_then(|name| self.resolve(name)) {
            *steps.first_mut().filter(|step| **step == Some("value"))? = Some(member);
            return Some((factory, steps));
        }
        Some((self.factory(Some(root))?, steps))
    }
}

/// A read of a member. Vuex has its state below `state`, and what else its store has is none.
fn store_read<'t>(factory: &'t str, path: &[&str], deep: bool) -> Option<StoreRead<'t>> {
    let path = if factory == VUEX { path.strip_prefix(&["state"])? } else { path };
    let is_state = path.first().is_some_and(|first| !first.starts_with('$'));
    is_state.then(|| StoreRead { factory: factory.into(), path: (path.join(".") + if deep { "*" } else { "" }).into() })
}

fn all_below(read: StoreRead<'_>) -> StoreRead<'_> {
    StoreRead { path: whole(&read.path).into(), ..read }
}

// port: src/extractors/plugins/javascript/store-reads.ts#withStoreWatchers@ec964544765c
pub fn add_store_watchers<'t>(index: &Index<'t>, facts: &mut CellFacts<'t>, template: &[TemplateStatement<'t>]) {
    let (k, f) = (kinds(), fields());
    let text = index.text;
    let has_composables =
        js_regex!(r"\buse[A-Z][\w$]*\s*\(").test(text) && js_regex!(r"\b(?:watch\w*|whenever|computed|ref|reactive|toRefs?)\s*[(<]").test(text);
    if !has_composables && !js_regex!(r"Store\b|storeToRefs").test(text) {
        return;
    }
    let mut stores = Stores { index, sources: import_sources(index), locals: LookupMap::new(), declares: RefCell::default() };
    stores.read_declarations();
    facts.store_writes = store_writes_of(index, &mut stores, template);
    if !js_regex!(r"\b(?:watch\w*|whenever|\w+Watch)\s*\(").test(text) || stores.locals.is_empty() {
        return;
    }
    for call in index.of(k.call_expression) {
        let hook = call.child_of(f.function, k.identifier).map(Node::text).filter(|hook| is_from_vue(&stores.sources, hook));
        let Some(hook) = hook else { continue };
        let given: Vec<Node> = arguments_of(call).collect();
        let (first, options) = (given.first().copied(), given.get(2).copied());
        let trigger = if VUE_WATCH.contains(&hook) && given.len() >= 2 {
            let reads = stores.source_reads(first);
            let reads = if is_deep(options) { reads.into_iter().map(all_below).collect() } else { reads };
            let immediate = hook == "watchImmediate" || is_option(options, "immediate");
            StoreTrigger { reads, runs: callback_of(given.get(1).copied()), at: call, immediate, truthy_only: is_truthy_only(hook) }
        } else if VUE_EFFECT.contains(&hook) {
            StoreTrigger { reads: stores.reads_of(getter_of(first)), runs: callback_of(first), at: call, immediate: true, truthy_only: false }
        } else {
            continue;
        };
        if trigger.reads.is_empty() {
            continue;
        }
        if let Some(callback) = trigger.runs.node {
            facts.hold(hook, callback);
        }
        facts.store_triggers.push(trigger);
    }
}

/// What a component writes to the stores it has: through the store, through a ref of a member, and in the template by the name
/// that the script gives it.
///
// port: src/extractors/plugins/javascript/store-reads.ts#storeWritesOf@a531a75aaf57
fn store_writes_of<'t>(index: &Index<'t>, stores: &mut Stores<'_, 't>, template: &[TemplateStatement<'t>]) -> Vec<StoreValue<'t>> {
    let (k, f) = (kinds(), fields());
    // `store.$patch((state) => …)`: the parameter is the store.
    for call in index.of(k.call_expression) {
        let callee = call.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("$patch"));
        let Some(factory) = callee.and_then(|callee| stores.factory(callee.child(f.object))) else { continue };
        let Some(change) = first_argument(call).filter(|given| is_function_expression(*given)) else { continue };
        let first = change.child(f.parameters).and_then(|parameters| parameters.named_child(0)).or(change.child(f.parameter));
        let name = first.and_then(|first| if first.is(k.required_parameter) { first.child(f.pattern) } else { Some(first) });
        if let Some(name) = name.filter(|name| name.is(k.identifier)) {
            stores.declare(name, name.text(), Local::Store(factory));
        }
    }
    let mut writes: Vec<StoreValue> = Vec::new();
    let mut add = |write: StoreValue<'t>| {
        let is_same = |known: &StoreValue| (known.line, known.node, known.factory, &known.path) == (write.line, write.node, write.factory, &write.path);
        if !writes.iter().any(is_same) {
            writes.push(write);
        }
    };
    let at = |factory: &'t str, path: String, node: Node<'t>, falsy: bool| StoreValue { factory, path, node: Some(node), line: index.line(node), falsy };
    for node in index.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression, k.call_expression]) {
        if !node.is(k.call_expression) {
            if let Some((factory, steps)) = stores.chain(written_target(node)) {
                state_path(&steps, false).into_iter().for_each(|path| add(at(factory, path, node, is_falsy_write(node))));
            }
            continue;
        }
        let Some(callee) = node.child_of(f.function, k.member_expression) else { continue };
        let method = callee.text_of(f.property).unwrap_or_default();
        if MUTATORS.contains(&method) {
            if let Some((factory, steps)) = stores.chain(callee.child(f.object)) {
                state_path(&steps, true).into_iter().for_each(|path| add(at(factory, path, node, false)));
            }
        }
        let Some(factory) = callee.child(f.object).filter(|_| matches!(method, "$patch" | "$reset")).and_then(|object| stores.factory(Some(object))) else {
            continue;
        };
        let given = first_argument(node).filter(|_| method == "$patch");
        if let Some(object) = given.filter(|given| given.is(k.object)) {
            for member in object.named_children() {
                let key = if member.is(k.shorthand_property_identifier) {
                    member.text()
                } else {
                    member.text_of(f.key).filter(|_| member.is(k.pair)).map(without_quote_marks).unwrap_or_default()
                };
                add(at(factory, key.to_owned(), if key.is_empty() { node } else { member }, false));
            }
        } else if !given.is_some_and(is_function_expression) {
            add(at(factory, String::new(), node, false));
        }
    }
    let Some(top) = stores.locals.get(&index.tree.root().index()) else { return writes };
    for statement in template {
        for target in &statement.targets {
            let Some(local) = top.get(&*target.root) else { continue };
            let below = target.steps.iter().map(Option::as_deref);
            let (factory, steps) = match &**local {
                Local::Store(factory) => (*factory, below.collect()),
                Local::Member(factory, member) => (*factory, std::iter::once(Some(*member)).chain(below).collect::<Vec<_>>()),
                Local::Derived(_) => continue,
            };
            if let Some(path) = state_path(&steps, target.mutated) {
                add(StoreValue { factory, path, node: None, line: statement.line, falsy: target.falsy });
            }
        }
    }
    writes
}

/// The path of a member of a store. The store itself, its own members (`$id`) and an element of it are no state.
fn state_path(steps: &[Option<&str>], mutated: bool) -> Option<String> {
    steps.first().copied().flatten().filter(|first| !first.starts_with('$')).map(|_| steps_path(steps.iter().copied(), mutated).join("."))
}

#[cfg(test)]
mod tests {
    use crate::reactive_cells::shown::{lines, stores};

    #[test]
    fn a_store_is_watched_through_its_locals() {
        let text = r#"import { useClubStore } from "../stores/club";
import { storeToRefs } from "pinia";
const club = useClubStore();
const { page, filters: given } = storeToRefs(club);
const { total } = club;
const label = computed(() => club.name + page.value);
watch(() => club.filters.league, () => load());
watch(page, load);
watch([given, label], () => load(), { deep: true, immediate: true });
watchEffect(() => { if (club.open) load(club.rows.length); });
whenever(() => club.ready, () => load());
watch(() => useClubStore().seats, load);
watch(club, load);
watch(() => total, load);
function load() {
  const club = 1;
  watch(() => club.lost, load);
}
"#;
        let functions =
            [lines("<watch@7>", 7, 7), lines("<watch@9>", 9, 9), lines("<watchEffect@10>", 10, 10), lines("<whenever@11>", 11, 11), lines("load", 15, 18)];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"useClubStore","path":"filters.league"}],"function":"<watch@7>","line":7},"#,
            r#"{"reads":[{"factory":"useClubStore","path":"page"}],"function":"load","line":8},{"reads":[{"factory":"useClubStore","path":"filters*"},"#,
            r#"{"factory":"useClubStore","path":"name*"},{"factory":"useClubStore","path":"page*"}],"function":"<watch@9>","line":9,"immediate":true},"#,
            r#"{"reads":[{"factory":"useClubStore","path":"open*"},{"factory":"useClubStore","path":"rows*"}],"#,
            r#""function":"<watchEffect@10>","line":10,"immediate":true},{"reads":[{"factory":"useClubStore","path":"ready"}],"#,
            r#""function":"<whenever@11>","line":11,"truthyOnly":true},{"reads":[{"factory":"useClubStore","path":"seats"}],"#,
            r#""function":"load","line":12},{"reads":[{"factory":"useClubStore","path":"*"}],"function":"load","line":13},"#,
            r#"{"reads":[{"factory":"useClubStore","path":"lost"}],"function":"load","line":17}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }

    #[test]
    fn a_function_of_the_project_answers_a_state() {
        let text = r#"import { useClubs } from "@/composables/clubs";
import { useMouse } from "@vueuse/core";
import { useRoute } from "./route";
const { list, open: isOpen } = useClubs(1);
const clubs = useClubs();
const { x } = useMouse();
const route = useRoute();
watch(list, () => load());
watch(() => isOpen.value.club, () => load());
watch(clubs.total, () => load());
watch(x, () => load());
watch(() => route.name, () => load());
"#;
        let functions =
            [lines("<watch@8>", 8, 8), lines("<watch@9>", 9, 9), lines("<watch@10>", 10, 10), lines("<watch@11>", 11, 11), lines("<watch@12>", 12, 12)];
        let want = [
            r#"{"watchers":[{"reads":[{"factory":"useClubs","path":"list"}],"function":"<watch@8>","line":8},"#,
            r#"{"reads":[{"factory":"useClubs","path":"open.club"}],"function":"<watch@9>","line":9},"#,
            r#"{"reads":[{"factory":"useClubs","path":"total*"}],"function":"<watch@10>","line":10},{"reads":[{"factory":"useRoute","path":"name"}],"#,
            r#""function":"<watch@12>","line":12}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }

    #[test]
    fn a_component_gives_what_a_store_holds_a_value() {
        let text = r#"import { useClubStore } from "../stores/club";
import { storeToRefs } from "pinia";
const club = useClubStore();
const { page, filters } = storeToRefs(club);
function run(rows) {
  club.page = 2;
  club.picked.push(rows);
  club.a.b.c = false;
  club[rows] = 1;
  club.$patch({ page: 1, filters });
  club.$patch((state) => { state.x = 1; });
  club.$reset();
  page.value = 3;
  filters.value.league = null;
  page = 1;
  useClubStore().seats = 4;
}
/*tpl-write -:page m:club.rows f:filters.league -:other*/
"#;
        let functions = [lines("run", 5, 17)];
        let want = [
            r#"{"writes":[{"store":"useClubStore","path":"page","function":"run","line":6,"spelling":"page","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"picked.[]","function":"run","line":7,"spelling":"picked","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"a.b.c","function":"run","line":8,"spelling":"a","viaFactory":true,"falsy":true},"#,
            r#"{"store":"useClubStore","path":"page","function":"run","line":10,"spelling":"page","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"filters","function":"run","line":10,"spelling":"filters","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"x","function":"run","line":11,"spelling":"x","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"","function":"run","line":12,"spelling":"","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"page","function":"run","line":13,"spelling":"page","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"filters.league","function":"run","line":14,"spelling":"filters","viaFactory":true,"falsy":true},"#,
            r#"{"store":"useClubStore","path":"seats","function":"run","line":16,"spelling":"seats","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"page","function":"<setup>","line":18,"spelling":"page","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"rows.[]","function":"<setup>","line":18,"spelling":"rows","viaFactory":true},"#,
            r#"{"store":"useClubStore","path":"filters.league","function":"<setup>","line":18,"spelling":"filters","viaFactory":true,"falsy":true}]}"#,
        ];
        assert_eq!(stores(text, &functions), want.concat());
    }
}
