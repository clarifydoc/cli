use super::*;
use crate::records::Call;
use crate::shared::node_helpers::param_names;
use crate::testkit::{at, first, json_of, with_tree};

/// Asks for the addresses of the last function of a text, and what else they say.
fn with_found<R>(text: &str, ask: impl FnOnce(&[Text], UrlTemplateRecord) -> R) -> R {
    with_tree(text, |index| {
        let k = kinds();
        let functions = index.of_kinds(&[k.arrow_function, k.function_declaration, k.method_definition]);
        let function = functions.last().copied().expect("there is a function");
        let names: Names = param_names(index, function).into_iter().collect();
        let mut found = UrlTemplateFound::default();
        let templates = extract_url_templates(index, function.child(fields().body), &names, Some(&mut found));
        ask(&templates.clone(), url_template_record(templates, found))
    })
}

fn addresses(text: &str) -> Vec<String> {
    with_found(text, |found, _| found.iter().map(|text| text.to_string()).collect())
}

#[test]
fn an_address_has_its_parameters_and_loses_its_base() {
    assert_eq!(addresses("(club) => `/clubs/${club}/players`"), ["/clubs/{club}/players"]);
    assert_eq!(addresses("(club) => 'HTTP://league.example:80' + '/clubs/' + club"), ["/clubs/{club}"]);
    assert_eq!(addresses("(club) => store.state.config.API_URL + '/clubs/' + club"), ["/clubs/{club}"]);
    assert_eq!(addresses("(club) => window.location + '/clubs'"), ["/clubs"]);
    assert_eq!(addresses("(club) => settings.API + '/clubs'"), ["${settings.API}/clubs"]);
    assert_eq!(addresses("(club) => this. base + '/clubs'"), ["${this.base}/clubs"]);
    assert_eq!(addresses("(club) => { const base = '/clubs/'; const all = base + club; return all; }"), ["/clubs/{club}"]);
    // A name, a number and nothing at all are no address.
    assert!(addresses("(club) => club").is_empty() && addresses("(club) => { return; }").is_empty() && addresses("(club) => { club(); }").is_empty());
    // What the caller hands in goes on.
    assert_eq!(addresses("(path) => `${path}players`"), ["{path}players"]);
}

#[test]
fn each_branch_has_an_address() {
    assert_eq!(addresses("(isStaff, club) => isStaff ? '/staff/' + club : ('/clubs/' + club)"), ["/staff/{club}", "/clubs/{club}"]);
    let nested = "function of(club) { if (club) { return '/a'; } else if (club.open) return '/b'; else { return '/c'; } return '/a'; }";
    assert_eq!(addresses(nested), ["/a", "/b", "/c"]);
    // A loop and a `try` are none, and neither is what stands under five conditions.
    assert!(addresses("(club) => { for (const one of club) return '/a'; try { return '/b'; } catch { return '/c'; } }").is_empty());
    let deep = |depth: usize| format!("(club) => {{ {} return '/deep'; }}", "if (club) ".repeat(depth) + "{ return '/a'; }");
    assert_eq!((addresses(&deep(4)).len(), addresses(&deep(5)).len()), (2, 1));
    let many = "(club) => { switch (club) { case 1: return '/1'; case 2: return '/2'; case 3: return '/3'; case 4: return '/4'; case 5: return '/5'; case 6: return '/6'; case 7: return '/7'; } }";
    assert_eq!(addresses(many).len(), MAX_URL_TEMPLATES);
}

