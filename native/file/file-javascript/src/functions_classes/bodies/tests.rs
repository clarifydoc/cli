//! Tests of what a body says.

use super::*;
use crate::destructured_params::param_name_set;
use crate::testkit::{at, first, with_grammar, with_tree};
use crate::Grammar;

fn written(local: &Local) -> String {
    let mut out = format!("{}: {}", local.name, local.of);
    let mut add = |name: &str, value: Option<&str>| {
        if let Some(value) = value {
            out += &format!(" {name}={value}");
        }
    };
    add("token", local.qualifier.as_deref());
    add("alias", local.alias_of.as_deref());
    add("from", local.from.as_deref());
    add("key", local.key.as_deref());
    for (name, is_set) in [("awaited", local.awaited), ("element", local.element), ("member", local.member), ("destructured", local.destructured)] {
        add(name, is_set.then_some("1"));
    }
    out
}

/// The types that the body of `function play(…)` states, with parameters of these names and types.
fn types_in(text: &str, params: &[(&str, &str)]) -> Vec<String> {
    with_tree(text, |index| {
        let params: Vec<Param> =
            params.iter().map(|(name, of)| Param { name: name.to_string().into(), of: Some(of.to_string().into()), ..Param::default() }).collect();
        let play = index.of(kinds().function_declaration).find(|function| function.text_of(fields().name) == Some("play")).expect("there is one");
        scan_body(index, play.child(fields().body), &param_name_set(&params), &params, None).local_types.iter().map(written).collect()
    })
}

fn types(body: &str) -> Vec<String> {
    types_in(&format!("function play() {{\n{body}\n}}"), &[])
}

const NONE: [&str; 0] = [];

#[test]
fn a_name_has_the_type_on_which_its_bindings_agree() {
    assert_eq!(types("const kit = new Kit(); let car = build() as Car"), ["kit: Kit", "car: Car"]);
    assert_eq!(types("{ const club = new Club() } { const club = new Club() }"), ["club: Club"]);
    assert_eq!(types("{ const club = new Club() } { const club = new Kit() }"), NONE);
    assert_eq!(types("const club = new Club(); try {} catch (club) {}"), NONE);
    assert_eq!(types("const club = new Club(); for (const club of read) {}"), NONE);
    assert_eq!(types("const club = new Club(); run((club) => 1)"), NONE);
    assert_eq!(types("const club = new Club(); run({ go(club) {} })"), NONE);
    assert_eq!(types("const seen = new Set(); const out: string[] = []"), NONE);
    assert_eq!(types_in("function play(club) { const club = new Club() }", &[("club", "")]), NONE);
}

#[test]
fn a_name_that_is_written_again_has_no_type_of_its_value() {
    assert_eq!(types("let club = new Club(); club = other"), NONE);
    assert_eq!(types("let club = new Club(); club++"), NONE);
    assert_eq!(types("let club = new Club(); [club] = pair"), NONE);
    assert_eq!(types("let club = new Club(); ({ club } = pair)"), NONE);
    assert_eq!(types("let club = new Club(); club ??= other"), NONE);
}

#[test]
fn functions_and_classes_in_a_body_are_read_for_themselves() {
    assert_eq!(types("function other() { const club = new Club() } class Kit { go() { const car = new Car() } }"), NONE);
    assert_eq!(types("run(() => { const club = new Club() }); const held = () => { const car = new Car() }"), ["club: Club"]);
    // Two classes of a name that a line does not tell apart are no type.
    let two = "function a() { class Kit {} class Kit {} }";
    assert_eq!(types_in(&format!("{two}\nfunction play() {{\n class Kit {{}}\n const kit = new Kit(); const car = new Car() }}"), &[]), ["car: Car"]);
    assert_eq!(types("class Kit {}\nconst kit = new Kit()"), ["kit: Kit"]);
}

