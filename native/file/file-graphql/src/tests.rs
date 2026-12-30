//! What is read of schemas and of documents.

use file_core::pieces::{each_text, json_of};
use js_regex::js_regex;

use crate::text::without_comment_lines;

fn json(text: &str) -> String {
    json_of(&super::LANGUAGES, "graphql", text)
}

/// The values of a key in the order of the text.
fn values(json: &str, key: &str) -> Vec<String> {
    let key = format!("\"{key}\":");
    json.match_indices(&key).map(|(at, _)| json[at + key.len()..].split([',', '}', ']']).next().unwrap().trim_matches('"').to_string()).collect()
}

/// A list of the analysis, as it stands there.
fn list<'j>(json: &'j str, key: &str, next: &str) -> &'j str {
    let from = json.find(&format!("\"{key}\":")).unwrap();
    &json[from..from + json[from..].find(&format!(",\"{next}\":")).unwrap()]
}

#[test]
fn a_type_is_an_entity() {
    let json = json("type Club {\n  name: String!\n  players: [Player!]!\n  coach: Coach\n  rival: Club\n}\ninput Player { age: Int }\nenum Foot {\n  left: String\n}\nscalar Date");
    assert_eq!(
        list(&json, "classes", "routes"),
        r#""classes":[{"name":"Club","extends":null,"implements":[],"decorators":[],"markers":["entity","graphql"],"methods":[],"properties":[{"name":"name","type":"String!","visibility":"public","isStatic":false,"isReadonly":false,"isRequired":true},{"name":"players","type":"[Player!]!","visibility":"public","isStatic":false,"isReadonly":false,"isRequired":true},{"name":"coach","type":"Coach","visibility":"public","isStatic":false,"isReadonly":false},{"name":"rival","type":"Club","visibility":"public","isStatic":false,"isReadonly":false}],"isExported":true,"line":1,"endLine":1},{"name":"Player","extends":null,"implements":[],"decorators":[],"markers":["entity","graphql"],"methods":[],"properties":[],"isExported":true,"line":7,"endLine":7}]"#
    );
    assert_eq!(
        list(&json, "entityRelations", "lineCount"),
        r#""entityRelations":[{"fromEntity":"Club","fromField":"players","toEntity":"Player","cardinality":"one-to-many","orm":"graphql","confidence":"EXTRACTED"}]"#
    );
    assert_eq!(values(&json, "sourceSymbol"), ["Club.players", "Club.name", "Club.coach", "Club.rival"]);
}

