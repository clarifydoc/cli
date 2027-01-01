//! The tables that classes and calls declare, for the mappers of JavaScript: TypeORM, MikroORM, Lucid, Sequelize, Mongoose,
//! Drizzle and Convex, and the types that Supabase writes for a database.
//!
//! They are read from the lines as they are written, put together to whole statements. A table that a class declares goes
//! into that class; one that a call declares gets a class of its own.

mod convex;
mod decorated;
mod drizzle;
mod mongoose;
mod sequelize;
mod supabase;

use std::borrow::Cow;

use file_core::Source;
use file_program::Statement;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use crate::index::Index;
use crate::records::{Analysis, Class, EntityRelation, Property, SchemaOp, Text};
use crate::shared::entities::{items, logical_lines, match_bracket};

#[derive(Default)]
pub struct Entities<'t> {
    pub entities: Vec<Class<'t>>,
    pub relations: Vec<EntityRelation<'t>>,
    /// The steps of a migration. No mapper of JavaScript is read for them.
    pub schema_ops: Vec<SchemaOp<'t>>,
}

/// What a file says, for those that look for tables in it.
struct Written<'a, 't> {
    text: &'t str,
    lines: &'a [Cow<'t, str>],
    statements: &'a [Statement<'a>],
    analysis: &'a Analysis<'t>,
}

/// The tables that a file declares, and how they belong to each other.
///
// port: src/extractors/entities/index.ts#extractEntities@1d5650c948ee
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extract@498d5cf91f2e
pub fn extract_entities<'t>(index: &Index<'t>, analysis: &Analysis<'t>) -> Entities<'t> {
    let mut found = Entities::default();
    if !has_markers(index.text) {
        return found;
    }
    let lines = Source::new(index.text).lines();
    let statements = logical_lines(lines.iter().map(|line| &**line));
    let file = Written { text: index.text, lines: &lines, statements: &statements, analysis };
    decorated::extract(&file, &mut found);
    sequelize::extract(&file, &mut found);
    mongoose::extract(&file, &mut found);
    if js_regex!(r"\b(?:pg|mysql|sqlite|singlestore)Table\s*\(").test(file.text) {
        drizzle::extract(&file, &mut found);
    }
    if js_regex!(r"\bdefineTable\s*\(").test(file.text) && js_regex!(r#"["']convex\/server["']"#).test(file.text) {
        convex::extract(&file, &mut found);
    }
    if js_regex!(r"\bTables\s*:\s*\{").test(file.text) {
        supabase::extract(index, &mut found);
    }
    found
}

/// A text from one of its brackets to the one that closes it, or to the end.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.balancedBlock@e0c63616e923
fn balanced_block(text: &str, open: usize) -> &str {
    match_bracket(text, open).map_or(&text[open..], |close| &text[open..=close])
}

/// The names in an object without its braces, each with what stands behind its colon.
fn named_values(object: &str) -> impl Iterator<Item = (&str, &str)> {
    items(object).into_iter().filter_map(|part| {
        let found = js_regex!(r#"^["'`]?([A-Za-z_$][\w$]*)["'`]?\s*:\s*([^]*)$"#).exec(trim(part), 0)?;
        Some((found.get(1)?, found.get(2)?))
    })
}

/// A name with a small first letter.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.lcFirst@f8d9eca643c0
fn lc_first<'t>(name: &str) -> Text<'t> {
    let mut letters = name.chars();
    letters.next().map_or_else(String::new, |first| first.to_lowercase().chain(letters).collect()).into()
}

/// Whether a text has a sign that one of the mappers leaves.
///
// port: src/extractors/entities/index.ts#JS_MARKERS@511057479de7
fn has_markers(text: &str) -> bool {
    js_regex!(
        r"@(?:Entity|Embeddable|Column|Property|PrimaryGeneratedColumn|PrimaryColumn|ObjectIdColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|OneToMany|ManyToOne|OneToOne|ManyToMany|JoinColumn|JoinTable|Enum|Embedded|RelationId)\b|\bsequelize\b|@adonisjs\/lucid|\bDataTypes\b|\bmongoose\b|\bnew\s+(?:[\w$]+\.)?Schema\s*\(|\b(?:pg|mysql|sqlite|singlestore)Table\s*\(|\bTables\s*:\s*\{|\bdefineTable\s*\("
    )
    .test(text)
}

/// Puts what is known of the tables into the classes that declare them, and adds a class for each of the others.
///
// port: src/extractors/entities/index.ts#mergeEntities@f9c404a69184
pub fn merge_entities<'t>(classes: &mut Vec<Class<'t>>, entities: Vec<Class<'t>>, relations: &[EntityRelation<'t>]) {
    for entity in entities {
        // Two classes of one name are told apart by their line.
        let of_line = classes.iter().position(|class| class.name == entity.name && class.line == entity.line);
        match of_line.or_else(|| classes.iter().position(|class| class.name == entity.name)) {
            Some(at) => merge_entity(&mut classes[at], entity),
            None => classes.push(entity),
        }
    }
    prune_non_columns(classes, relations);
}