#[test]
fn a_part_is_added_under_its_condition() {
    assert_eq!(
        addresses("(club, open) => { let url = '/clubs/'; if (!!club) url += club; if (undefined !== open) { url += '/open'; } return url; }"),
        ["/clubs/", "/clubs/{club}", "/clubs//open", "/clubs/{club}/open"]
    );
    // The same parameter is one condition, and two conditions on something else are two.
    assert_eq!(addresses("(club) => { let url = '/'; if (club !== null) url += 'a'; if ((club)) url += 'b'; return url; }"), ["/", "/ab"]);
    assert_eq!(addresses("(club) => { let url = '/'; if (club.a) url += 'a'; if (club . a) url += 'b'; if (club.c) url += 'c'; return url; }").len(), 4);
    // At most one arm of a `switch` holds.
    let arms = "(kind) => { let url = '/'; url += 'x'; switch (kind) { case 1: url += '1'; break; default: url += '2'; } return url; }";
    assert_eq!(addresses(arms), ["/x", "/x1", "/x2"]);
    // A parameter begins with what the caller hands in.
    assert_eq!(addresses("(path) => { path += '/players'; return path; }"), ["{path}/players"]);
}

#[test]
fn a_value_is_built_on_the_one_before() {
    let scoped =
        "class Api { of(isOpen, club) { let url = this.version; if (isOpen) url = `/open${url}`; if (club) url = `${url}/clubs/${club}`; return url; } }";
    assert_eq!(addresses(scoped), ["${this.version}", "/open${this.version}", "${this.version}/clubs/{club}", "/open${this.version}/clubs/{club}"]);
    let given = "(kind) => { let last; if (kind) last = '/a'; else last = kind.open ? '/b' : '/c'; return `/clubs${last}`; }";
    assert_eq!(addresses(given), ["/clubs/a", "/clubs/b", "/clubs/c"]);
    // A member of the same name is another one.
    assert_eq!(addresses("(kind) => { let last; last = '/a'; return `/clubs/${kind.last}`; }"), ["/clubs/${kind.last}"]);
    // A name with a `$` is read as a pattern, in which that is the end of the text: only the second value is built on the first.
    assert_eq!(addresses("(club) => { let url$ = '/a'; url$ = '/b' + url$; return url$; }"), ["/a"]);
    assert_eq!(addresses("(club) => { let url$ = '/a'; url$ = url$ + my.url; return url$; }"), ["/a${my.url}"]);
}

#[test]
fn a_value_that_grows_with_every_step_ends() {
    let doubled = ["(club) => { let url = '/a'; ", &"url = url + url; ".repeat(40), "return url; }"].concat();
    // The text stands too deep to be read.
    assert!(addresses(&doubled).is_empty());
    let long = ["(club) => { let url = '/a'; ", &"url = url + '/b'; ".repeat(20_000), "return url; }"].concat();
    assert_eq!(addresses(&long), [["{}{}", &"/b".repeat(16)].concat()]);
    let sum = ["(club) => this.base()", &" + '/b'".repeat(20_000)].concat();
    with_found(&sum, |_, record| assert_eq!(record.url_template_base.as_deref(), Some("this.base()")));
}

#[test]
fn a_path_that_is_handed_in_is_the_address() {
    assert_eq!(addresses("async (path) => (await hostOf()) + path"), ["{path}"]);
    assert_eq!(addresses("async (path, page) => `${await hostOf()}${path}?page=${page}`"), ["{path}"]);
    assert!(addresses("async (club) => (await hostOf()) + club").is_empty());
    assert_eq!(addresses("(path) => LEAGUE_API + path"), ["${LEAGUE_API}{path}"]);
    assert_eq!(addresses("const base = '/api'; (path) => base + path"), ["${base}{path}"]);
    assert!(addresses("let base = '/api'; (path) => base + path").is_empty());
    let host = |fallback: &str| {
        format!("export const host = process.env.CLUB_HOST\n ?? {fallback}; (path, page) => {{ let url = host + path; if (page) url = `${{url}}?${{page}}`; return url; }}")
    };
    assert_eq!(addresses(&host("'https://club.example'")), ["{path}"]);
    assert!(addresses(&host("'https://club.example/v1'")).is_empty());
    // A condition that replaces the path leaves none.
    let replaced = "const host = import.meta.env.HOST || 'http://club.example/'; (path) => { let url = host + path; if (path) url = other; return url; }";
    assert!(addresses(replaced).is_empty());
}

