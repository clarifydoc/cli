//! What comes after the walk: the functions and classes that it does not meet as such.

use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::angular::angular_classes;
use super::closures::close_over;
use super::keyed_registry::extract_keyed_registry;
use super::prototypes::prototype_classes;
use super::{own, parse_js_class, run_by_framework};
use crate::angularjs::angular_member;
use crate::assigned_members::state_assigned_members;
use crate::contract_handlers::{handlers_of, Does};
use crate::functions_classes::origins::without_prototype_members;
use crate::functions_classes::reader::parse_js_arrow_or_expr;
use crate::index::Index;
use crate::only_called::mark_only_called;
use crate::records::{Call, Class, Function, Text};
use crate::syntax::{fields, kinds, Steps};
use crate::test_cases::test_case_functions;
use crate::zod_schemas::extract_zod_schemas;

/// Adds the functions that the walk has not found, and settles what needs all of them.
pub fn add_other_functions<'t>(index: &Index<'t>, mut functions: Vec<Function<'t>>) -> Vec<Function<'t>> {
    let of_prototypes = prototype_classes(index);
    if !of_prototypes.is_empty() {
        functions = without_prototype_members(functions, &of_prototypes);
    }
    if index.text.contains("]:") {
        extract_keyed_registry(index, &mut functions);
    }
    functions.iter_mut().for_each(|function| add_dispatch_prop_calls(function, index.dispatch_props()));
    functions.extend(test_case_functions(index, &|name, node, skip| parse_js_arrow_or_expr(index, name, node, false, skip)));
    for held in index.held_functions().iter().filter(|held| angular_member(index, held.node).is_none()) {
        let mut function = parse_js_arrow_or_expr(index, held.name.clone(), held.node, false, None);
        // The framework runs what watches a value.
        if held.name.starts_with("<watch@") {
            run_by_framework(&mut function, "watch");
        }
        close_over(index, &mut function, held.node);
        functions.push(function);
    }
    add_contract_handlers(index, &mut functions);
    mark_only_called(index, &mut functions);
    functions
}

/// The members of the objects that a server of a contract is given: `createServer(ClubService, { getClub() { … } })`.
fn add_contract_handlers<'t>(index: &Index<'t>, functions: &mut Vec<Function<'t>>) {
    for held in index.contract_objects() {
        for (member, handler) in held.members.iter().zip(handlers_of(held.object)) {
            // The members of an object that a variable holds can be functions already.
            if held.holder.is_some() && functions.iter().any(|function| function.name == member.handler) {
                continue;
            }
            let (name, line) = (member.handler.clone(), member.line);
            functions.push(match handler.does {
                Does::Function(node) => {
                    let mut function = parse_js_arrow_or_expr(index, name, node, false, None);
                    close_over(index, &mut function, node);
                    if function.line == line {
                        function
                    } else {
                        Function { line, column: None, end_column: None, ..function }
                    }
                }
                Does::Named(called) => {
                    let call = Call { name: called, line, column: Some(index.column(handler.at)), passed: Some("argument"), ..Call::default() };
                    Function { name, calls: vec![call].into(), line, end_line: index.end_line(handler.at), ..Function::default() }
                }
            });
        }
    }
}

/// Adds the classes that the walk has not found, and settles what needs all of them.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#NAMESPACE_BLOCKS@2d764d03acdf
pub fn add_other_classes<'t>(index: &Index<'t>, classes: &mut Vec<Class<'t>>) {
    let (k, f) = (kinds(), fields());
    // A class in the body of a function is one of its own, so that `new Club()` there does not reach another one of the name.
    for node in index.of_kinds(&[k.class_declaration, k.abstract_class_declaration]) {
        let Some(block) = node.parent().filter(|parent| parent.is(k.statement_block)) else { continue };
        let is_namespace = block.parent().is_some_and(|around| around.is_one_of(&[own().internal_module, own().module]));
        if !is_namespace && node.text_of(f.name).is_some_and(|name| index.local_classes().get(name) == Some(&true)) {
            classes.push(parse_js_class(index, node, false, None));
        }
    }
    for method in classes.iter_mut().flat_map(|class| &mut class.methods) {
        add_dispatch_prop_calls(method, index.dispatch_props());
    }
    // The types of requests that a route checks with.
    classes.extend(extract_zod_schemas(index));
    let declared: LookupSet<Text> = classes.iter().map(|class| class.name.clone()).collect();
    let others = prototype_classes(index).into_iter().map(|of| of.class).chain(angular_classes(index));
    classes.extend(others.filter(|class| !declared.contains(&class.name)));
    state_assigned_members(index, classes);
}