#[test]
fn an_alias_has_the_type_of_the_name_at_its_place() {
    assert_eq!(types("const one = two"), ["one:  alias=two"]);
    assert_eq!(types("let p = new Club(); const q = p; p = new Kit()"), ["q: Club"]);
    assert_eq!(types("let p = new Club(); p = new Kit(); const q = p"), ["q: Kit"]);
    assert_eq!(types("let p = new Club(); if (x) { p = new Kit() } const q = p"), NONE);
    assert_eq!(types("let p = new Club(); while (x) { const q = p; p = new Kit() }"), NONE);
    assert_eq!(types("let p = new Club(); do { const q = p; p = new Kit() } while (x)"), NONE);
    assert_eq!(types("let p = new Club(); run(() => { const q = p }); p = new Kit()"), NONE);
    assert_eq!(types("let p = new Club(); for (p of all) {} const q = p; p = new Kit()"), NONE);
    assert_eq!(types("const q = p; let p = new Club(); p = new Kit()"), NONE);
    assert_eq!(types_in("function play(p) { const q = p; p = new Kit() }", &[("p", "")]), ["q:  alias=p"]);
    assert_eq!(types_in("function play(p) { p = new Kit(); const q = p }", &[("p", "")]), ["q: Kit"]);
    assert_eq!(types("const a = undefined; const b = NaN; const c = c"), NONE);
}

#[test]
fn a_list_types_what_it_gives_one_by_one() {
    let lists = |body: &str| types_in(&format!("function play(clubs, byId) {{ {body} }}"), &[("clubs", "Club[]"), ("byId", "Map<string, Club>")]);
    assert_eq!(lists("for (const club of clubs) {}"), ["club: Club"]);
    assert_eq!(lists("for (const at in clubs) {}"), NONE);
    assert_eq!(lists("for (const [id, club] of byId) {}"), ["club: Club"]);
    assert_eq!(
        lists("for (const [id, club] of byId.entries()) {} for (const other of byId.values()) {} for (const key of byId.keys()) {}"),
        ["club: Club", "other: Club"]
    );
    assert_eq!(lists("for (const pair of byId) {}"), NONE);
    assert_eq!(lists("clubs.forEach((club, at) => 1); clubs.filter(Boolean).map(other => 1)"), ["club: Club", "other: Club"]);
    assert_eq!(lists("clubs.sort((a, b) => 1)"), ["a: Club", "b: Club"]);
    assert_eq!(lists("byId.forEach((club, key) => 1); byId.map((none) => 1)"), ["club: Club"]);
    assert_eq!(lists("const { clubs } = x; clubs.forEach(({ name }) => 1)"), NONE);
    assert_eq!(lists("let all: Kit[]; for (const kit of all) {}"), ["kit: Kit"]);
    assert_eq!(
        lists("this.kits.forEach((kit) => 1); for (const car of this.garage.cars) {}"),
        ["kit:  from=this.kits element=1", "car:  from=this.garage.cars element=1"]
    );
}

#[test]
fn a_constant_list_types_its_elements() {
    let text = |body: &str| format!("const kinds = [{{ kind: 'league' }}, {{ kind: 'cup' }}]\nfunction play() {{ {body} }}");
    let of = |body: &str| types_in(&text(body), &[]);
    assert_eq!(of("for (const one of kinds) {}"), ["one: { kind: \"league\" | \"cup\" }"]);
    // The body has a list of its own of this name, or something else.
    assert_eq!(of("const kinds = [{ kind: 'a' }]; kinds.map((one) => 1)"), ["one: { kind: \"a\" }", "kinds: "]);
    assert_eq!(of("const { kinds = y } = x; kinds.map((one) => 1)"), ["kinds: "]);
    assert_eq!(of("const own = [{ kind: 'a' }]; own.push(b); own.map((one) => 1)"), NONE);
    assert_eq!(of("let own = [{ kind: 'a' }]; own.map((one) => 1)"), NONE);
}

#[test]
fn the_elements_of_a_list_have_the_keys_that_all_of_them_state() {
    let of = |text: &str| with_tree(text, |index| literal_element_type(at(index, text.trim_end_matches(';'))));
    assert_eq!(of("[{ a: 'x', b: 'y' }, { b: 'z', a: 'x' }];").as_deref(), Some("{ a: \"x\"; b: \"y\" | \"z\" }"));
    for none in [
        "[];",
        "[{ a: 1 }];",
        "[{ a: 'x', a: 'x' }];",
        "[{ ...b, a: 'x' }];",
        "[{ a: 'x' }, b];",
        "[{ a: 'x' }, { b: 'x' }];",
        "[{ a: '' }];",
        "[{ 'a': 'x' }];",
    ] {
        assert_eq!(of(none), None, "{none}");
    }
    assert!(of(&format!("[{}];", ["{ a: 'x' }"; 16].join(", "))).is_some() && of(&format!("[{}];", ["{ a: 'x' }"; 17].join(", "))).is_none());
}