#[test]
fn a_name_that_a_mapper_takes_for_a_setting_is_no_column() {
    let json = json("type Club {\n  hidden: Player\n  table: Int\n  tables: Int\n}\ntype Player { id: ID }\ntype Query {\n  visible: Club\n}");
    assert_eq!(values(&json, "sourceSymbol"), ["Club.hidden", "Club.tables"]);
    assert_eq!(values(&json, "fromField"), ["hidden"]);
    assert_eq!(values(&json, "handler"), ["visible"]);
    assert!(!json.contains(r#"{"name":"hidden""#) && !json.contains(r#"{"name":"table""#) && json.contains(r#"{"name":"tables""#), "{json}");
}

#[test]
fn a_field_of_a_root_type_is_a_route() {
    let json = json("extend type Query @auth {\n  club(\n    id: ID!\n    of: [Foot!] = [LEFT]\n  ): Club @hasRole(role:  COACH)\n  clubs(id: ID!, of: Foot = LEFT): [Club] @deprecated(reason: \"old\")\n  kits: [Kit] @public\n}\n");
    assert_eq!(
        list(&json, "routes", "dataSources"),
        concat!(
            r#""routes":[{"path":"/graphql/club","httpMethod":"POST","kind":"api","handler":"club","calls":[],"middleware":["@auth","@hasRole(role: COACH)"],"line":2,"#,
            r#""auth":{"policies":["auth"],"roles":["COACH"],"schemes":[],"anonymous":false,"inherited":false},"params":[{"name":"id","type":"ID! of: [Foot!]","binding":"body"}]},"#,
            r#"{"path":"/graphql/clubs","httpMethod":"POST","kind":"api","handler":"clubs","calls":[],"middleware":["@auth","@deprecated(reason: \"old\")"],"line":6,"#,
            r#""auth":{"policies":["auth"],"roles":[],"schemes":[],"anonymous":false,"inherited":true},"params":[{"name":"id","type":"ID!","binding":"body"},{"name":"of","type":"Foot","binding":"body"}]},"#,
            r#"{"path":"/graphql/kits","httpMethod":"POST","kind":"api","handler":"kits","calls":[],"middleware":["@auth","@public"],"line":7,"#,
            r#""auth":{"policies":["auth"],"roles":[],"schemes":[],"anonymous":true,"inherited":false}}]"#
        )
    );
    assert_eq!(values(&json, "typeReferences"), [""; 0]);
}

#[test]
fn a_directive_that_guards_says_whom_it_lets_in() {
    let of = |directive: &str| {
        let json = json(&format!("type Query {{\n  club: Club {directive}\n}}"));
        json.split_once(r#""auth":{"#).map(|(_, auth)| auth.split_once(r#","schemes""#).unwrap().0.to_string())
    };
    let says = |text: &str| Some(text.to_string());
    assert_eq!(of("@roles(requires: [\"coach\", \"\", REFEREE])"), says(r#""policies":[],"roles":["coach","REFEREE"]"#));
    assert_eq!(of("@hasScope(scopes: [\"read\"], role: A)"), says(r#""policies":["scopes:read"],"roles":["A"]"#));
    for empty in ["@guard", "@guard( )", "@guard(coach)", "@guard(role: coach)"] {
        assert_eq!(of(empty), says(r#""policies":["guard"],"roles":[]"#), "{empty}");
    }
    assert_eq!(of("@noAuth(role: A)"), says(r#""policies":[],"roles":[]"#));
    assert_eq!(of("@cost(role: A)"), None);
}

#[test]
fn a_document_asks_for_fields() {
    let json = json("query Squad($id: ID!) {\n  first: club(id: $id) { name }\n  players(of: { age: 5 }) { name }\n  club { id }\n}\nfragment Kit on Club { colour }\n é mutation{ score }\nqueryClub { goal }\n{ query { away } }");
    assert_eq!(values(&json, "target"), ["/graphql/club", "/graphql/players", "/graphql/score"]);
    let first = r#""dataSources":[{"kind":"api-call","name":"post","target":"/graphql/club","calls":[],"line":1,"column":0}"#;
    assert!(json.contains(first) && json.contains(r#""line":7,"column":3}],"dataMutations""#), "{json}");
}

#[test]
fn an_operation_opens_near_its_keyword() {
    let of = |sign: &str, count: usize| values(&json(&format!("query {}{{ club }}", sign.repeat(count))), "target").len();
    // The length is counted in UTF-16.
    for (sign, most) in [("a", 393), ("é", 393), ("\u{1f3c6}", 196)] {
        assert_eq!((of(sign, most), of(sign, most + 1)), (1, 0), "{sign}");
    }
}

#[test]
fn a_description_says_nothing_and_keeps_the_columns() {
    let json = json("\"\"\"\ntype Coach { a: B }\n\"\"\"\ntype Club {\n  \"\"\"🏆 a: B\"\"\" name: String\n}\n\"\"\"🏆é\"\"\" query { club }");
    assert_eq!(values(&json, "fromEntity"), [""; 0]);
    assert!(json.contains(r#""exports":[{"name":"Club","kind":"class","line":4}]"#) && json.contains(r#""properties":[{"name":"name""#), "{json}");
    assert!(json.contains(r#""line":7,"column":10}"#), "{json}");
}

#[test]
fn a_comment_goes_where_the_pattern_finds_one() {
    const PIECES: [&str; 8] = ["#", "\n", "\r", "\u{2028}", " ", "a", "é", "\u{a0}"];
    each_text(&PIECES, 7, |text| {
        assert_eq!(without_comment_lines(text), js_regex!(r"^\s*#.*$", "gm").replace(text, ""), "{text:?}");
    });
}

#[test]
fn a_long_text_is_read_in_one_pass() {
    let begun = std::time::Instant::now();
    for piece in ["query ", "#", "\n", "\"\"\"\"", "@auth(", "query { ", "type Query { a(", "a(\n", " : "] {
        json(&piece.repeat(200_000 / piece.len()));
        json(&format!("type Query {{\n{}", piece.repeat(200_000 / piece.len())));
    }
    assert!(begun.elapsed().as_secs() < 20, "{:?}", begun.elapsed());
}