/// `this.props.lookupTrophy(…)` calls what `connect` has bound the prop to, too.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#addDispatchPropCalls@2d9d0b8bbbe1
fn add_dispatch_prop_calls<'t>(function: &mut Function<'t>, props: &LookupMap<Text<'t>, Text<'t>>) {
    if props.is_empty() {
        return;
    }
    let mut others: Vec<Call> = Vec::new();
    for call in function.calls.iter() {
        let Some(creator) = js_regex!(r"^(?:this\.)?props\.(\w+)$").first_group(&*call.name).and_then(|prop| props.get(prop)) else { continue };
        if !creator.is_empty() && !function.calls.iter().chain(&others).any(|known| known.name == *creator) {
            others.push(Call { name: creator.clone(), line: call.line, column: call.column, ..Call::default() });
        }
    }
    function.calls.extend(others);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions_classes::reader::{extract_classes, extract_functions};
    use crate::testkit::{with_grammar, with_tree};
    use crate::Grammar;

    #[test]
    fn a_prop_calls_what_it_is_bound_to() {
        let mut props: LookupMap<Text, Text> = LookupMap::new();
        for (prop, to) in [("loadClubs", "fetchClubs"), ("sign", "signPlayer"), ("sell", "")] {
            props.insert(prop.into(), to.into());
        }
        let call = |name: &'static str| Call { name: name.into(), line: 4, column: Some(2), ..Call::default() };
        let calls = ["this.props.loadClubs", "props.loadClubs", "props.sign", "signPlayer", "props.sell", "props.sign.now", "other.props.sign"].map(call);
        let mut function = Function { calls: calls.to_vec().into(), ..Function::default() };
        add_dispatch_prop_calls(&mut function, &props);
        let added: Vec<_> = function.calls.iter().skip(7).map(|call| (&*call.name, call.line, call.column)).collect();
        assert_eq!(added, [("fetchClubs", 4, Some(2))]);
    }

    #[test]
    fn a_class_that_another_one_is_named_like_is_not_added() {
        with_tree(
            "class Club {}\nfunction Club() {}\nfunction Cup() {}\nClub.prototype.sign = function () {};\nCup.prototype.play = function () {};",
            |index| {
                let mut classes = vec![Class { name: "Club".into(), ..Class::default() }];
                add_other_classes(index, &mut classes);
                assert_eq!(classes.iter().map(|class| (&*class.name, class.line)).collect::<Vec<_>>(), [("Club", 0), ("Cup", 3)]);
            },
        );
    }

    /// The functions of a text with what each calls.
    fn functions(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let calls = |function: &Function| function.calls.iter().map(|call| call.name.to_string()).collect::<Vec<_>>().join(",");
            extract_functions(index)
                .iter()
                .map(|function| format!("{}({}) {}", function.name, function.reactive_getter.unwrap_or_default(), calls(function)))
                .collect()
        })
    }

    #[test]
    fn what_a_constructor_calls_is_not_what_its_members_call() {
        let club = "function Club() {\n this.sell = () => { player.leave(); };\n const fans = fans.map(find);\n open();\n}\nClub.prototype.sign = function () { join(); };";
        assert_eq!(functions(club), ["Club() open"]);
    }

    #[test]
    fn the_members_of_a_component_run_by_themselves() {
        let text = "export default { data() { return { size: 4 }; }, props: ['club'], computed: { all() { return list(); }, one: { get() { return first(); } } }, \
                    methods: { save() { this.sell(); }, load: async () => fetchClubs(), size: 4 }, watch: { club() { rise(); }, 'club.name': { handler() { rename(); } } }, created() { start(); }, other() {} };";
        assert_eq!(
            functions(text),
            ["data() ", "all(computed) list", "save() this.sell", "load() fetchClubs", "club(watch) rise", "<watch@1>(watch) rename", "created() start",]
        );
    }

    #[test]
    fn the_actions_of_a_store_are_named_by_their_section() {
        let text = "const league = createStore({ state: {}, actions: { async load() { fetchClubs(); }, sell: () => drop(), size: 4 }, mutations: () => ({ [SIGN](state) { leave(); } }) });";
        assert_eq!(functions(text), ["actions.load() fetchClubs", "actions.sell() drop", "mutations.[SIGN]() leave", "league() "]);
        assert_eq!(functions("const useClubs = defineStore('clubs', { actions: { load() { fetchClubs(); } } });"), ["useClubs() "]);
    }

    #[test]
    fn a_namespace_owns_its_functions() {
        let text = "namespace Pitch { export function mow() { cut(); } const roll = () => press(); let size = 4; export namespace Turf { export const wet = function () { pour(); }; } }";
        with_grammar(Grammar::TypeScript, text, |index| {
            let functions = extract_functions(index);
            let shown: Vec<_> = functions.iter().map(|function| (&*function.name, function.is_exported, function.calls.len())).collect();
            assert_eq!(shown, [("Pitch.mow", true, 1), ("Pitch.roll", false, 1), ("Pitch.Turf.wet", true, 1)]);
        });
    }

    #[test]
    fn an_object_in_a_call_gives_the_variable_its_functions() {
        assert_eq!(
            functions("export const useClubs = create((set) => ({ size: 4, async load() { fetchClubs(); }, fans: { sing: () => shout() }, actions: { no() { drop(); } } }));"),
            ["useClubs.load() fetchClubs", "useClubs.fans.sing() shout"]
        );
        assert!(functions("const kit = computed({ get() { return wash(); } });").iter().all(|shown| !shown.starts_with("kit.")));
    }

    #[test]
    fn an_inner_function_sees_what_the_outer_one_binds() {
        let text =
            "function open(club: Club, fan: Fan, { a }: Bag) { const car: Car = find(); server.addService(ClubService.service, { save(fan) { club.save(); car.park(); } }); }";
        with_grammar(Grammar::TypeScript, text, |index| {
            let functions = extract_functions(index);
            let inner = functions.iter().find(|function| function.name == "addService.save").expect("the handler is a function");
            assert_eq!(inner.local_types.iter().map(|local| (&*local.name, &*local.of)).collect::<Vec<_>>(), [("club", "Club"), ("car", "Car")]);
        });
    }

    #[test]
    fn what_a_module_of_angularjs_registers_is_a_class() {
        let text = "angular.module('league').service('ClubService', function ($http) { this.load = function () { return $http.get('/clubs'); }; });\n\
                    angular.module('league').controller('ClubController', ['ClubService', function (clubs) { var vm = this; vm.save = function () { clubs.load(); }; }]);";
        with_tree(text, |index| {
            let shown = |class: &Class| {
                assert!(class.registered && class.is_exported);
                let methods = class.methods.iter().map(|method| {
                    let types = method.local_types.iter().map(|local| format!("{}:{}", local.name, local.of)).collect::<Vec<_>>();
                    format!("{}[{}]", method.name, types.join(","))
                });
                format!("{}@{} {}", class.name, class.line, methods.collect::<Vec<_>>().join(" "))
            };
            assert_eq!(extract_classes(index).iter().map(shown).collect::<Vec<_>>(), ["ClubService@1 load[]", "ClubController@2 save[clubs:ClubService]"]);
        });
    }
}
