//! Names that hold something of another module.

use std::borrow::Cow;

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;

use crate::di::container_lookup;
use crate::imports_exports::{local_require_binding, source_of_require};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Import, Keyed, Text};
use crate::syntax::{fields, kinds, Steps};

mod own_kinds {
    file_tree::kinds! {
        crate::family();
        kinds: property_signature;
        fields: ;
    }
}

/// What a name of a file stands for.
#[derive(Debug, Clone, PartialEq)]
pub enum VariableAlias<'t> {
    /// The module, or the name in it.
    Of(Text<'t>),
    Made {
        source: Text<'t>,
        factory: Option<Text<'t>>,
        member: Option<Text<'t>>,
    },
}
/// They stand in the order in which the file binds them.
pub type VariableAliases<'t> = Keyed<'t, VariableAlias<'t>>;

/// The functions of libraries that send a request which a function of the project describes.
// port: src/extractors/plugins/javascript/variable-aliases.ts#QUERY_HOOKS@652fcae3f196
const QUERY_HOOKS: [&str; 4] = ["useQuery", "useInfiniteQuery", "useSuspenseQuery", "useSuspenseInfiniteQuery"];

/// What sends the request of such a function again.
// port: src/extractors/plugins/javascript/variable-aliases.ts#QUERY_RESULT_METHODS@72edd73618da
const QUERY_RESULT_METHODS: [&str; 3] = ["refetch", "fetchNextPage", "fetchPreviousPage"];

/// The names of a file that hold what a function or a class of a module gives, or a member of that:
///
/// ```text
/// const prisma = new PrismaClient()              prisma     of "@prisma/client"
/// const store = useClubStore()                   store      of "../stores/clubs"
/// const { sign, release } = useSquad()           sign, release
/// actions: ReturnType<typeof useSquad>["a"]      actions, a property of a component
/// ```
///
/// They are read in all scopes and hold for the whole file, so a name that is bound to two modules is none.
///
// port: src/extractors/plugins/javascript/variable-aliases.ts#extractJsVariableAliases@3c062cf6d7c9
pub fn extract_js_variable_aliases<'t>(index: &Index<'t>, imports: &[Import<'t>]) -> VariableAliases<'t> {
    // What a function loads for itself is none of the file.
    let of_file = if imports.iter().any(|import| import.scope.is_some()) {
        Cow::Owned(imports.iter().filter(|import| import.scope.is_none()).cloned().collect())
    } else {
        Cow::Borrowed(imports)
    };
    let imports = &*of_file;
    let mut reader = Reader { index, imports, sources: sources_of(imports), bindings: Bindings::default(), holders: Vec::new() };
    let props = props_locals(index);
    for node in index.of_kinds(&[own_kinds::kinds().property_signature, kinds().lexical_declaration, kinds().variable_declaration]) {
        if node.is(own_kinds::kinds().property_signature) {
            reader.typed_property(node, &props);
        } else {
            node.children().filter(|child| child.is(kinds().variable_declarator)).for_each(|declarator| reader.declarator(declarator));
        }
    }
    // Only now is it known what the holders hold.
    for (pattern, holder) in std::mem::take(&mut reader.holders) {
        if let Some(held) = reader.bindings.held(holder).filter(|held| held.member.is_none()).cloned() {
            reader.bind_members(pattern, &held.source, held.factory.as_ref());
        }
    }
    bind_setup_returns(index, &mut reader.bindings);
    let bound = reader.bindings.rows.into_iter().filter_map(|(name, made)| made.map(|made| (name, made)));
    bound.map(|(name, Made { source, factory, member })| (name, VariableAlias::Made { source, factory, member })).collect()
}

/// What made the value of a name: the module, the function or the class, and which member of its result the name is.
#[derive(Clone)]
struct Made<'t> {
    source: Text<'t>,
    factory: Option<Text<'t>>,
    member: Option<Text<'t>>,
}

#[derive(Default)]
struct Bindings<'t> {
    /// Nothing for a name with two modules.
    rows: Vec<(Text<'t>, Option<Made<'t>>)>,
    at: LookupMap<Text<'t>, usize>,
}

