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
