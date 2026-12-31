//! What is read of schemas and of documents.

use file_core::pieces::{json_of, list, values};

use crate::schema::{types, Field, SchemaType};

fn json(text: &str) -> String {
    json_of(&super::LANGUAGES, "graphql", text)
}

#[test]
fn a_type_is_an_entity() {
    let json = json("type Club {\n  name: String!\n  players: [Player!]!\n  coach: Coach\n  rival: Club\n}\ninput Player { age: Int }\nenum Foot {\n  left: String\n}\nscalar Date");
    assert_eq!(
        list(&json, "classes", "routes"),
        r#""classes":[{"name":"Club","extends":null,"implements":[],"decorators":[],"markers":["entity","graphql"],"methods":[],"properties":[{"name":"name","type":"String!","visibility":"public","isStatic":false,"isReadonly":false,"isRequired":true},{"name":"players","type":"[Player!]!","visibility":"public","isStatic":false,"isReadonly":false,"isRequired":true},{"name":"coach","type":"Coach","visibility":"public","isStatic":false,"isReadonly":false},{"name":"rival","type":"Club","visibility":"public","isStatic":false,"isReadonly":false}],"isExported":true,"line":1,"endLine":1},{"name":"Player","extends":null,"implements":[],"decorators":[],"markers":["entity","graphql"],"methods":[],"properties":[{"name":"age","type":"Int","visibility":"public","isStatic":false,"isReadonly":false}],"isExported":true,"line":7,"endLine":7}]"#
    );
    assert_eq!(
        list(&json, "entityRelations", "lineCount"),
        r#""entityRelations":[{"fromEntity":"Club","fromField":"players","toEntity":"Player","cardinality":"one-to-many","orm":"graphql","confidence":"EXTRACTED"}]"#
    );
    assert_eq!(values(&json, "sourceSymbol"), ["Club.players", "Club.name", "Club.players", "Club.coach", "Club.rival", "Player.age"]);
}