impl<'t> Bindings<'t> {
    fn held(&self, name: &str) -> Option<&Made<'t>> {
        self.rows[*self.at.get(name)?].1.as_ref()
    }

    fn bind(&mut self, name: Text<'t>, made: Made<'t>) {
        let Some(&at) = self.at.get(&name) else {
            self.at.insert(name.clone(), self.rows.len());
            self.rows.push((name, Some(made)));
            return;
        };
        let row = &mut self.rows[at].1;
        let Some(before) = row else { return };
        // A function that the file does not import says the least: it changes nothing, and any other binding stands in its place.
        if before.source.is_empty() != made.source.is_empty() {
            if before.source.is_empty() {
                *before = made;
            }
            return;
        }
        if before.source != made.source {
            *row = None;
            return;
        }
        // Two functions of one module: the module is still right.
        if before.factory != made.factory {
            before.factory = None;
        }
        if before.member != made.member {
            before.member = None;
        }
    }
}

/// The module that each name comes from.
///
// port: src/extractors/shared/call-graph.ts#buildImportMaps@60db6bbed7a5
fn sources_of<'i, 't>(imports: &'i [Import<'t>]) -> LookupMap<&'i str, &'i Text<'t>> {
    let mut sources = LookupMap::new();
    for import in imports.iter().filter(|import| !import.is_type) {
        for name in &import.specifiers {
            sources.insert(&**name, &import.source);
        }
    }
    sources
}

struct Reader<'i, 't> {
    index: &'i Index<'t>,
    imports: &'i [Import<'t>],
    sources: LookupMap<&'i str, &'i Text<'t>>,
    bindings: Bindings<'t>,
    /// The patterns that take a name or a member of one apart, with its text.
    holders: Vec<(Node<'t>, &'t str)>,
}

impl<'t> Reader<'_, 't> {
    fn bind(&mut self, name: &'t str, source: &Text<'t>, factory: Option<&Text<'t>>, member: Option<Text<'t>>) {
        self.bindings.bind(name.into(), Made { source: source.clone(), factory: factory.cloned(), member });
    }

    /// The names of an object pattern, each as the member that it takes.
    fn bind_members(&mut self, pattern: Node<'t>, source: &Text<'t>, factory: Option<&Text<'t>>) {
        for (local, key) in names_of_pattern(pattern) {
            self.bind(local, source, factory, Some(key.unwrap_or(local).into()));
        }
    }

    /// A property whose type is what a function returns: `actions: ReturnType<typeof useMatches>["actions"]`.
    fn typed_property(&mut self, property: Node<'t>, props: &[&'t str]) {
        let Some(name) = property.child_of(fields().name, kinds().property_identifier) else { return };
        let Some(written) = property.text_of(fields().type_name) else { return };
        let written = js_regex!(r"^:\s*").strip_start(written);
        let of = js_regex!(r#"^ReturnType<\s*typeof\s+([A-Za-z_$][\w$]*)\s*>(?:\s*\[\s*["'][\w$]+["']\s*\])?$"#).first_group(written);
        let Some(factory) = of.map(Text::Borrowed) else { return };
        // A name that is only imported as a type still names its module.
        let imported = || self.imports.iter().find(|import| import.specifiers.contains(&factory)).map(|import| &import.source);
        let source = self.sources.get(&*factory).copied().or_else(imported).cloned().unwrap_or_default();
        self.bind(name.text(), &source, Some(&factory), None);
        for local in props {
            let made = Made { source: source.clone(), factory: Some(factory.clone()), member: None };
            self.bindings.bind(format!("{local}.{}", name.text()).into(), made);
        }
    }

    fn declarator(&mut self, declarator: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let (Some(name), Some(value)) = (declarator.child(f.name), declarator.child(f.value).map(value_of)) else { return };
        if name.is(k.object_pattern) && value.is_one_of(&[k.identifier, k.member_expression]) {
            return self.holders.push((name, value.text()));
        }
        // What a function loads for itself holds in that function only.
        if local_require_binding(self.index, declarator).is_some() {
            return;
        }
        if let Some((source, bound)) = required_members(name, value) {
            return bound.into_iter().for_each(|(local, member)| self.bind(local, &source.into(), None, Some(member.into())));
        }
        let is_class = value.is(k.new_expression);
        if !is_class && !value.is(k.call_expression) {
            return;
        }
        let called = value.text_of(if is_class { f.constructor } else { f.function }).filter(|called| !called.is_empty());
        let Some(factory) = called.map(Text::Borrowed) else { return };
        let Some(source) = self.sources.get(&*factory).map(|source| (*source).clone()) else {
            // A framework may import it. The name stays without a module, for the pass that knows it.
            if !is_class && is_name(&factory) {
                self.bind_pattern(name, &Text::default(), &factory);
            }
            return;
        };
        // `inject(ClubService)` gives a `ClubService`, and nothing of the module that `inject` comes from.
        if !is_class && container_lookup(self.index, value).is_some() {
            return;
        }
        // What a query gives sends the request again that a function of the project describes, so that is its factory.
        let may_be_queried = !is_class && QUERY_HOOKS.contains(&&*factory) && !is_project_source(&source);
        if let Some((factory, source)) = may_be_queried.then(|| self.query_factory_of(value)).flatten() {
            if name.is(k.identifier) {
                self.bind(name.text(), &source, Some(&factory), None);
            } else if name.is(k.object_pattern) {
                let taken = name.named_children().filter(|member| member.is(k.shorthand_property_identifier_pattern)).map(Node::text);
                for member in taken.filter(|member| QUERY_RESULT_METHODS.contains(member)) {
                    self.bind(member, &source, Some(&factory), Some(member.into()));
                }
            }
            return;
        }
        self.bind_pattern(name, &source, &factory);
        // The function that sets a `useState` is one of the library. Of the project's own the places are named.
        if name.is(k.array_pattern) && is_project_specifier(&source) {
            for (place, local) in name.named_children().enumerate().filter(|(_, local)| local.is(k.identifier)) {
                self.bind(local.text(), &source, Some(&factory), Some(format!("[{place}]").into()));
            }
        }
    }

    fn bind_pattern(&mut self, name: Node<'t>, source: &Text<'t>, factory: &Text<'t>) {
        if name.is(kinds().identifier) {
            self.bind(name.text(), source, Some(factory), None);
        } else if name.is(kinds().object_pattern) {
            self.bind_members(name, source, Some(factory));
        }
    }

    /// The one function of the project that is called in the arguments of a query, and its module:
    /// `useQuery(computed(() => squadQuery(page.value)))`.
    ///
    // port: src/extractors/plugins/javascript/variable-aliases.ts#queryFactoryOf@38e0e9a73b73
    fn query_factory_of(&self, query: Node<'t>) -> Option<(Text<'t>, Text<'t>)> {
        let calls = self.index.below(query, kinds().call_expression).filter(|call| *call != query);
        let called = calls.filter_map(|call| call.child_of(fields().function, kinds().identifier)).map(Node::text);
        let mut of_project = called.filter_map(|name| Some((name, *self.sources.get(name).filter(|source| is_project_source(source))?)));
        let (name, source) = of_project.next()?;
        of_project.all(|(other, _)| other == name).then(|| (name.into(), source.clone()))
    }
}

