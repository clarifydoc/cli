use super::*;
use crate::testkit::{record, with_text};

const NO_TAGS: &str = "";

/// The entities of a text, each as `name lines table: columns -> related`, and its relations as they are written.
fn told_at(path: &str, text: &str) -> (Vec<String>, Vec<String>) {
    let entity = |of: &Class| {
        let columns: Vec<_> = of.fields.iter().map(|field| format!("{} {}", field.name, field.of.as_deref().unwrap_or("-"))).collect();
        let table = of.table.as_deref().unwrap_or("-");
        assert!(of.is_exported && of.order[0] == ("tableName", "name") && of.markers[0] == "entity");
        format!("{} {} {}-{} {table}: {} -> {}", of.markers[1], of.name, of.line, of.end_line, columns.join(", "), of.implements.join(", "))
    };
    with_text(text, |read| {
        let found = entities(read, text, path, &mut Draft::default());
        (found.entities.iter().map(entity).collect(), found.relations.iter().map(record).collect())
    })
}

fn told(text: &str) -> (Vec<String>, Vec<String>) {
    told_at("league/club.go", text)
}

/// The relation of the one field `Players` with a type and a tag, without what is the same in each.
fn relation(of: &str, tag: &str) -> String {
    let struct_of = |tag: &str| format!("type Club struct {{\n\tID int `{tag}`\n\tPlayersID *int\n");
    let mapper = if tag.starts_with("gorm") { "gorm:\"x\"" } else { "orm:\"x\"" };
    let text = format!("{}\tPlayers {of} `{tag}`\n}}\ntype Player struct {{\n\tID int\n}}\n", struct_of(mapper));
    let (_, relations) = told(&text);
    assert!(relations.len() < 2);
    let head = r#"{"fromEntity":"Club","fromField":"Players","toEntity":""#;
    relations.first().map_or(NO_TAGS, |relation| relation.strip_prefix(head).unwrap()).to_string()
}