fn merge_entity<'t>(class: &mut Class<'t>, entity: Class<'t>) {
    // What a class did not have before stands behind all that it had.
    if class.markers.is_empty() {
        class.order.push(("markers", "assignedMembers"));
    }
    add_missing(&mut class.markers, entity.markers);
    merge_columns(&mut class.properties, entity.properties, class.markers.iter().any(|marker| marker == "enum"));
    add_missing(&mut class.implements, entity.implements);
    if class.table_name.is_none() && entity.table_name.is_some() {
        class.table_name = entity.table_name;
        class.order.push(("tableName", "assignedMembers"));
    }
}

fn add_missing<'t>(all: &mut Vec<Text<'t>>, more: Vec<Text<'t>>) {
    for one in more {
        file_program::add_once(all, one);
    }
}

/// Adds the columns that a class does not have as members. A static member is no column, unless the table names it.
fn merge_columns<'t>(members: &mut Vec<Property<'t>>, columns: Vec<Property<'t>>, keeps_static: bool) {
    let mapped: LookupSet<Text> = columns.iter().map(|column| column.name.clone()).collect();
    let mut known = LookupMap::new();
    for (at, member) in members.iter().enumerate() {
        known.insert(member.name.clone(), at);
    }
    for column in columns {
        match known.get(&column.name) {
            None => members.push(column),
            Some(&at) if members[at].column.is_none() => members[at].column = column.column,
            Some(_) => {}
        }
    }
    if !keeps_static {
        members.retain(|member| !member.is_static || mapped.contains(&member.name));
    }
}