/// The value that a declarator gives in the end: what is awaited, and of `isOwn ? useClubStore() : null` the call.
fn value_of(value: Node<'_>) -> Node<'_> {
    let (k, f) = (kinds(), fields());
    let value = if value.is(k.await_expression) { value.named_children().last().unwrap_or(value) } else { value };
    if !value.is(k.ternary_expression) {
        return value;
    }
    let is_nothing = |arm: &Node| arm.is_one_of(&[k.null, k.undefined]) || (arm.is(k.identifier) && arm.text() == "undefined");
    let arms = [value.child(f.consequence), value.child(f.alternative)];
    let call = arms.into_iter().flatten().find(|arm| !is_nothing(arm)).filter(|arm| arm.is_one_of(&[k.call_expression, k.new_expression]));
    call.filter(|_| arms.iter().flatten().any(is_nothing)).unwrap_or(value)
}

/// The names that an object pattern binds, each with its key where one is written: `{ sign, release: drop }`.
///
// port: src/extractors/plugins/javascript/variable-aliases.ts#memberKey@557297602f9d
fn names_of_pattern<'t>(pattern: Node<'t>) -> impl Iterator<Item = (&'t str, Option<&'t str>)> {
    let (k, f) = (kinds(), fields());
    pattern.named_children().filter_map(move |member| {
        if member.is(k.shorthand_property_identifier_pattern) {
            return Some((member.text(), Some(member.text())));
        }
        let local = Some(member).filter(|member| member.is(k.pair_pattern))?.child_of(f.value, k.identifier)?;
        Some((local.text(), member.child_of(f.key, k.property_identifier).map(Node::text)))
    })
}

