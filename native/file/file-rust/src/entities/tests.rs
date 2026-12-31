use file_program::{Relation, Said};

use super::*;
use crate::testkit::with_forms;

fn read(text: &str) -> Entities<'static> {
    let texts_of = |lines: &[Line]| lines.iter().map(|line| line.text.to_owned()).collect::<Vec<_>>();
    let (raw, code) = with_forms(text, |forms| (texts_of(&forms.raw), texts_of(&forms.code)));
    find(&borrowed(&raw), &borrowed(&code))
}

fn borrowed(lines: &[String]) -> Vec<&str> {
    lines.iter().map(String::as_str).collect()
}

/// `name first-last: column type, ..`
fn told(text: &str) -> Vec<String> {
    let told = |class: &Class| {
        let fields: Vec<_> = class.fields.iter().map(|field| format!("{} {}", field.name, field.of.as_deref().unwrap_or("-"))).collect();
        format!("{} {}-{} {}: {}", class.name, class.line, class.end_line, class.markers[1..].join("+"), fields.join(", "))
    };
    read(text).entities.iter().map(told).collect()
}

/// `from.field way to key inverse`, with `?` for a relation that can be missing and `~` for one that is guessed.
fn related(text: &str) -> Vec<String> {
    let name = |said: &Said| match said {
        Said::Nothing => String::new(),
        Said::Unknown => " -".into(),
        Said::Name(name) => format!(" {name}"),
    };
    let told = |of: &Relation| {
        let ends = [name(&of.foreign_key), name(&of.inverse_field)].concat();
        let signs = [if of.optional == Some(true) { "?" } else { "" }, if of.confidence == "INFERRED" { "~" } else { "" }].concat();
        format!("{}.{} {} {}{ends}{signs}", of.from_entity, of.from_field, of.cardinality, of.to_entity)
    };
    read(text).relations.iter().map(told).collect()
}

#[test]
fn a_table_is_an_entity() {
    let text = "diesel::table! {\n    #[cfg(any())]\n    // clubs (id) {\n    club_kits (id) {\n        id -> Int4, // the key\n        size -> Nullable<\n            Array<Text>>,\n        #[max_length = 9]\n        id -> Text,\n        \
                city -> Text\n    }\n}\ntable! { cars (id) { id -> Int4, } }\ntable! {\n  Press {\n    a -> Text, b -> Int4,\n    c -> ,\n    d -> Nullable<Text>, e -> Vec<Text>,\n  }\n}";
    let kits = "Club_kit 1-12 diesel+diesel-table:club_kits: id Int4, size Nullable<, city Text";
    // A `<` opens nothing. A table that begins on the line of the macro has no name. Two columns on a line are none, or one where both have a `>`.
    assert_eq!(told(text), [kits, "Press 13-20 diesel+diesel-table:Press: c -, d Nullable<Text>, e -> Vec<Text>"]);
}

#[test]
fn a_block_ends_with_its_brace() {
    let text = "table! { /* } */\n  clubs { /*\n } */ id -> Int4, // }\n    name -> \"}\", /* a */ }\n}\ntable! //\ncar {\n}";
    assert_eq!(told(text), ["Club 1-5 diesel+diesel-table:clubs: name \"}\"", "Car 6-8 diesel+diesel-table:car: "]);
    // One that nothing closes goes on to the end, and a `table!` without a brace is none.
    assert_eq!(told("table! {\n  cars (id) {\n    id -> Int4,\n"), ["Car 1-4 diesel+diesel-table:cars: id Int4"]);
    assert_eq!(told("table!\ncars"), [""; 0]);
    // A comment that goes on hides what stands in it.
    assert_eq!(told("table! {\n  cars {\n/*\n }\n}\n*/ }\n}\n}"), ["Car 1-7 diesel+diesel-table:cars: "]);
}

#[test]
fn a_table_in_a_comment_is_none() {
    let text = "//! table! { ... }\n/// table!\n/* table! { */\nlet says = \"table! {\";\ntable! {\n  clubs (id) {\n    id -> Int4,\n  }\n}\n// table! {\ntable! {\n  kits {\n    id -> Int4,\n  }\n}";
    assert_eq!(told(text), ["Club 5-9 diesel+diesel-table:clubs: id Int4", "Kit 11-15 diesel+diesel-table:kits: id Int4"]);
}

#[test]
fn tables_are_joined() {
    let text = "joinable!(players -> clubs (club_id));\ndiesel::joinable!(\n  goals -> matches(played_in)\n);\njoinable!(a -> b);\n\
                allow_tables_to_appear_in_same_query!(clubs, press,);\nallow_tables_to_appear_in_same_query!(a, b, c);\nallow_tables_to_appear_in_same_query!(a);";
    let all = ["Player.club many-to-one Club club_id", "Goal.played_in many-to-one Matche played_in", "Club.press many-to-many Press~"];
    assert_eq!(related(text), all);
}