#[test]
fn a_field_that_other_mappers_take_for_a_setting_is_a_column() {
    let json = json("type Club {\n  hidden: Player\n  table: Int\n}\ntype Player { id: ID }\ntype Query {\n  visible: Club\n}");
    assert_eq!(values(&json, "sourceSymbol"), ["Club.hidden", "Club.hidden", "Club.table", "Player.id"]);
    assert_eq!(values(&json, "fromField"), ["hidden"]);
    assert_eq!(values(&json, "handler"), ["visible"]);
    assert!(json.contains(r#"{"name":"hidden""#) && json.contains(r#"{"name":"table""#), "{json}");
}

#[test]
fn a_field_of_a_root_type_is_a_route() {
    let json = json("extend type Query @auth {\n  club(\n    id: ID!\n    of: [Foot!] = [LEFT]\n  ): Club @hasRole(role:  COACH)\n  clubs(id: ID!, of: Foot = LEFT): [Club] @deprecated(reason: \"old\")\n  kits: [Kit] @public\n}\n");
    assert_eq!(
        list(&json, "routes", "dataSources"),
        concat!(
            r#""routes":[{"path":"/graphql/club","httpMethod":"POST","kind":"api","handler":"club","calls":[],"middleware":["@auth","@hasRole(role: COACH)"],"line":2,"#,
            r#""auth":{"policies":["auth"],"roles":["COACH"],"schemes":[],"anonymous":false,"inherited":false},"params":[{"name":"id","type":"ID!","binding":"body"},{"name":"of","type":"[Foot!]","binding":"body"}]},"#,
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
fn a_description_ends_where_the_grammar_ends_it() {
    let text = "\"\"\"\nWritten as \\\"\"\" once\n\"\"\"\ntype Club { id: ID }\n# a \"\"\" in a comment\ntype Kit { id: ID }\n\"\"\"\nsay \\\"\"\" and type Ghost { id: ID }\n\"\"\"\ntype Query {\n  club: Club @deprecated(reason: \"\\\"\"\"\")\n  kit: Kit\n}";
    let json = json(text);
    assert_eq!(values(&json, "sourceSymbol"), ["Club.id", "Kit.id"]);
    assert_eq!(values(&json, "handler"), ["club", "kit"]);
}

/// Each type with its line and its fields, then each route with its line and its arguments.
fn outline(text: &str) -> Vec<String> {
    let types = types(text);
    let fields = |of: &SchemaType| of.fields.iter().map(|field| format!(", {} {}", field.name, field.kind)).collect::<String>();
    let arguments = |field: &Field| field.arguments.iter().map(|(name, kind)| format!(", {name} {kind}")).collect::<String>();
    let entities = types.iter().filter(|of| of.is_entity()).map(|of| format!("{}:{}{}", of.name, of.line, fields(of)));
    let routes = types.iter().filter(|of| of.is_root()).flat_map(|of| &of.fields).map(|field| format!("{}:{}{}", field.name, field.line, arguments(field)));
    entities.chain(routes).collect()
}

#[test]
fn a_schema_is_read_by_its_grammar() {
    assert_eq!(
        outline("# Clubs\n\n\n# second\n\ntype Club {\r\n\r\n  # the ground\n  id: ID!\n}\n# end\ntype Query {\n\n  # one\n  club: Club\n}"),
        ["Club:6, id ID!", "club:15"]
    );
    assert_eq!(outline("type Club {\n  position: Vec2\n  kits: [\n    Kit2D!\n  ]!\n}"), ["Club:1, position Vec2, kits [Kit2D!]!"]);
    assert_eq!(
        outline("type Query {\n  club(\n    id: ID! # its number\n    season: Int = 1\n    of: [Foot!] = [LEFT]\n    by: Order = { goals: DESC }\n  ): Club\n  clubs(a: Int, b: Int): [Club]\n}"),
        ["club:2, id ID!, season Int, of [Foot!], by Order", "clubs:8, a Int, b Int"]
    );
    assert_eq!(
        outline(
            "type Club { captain: Player goals: Int }\ntype Player implements Named & Dated @key(fields: \"id\")\n{\n  id: ID!\n}\ntype Kit { colour: String }"
        ),
        ["Club:1, captain Player, goals Int", "Player:2, id ID!", "Kit:6, colour String"]
    );
    assert_eq!(
        outline("type Club {\n  type: Kind\n  input: String\n  enum(type: Int): Int\n  scalar: Date\n}"),
        ["Club:1, type Kind, input String, enum Int, scalar Date"]
    );
    assert_eq!(
        outline("enum Foot { LEFT RIGHT }\nunion Staff = Coach | Player\ndirective @auth(role: Role = COACH) on OBJECT\nschema { query: Query }\ntype Club { id: ID }"),
        ["Club:5, id ID"]
    );
    assert_eq!(outline("query Squad($type: Kind) {\n  club { type name }\n}\nfragment type on Club {\n  id: name\n}"), [""; 0]);
    assert_eq!(
        outline("type Club {\n  captain:\n  coach: Coach\n  9: Kit\n  id: ID!\n}\ntype Kit {\n  size: Int\ntype Player { id: ID }"),
        ["Club:1, coach Coach, id ID!", "Kit:7, size Int", "Player:9, id ID"]
    );
}

#[test]
fn another_definition_is_no_type_and_no_interface() {
    assert_eq!(outline("directive @interface on OBJECT\ndirective @input(of: Int) on OBJECT\ntype Club @input { id: ID }"), ["Club:3, id ID"]);
    assert_eq!(
        outline("type Coach implements Named\nschema { query: Root }\ntype Kit implements Named & Dated\nextend type Club { id: ID }\ntype Fan implements Named\ndirective @auth(role: Role) on OBJECT\ntype Cup implements Named\nquery Squad { a: b }"),
        ["Coach:1", "Kit:3", "Club:4, id ID", "Fan:5", "Cup:7"]
    );
    assert_eq!(outline("type Coach implements Named, Dated & Aged { id: ID }"), ["Coach:1, id ID"]);
}

#[test]
fn a_hash_in_a_string_is_no_comment() {
    assert_eq!(outline("type Club {\n  \"Kit #9 {\" kit: Kit\n  \"\"\" # \" { \"\"\"\n  id: ID!\n}"), ["Club:1, kit Kit, id ID!"]);
    assert_eq!(outline("type Query {\n  club: Club @deprecated(reason: \"see #9 (old)\")\n  clubs: [Club]\n}"), ["club:2", "clubs:3"]);
}

#[test]
fn a_comment_is_left_out_of_what_a_directive_is_given() {
    let json = json("type Query {\n  club: Club @auth(role: \"Kit #9\", # a ) or a \"quote\n    scope: COACH) @deprecated(# old\n reason: \"x\") # e \"f\"\n}");
    let given = r##""middleware":["@auth(role: \"Kit #9\", scope: COACH)","@deprecated( reason: \"x\")"]"##;
    assert!(json.contains(given), "{json}");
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