/// The members that a declarator takes of a module that is loaded there, each with its name in the file:
/// `{ signPlayer, release: drop } = require("./squad")`, `drop = require("./squad").release`.
///
// port: src/extractors/plugins/javascript/variable-aliases.ts#requiredMember@e4ea88724e05
fn required_members<'t>(name: Node<'t>, value: Node<'t>) -> Option<(&'t str, Vec<(&'t str, &'t str)>)> {
    let (k, f) = (kinds(), fields());
    if name.is(k.identifier) && value.is(k.member_expression) {
        let source = source_of_require(value.child(f.object)?)?;
        let member = value.text_of(f.property).filter(|member| !member.is_empty() && *member != "default")?;
        return Some((source, vec![(name.text(), member)]));
    }
    let source = source_of_require(name.is(k.object_pattern).then_some(value)?)?;
    Some((source, names_of_pattern(name).filter_map(|(local, key)| Some((local, key?))).collect()))
}

/// The names that hold the properties of a Vue component: `const props = defineProps<{ … }>()`.
fn props_locals<'t>(index: &Index<'t>) -> Vec<&'t str> {
    let mut locals = Vec::new();
    if !js_regex!(r"\bdefineProps\b").test(index.text) {
        return locals;
    }
    for declarator in index.of(kinds().variable_declarator) {
        let (Some(name), Some(value)) = (declarator.child_of(fields().name, kinds().identifier), declarator.child(fields().value)) else { continue };
        if js_regex!(r"^(?:withDefaults\s*\(\s*)?defineProps\s*[<(]").test(value.text()) && !locals.contains(&name.text()) {
            locals.push(name.text());
        }
    }
    locals
}

/// What the `setup()` of a Vue component returns is the component's: with `return { session, save }` its methods call
/// `this.session.save()`. The names in the returned object are bound as `this.<name>` too, and one that is given a member of
/// something (`{ reset: session.clear }`) as that member.
///
// port: src/extractors/plugins/javascript/variable-aliases.ts#bindSetupReturns@6d7a8e70c144
fn bind_setup_returns<'t>(index: &Index<'t>, bindings: &mut Bindings<'t>) {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\bsetup\b").test(index.text) {
        return;
    }
    for node in index.of_kinds(&[k.method_definition, k.pair]) {
        let setup = if node.is(k.method_definition) {
            Some(node).filter(|node| node.text_of(f.name) == Some("setup"))
        } else {
            node.child(f.value).filter(|value| node.text_of(f.key) == Some("setup") && value.is_one_of(&[k.function_expression, k.arrow_function]))
        };
        let Some(object) = setup.and_then(|setup| setup.child_of(f.body, k.statement_block)).and_then(returned).filter(|value| value.is(k.object)) else {
            continue;
        };
        for property in object.named_children() {
            if property.is(k.shorthand_property_identifier) {
                bind_to_this(bindings, property.text(), property.text());
                continue;
            }
            let (Some(key), Some(value)) = (property.child_of(f.key, k.property_identifier), property.child(f.value)) else { continue };
            if !property.is(k.pair) {
                continue;
            }
            if value.is(k.identifier) {
                bind_to_this(bindings, key.text(), value.text());
                if let Some(held) = bindings.held(value.text()).filter(|held| held.member.is_some()).cloned() {
                    bindings.bind(key.text().into(), held);
                }
            } else if let Some(object) = value.child_of(f.object, k.identifier).filter(|_| value.is(k.member_expression)) {
                let member = value.text_of(f.property).filter(|member| !member.is_empty());
                let held = bindings.held(object.text()).filter(|held| held.member.is_none()).cloned();
                if let (Some(held), Some(member)) = (held, member) {
                    bindings.bind(key.text().into(), Made { member: Some(member.into()), ..held });
                }
            }
        }
    }
}

/// Binds `this.<key>` to what a name holds, but for a member of another name.
fn bind_to_this<'t>(bindings: &mut Bindings<'t>, key: &'t str, name: &str) {
    if let Some(held) = bindings.held(name).filter(|held| held.member.as_deref().is_none_or(|member| member == key)).cloned() {
        bindings.bind(format!("this.{key}").into(), held);
    }
}