#[test]
fn a_struct_with_tags_of_a_mapper_is_an_entity() {
    let text = "type Club struct {\n\tgorm.Model\n\tName, City string\n\tOpened sql.NullTime `json:\"x\" gorm:\"index\"` // {}\n\tScores map[string]*int; Kick func(int)\n\tOwner interface{} `gorm:\"polymorphic:Owner\"`\n\tBays [3]*kit.Bay[int]\n}\n\ntype Plain struct { ID int }\n";
    let (entities, relations) = told(text);
    // Two names of one type come from the fields of the class, and what is a function is no column.
    assert_eq!(entities, ["gorm Club 1-8 -: Opened sql.NullTime, Scores int, Bays kit.Bay[int] -> Owner"]);
    assert_eq!(
        relations,
        [r#"{"fromEntity":"Club","fromField":"Owner","toEntity":"Owner","cardinality":"many-to-one","orm":"gorm","confidence":"AMBIGUOUS"}"#]
    );
    // The mapper must be named in the text at all.
    assert_eq!(told("type Club struct {}\nfunc (Club) Fields() []ent.Field {\n}\n"), (vec![], vec![]));
    assert_eq!(told("type Club struct {} // gorm\n"), (vec![], vec![]));
}

#[test]
fn a_struct_ends_at_its_brace_or_before_the_next_one() {
    let closed = "// gorm\ntype Club struct { ID int `gorm:\"a{}\"`; }\ntype Bay struct { ID int `gorm:\"a\"` }\ntype Car struct {\n\tID int `gorm:\"{\"`\n\tName string }\n";
    // The brace of a tag closes nothing.
    assert_eq!(told(closed).0, ["gorm Club 2-2 -: ID int -> ", "gorm Bay 3-3 -: ID int -> ", "gorm Car 4-6 -: ID int, Name string -> "]);
    let open = "type Club struct {\n\tID int `gorm:\"a\"`\ntype Car struct {\ntype Bay struct {\n\tID int `gorm:\"a\"`\nfunc kick() {}\ntype League struct {\n\tID int `gorm:\"a\"`";
    assert_eq!(told(open).0, ["gorm Club 1-2 -: ID int -> ", "gorm Bay 4-5 -: ID int -> ", "gorm League 7-8 -: ID int -> "]);
    let split = "type Club struct {\n\tID int `json:\"a\"\n\t\tgorm:\"a\"`\n\tName string `gorm:\"a\"` // }\n\tCity string\n}\n";
    // A tag that goes on in the next line belongs to its field. The brace of a comment closes nothing.
    assert_eq!(told(split).0, ["gorm Club 1-6 -: ID int, Name string, City string -> "]);
    // The comment is taken out of the line that opens it.
    assert_eq!(told("type Club str/* */uct { // }\n\tID int `gorm:\"a\"`\n}\ntype Club struct {\n\tID int `gorm:\"a\"`\n}").0, ["gorm Club 1-3 -: ID int -> "]);
}

#[test]
fn a_type_that_an_entity_embeds_is_no_column() {
    let field = |name: &'static str, marker: Option<&'static str>| Field {
        name: name.into(),
        markers: marker.map(Cow::from).into_iter().collect(),
        ..Field::default()
    };
    let class = |name: &'static str| Class { name: name.into(), fields: vec![field("Model", Some("embedded")), field("ID", None)], ..Class::default() };
    let text = "type Club struct {\n\tgorm.Model\n\tID int\n}\n";
    let counts: Vec<_> = with_text(text, |read| {
        let mut draft = Draft { classes: vec![class("Car"), class("Club"), class("Club")], ..Draft::default() };
        entities(read, text, "club.go", &mut draft);
        draft.classes.iter().map(|class| class.fields.len()).collect()
    });
    assert_eq!(counts, [2, 1, 2]);
}

#[test]
fn a_tag_of_gorm_says_how_models_belong_together() {
    let to_one = |key: &str, optional: bool, confidence: &str| {
        format!(r#"Player","cardinality":"many-to-one","foreignKey":{key},"optional":{optional},"orm":"gorm","confidence":"{confidence}"}}"#)
    };
    // The key of its own name can be nothing, so the relation can.
    assert_eq!(relation("Player", "gorm:\"a\""), to_one("\"PlayersID\"", true, "INFERRED"));
    assert_eq!(relation("*league.Player", "gorm:\"foreignkey : ID;references:ID\""), to_one("\"ID\"", true, "EXTRACTED"));
    assert_eq!(relation("Player", "gorm:\"foreignKey:ID\""), to_one("\"ID\"", false, "EXTRACTED"));
    assert_eq!(relation("Player", "gorm:\"foreignKey:Gone;NULLABLE\""), to_one("\"Gone\"", true, "EXTRACTED"));
    let to_many = |key: &str, confidence: &str| format!(r#"Player","cardinality":"one-to-many","foreignKey":{key},"orm":"gorm","confidence":"{confidence}"}}"#);
    assert_eq!(relation("[]*Player", "gorm:\"-\""), to_many("null", "INFERRED"));
    assert_eq!(relation("[]Player", "gorm:\"references:ID\""), to_many("null", "EXTRACTED"));
    let many = |table: &str| format!(r#"Player","cardinality":"many-to-many","joinTable":{table},"orm":"gorm","confidence":"EXTRACTED"}}"#);
    assert_eq!((relation("[]Player", "gorm:\"Many2Many: squads\""), relation("[]Player", "gorm:\"many2many\"")), (many("\"squads\""), many("null")));
    assert_eq!((relation("[]Car", "gorm:\"many2many:a\""), relation("func(int) Player", "gorm:\"a\"")), (String::new(), String::new()));
    // No key by the name of the field: the one by the name of the type.
    let by_type = "type Club struct {\n\tPlayerID int `gorm:\"nullable\"`\n\tCaptain Player\n}\ntype Player struct { Rival Player `gorm:\"a\"` }\n";
    let keys = [r#""foreignKey":"PlayerID","optional":true"#, r#""foreignKey":null,"optional":false"#];
    let relations = told(by_type).1;
    assert!(relations.len() == 2 && relations.iter().zip(keys).all(|(relation, key)| relation.contains(key)));
}

#[test]
fn a_tag_of_beego_says_how_models_belong_together() {
    let said = |cardinality: &str, key: &str, confidence: &str| {
        format!(r#"Player","cardinality":"{cardinality}","foreignKey":{key},"confidence":"{confidence}","orm":"beego-orm"}}"#)
    };
    assert_eq!(relation("*Player", "orm:\"REL ( Fk , x);column: club_id\""), said("many-to-one", "\"club_id\"", "EXTRACTED"));
    assert_eq!(relation("*Player", "orm:\"rel(one)\""), said("one-to-one", "null", "EXTRACTED"));
    assert_eq!(relation("[]*Player", "orm:\"rel(m2m)\""), said("many-to-many", "null", "EXTRACTED"));
    assert_eq!(relation("[]*Player", "orm:\"reverse(many);column:a\""), said("one-to-many", "null", "AMBIGUOUS"));
    assert_eq!(relation("*Player", "orm:\"reverse(one)\""), said("one-to-one", "null", "AMBIGUOUS"));
    assert_eq!(relation("[]Player", "orm:\"reverse()\""), said("one-to-many", "null", "INFERRED"));
    assert_eq!((relation("*Player", "orm:\"a\""), relation("Car", "orm:\"rel(fk)\"")), (String::new(), String::new()));
}

#[test]
fn a_model_is_registered_by_name() {
    let call = "func init() {\n\torm.RegisterModelWithPrefix(\"a\",\n\t\tnew(kit.Club), &Car{}, Bay{ })\n}\n";
    let types = "type Club struct { ID int }\ntype Car struct { ID int `xorm:\"pk\"` }\ntype Bay struct { ID int }\ntype Gone struct { ID int }\n";
    let all = ["beego-orm Club 5-5 -: ID int -> ", "xorm Car 6-6 -: ID int -> ", "beego-orm Bay 7-7 -: ID int -> "];
    assert_eq!(told(&[call, types].concat()).0, all);
    // A call that is never closed gives all that stands behind its bracket. What another call takes is not registered.
    let open = |call: &str| told(&["type Club struct {}\ntype Car struct {}\n", call].concat()).0.len();
    assert_eq!((open("RegisterModel(new(Club)"), open("RegisterModel(new(Club)); kick(new(Car))"), open("RegisterModel(Club)")), (1, 1, 0));
    assert_eq!(open("func init() {\n\tRegisterModel(new(Club))\n\tRegisterModel(new(Car))\n}"), 2);
    assert_eq!(open("// gorm\nRegisterModel/* */(new(&Club))"), 1);
    assert_eq!(open("Print(\"RegisterModel(new(Club))\", '\"', `RegisterModel(new(Club))`, RegisterModel(new(Car)))"), 1);
}

#[test]
fn a_model_names_its_table() {
    let club = "// gorm\ntype Club struct { ID int `xorm:\"pk\"` }\n";
    let table = |path: &str, method: &str| {
        let (entities, _) = told_at(path, &[club, method].concat());
        entities.first().map(|entity| entity.split(' ').nth(3).unwrap().trim_end_matches(':').to_string())
    };
    let written = "func (c *Club) TableName() string {\n\t// The table.\n\treturn \"clubs\"\n}\n";
    assert_eq!(table("a.go", written).as_deref(), Some("clubs"));
    assert_eq!((table("migrations/a.go", written), table("kit/migration/a.go", written), table("a.go", "")), (None, None, None));
    assert_eq!(table("emigrations/a.go", written).as_deref(), Some("clubs"));
    // What is not written out, and what says nothing new.
    assert_eq!(table("a.go", "func (Club) TableName() string { return name }").as_deref(), Some("-"));
    assert_eq!(table("a.go", "func (Club) TableName() string { return \"CLUB\" }").as_deref(), Some("-"));
    assert_eq!(table("a.go", "func (Club) TableName() string {\n\n\n\n\treturn \"clubs\" }").as_deref(), Some("-"));
    // The last one counts.
    assert_eq!(table("a.go", "func (Club) TableName() string { return \"a\" }\nfunc (Club) TableName() string { return \"b\" }").as_deref(), Some("b"));
}

#[test]
fn a_schema_of_ent_has_its_columns_and_edges_in_methods() {
    let text = "type Club struct {\n\tent.Schema\n}\nfunc (Club) Fields() []ent.Field {\n\treturn []ent.Field{\n\t\tfield.String(\"na\nme\").Optional(),\n\t\tfield.Int( \"goals\").Comment(`field.Any(\"ghost\")`), field.Any(name),\n\t}\n}\n\
        func (c *Club) Edges() []ent.Edge {\n\treturn []ent.Edge{ edge.To(\"players\", kit.Player.Type),\n\t\tedge.To(\"coach\", (*Coach).Type).\n\t\t\tUnique(),\n\
        \t\tedge.From(\"league\", League.Type).Unique().Inverse( \"clubs\"), edge.From(\"fans\", Player.Type), edge.From(\"x\", Fan) }\n}\ntype Bay struct{}\n";
    let (entities, relations) = told(text);
    assert_eq!(entities, ["ent Club 1-3 -: na me String, goals Int -> Player, Coach, League"]);
    let edge = |name: &str, to: &str, cardinality: &str, inverse: &str| {
        format!(
            r#"{{"fromEntity":"Club","fromField":"{name}","toEntity":"{to}","cardinality":"{cardinality}","inverseField":{inverse},"orm":"ent","confidence":"EXTRACTED"}}"#
        )
    };
    let all = [
        edge("players", "Player", "one-to-many", "null"),
        edge("coach", "Coach", "one-to-one", "null"),
        edge("league", "League", "many-to-one", "\"clubs\""),
        edge("fans", "Player", "many-to-many", "null"),
    ];
    assert_eq!(relations, all);
}

#[test]
fn a_method_that_opens_no_block_on_its_line_has_the_next_one() {
    let text = "// ent.Schema\ntype Club struct {\n}\nfunc (Club) Fields() []ent.Field\nfunc (Club) kick() {\n\tfield.Int(\"goals\")\n}\nfunc (Club) Fields() []ent.Field {\n\tfield.Int(\"cars\")";
    assert_eq!(told(text).0, ["ent Club 2-3 -: goals Int, cars Int -> "]);
}

#[test]
fn a_method_on_one_line_has_its_own_block() {
    let text = "// ent.Schema\ntype Club struct {\n}\nfunc (Club) Fields() []ent.Field { return []ent.Field{field.Int(\"goals\")} }\nfunc (Club) kick() {\n\tfield.Int(\"no\")\n}\n";
    assert_eq!(told(text).0, ["ent Club 2-3 -: goals Int -> "]);
    let commented = "// ent.Schema\ntype Club struct {\n}\nfunc (Club) Fields() []ent.Field {\n\tfield.Int(\"goals\") // the club's {\n\t// field.Int(\"old\")\n}\nfunc (Club) kick() {\n\tfield.Int(\"no\")\n}\n";
    assert_eq!(told(commented).0, ["ent Club 2-3 -: goals Int -> "]);
}

#[test]
fn a_comment_or_a_tag_ends_no_struct() {
    let cap = "type Cap struct {\n\tgorm.Model\n\tPeak string\n}\n";
    for comment in ["// the keeper's size 🧤", "// one of {", "// or }", "/* a keeper's { */", "// `", "/* }\n\tkeeper's { */"] {
        let glove = format!("type Glove struct {{\n\tgorm.Model\n\tSize string {comment}\n\tGrip int\n}}\n");
        let end = glove.lines().count();
        let all = [format!("gorm Glove 1-{end} -: Size string, Grip int -> "), format!("gorm Cap {}-{} -: Peak string -> ", end + 1, end + 4)];
        assert_eq!(told(&[&glove, cap].concat()).0, all, "{comment}");
    }
    let kit = "type Kit struct { gorm.Model; Color string `gorm:\"default:'}'\"`; Link string `gorm:\"default:'https://kits'\"` }\n";
    assert_eq!(told(&[kit, cap].concat()).0, ["gorm Kit 1-1 -: Color string, Link string -> ", "gorm Cap 2-5 -: Peak string -> "]);
    let kit = "type Kit struct {\n\tColor string `gorm:\"column:shade;\n\t\tdefault:'}';\n\t\tcomment:the club's //\"`\n\tLink string }\n";
    assert_eq!(told(&[kit, cap].concat()).0, ["gorm Kit 1-5 -: Color string, Link string -> ", "gorm Cap 6-9 -: Peak string -> "]);
}

#[test]
fn a_type_is_what_its_containers_hold() {
    for (of, held) in [("*[]Club", "Club"), ("[ 3 ] * ...[]\u{a0}kit.Club", "Club"), ("....Club", "Club"), ("[N]Club", ""), ("* [", ""), ("map[a]*[]Club", "")]
    {
        assert_eq!(ref_type(of), held, "{of}");
    }
}