/// Takes the members out of the tables that stand for another table: that is a relation and no column. The one that holds the
/// key of a relation stays.
///
// port: src/extractors/entities/index.ts#pruneNonColumns@7413b9830301
fn prune_non_columns(classes: &mut [Class], relations: &[EntityRelation]) {
    // A relation that says where its class stands belongs to that one alone.
    let mut fields: LookupMap<(&str, Option<u32>), LookupSet<&str>> = LookupMap::new();
    let mut keys: LookupMap<(&str, Option<u32>), LookupSet<&str>> = LookupMap::new();
    for relation in relations {
        let of = (&*relation.from_entity, relation.from_line);
        fields.entry(of).or_default().insert(&relation.from_field);
        if let Some(Some(key)) = &relation.foreign_key {
            keys.entry(of).or_default().insert(key);
        }
    }
    for class in classes.iter_mut().filter(|class| class.markers.iter().any(|marker| marker == "entity")) {
        let (of_line, of_name) = ((&*class.name, Some(class.line)), (&*class.name, None));
        let Some(fields) = fields.get(&of_line).or_else(|| fields.get(&of_name)) else { continue };
        let keys = keys.get(&of_line).or_else(|| keys.get(&of_name));
        class.properties.retain(|member| !fields.contains(&*member.name) || keys.is_some_and(|keys| keys.contains(&*member.name)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// The tables of a text, given the classes that it has: each in one line, and each relation in one.
    fn told(text: &str, classes: Vec<Class<'static>>) -> Vec<String> {
        with_tree(text, |index| {
            let mut analysis = Analysis { classes, imports: imports_of(text), ..Analysis::default() };
            let found = extract_entities(index, &analysis);
            merge_entities(&mut analysis.classes, found.entities, &found.relations);
            analysis.classes.iter().map(of_class).chain(found.relations.iter().map(of_relation)).collect()
        })
    }

    fn imports_of(text: &str) -> Vec<crate::records::Import<'static>> {
        let sources = text.split("from \"").skip(1).filter_map(|rest| Some(rest.split_once('"')?.0.to_string()));
        sources.map(|source| crate::records::Import { source: source.into(), ..Default::default() }).collect()
    }

    fn of_class(class: &Class) -> String {
        let field = |field: &Property| {
            let column = field.column.as_ref().map_or(String::new(), |column| format!("={column}"));
            format!("{}{column} {}", field.name, field.of.as_deref().unwrap_or("-"))
        };
        let table = class.table_name.as_ref().map_or(String::new(), |table| format!("={table}"));
        let fields: Vec<_> = class.properties.iter().map(field).collect();
        format!("{}{table} {} {}-{} [{}]: {}", class.name, class.markers.join("+"), class.line, class.end_line, class.implements.join(","), fields.join(", "))
    }

    fn of_relation(of: &EntityRelation) -> String {
        let said = |name: &str, value: &Option<Option<Text>>| match value {
            None => String::new(),
            Some(value) => format!(" {name}={}", value.as_deref().unwrap_or("-")),
        };
        let more = [said("key", &of.foreign_key), said("inverse", &of.inverse_field), said("join", &of.join_table)].concat();
        let optional = of.optional.map_or(String::new(), |optional| format!(" optional={optional}"));
        format!("{}.{} {} {}{more}{optional} {}", of.from_entity, of.from_field, of.cardinality, of.to_entity, of.confidence.unwrap())
    }

    fn class(name: &'static str, lines: (u32, u32), decorators: &[&'static str], members: &[&'static str]) -> Class<'static> {
        Class {
            name: name.into(),
            line: lines.0,
            end_line: lines.1,
            decorators: decorators.iter().map(|decorator| (*decorator).into()).collect(),
            properties: members.iter().map(|name| Property { name: (*name).into(), ..Property::default() }).collect(),
            ..Class::default()
        }
    }

    #[test]
    fn a_class_says_with_decorators_what_it_holds() {
        let text = r#"import { Entity } from "typeorm";
@Entity({ schema: "cup", name: "all_players" })
export class Player extends Person {
  @PrimaryGeneratedColumn() id: number;
  @Column({ type: "varchar", length: 40, name: "short_name" })
  shortName?: string;
  @Column("text", { name: "bio" }) bio = "";
  @ManyToOne(() => Club, (club) => club.players, { nullable: true })
  @JoinColumn({ name: "club_id" })
  club: Club | null;
  @ManyToMany((of) => Match) @JoinTable({ name: "players_matches" }) matches: Match[];
  @OneToMany("Goal", "scorer") goals?: Collection<Goal>;
  @OneToOne(lazy) coach!: Promise<Coach>; @OneToOne(lazy) born: Date;
  @ForeignKeyColumn(() => LeagueTable) leagueId: string;
  @Column() rating: Map<string, 
    number>;
  @Other() plain: string; /* a */ @Column({ // so
    type: 'int' }) scored = 0;
  @Column() score(): number { return 1; }
  @OneToOne(lazy) shirt: Kit;
}
// @Entity()
class Plain { @Column() a: string; }
/** */
@Embeddable()
@Index(["x"], {
  unique: true,
})
class Name { @Property({ columnName: `first` }) first: string }
"#;
        let classes = vec![
            class("Player", (3, 21), &[r#"Entity({ schema: "cup", name: "all_players" })"#], &["id", "shortName", "club", "plain", "leagueId", "goals"]),
            class("Plain", (23, 23), &[], &["a"]),
            class("Name", (29, 29), &[], &[]),
        ];
        let expected = [
            "Player=all_players entity+typeorm 3-21 [Club,Match,Goal,Coach,LeagueTable,Kit]: id -, shortName=short_name -, plain -, leagueId -, bio text, rating Map<string,",
            "Plain  23-23 []: a -",
            "Name entity+typeorm 29-29 []: first string",
            "Player.club many-to-one Club key=club_id inverse=players join=- optional=true EXTRACTED",
            "Player.matches many-to-many Match key=- inverse=- join=players_matches optional=false EXTRACTED",
            "Player.goals one-to-many Goal key=- inverse=- join=- optional=true EXTRACTED",
            "Player.coach one-to-one Coach key=- inverse=- join=- optional=false INFERRED",
            "Player.leagueId many-to-one LeagueTable key=leagueId inverse=- join=- optional=false EXTRACTED",
            "Player.shirt one-to-one Kit key=- inverse=- join=- optional=false INFERRED",
        ];
        assert_eq!(told(text, classes), expected);
    }

    #[test]
    fn a_mapper_of_lucid_or_of_the_project_is_known_by_its_import() {
        let lucid = "import { BaseModel } from \"@adonisjs/lucid/orm\";\nclass Club extends BaseModel {\n  static table = 'all_clubs'\n  @column.dateTime() declare since: DateTime\n  @hasMany(() => Player) declare players: HasMany<typeof Player>\n}\n";
        with_tree(lucid, |index| {
            let import = crate::records::Import { source: "@adonisjs/lucid/orm".into(), specifiers: vec!["BaseModel".into()], ..Default::default() };
            let static_table = Property { name: "table".into(), is_static: true, ..Property::default() };
            let club = Class { extends: Some("BaseModel".into()), properties: vec![static_table], ..class("Club", (2, 6), &[], &["since", "players"]) };
            let mut analysis = Analysis { imports: vec![import], classes: vec![club], ..Analysis::default() };
            let found = extract_entities(index, &analysis);
            merge_entities(&mut analysis.classes, found.entities, &found.relations);
            assert_eq!(of_class(&analysis.classes[0]), "Club=all_clubs entity+lucid 2-6 [Player]: since DateTime");
            assert_eq!(of_relation(&found.relations[0]), "Club.players one-to-many Player key=- inverse=- join=- optional=false EXTRACTED");
        });
        let own = "@Table({ name: 'kits' })\nclass Kit {\n  @Column() size: number\n}\n// @JoinColumn\n";
        with_tree(own, |index| {
            let import = crate::records::Import { source: "@league/sql-tools".into(), specifiers: vec!["Table".into()], ..Default::default() };
            let analysis = Analysis { imports: vec![import], classes: vec![class("Kit", (2, 4), &["Table({ name: 'kits' })"], &[])], ..Analysis::default() };
            assert_eq!(extract_entities(index, &analysis).entities.iter().map(of_class).collect::<Vec<_>>(), ["Kit=kits entity+sql-tools 2-4 []: size number"]);
        });
    }

    #[test]
    fn calls_declare_the_tables_of_sequelize_and_mongoose() {
        let text = r#"import { DataTypes } from "sequelize";
const Club = sequelize.define("Club", {
  name: { type: DataTypes.STRING, allowNull: false }, // the {name
  "founded": DataTypes.DATE, city: Sequelize.STRING, odd: 7, ...more,
}, { tableName: "all_clubs" });
Player.init({ name: DataTypes.STRING }, { sequelize, tableName: 'player' });
Club.hasMany(Player, { as: "squad", foreignKey: 'clubId' });
Player.belongsTo(Club);
Player.belongsToMany(Match, { through: "lineups", as: `games` }); Club.hasOne(Coach);
Unknown.hasMany(Goal, options);
const fanSchema = new mongoose.Schema<Fan>({
  name: String, tags: [String], age: { type: Number, min: 1 },
  club: { type: ObjectId, ref: "Team" }, friends: [{ type: ObjectId, ref: 'Fan' }], "seats": { type: [ObjectId], ref: `Seat` }, none: null,
}, { timestamps: true });
export const Fan = mongoose.model<Fan>("Fan", fanSchema);
const Team = model("Team", new Schema({ fans: [{ type: Schema.Types.ObjectId, ref: "Fan" }] }));
const Odd = model("Odd", missing);
const seatSchema = new Schema({ a: 1
"#;
        let expected = [
            "Player entity+sequelize 6-9 [Club,Match]: name STRING",
            "Club=all_clubs entity+sequelize 2-2 [Player]: name STRING, founded DATE, city STRING, odd -",
            "Fan entity+mongoose 11-11 [Team,Fan,Seat]: name String, tags String, age Number, none null",
            "Team entity+mongoose 16-16 [Fan]: ",
            "Odd entity+mongoose 17-17 []: ",
            "Club.squad one-to-many Player key=clubId join=- EXTRACTED",
            "Player.club many-to-one Club key=- join=- EXTRACTED",
            "Player.games many-to-many Match key=- join=lineups EXTRACTED",
            "Unknown.goal one-to-many Goal key=- join=- EXTRACTED",
            "Fan.club many-to-one Team inverse=fans INFERRED",
            "Fan.friends one-to-many Fan EXTRACTED",
            "Fan.seats one-to-many Seat EXTRACTED",
            "Team.fans one-to-many Fan inverse=club INFERRED",
        ];
        assert_eq!(told(text, vec![class("Player", (6, 9), &[], &[])]), expected);
    }

    #[test]
    fn variables_are_the_tables_of_drizzle() {
        let text = r#"export const clubs = pgTable("clubs", { id: serial("id").primaryKey(), shortName: text("short_name"), 'city': text(), odd, n: 1 });
const players = sqliteTable('all_players', {
  id: integer("id"), // key
  clubId: integer("club_id").references((): AnyPgColumn => clubs.id),
  captain: integer("captain").references(() => players.id), league: integer().references(() => leagues.id, { onDelete: "x, y" }),
}, (t) => ({ i: index("x").on(t.id) }));
"#;
        let expected = [
            "clubs entity+drizzle 1-1 []: id serial, shortName=short_name text, city text",
            "players=all_players entity+drizzle 2-2 [clubs,leagues]: id integer, clubId=club_id integer, captain integer, league integer",
            "players.clubId many-to-one clubs key=clubId EXTRACTED",
            "players.league many-to-one leagues key=league EXTRACTED",
        ];
        assert_eq!(told(text, vec![]), expected);
    }

    #[test]
    fn keys_are_the_tables_of_convex() {
        let text = r#"import { defineSchema, defineTable } from "convex/server";
export default defineSchema({
  clubs: defineTable({ name: v.string(), league: v.id("leagues"), cup: v.optional(v.id("cups")), players: v.array(v.id('players')), odd: other }).index("a", ["b"]),
  "leagues": defineTable(v.object({ clubs: v.array(v.object({ a: v.id("clubs") })), again: v.id("clubs") })),
  open: defineTable({ a: v.string()
"#;
        let expected = [
            "clubs entity+convex 3-3 [leagues,cups,players]: name string, league Id<\"leagues\">, cup Id<\"cups\">, odd -",
            "leagues entity+convex 4-4 [clubs]: clubs array, again Id<\"clubs\">",
            "open entity+convex 5-5 []: a string",
            "clubs.league many-to-one leagues key=league EXTRACTED",
            "clubs.cup many-to-one cups key=cup optional=true EXTRACTED",
            "clubs.players one-to-many players key=- EXTRACTED",
            "leagues.again many-to-one clubs key=again EXTRACTED",
        ];
        assert_eq!(told(text, vec![]), expected);
    }

    #[test]
    fn a_type_of_supabase_has_the_tables_of_a_database() {
        let text = r#"export type Database = {
  public: {
    Tables: {
      clubs: {
        Row: {
          id: number
          name: string | null
          kind: "home;" | "away"
          league_id:
            | string
            | null
          tags: Array<{ a: string, b: number }>;
        }
        Insert: { id?: number }
        Relationships: [
          { foreignKeyName: "a", columns: ["league_id"], referencedRelation: "leagues", referencedColumns: ["id"] },
          { columns: ["other"], referencedRelation: "nothing" }, { columns: ["id"], referencedRelation: "clubs" }, { columns: [] },
        ]
      }
      leagues: { Row: { id: string }; Relationships: [] }
      odd: string; empty: { Insert: { a: 1 } }
    }
    Views: {}
  }
  cup: { Tables: { leagues: { Row: { a: 1 } }, matches: { Row: { "id": bigint, 'é': 1 } } } }
}
type B = { Tables: { a: { Row: { a: 1 } } ]
"#;
        let expected = [
            "clubs entity+supabase 4-4 [leagues]: id number, name string | null, kind \"home;\" | \"away\", league_id | string | null, tags Array<{ a: string, b: number }>",
            "leagues entity+supabase 20-20 []: id string",
            "matches entity+supabase 25-25 []: id bigint",
            "clubs.league_id many-to-one leagues key=league_id EXTRACTED",
        ];
        assert_eq!(told(text, vec![]), expected);
    }

    #[test]
    fn what_a_class_did_not_have_stands_behind_the_rest() {
        let keys = |class: &Class| model::Writer::text_of(|out| crate::records::Column::write(class, out));
        let table = Class { markers: vec!["entity".into()], table_name: Some("kits".into()), ..class("Kit", (1, 1), &[], &["size"]) };
        let mut classes = vec![Class { owner: Some("Club".into()), assigned_members: vec!["wash".into()], ..class("Kit", (4, 4), &[], &["size"]) }];
        merge_entities(&mut classes, vec![table], &[]);
        assert!(keys(&classes[0]).ends_with(r#""owner":"Club","assignedMembers":["wash"],"markers":["entity"],"tableName":"kits"}"#));
    }
}