/// What a function returns at its end, also in parentheses.
fn returned(body: Node<'_>) -> Option<Node<'_>> {
    let last = body.named_children().filter(|statement| statement.is(kinds().return_statement)).last()?.named_child(0)?;
    if last.is(kinds().parenthesized_expression) {
        last.named_child(0)
    } else {
        Some(last)
    }
}

/// Whether a path names code of the project: a relative one, or one that begins as an alias does (`@/`, `~/`, `#/`).
// port: src/extractors/plugins/javascript/variable-aliases.ts#PROJECT_SPECIFIER@e70915146e64
fn is_project_specifier(source: &str) -> bool {
    js_regex!(r"^(?:\.|[@~#]\/)").test(source)
}

/// The same, and one that is already the path in the project: a package has fewer parts.
///
// port: src/extractors/plugins/javascript/variable-aliases.ts#isProjectSource@51a21f79fdfc
fn is_project_source(source: &str) -> bool {
    is_project_specifier(source) || source.starts_with("src/") || source.split('/').count() >= if source.starts_with('@') { 4 } else { 3 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports_exports::extract_imports;
    use crate::testkit::with_tree;

    /// Each name with its module, what made it (`<`), and the member (`.`).
    fn aliases(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let imports = extract_imports(index, false);
            let found = extract_js_variable_aliases(index, &imports);
            let line = |(name, alias): &(Text, VariableAlias)| match alias {
                VariableAlias::Of(source) => format!("{name} {source}"),
                VariableAlias::Made { source, factory, member } => {
                    let factory = factory.as_ref().map_or(String::new(), |factory| format!(" < {factory}"));
                    format!("{name} {source}{factory}{}", member.as_ref().map_or(String::new(), |member| format!(" . {member}")))
                }
            };
            found.rows().into_iter().map(line).collect()
        })
    }

    #[test]
    fn a_name_holds_what_a_function_of_a_module_gives() {
        let text = r#"
            import { PrismaClient } from "@prisma/client";
            import { useClubStore, useLeagueStore } from "../stores/clubs";
            import { useSquad } from "./squad";
            const prisma = new PrismaClient();
            const store = await useClubStore();
            const own = isOwn ? useClubStore() : null;
            const both = isOwn ? useClubStore() : useLeagueStore();
            const { sign, release: drop, ["x"]: y } = useSquad();
            const { transfer } = store;
            const { signPlayer, release: leave } = require("./squad");
            const sold = require("./squad").sell;
            const [name, setName] = useSquad();
            const found = useAuto();
            const twice = useClubStore();
            function other() { const twice = useSquad(); const again = useClubStore(); }
            function more() { const again = useLeagueStore(); }
        "#;
        assert_eq!(
            aliases(text),
            [
                "prisma @prisma/client < PrismaClient",
                "store ../stores/clubs < useClubStore",
                "own ../stores/clubs < useClubStore",
                "sign ./squad < useSquad . sign",
                "drop ./squad < useSquad . release",
                "y ./squad < useSquad . y",
                "signPlayer ./squad . signPlayer",
                "leave ./squad . release",
                "sold ./squad . sell",
                "name ./squad < useSquad . [0]",
                "setName ./squad < useSquad . [1]",
                "found  < useAuto",
                "again ../stores/clubs",
                "transfer ../stores/clubs < useClubStore . transfer",
            ]
        );
    }

    #[test]
    fn what_a_library_wraps_is_of_the_function_inside() {
        let text = r#"
            import { useQuery } from "@tanstack/vue-query";
            import { useState } from "react";
            import { squadQuery } from "@/queries/squad";
            const { data, refetch } = useQuery(computed(() => squadQuery(page.value)));
            const query = useQuery(squadQuery());
            const [club, setClub] = useState(null);
        "#;
        assert_eq!(aliases(text), ["refetch @/queries/squad < squadQuery . refetch", "query @/queries/squad < squadQuery"]);
    }

    #[test]
    fn a_component_has_its_properties_and_what_its_setup_returns() {
        let text = r#"
            import type { useMatches } from "./matches";
            import { useClubStore } from "../stores/clubs";
            const props = withDefaults(defineProps<{ actions: ReturnType<typeof useMatches>["actions"]; plain: string }>(), {});
            export default { setup() { const session = useClubStore(); return ({ session, reset: session.clear, away: session }); } };
        "#;
        assert_eq!(
            aliases(text),
            [
                "props  < withDefaults",
                "actions ./matches < useMatches",
                "props.actions ./matches < useMatches",
                "session ../stores/clubs < useClubStore",
                "this.session ../stores/clubs < useClubStore",
                "reset ../stores/clubs < useClubStore . clear",
                "this.away ../stores/clubs < useClubStore",
            ]
        );
    }

    #[test]
    fn a_path_of_the_project_is_told_from_a_package() {
        for source in ["./club", "../club", "@/club", "~/club", "#/club", "src/club", "league/club/match", "@league/club/match/report"] {
            assert!(is_project_source(source), "{source}");
        }
        for source in ["club", "league/club", "@league/club/match", "#club"] {
            assert!(!is_project_source(source), "{source}");
        }
    }
}