#[test]
fn a_type_belongs_to_another() {
    let text = "#[derive(Queryable)]\n#[belongs_to(super::clubs::HomeClub)]\n#[table_name = \"players\"]\npub struct Player {\n  id: i32,\n}\n\
                #[belongs_to(Car, foreign_key = \"main_car\")]\nstruct Garage;\n#[belongs_to(::)]\n#[belongs_to(Club)]\n";
    assert_eq!(related(text), ["Player.homeClub many-to-one HomeClub home_club_id~", "Garage.car many-to-one Car main_car"]);
    let far = ["#[belongs_to(Club)]\n", &"a;\n".repeat(7), "struct Player;"].concat();
    assert_eq!(related(&far), [""; 0]);
    assert_eq!(related(&far[..far.len() - 17].replacen("a;\n", "", 1)), [""; 0]);
    assert_eq!(related(&far.replacen("a;\n", "", 1)), ["Player.club many-to-one Club club_id~"]);
}

#[test]
fn a_model_is_an_entity() {
    let text = "#[derive(Clone,\n  DeriveEntityModel)]\n#[sea_orm(table_name = \"match_reports\")]\npub struct Model {\n    #[sea_orm(primary_key)]\n    pub id: i32,\n    \
                pub(crate) note: Option<String>,\n    pub kits: Vec<Box<league::Kit>>, pub shirt: &'static mut str,\n    #[sea_orm(has_many = \"x\")]\n    pub goals: i32,\n    \
                pub club: Related<Club>,\n    pub id: i64,\n    pub by: HashMap<String, Player>,\n    pub at: (i32, i32),\n    pub none: Option< >,\n}\n\
                #[derive(DeriveEntityModel)] struct player { name: String, age: i32 }\nstruct Car { id: i32 }\n#[sea_orm(table_name = NAME)]\nstruct Model;";
    let report = "Match_report 4-16 sea-orm: id i32, note String, kits Kit, shirt str, by Player, at i32, none -";
    // A block that opens and closes on its line goes on behind it.
    assert_eq!(told(text), [report, "Player 17-20 sea-orm: name String, age i32", "Model 20-20 sea-orm: "]);
}

#[test]
fn a_variant_is_a_relation() {
    let text = "#[derive(DeriveEntityModel)]\nstruct Player {\n}\npub enum Relation {\n    #[sea_orm(\n        belongs_to = \"super::clubs::Entity\",\n        from = \"Column::HomeClubId\",\n        to = \"super::clubs::Column::Id\",\n        \
                optional\n    )]\n    HomeClub,\n    #[sea_orm(has_many = \"super::clubs::Entity\")]\n    Clubs,\n    #[sea_orm(has_one = \"crate::car::Entity\")] Car,\n    #[sea_orm(relation = \"Entity\")]\n    Own,\n    \
                #[other(has_one = \"a\")]\n    Bay,\n    #[sea_orm(has_one = \"::\")]\n    Garages,\n    #[sea_orm(has_one = \"a\")]\n    enum,\n    Plain,\n}";
    let all = [
        "Player.homeClub many-to-one Club home_club_id clubs?",
        "Player.clubs one-to-many Club - homeClub",
        "Player.car one-to-one Car - -",
        "Player.own one-to-many Entity - -",
        "Player.garages one-to-one Garage - -",
    ];
    assert_eq!(related(text), all);
    let pair = "enum Relation {\n #[sea_orm(has_one = \"a::car::Model\")] Main,\n #[sea_orm(has_one = \"car\")] Spare }";
    assert_eq!(related(pair), ["Model.main one-to-one Car - spare", "Model.spare one-to-one Car - main"]);
    assert_eq!(related("enum Relation;"), [""; 0]);
}

#[test]
fn a_name_is_made_of_another() {
    use names::*;
    assert_eq!(["clubs", " Cars ", "press", "s", "éS", "", "𐐨s", "ßs"].map(entity_name), ["Club", "Car", "Press", "S", "É", "", "𐐨", "SS"]);
    assert_eq!(["Club", "Press", ""].map(plural), ["Clubs", "Press", ""]);
    assert_eq!([" ", "::", "a::b", "a::Entity::c", "Entity::a"].map(entity_of_path), [None, None, Some("B".into()), Some("A".into()), Some("A".into())]);
    assert_eq!(["club_id", "club_ID", "_id", "id", "é", "club"].map(field_of_key), ["club", "club", "", "id", "é", "club"]);
    assert_eq!((snake("Home Club-Id"), lower_first("Élan"), upper_first("")), ("home_club_id".into(), "élan".into(), String::new()));
}
