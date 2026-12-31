import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { RustEntityExtractor } from "./entities.js";

function entitiesOf(sourceText: string): string[] {
  const analysis = extractWithRegex(sourceText, "src/schema.rs", "rust");
  const { entities } = new RustEntityExtractor().extract({ analysis, sourceText, lines: sourceText.split("\n") });
  return entities.map((e) => `${e.name} ${e.line}-${e.endLine}: ${e.properties.map((p) => `${p.name} ${p.type}`).join(", ")}`);
}

describe("Diesel tables", () => {
  it("in a comment or a text are none, and hide no table behind them", () => {
    expect(entitiesOf(`//! The macro is table! { ... }
/// Written by table!
/* table! { */
const HELP: &str = "table! {";
table! {
    clubs (id) {
        id -> Int4,
    }
}
// table! {
table! {
    kits (id) {
        id -> Int4,
    }
}
`)).toEqual(["Club 5-9: id Int4", "Kit 11-15: id Int4"]);
  });
});

describe("relations and models in a comment", () => {
  const relationsOf = (sourceText: string) =>
    new RustEntityExtractor().extract({ analysis: { language: "rust", classes: [] } as never, sourceText, lines: sourceText.split("\n") })
      .relations.map((r) => `${r.fromEntity}.${r.fromField} ${r.cardinality} ${r.toEntity}`);

  it("say nothing of Diesel tables", () => {
    expect(relationsOf(`
/*
joinable!(goals -> clubs (club_id));
allow_tables_to_appear_in_same_query!(clubs, goals);
*/
joinable!(players -> clubs (club_id));
/* #[belongs_to(Club)]
struct Car; */
#[belongs_to(Garage)]
/* struct Van */
struct Mechanic { id: i32 }
`)).toEqual(["Player.club many-to-one Club", "Mechanic.garage many-to-one Garage"]);
  });

  it("say nothing of SeaORM models, and hide no field and no variant behind them", () => {
    const source = `
/*
#[derive(DeriveEntityModel)]
#[sea_orm(table_name = "old_kits")]
pub struct Model { pub id: i32 }
pub enum Relation {
    #[sea_orm(has_many = "super::goal::Entity")]
    Goal,
}
*/
#[derive(DeriveEntityModel)]
#[sea_orm(table_name = "kits")]
/* was: struct Kit { */
pub struct Model {
    pub id: i32, /* pub number: i32, */
    /*
    pub shirt: String,
    */
    #[sea_orm(default_value = "https://league.example")] pub link: String,
}
pub enum Relation {
    /* #[sea_orm(has_many = "super::shirt::Entity")]
    Shirt,
    */
    #[sea_orm(belongs_to = "super::club::Entity", from = "Column::ClubId")]
    Club,
}
`;
    expect(entitiesOf(source)).toEqual(["Kit 14-20: id i32, link String"]);
    expect(relationsOf(source)).toEqual(["Kit.club many-to-one Club"]);
  });
});

describe("SeaORM models", () => {
  it("name the type behind a reference with a lifetime", () => {
    expect(entitiesOf(`use sea_orm::entity::prelude::*;

#[derive(Clone, DeriveEntityModel)]
#[sea_orm(table_name = "kits")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i32,
    pub shirt: &'static mut Shirt,
    pub number: &'static str,
}
`)).toEqual(["Kit 5-10: id i32, shirt Shirt, number str"]);
  });
});
