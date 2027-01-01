use crate::data_sources::visit::extract_data_access;
use crate::testkit::{at, json_of, with_tree};

/// The rows of a text: what each is, its address and the others that it can have.
fn rows(text: &str) -> Vec<String> {
    with_tree(text, |index| {
        let (rows, _) = extract_data_access(index);
        let row = |row: &crate::records::DataSource| {
            let others = row.target_alternatives.iter().map(|other| format!(" | {other}")).collect::<String>();
            format!("{} {}{others}", row.name, row.target.as_deref().unwrap_or("-"))
        };
        rows.iter().map(row).collect()
    })
}

/// The first row as it is written.
fn first(text: &str) -> String {
    with_tree(text, |index| json_of(&extract_data_access(index).0.into_iter().next()))
}

#[test]
fn an_address_is_read_over_the_names_that_hold_it() {
    assert_eq!(rows("const API = '/api'; const clubs = API + '/clubs'; fetch(`${clubs}/${id}`);"), ["get /api/clubs/${id}"]);
    assert_eq!(rows("function show(id) { const url = id ? `/clubs/${id}` : '/clubs'; return fetch(url); }"), ["get /clubs/${id} | /clubs"]);
    assert_eq!(rows("function load() { let url = '/clubs'; if (all) url = '/clubs/all'; fetch(url); }"), ["get /clubs | /clubs/all"]);
    assert_eq!(rows("const url = new URL('/clubs', base); url.searchParams.set('page', 1); fetch(url);"), ["get /clubs"]);
    assert_eq!(rows("fetch('/clubs/caf\\u00e9')"), ["get /clubs/caf\\u00e9"]);
    assert_eq!(rows("fetch('data:text/plain,club'); fetch('blob:club')"), [""; 0]);
}

#[test]
fn a_verb_is_stated_where_the_client_takes_it() {
    assert_eq!(
        rows("axios.post('/clubs', club); http.request('PUT', '/clubs/1'); $.post('clubs/order');"),
        ["post /clubs", "put /clubs/1", "post /clubs/order"]
    );
    assert_eq!(rows("const verb = 'DELETE'; fetch('/clubs/1', { method: verb });"), ["delete /clubs/1"]);
    assert_eq!(rows("cache.get('club'); new Map().get(club);"), [""; 0]);
    let handed = first("function send(url, method) { return fetch('/clubs', { ...(method === undefined ? {} : { method }) }); }");
    assert!(handed.contains(r#""methodParam":1"#), "{handed}");
}

#[test]
fn a_request_sends_what_its_body_says() {
    let sent = first("const kit = { name: 'home', size: 1.5, 7: true, tags: [[1]], ...rest }; axios.post('/kits', kit);");
    let body = r#""requestBody":{"type":"object","properties":{"name":{"type":"string"},"size":{"type":"number"},"tags":{"type":"array","items":{"type":"array","items":{"type":"integer"}}}},"additionalProperties":true}"#;
    assert!(sent.contains(body), "{sent}");
    let sent = first("fetch('/kits', { method: 'POST', body: JSON.stringify({ side: null, club: { id } }) });");
    let body = r#""requestBody":{"type":"object","properties":{"side":{"nullable":true},"club":{"type":"object","properties":{"id":{}}}}}"#;
    assert!(sent.contains(body), "{sent}");
}

#[test]
fn an_object_can_describe_a_request() {
    assert_eq!(rows("league.post({ url: '/clubs', ...options });"), ["post /clubs"]);
    assert_eq!(rows("request({ url: '/clubs' }); show({ url: '/clubs' }); show({ url: '/cars', data });"), ["request /clubs", "request /cars"]);
    let paired = "const url = id ? `/clubs/${id}` : '/clubs'; send({ method: id ? 'PUT' : 'POST', url });";
    assert_eq!(rows(paired), [""; 0]);
    assert_eq!(rows(&paired.replace(", url }", ", url: url }")), ["put /clubs/${id}", "post /clubs"]);
    assert_eq!(rows("app.route({ method: 'GET', url: '/clubs', handler });"), [""; 0]);
}

#[test]
fn what_a_file_loads_names_its_things() {
    with_tree("import { Club as Team, type Kit } from './models/club'; import * as cars from 'cars'; const { wash: clean } = require('@/garage');", |index| {
        let evidence = index.imported_databases();
        let has = |name: &str| (evidence.names.contains(name), evidence.models.contains(name), evidence.project_names.contains(name));
        assert_eq!(has("Team"), (true, true, true));
        assert_eq!(has("cars"), (true, false, false));
        assert_eq!(has("clean"), (true, false, true));
        assert_eq!(has("Club"), (false, false, false));
    });
}

#[test]
fn a_parameter_hides_the_name_around() {
    with_tree("const club = '/clubs'; function show({ club }) { fetch(club); } fetch(club);", |index| {
        assert!(super::declared_param_in_scope("club", at(index, "fetch(club)")));
        assert!(!super::declared_param_in_scope("car", at(index, "fetch(club)")));
    });
    assert_eq!(rows("const club = '/clubs'; function show(club) { fetch(club); } fetch(club);").last().map(String::as_str), Some("get /clubs"));
}

/// Texts whose parts nest or follow each other so often end, and do not go deeper than the stack.
#[test]
fn an_escape_of_two_units_is_none() {
    let held = |sign: &str| rows(&format!("function show(id) {{ const path = `/clubs/\\{sign}/${{id}}`; fetch(apiUrl(path)); }}"));
    assert_eq!(held("-"), ["get apiUrl(`/clubs/-/${id}`)"]);
    assert_eq!(held("🏆"), ["get apiUrl(path)"]);
}

#[test]
fn a_table_without_a_name_is_no_entity() {
    let loads = "import { DynamoDB } from '@aws-sdk/client-dynamodb';";
    let row = first(&format!("{loads} const TABLE = ''; client.get({{ TableName: TABLE }});"));
    assert!(row.contains(r#""target":"""#) && !row.contains("entity"), "{row}");
    let row = first(&format!("{loads} client.get({{ TableName: 'clubs' }});"));
    assert!(row.contains(r#""target":"clubs","entity":"clubs""#), "{row}");
}

#[test]
fn long_texts_have_an_end() {
    const MANY: usize = 20_000;
    let sum = format!("fetch('/clubs' {});", "+ '/a' ".repeat(MANY));
    assert_eq!(rows(&sum).len(), 1);
    let arms = format!("fetch({} '/last');", (0..MANY).map(|arm| format!("a{arm} ? '/c{arm}' :")).collect::<String>());
    assert!(rows(&arms).len() <= 1);
    let chain = format!("axios.get('/clubs'){};", ".then((club) => club)".repeat(MANY / 10));
    assert_eq!(rows(&chain), ["get /clubs"]);
    let names = (1..2_000).map(|name| format!("const n{name} = n{} + '/a';", name - 1)).collect::<String>();
    assert!(rows(&format!("const n0 = '/clubs'; {names} fetch(n1999);")).len() <= 1);
    let holes = format!("fetch(`/clubs{}`);", "/${club}".repeat(MANY));
    assert_eq!(rows(&holes).len(), 1);
    let object = format!("send({{ url: '/clubs', method: 'POST', data: {{ {} }} }});", (0..MANY).map(|key| format!("k{key}: 1,")).collect::<String>());
    assert_eq!(rows(&object), ["post /clubs"]);
}
