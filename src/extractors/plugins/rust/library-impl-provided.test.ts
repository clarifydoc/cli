import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A project trait's provided method (a default body in the trait) called on a library type the project implements the
 * trait for, where the impl does not override it, runs the trait's body: the library type cannot have its own impl of a
 * project trait, so the default is the one definition. An empty impl (`impl Tuning for TcpStream {}`) takes every method
 * from the trait. A method the impl overrides reaches the impl's. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "Cargo.toml": `[package]
name = "garage"
version = "0.1.0"
edition = "2021"
`,
  "src/lib.rs": `pub mod decoder;
pub mod tuning;
pub mod pit;
pub mod laps;
`,
  "src/decoder.rs": `use std::time::Duration;

pub trait CarDecoder {
    fn decode_car(&self, raw: &str) -> String {
        raw.to_string()
    }

    fn label(&self) -> String;
}

impl CarDecoder for Duration {
    fn label(&self) -> String {
        "duration".to_string()
    }
}

impl CarDecoder for u32 {
    fn decode_car(&self, raw: &str) -> String {
        format!("{}{}", self, raw)
    }

    fn label(&self) -> String {
        "number".to_string()
    }
}
`,
  "src/tuning.rs": `use std::net::TcpStream;

pub trait Tuning {
    fn set_boost(&mut self, level: u32) -> u32 {
        level
    }

    fn set_gear(&mut self, gears: [u32; 2]) -> u32 {
        gears[0] + 1
    }
}

impl Tuning for TcpStream {}
`,
  "src/pit.rs": `use std::net::TcpStream;
use crate::tuning::*;

pub struct PitCrew;

impl PitCrew {
    pub fn prepare(&self, engine: &mut TcpStream) {
        engine.set_boost(3);
        engine.set_gear([2, 3]);
    }
}
`,
  "src/laps.rs": `use std::time::Duration;
use crate::decoder::CarDecoder;

pub fn decode_lap(lap: Duration) -> String {
    lap.decode_car("lap")
}

pub fn decode_count(count: u32) -> String {
    count.decode_car("laps")
}
`,
};

describe("Rust provided trait methods on a library type", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  const linksOf = (symbol: string, callName: string) =>
    (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === symbol && l.callName === callName)
      .map((l) => `${l.targetFile}:${l.targetLine} ${l.targetSymbol}`);

  it("reaches the trait's default body the impl leaves alone", () => {
    expect(linksOf("decode_lap", "lap.decode_car")).toEqual(["src/decoder.rs:4 CarDecoder.decode_car"]);
  });

  it("reaches the impl's override", () => {
    expect(linksOf("decode_count", "count.decode_car")).toEqual(["src/decoder.rs:18 u32.decode_car"]);
  });

  it("reaches every default body through an empty impl", () => {
    expect(linksOf("PitCrew.prepare", "engine.set_boost")).toEqual(["src/tuning.rs:4 Tuning.set_boost"]);
    expect(linksOf("PitCrew.prepare", "engine.set_gear")).toEqual(["src/tuning.rs:8 Tuning.set_gear"]);
  });
});