#[test]
fn a_member_that_a_pattern_takes_is_read_off_the_value() {
    assert_eq!(
        types("const { coach, kit: k, name } = club; coach.run(); k?.wash(); use(name)"),
        ["coach:  from=club.coach member=1", "k:  from=club.kit member=1"]
    );
    assert_eq!(types("const { coach } = this.club; x.coach.run()"), NONE);
    assert_eq!(types("const { coach } = await club; coach.run()"), NONE);
    assert_eq!(types("const { coach = other, ...rest } = club; coach.run(); rest.run()"), NONE);
    // A name that is not written yet.
    assert_eq!(types_in("export function play(req: Req) { const { season: } = req.query; go([...req]); }", &[("req", "Req")]), NONE);
}

#[test]
fn a_body_calls_what_it_hands_over_and_loads() {
    let calls = |body: &str| {
        with_tree(&format!("function play() {{ {body} }}"), |index| {
            let scanned = scan_body(index, Some(first(index, kinds().statement_block)), &Names::default(), &[], None);
            scanned.extra_calls.iter().map(|call| format!("{} {:?} {}", call.name, call.kind, call.target.as_deref().unwrap_or("-"))).collect::<Vec<_>>()
        })
    };
    assert_eq!(calls("useMutation({ mutationFn: service\n.update, other: service.no })"), ["service.update Internal -"]);
    assert_eq!(calls("useMutation({ mutationFn: make(), queryFn: () => 1 })"), NONE);
    assert_eq!(calls("load(() => import('./Club.vue')); load(() => import('./Club.vue')); load(() => import('vue'))"), ["default CrossFile ./Club.vue"]);
    assert_eq!(calls("function other() { return import('./Club.vue') }"), NONE);
    assert_eq!(calls("require('./rules').promote(); require('./rules').promote(); require('vue').ref()"), ["promote CrossFile ./rules"]);
}

#[test]
fn a_body_says_what_it_returns() {
    let returned = |body: &str| {
        with_tree(&format!("function play() {body}"), |index| {
            let scanned = scan_body(index, Some(first(index, kinds().statement_block)), &Names::default(), &[], None);
            (scanned.returned_spreads.join(","), scanned.returned_from.map(|from| from.join(",")))
        })
    };
    let some = |spreads: &str, from: Option<&str>| (spreads.to_string(), from.map(str::to_string));
    assert_eq!(returned("{ return { ...crud, ...crud, ...other.x, go } }"), some("crud", None));
    assert_eq!(returned("{ if (a) return this; return (b ? club : new Kit(1))! }"), some("", Some("this,club,new Kit()")));
    assert_eq!(returned("{ run(() => { return { ...crud } }) }"), some("", Some("")));
    assert_eq!(returned("{ if (a) return club; return 1 }"), some("", None));
    assert_eq!(returned("{ return undefined }"), some("", None));
    with_tree("const play = () => ({ ...crud })", |index| {
        let body = first(index, kinds().parenthesized_expression);
        assert_eq!(scan_body(index, Some(body), &Names::default(), &[], None).returned_spreads, ["crud"]);
        assert_eq!(scan_body(index, None, &Names::default(), &[], None).returned_from, None);
    });
}

#[test]
fn what_the_skip_names_is_not_read() {
    with_tree("function play() { const club = new Club(); if (x) { const kit = new Kit() } }", |index| {
        let skip = |node: Node| node.is(kinds().if_statement);
        let body = Some(first(index, kinds().statement_block));
        let scanned = scan_body(index, body, &Names::default(), &[], Some(&skip));
        assert_eq!(scanned.local_types.iter().map(written).collect::<Vec<_>>(), ["club: Club"]);
    });
}