#[test]
fn a_method_or_an_url_gives_the_address() {
    assert_eq!(addresses("class Api { of(id) { return new URL(this.addressOf(id)); } }"), [""; 0]);
    let made =
        |returned: &str| format!("class Api {{ of(id) {{ const url = new URL(this.addressOf(id, 'photo', 1, true)); url.add(1); return {returned}; }} }}");
    for returned in ["url.href", "url.toString()", "String(url)"] {
        assert_eq!(addresses(&made(returned)), ["${this.addressOf({id}, 'photo', 1, true)}"], "{returned}");
    }
    assert!(addresses(&made("url.search")).is_empty());
    assert_eq!(addresses("(id) => { const url = new URL(`/clubs/${id}`); return url.href; }"), ["/clubs/{id}"]);
    assert_eq!(addresses("(id) => addressOf(`/clubs/${id}`, 1)"), ["/clubs/{id}"]);
    assert!(addresses("(id) => Fetch(`/clubs/${id}`, 1)").is_empty() && addresses("(id) => addressOf(id)").is_empty());
}

#[test]
fn a_function_says_more_than_its_address() {
    let base = |text: &str| with_found(text, |_, record| record.url_template_base.map(Text::into_owned));
    assert_eq!(base("class Api { of(id) { return `${await this.base()}/clubs/${id}`; } }").as_deref(), Some("this.base()"));
    assert_eq!(base("class Api { of(id) { const url = this.base() + '/clubs/' + id; return url; } }").as_deref(), Some("this.base()"));
    assert_eq!(base("class Api { of(id) { return `/${this.base()}/clubs`; } }"), None);
    with_found("(id) => ({ 'url': `/clubs/${id}`, params: 1 })", |_, record| {
        assert_eq!(record.request_descriptor.as_ref().map(json_of).as_deref(), Some(r#"{"key":"url","urlTemplates":["/clubs/{id}"]}"#));
        assert!(record.url_template.is_none());
    });
    with_found("(page) => { return (pages[page]); }", |_, record| {
        assert_eq!(record.returns_entry_of.as_ref().map(json_of).as_deref(), Some(r#"{"table":"pages","param":"page"}"#));
        assert!(record.url_template.is_none());
    });
    with_found("(isOpen) => isOpen ? '/a' : '/b'", |_, record| {
        assert_eq!((record.url_template.as_deref(), record.url_template_alternatives.len()), (Some("/a"), 1));
    });
    // Two objects with different keys are none.
    with_found("(id) => { if (id) return { url: '/a' }; return { path: '/b' }; }", |_, record| assert!(record.request_descriptor.is_none()));
}

#[test]
fn a_method_only_returns_a_part_of_a_path() {
    let part = |text: &str| with_tree(text, |index| returned_segment(index.of(kinds().statement_block).next()).map(Text::into_owned));
    assert_eq!(part("() => { /* here */ return 'clubs/photos-all'; }").as_deref(), Some("clubs/photos-all"));
    assert_eq!((part("() => { return 'Clubs'; }"), part("() => { open(); return 'clubs'; }"), part("() => { return clubs; }")), (None, None, None));
}

#[test]
fn a_statement_has_arms() {
    let arms = |text: &str| {
        with_tree(text, |index| {
            let statement = index.tree.root().named_child(0).expect("there is a statement");
            arms_of(statement).map(|arms| arms.into_iter().map(|arm| arm.len()).collect::<Vec<_>>())
        })
    };
    assert_eq!(arms("if (a) { /* first */ b(); c(); } else if (d) e(); else { }"), Some(vec![2, 1, 0]));
    assert_eq!((arms("if (a) b(); else if (c) d();"), arms("while (a) b();")), (None, None));
    assert_eq!(arms("switch (a) { case 1: case 2: b(); break; default: c(); }"), Some(vec![1, 1]));
    assert_eq!((arms("switch (a) { case 1: b(); default: c(); }"), arms("switch (a) { case 1: b(); break; }")), (None, None));
}

#[test]
fn a_name_holds_in_a_block() {
    let block = |text: &str| {
        with_tree(text, |index| {
            let declaration = index.of_kinds(&[kinds().lexical_declaration, kinds().variable_declaration]).last().copied();
            block_scope_of(declaration.expect("there is one")).map(|lines| (lines.line, lines.end_line))
        })
    };
    assert_eq!(block("if (a) {\n let b = 1;\n}"), Some((1, 3)));
    assert_eq!((block("if (a) { var b = 1; }"), block("function of() { let b = 1; }"), block("let b = 1;")), (None, None, None));
}

#[test]
fn an_object_holds_instances_by_path() {
    let text = "const league = { clubs: { 'seats': new SeatPlan(), 'no-name': new Gate(), small: new gate() } };
        function createGarage(http) { return ({ cars: new Fleet.Cars(http) }); }
        export const garage = createGarage(axios);
        const createClub = () => { if (a) return {}; return { staff: new Staff() }; };
        const club = createClub(), far = { a: { b: { c: { d: new Deep() } } } };";
    with_tree(text, |index| {
        let found: Vec<String> = object_path_types(index).iter().map(|local| format!("{} {}", local.name, local.of)).collect();
        assert_eq!(found, ["league.clubs.seats SeatPlan", "garage.cars Fleet.Cars", "club.staff Staff", "far.a.b.c.d Deep"]);
    });
}

#[test]
fn a_type_parameter_stands_for_its_bound() {
    let text = "class Squad<Of extends Club, Any, Both extends A | B> { first: Of; all<Of extends Car>(car: Of) { return (one: Any) => one; } }";
    with_tree(text, |index| {
        let bound = |from: &str, name: &str| type_parameter_bound(index, at(index, from), Some(name)).map(Text::into_owned).unwrap_or_default();
        assert_eq!((bound("first", "Of"), bound("one", "Of")), ("Club".to_string(), "Car".to_string()));
        assert_eq!((bound("one", "Any"), bound("one", "Both"), bound("one", "Of[]")), ("Any".to_string(), "Both".to_string(), "Of[]".to_string()));
        assert_eq!(type_parameter_bound(index, at(index, "first"), None), None);
    });
    assert_eq!((bare_type_name("Repository<Club<1>>"), bare_type_name(" Club ")), ("Repository".into(), "Club".into()));
}

#[test]
fn a_member_has_its_marks() {
    let text = "class Car { @Input() @Expose({\n name: 'x' }) wheels?: Wheel; }
        interface Kit<Of> { kick: ((ball: Ball) => void); name: string; }
        type Named<Of> = { [Key in keyof Of]: Of };";
    with_tree(text, |index| {
        let field = first(index, kinds().public_field_definition);
        assert_eq!(child_decorators(field), ["Input()", "Expose({ name: 'x' })"]);
        assert!(has_optional_marker(field) && !has_optional_marker(first(index, kinds().class_declaration)));
        let of = |name: &str| at(index, name).parent().and_then(function_type_of).map(Node::text);
        assert_eq!((of("kick"), of("name")), (Some("(ball: Ball) => void"), None));
        let names = |kind| interface_info(index, Class::default(), first(index, kind)).type_parameter_names;
        assert_eq!(names(kinds().interface_declaration), ["Of"]);
        assert_eq!(names(kinds().type_alias_declaration), ["Of", "Key"]);
        assert_eq!(span_columns(index, field), (12, 28));
    });
}

#[test]
fn a_handler_reads_its_request() {
    with_tree("(req) => { find(req.query.club); }", |index| {
        let read =
            |name: &'static str| request_access_of(&[Param { name: name.into(), ..Param::default() }], Some(first(index, kinds().statement_block))).len();
        assert_eq!((read("req"), read("ctx"), read("club")), (1, 0, 0));
        assert!(request_access_of(&[], None).is_empty());
    });
}

#[test]
fn an_object_has_the_options_of_a_component() {
    let options = |text: &str| {
        with_tree(text, |index| {
            let value = first(index, kinds().variable_declarator).child(fields().value).expect("there is a value");
            vue_component_options(value).is_some()
        })
    };
    assert!(
        options("const page = { name: 'x', data() {} }")
            && options("const page = Vue.extend({ 'props': [] })")
            && options("const page = defineComponent({ computed: 1 })")
    );
    assert!(
        !options("const page = { load() {}, [data]: 1 }")
            && !options("const page = createPage({ data() {} })")
            && !options("const page = defineComponent(setup)")
    );
}

#[test]
fn a_key_names_its_action() {
    with_tree("const all = { load: 1, 'save': 2, 'no-name': 3, [ACTIONS.LOAD]: 4, [nameOf()]: 5 }", |index| {
        let keys = || index.of(kinds().pair).map(|pair| pair.child(fields().key));
        let own: Vec<_> = keys().map(|key| object_key_name(key).unwrap_or_default()).collect();
        assert_eq!(own, ["load", "save", "", "", ""]);
        let actions: Vec<_> = keys().map(|key| action_key_name(key).unwrap_or_default()).collect();
        assert_eq!(actions, ["load", "save", "", "[ACTIONS.LOAD]", ""]);
    });
}

#[test]
fn a_store_has_a_class_of_its_own() {
    let text = "const useClubStore = defineStore('club', { state: () => ({ open: 1 }), late: { state() { of(); return (kept); } } });
        const carStore = defineStore('car', () => {}), Garage = defineStore({ state: { a: 1 } }), none = defineStore('x'), other = define({});";
    with_tree(text, |index| {
        let stores: Vec<PiniaStore> = index.of(kinds().variable_declarator).filter_map(|declarator| pinia_store_of(index, declarator)).collect();
        let said: Vec<_> = stores.iter().map(|store| (store.binding, &*store.class_name, store.options.is_some(), store.setup.is_some())).collect();
        assert_eq!(said, [("useClubStore", "ClubStore", true, false), ("carStore", "CarStore", false, true), ("Garage", "GarageInstance", true, false)]);
        let states = index.of_kinds(&[kinds().pair, kinds().method_definition]).into_iter().filter(|member| member.text().starts_with("state"));
        let objects: Vec<_> = states.map(|member| pinia_state_object(member).map(Node::text)).collect();
        assert_eq!(objects, [Some("{ open: 1 }"), None, Some("{ a: 1 }")]);
    });
    // A letter of two UTF-16 units stays as it is.
    with_tree("const éStore = defineStore({ state: 1 }), 𐐨store = defineStore({ state: 1 });", |index| {
        let names: Vec<_> = index
            .of(kinds().variable_declarator)
            .filter_map(|declarator| pinia_store_of(index, declarator))
            .map(|store| store.class_name.to_string())
            .collect();
        assert_eq!(names, ["ÉStore", "𐐨storeInstance"]);
    });
}

#[test]
fn what_a_class_holds_is_no_function_beside_it() {
    let function = |name: &'static str, line: u32| {
        let mut function = Function { name: name.into(), line, ..Function::default() };
        for line in [line, line + 1, line + 2] {
            function.calls.push(Call { name: "kick".into(), line, ..Call::default() });
        }
        function.calls.hold(Call { name: "players.unshift".into(), line, ..Call::default() });
        function
    };
    let class = Class { name: "Club".into(), line: 1, ..Class::default() };
    let classes = [PrototypeClass { class, prototype_lines: vec![5], own_spans: vec![(2, 2)] }];
    let functions = vec![function("Club", 1), function("Club.open", 5), function("Club.close", 9), function("Car.open", 5)];
    let left = without_prototype_members(functions, &classes);
    let left: Vec<_> = left.iter().map(|function| (&*function.name, function.calls.len(), function.calls.held().count())).collect();
    assert_eq!(left, [("Club", 2, 0), ("Club.close", 3, 1), ("Car.open", 3, 1)]);
}
