import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";

const analyze = (...lines: string[]) => extractWithRegex(lines.join("\n"), "src/lib.rs", "rust");
/** What each function states of its parameters' values, beside their types. */
const held = (...lines: string[]) => {
  const { functions, classes } = analyze(...lines);
  return Object.fromEntries([...functions, ...classes.flatMap((c) => c.methods)].map((f) => [f.name, (f.localTypes ?? []).map((l) => `${l.name}: ${l.type}`)]));
};

describe("a framework's wrapper of shared state", () => {
  it("answers as what is in it", () => {
    expect(held(
      "use actix_web::web;",
      "use axum::{extract::State, Extension};",
      "async fn sign(clubs: web::Data<ClubStore>) { clubs.sign(); }",
      "async fn play(State(clubs): State<Arc<ClubStore>>, Extension(mut cup): Extension<Cup>, page: Query<Page>) {",
      "    clubs.play();",
      "}",
      "async fn whole(clubs: axum::extract::State<ClubStore>, kits: poem::web::Data<&KitRoom>) {}",
    )).toEqual({
      sign: ["clubs: ClubStore"],
      play: ["clubs: Arc<ClubStore>", "cup: Cup"],
      whole: ["clubs: ClubStore", "kits: KitRoom"],
    });
  });

  it("keeps the type of the parameter as it is written", () => {
    const { functions } = analyze("use rocket::State;", "fn sign(clubs: &State<ClubStore>) {}");
    expect(functions[0]!.params).toEqual([{ name: "clubs", type: "State<ClubStore>", defaultValue: null }]);
  });

  it("is known by another name that the file gives it, and passes over its lifetime (real-repo FP)", () => {
    expect(held(
      "use tauri::State as DeskState;",
      "pub struct State;",
      "impl State {",
      "    fn train(&self, squad: DeskState<'_, super::squad::State>, own: DeskState<'_, State>) {}",
      "}",
    )).toEqual({ train: ["squad: super::squad::State", "own: State"] });
  });

  it("is no type of the project, and no name that is a part of the value", () => {
    expect(held("use crate::pitch::State;", "use axum::Router;", "fn sign(clubs: State<ClubStore>) {}")).toEqual({ sign: [] });
    expect(held("use axum::extract::State;", "fn sign(State(Clubs { db, .. }): State<Clubs>, State(Bench(sub)): State<Bench<Sub>>) {}")).toEqual({ sign: [] });
    expect(held("fn sign(clubs: State<ClubStore>) {}")).toEqual({ sign: [] });
  });

  it("leaves a name that the body binds again by a call", () => {
    const { functions } = analyze("use rocket::State;", "fn sign(clubs: &State<ClubStore>) {", "    let clubs = clubs.bench();", "    clubs.sign();", "}");
    expect(functions[0]!.localTypes).toEqual([{ name: "clubs", type: "", from: "clubs.bench()" }]);
  });

  it("is seen through where an alias stands for it", () => {
    const { typeAliases } = analyze(
      "use std::sync::Arc;",
      "pub type Clubs<'a> = &'a rocket::State<Arc<ClubStore>>;",
      "pub type Kits = Arc<KitRoom>;",
      "pub type Pitch = crate::State<Grass>;",
    );
    expect(typeAliases!.map((a) => `${a.name} = ${a.type}`)).toEqual(["Clubs = Arc<ClubStore>", "Kits = Arc<KitRoom>", "Pitch = crate::State<Grass>"]);
  });
});