#[test]
fn a_finished_body_has_the_types_of_what_its_parameters_take_apart() {
    with_tree("function play({ table }: { table: Table }, ports: { repo: ClubRepo }) { const club = new Club(); return this }", |index| {
        let param = |name: &'static str, of: &'static str| Param { name: name.into(), of: Some(of.into()), ..Param::default() };
        let params = [param("{ table }", "{ table: Table }"), param("ports", "{ repo: ClubRepo }")];
        let body = finish_body(index, Calls::default(), Some(first(index, kinds().statement_block)), &param_name_set(&params), &params, None);
        assert_eq!(body.local_types.iter().map(written).collect::<Vec<_>>(), ["club: Club", "table: Table", "ports.repo: ClubRepo"]);
        assert_eq!(body.returned_from, ["this"]);
        assert!(body.returned_members.is_none() && body.returned_listed.is_none() && body.calls.is_empty());
    });
}

#[test]
fn a_deep_body_and_a_long_chain_are_read() {
    let deep = format!("{}const club = new Club(){}", "{".repeat(3_000), "}".repeat(3_000));
    assert_eq!(types(&deep), ["club: Club"]);
    assert_eq!(types(&format!("const club = new Club(); {}x.map((club) => 1)", "x.".repeat(20_000))), NONE);
}

#[test]
fn the_top_of_a_file_states_lists_texts_and_types() {
    let text = "class Club {}\nconst path = 'users', at = 1\nexport const kinds = [{ kind: 'a' }]\nlet open = [{ kind: 'a' }]\n\
        const typed: Kit[] = [{ kind: 'a' }], full = [{ kind: 'a' }]\nfull.push(x)\nvar car = new Car()\nfunction go() { const inner = new Kit() }";
    with_tree(text, |index| {
        assert_eq!(index.module_strings().get("path").map(|value| value.to_string()).as_deref(), Some("users"));
        assert!(!index.module_strings().contains_key("at"));
        let lists = index.module_collections();
        assert!(lists.contains_key("kinds") && ["open", "typed", "full"].iter().all(|name| !lists.contains_key(*name)));
        assert_eq!(*index.module_typed(), ["kinds", "open", "typed", "full", "car"]);
        assert!(index.declared_names().contains("inner") && index.declared_names().contains("go") && !index.declared_names().contains("Club"));
    });
}

#[test]
fn classes_of_a_name_are_told_apart_by_their_lines() {
    let of = |text: &str| with_tree(text, |index| index.local_classes().get("Kit").copied());
    assert_eq!(of("function a() {\n class Kit {}\n}"), Some(true));
    assert_eq!(of("function a() { class Kit {} }"), Some(true));
    assert_eq!(of("function a() {\n class Kit {}\n}\nfunction b() {\n class Kit {}\n}"), Some(true));
    assert_eq!(of("function a() {\n class Kit {}\n}\nfunction b() { class Kit {} }"), Some(false));
    assert_eq!(of("function a() {\n class Kit {}\n}\n{\n class Kit {}\n}"), Some(false));
    assert_eq!(of("class Kit {}"), None);
}

#[test]
fn a_function_that_only_works_out_values_is_computed() {
    let of = |body: &str| with_tree(&format!("function play() {body}"), |index| composable_getter_of(index, Some(first(index, kinds().statement_block))));
    assert_eq!(of("{ const a = ref(1); return computed(() => load(a)) }"), Some("computed"));
    assert_eq!(of("{ load(); return computed(() => 1) }"), None);
    assert_eq!(of("{ return ref(computed) }"), None);
}

#[test]
fn a_member_is_read_or_written_like_a_field() {
    with_tree("class Club { get size() { return 1 } set size(v) {} go() {} }", |index| {
        let of: Vec<_> = index.of(kinds().method_definition).map(accessor_of).collect();
        assert_eq!(of, [Some("get"), Some("set"), None]);
    });
}

#[test]
fn members_of_data_type_those_of_the_component() {
    let member = |name: &'static str| Function { name: name.into(), ..Function::default() };
    let row = |key: &'static str, kind, from: Option<&'static str>| Returned { key: key.into(), local: None, kind, from: from.map(Text::from) };
    let mut data = member("data");
    data.returned_members = Some(vec![row("club", "value", Some("new Club()")), row("kit", "value", None), row("car", "open", Some("x"))]);
    let mut known = member("known");
    known.local_types.push(Local { name: "this.club".into(), of: "Own".into(), ..Local::default() });
    let mut all = [data, member("go"), known];
    type_data_members(&mut all);
    let of = |at: usize| all[at].local_types.iter().map(written).collect::<Vec<_>>();
    assert_eq!((of(0), of(1), of(2)), (vec![], vec!["this.club:  from=new Club()".to_string()], vec!["this.club: Own".to_string()]));
    assert_eq!((all[1].order.as_slice(), all[2].order.len()), (&[("localTypes", "blockScope")][..], 0));
}

#[test]
fn a_member_chain_has_no_call_and_no_index() {
    let of = |text: &str| with_tree(text, |index| member_chain_text(at(index, text)).map(|chain| chain.to_string()));
    assert_eq!(of("this.repo.clubs").as_deref(), Some("this.repo.clubs"));
    assert_eq!(of("repo.clubs").as_deref(), Some("repo.clubs"));
    assert_eq!((of("repo().clubs"), of("repo[0].clubs"), of("repo")), (None, None, None));
}

#[test]
fn a_copy_of_a_member_begins_with_this_or_a_parameter() {
    let of = |text: &str| types_in(text, &[]);
    assert_eq!(of("function play() { const r = this.deps!.repo; const x = lib.util.Dom }"), ["r:  from=this.deps.repo member=1"]);
    assert_eq!(of("function play(ports) { const r = ports?.repo }"), ["r:  from=ports.repo member=1"]);
    assert_eq!(of("function play({ ports }) { const r = ports.repo }"), NONE);
}

#[test]
fn a_module_with_an_error_is_still_the_module() {
    with_tree("const clubs = [{ name: 'a' }];\nrun('x', () => {\n  play('y', async () => {\n    kick(club.kit).then({\n", |index| {
        let root = index.tree.root();
        assert!(!root.is(kinds().program) && index.module_typed().contains(&"clubs"));
        let scanned = scan_body(index, Some(root), &Names::default(), &[], None);
        assert_eq!(scanned.local_types.iter().map(written).collect::<Vec<_>>(), NONE);
    });
    with_tree("const kick = (...clubs) => ;", |index| {
        let arrow = first(index, kinds().arrow_function);
        let body = finish_body(index, Calls::default(), arrow.child(fields().body), &Names::default(), &[], None);
        assert!(body.returned_from.is_empty());
    });
}

#[test]
fn an_annotation_states_the_type_of_a_name() {
    assert_eq!(types("const club: Club = load(); const kit: string = x"), ["club: Club"]);
    assert_eq!(types("let club: Club = one; club = other"), ["club: Club"]);
    assert_eq!(types_in("function play<T extends Club>() { const club: T = one }", &[]), ["club: Club"]);
}

#[test]
fn a_name_that_a_call_makes_is_read_off_the_call() {
    assert_eq!(types("const api = useUserApi(); const club = await repo.find(id)"), ["api:  from=useUserApi()", "club:  from=repo.find() awaited=1"]);
    assert_eq!(types("{ const api = useA() } { const api = useB() } { const api = useA() }"), ["api:  from=useA()", "api:  from=useB()"]);
    assert_eq!(
        types("const layout = $derived(getLayout()); const memo = useMemo(() => getKit(), [a]); const none = useMemo((a) => getKit())"),
        ["layout:  from=getLayout()", "memo:  from=getKit()", "none:  from=useMemo()"]
    );
    assert_eq!(types_in("function $derived() {}\nfunction play() { const layout = $derived(getLayout()) }", &[]), ["layout:  from=$derived()"]);
    assert_eq!(types("const clubs = useClubs(1).clubs"), ["clubs:  from=useClubs().clubs"]);
    assert_eq!(types("const { items } = useClubs(); run({ items })"), ["items:  from=useClubs().items destructured=1"]);
    assert_eq!(types("const { coach } = club.staff(); coach.run()"), ["coach:  from=club.staff().coach member=1"]);
    assert_eq!(types("const [club, , { kit }, car] = await load()"), ["club:  from=load() awaited=1", "car:  from=load() awaited=1"]);
    assert_eq!(
        types("for (const club of repo.all()) {} for (const kit of await repo.kits()) {}"),
        ["club:  from=repo.all() element=1", "kit:  from=repo.kits() awaited=1 element=1"]
    );
    assert_eq!(
        types("const stores = { [Kind.Club]: useClubStore(), [Kind.Kit]: useKitStore() }; const { actions } = stores[props.kind]"),
        ["stores[]:  from=useClubStore() key=Kind.Club", "stores[]:  from=useKitStore() key=Kind.Kit", "actions:  from=stores[].actions"]
    );
}

#[test]
fn a_comment_above_a_declaration_states_a_type_in_javascript() {
    with_grammar(Grammar::JavaScript, "function play() {\n /** @type {Club} */\n const club = load()\n}", |index| {
        let body = Some(first(index, kinds().statement_block));
        assert_eq!(scan_body(index, body, &Names::default(), &[], None).local_types.iter().map(written).collect::<Vec<_>>(), ["club: Club"]);
    });
}

#[test]
fn a_returned_object_says_what_its_members_are() {
    let of = |body: &str| {
        with_tree(&format!("function play() {{ {body} }}"), |index| {
            let body = finish_body(index, Calls::default(), Some(first(index, kinds().statement_block)), &Names::default(), &[], None);
            let rows = |rows: Option<Vec<Returned>>| {
                rows.map(|rows| {
                    rows.iter()
                        .map(|row| format!("{} {} {} {}", row.key, row.kind, row.local.as_deref().unwrap_or("-"), row.from.as_deref().unwrap_or("-")))
                        .collect::<Vec<_>>()
                })
            };
            (rows(body.returned_members), rows(body.returned_listed))
        })
    };
    let text = "function go() {} const kit = { a: 1 }, wide = { ...x }, api = useApi(), held = () => 1; \
        return { go, kit, k: wide, api, held, outer, inline() {}, at: () => 1, other: auth.signIn, made: useClub(), new: new Club(), one: 1 }";
    let rows = [
        "go function go -",
        "kit object kit -",
        "k open wide -",
        "api value api -",
        "held function held -",
        "outer outer outer -",
        "inline inline - -",
        "at inline - -",
        "other open - -",
        "made value - useClub()",
        "new value - new Club()",
        "one value - -",
    ]
    .map(str::to_string)
    .to_vec();
    assert_eq!(of(text), (Some(rows), None));
    assert_eq!(of("return { ...menu, go }"), (None, Some(vec!["go outer go -".to_string()])));
    assert_eq!(of("return vm.$store"), (Some(vec![]), None));
    assert_eq!(of("return { a: 1 }; return b"), (None, None));
    assert_eq!(of("run()"), (None, None));
}

/// What the sets say of a name is what a pattern for that name alone finds.
#[test]
fn the_names_of_a_text_are_those_that_a_pattern_finds() {
    use super::elements::{names_handed_on, names_read, reads_member_of};
    for (text, handed) in [
        ("park(car, { d }); wash({ kit, b }); wash({ a, club: cup, 'fan': coach }); x ? y : z", "a b car coach cup kit"),
        ("if (a) { car } const b = { c: d }, e = [f, g]", "a d"),
        ("", ""),
    ] {
        let found = names_handed_on(text);
        let names = ["a", "b", "c", "car", "club", "coach", "cup", "d", "e", "f", "fan", "g", "kit", "x", "y", "z"];
        assert_eq!(names.into_iter().filter(|name| found.contains(name)).collect::<Vec<_>>().join(" "), handed, "{text}");
    }

    let text = "car.park(); club ?. name; match\n.kick(); a.cup.win(); {coach}; $kit.of; é.x; éz.y; fané.w";
    let read = names_read(text);
    for (name, is_read) in [
        ("car", true),
        ("club", true),
        ("match", true),
        ("a", true),
        ("$kit", true),
        ("cup", false),
        ("coach", false),
        ("kit", false),
        ("é", true),
        ("fané", true),
        ("ané", false),
        ("x", false),
    ] {
        assert_eq!(reads_member_of(text, name, &read), is_read, "{name}");
    }
}
