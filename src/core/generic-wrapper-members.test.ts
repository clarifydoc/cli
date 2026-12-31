import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis, SymbolLink } from "../types/analysis.js";

/**
 * A member chain through a project generic wrapper's own value member (`club.Info.Value.FoundedDate()` with
 * `Info: LazyRef<ClubInfo>` and `LazyRef<TChild>` declaring `TChild Value`) reads the member as the type argument written
 * at that position, and so does a method returning the class's type parameter (`Get()`, Java `get()`), whichever twin of
 * another arity the file declares beside it (`LazyRef<TParent, TChild>`) (real-repo FP, renamed). A C++ call named by the last two names of a longer path (`cast<Pick>(&e)->type.opt_kind(` named
 * `type.opt_kind`) is never refused a guess by a local of that name another block declares, a Go `ctx.ctx.Deadline()` named
 * `ctx.Deadline` is never typed as the method's own receiver but as its field of that name (`b.left.Insert(` inside
 * `Insert(left *Bracket)` reaches `Bracket.Insert`, a C++ `mates[0]->captain->Touch()` beside a `Player* captain` parameter
 * reaches `Player.Touch` through the field), and a local named for the field still types it
 * (`spare := r.spare.Clone()`); the caller's field of the name still vetoes a guess, and so does a Rust parameter of the
 * name typed by a library where no project field of the name holds the target's class (`|v| v.link.is_empty()`).
 */
const PROJECTS: Record<string, Record<string, string>> = {
  csharp: {
    "League/League.csproj": `<Project Sdk="Microsoft.NET.Sdk"></Project>\n`,
    "League/Data/LazyRef.cs": `namespace League.Data
{
    public class LazyRef<TChild>
    {
        protected TChild _value;

        public TChild Value
        {
            get
            {
                Load();
                return _value;
            }
        }

        public TChild Get()
        {
            return _value;
        }

        public virtual void Load()
        {
        }
    }

    public class Pairing<TLeft, TRight>
    {
        public TLeft First { get; set; }
        public TRight Second { get; set; }
    }

    internal class LazyRef<TParent, TChild> : LazyRef<TChild>
    {
        public override void Load()
        {
        }
    }
}
`,
    "League/Clubs/Club.cs": `using System;
using League.Data;

namespace League.Clubs
{
    public class ClubInfo
    {
        public DateTime FoundedDate()
        {
            return DateTime.Now;
        }
    }

    public class StadiumInfo
    {
        public DateTime FoundedDate()
        {
            return DateTime.MinValue;
        }
    }

    public class Club
    {
        public LazyRef<ClubInfo> Info { get; set; }
        public Pairing<StadiumInfo, ClubInfo> Grounds { get; set; }
    }
}
`,
    "League/Reports/ClubReport.cs": `using League.Clubs;
using League.Data;

namespace League.Reports
{
    public class ClubReport
    {
        public string Founded(Club club)
        {
            return club.Info.Value.FoundedDate().ToString("yyyy-MM-dd");
        }

        public string Loaded(Club club)
        {
            return club.Info.Get().FoundedDate().ToString();
        }

        public string Second(Club club)
        {
            return club.Grounds.Second.FoundedDate().ToString();
        }

        public string First(Club club)
        {
            return club.Grounds.First.FoundedDate().ToString();
        }
    }
}
`,
  },
  java: {
    "pom.xml": "<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>league</artifactId><version>1</version></project>\n",
    "src/main/java/com/example/league/Holder.java": `package com.example.league;

public class Holder<T> {
    private T value;

    public T get() {
        return value;
    }
}
`,
    "src/main/java/com/example/league/Club.java": "package com.example.league;\n\npublic class Club {\n    public void promote() {}\n}\n",
    "src/main/java/com/example/league/Car.java": "package com.example.league;\n\npublic class Car {\n    public void promote() {}\n}\n",
    "src/main/java/com/example/league/Board.java": `package com.example.league;

public class Board {
    private Holder<Club> club;

    public void run() {
        this.club.get().promote();
    }
}
`,
  },
  go: {
    "go.mod": "module example.com/league\n\ngo 1.21\n",
    "match/kit.go": `package match

type Kit struct {
	size int
}

func (k *Kit) Clone() *Kit {
	return &Kit{size: k.size}
}

type KitRef struct {
	spare *Kit
}

func (r *KitRef) Copy() *Kit {
	spare := r.spare.Clone()
	return spare
}
`,
    "match/bracket.go": `package match

type Wheel struct {
	speed int
}

func (w *Wheel) Rotate(by *Bracket) {}

type Bracket struct {
	left  *Bracket
	right *Bracket
	wheel *Wheel
}

func (b *Bracket) Insert(left *Bracket, v int) {
	b.left.Insert(nil, v)
}

func (b *Bracket) Rotate(right *Bracket) {
	b.right.Rotate(nil)
}

func (b *Bracket) Swap(wheel *Bracket) {
	b.wheel.Rotate(nil)
}

type Lineup struct {
	next *Lineup
}

func (next *Lineup) Size() int {
	return next.next.Size()
}
`,
    "match/reader.go": "package match\n\ntype LineReader interface {\n\tReadLine(delim byte) ([]byte, error)\n}\n",
    "match/parser.go": `package match

import (
	"bufio"
	"context"
	"time"
)

type parser struct {
	feed *bufio.Reader
}

func (g *parser) next() ([]byte, error) {
	return g.feed.ReadLine(0)
}

type Fixture struct {
	ctx context.Context
}

func (ctx *Fixture) Deadline() (time.Time, bool) {
	return ctx.ctx.Deadline()
}
`,
  },
  rust: {
    "Cargo.toml": `[workspace]\nmembers = ["crates/garage", "crates/pitstop"]\n`,
    "crates/garage/Cargo.toml": `[package]\nname = "garage"\nversion = "0.1.0"\n`,
    "crates/pitstop/Cargo.toml": `[package]\nname = "pitstop"\nversion = "0.1.0"\n\n[dependencies]\ngarage = { path = "../garage" }\nbrochure = "2"\nlink = "2"\n`,
    "crates/garage/src/lib.rs": "pub mod tyre_limit;\n",
    "crates/garage/src/tyre_limit.rs": `pub struct TyreLimitForm {
  pub front: Option<i32>,
}

impl TyreLimitForm {
  fn is_empty(&self) -> bool {
    self.front.is_none()
  }
}

pub fn save(form: &TyreLimitForm) -> bool {
  if form.is_empty() {
    return false;
  }
  true
}
`,
    "crates/pitstop/src/lib.rs": `use garage::tyre_limit::save;
use link::Link;
use brochure::Page;

fn read_brochure(html: String, link: &Link) -> Option<Link> {
  let page = Page::from_string(html).ok()?;
  page
    .gallery
    .images
    .first()
    .filter(|v| !v.link.is_empty())
    .and_then(|v| link.join(&v.link).ok())
}
`,
  },
  cpp: {
    "CMakeLists.txt": "project(league CXX)\n",
    "include/league/ref.h": `#pragma once

namespace league {

struct Ref {
  int opt_kind() const { return kind_; }
  int kind_ = 0;
};

struct Shirt {
  int number() const { return 7; }
};

struct Move {
  int kind = 0;
};

struct Pick : Move {
  Ref type;
};

template <typename T>
T* cast(Move* e) {
  return static_cast<T*>(e);
}

}  // namespace league
`,
    "src/player.cc": `#include <vector>

namespace league {

class Player {
 public:
  Player* captain;
  std::vector<Player*> mates;
  void Attach(Player* captain);
  void Touch();
};

class Car {
 public:
  void Touch();
};

void Player::Attach(Player* captain) {
  mates[0]->captain->Touch();
}

void Player::Touch() {}

void Car::Touch() {}

}  // namespace league
`,
    "src/scorer.cc": `#include "league/ref.h"

namespace league {

class Scorer {
 public:
  void Score(Move& move);
  void Decoy();
  void Log(int v);
  Shirt SpareShirt();
};

void Scorer::Score(Move& move) {
  switch (move.kind) {
    case 1: {
      Shirt type = SpareShirt();
      Log(type.number());
      break;
    }
    case 2:
      Log(cast<Pick>(&move)->type.opt_kind());
      break;
  }
}

void Scorer::Decoy() {
  Shirt type = SpareShirt();
  Log(type.opt_kind());
}

void Scorer::Log(int v) {}

Shirt Scorer::SpareShirt() {
  return Shirt();
}

}  // namespace league
`,
  },
};

describe("chains through a generic wrapper's member, and cut path heads", () => {
  let dir: string;
  const summaries: Record<string, ProjectAnalysis> = {};
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-generic-wrapper-"));
    for (const [name, files] of Object.entries(PROJECTS)) {
      for (const [rel, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, name, rel)), { recursive: true });
        await writeFile(join(dir, name, rel), text);
      }
      await analyze({ projectRoot: join(dir, name), outputDir: join(dir, `${name}-out`), lsp: false, gitHistory: false });
      summaries[name] = await loadReportSummary(join(dir, `${name}-out`));
    }
  }, 240_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const targets = (project: string, caller: string, callName: string): string[] =>
    summaries[project]!.symbolLinks
      .filter((l: SymbolLink) => l.sourceSymbol === caller && l.callName === callName)
      .map((l) => `${l.targetFile}::${l.targetSymbol}`);

  it("reads a wrapper's member typed as its type parameter as the written type argument", () => {
    expect(targets("csharp", "ClubReport.Founded", "club.Info.Value.FoundedDate")).toEqual(["League/Clubs/Club.cs::ClubInfo.FoundedDate"]);
  });

  it("reads a wrapper's method returning its type parameter as the written type argument", () => {
    expect(targets("csharp", "ClubReport.Loaded", "club.Info.Get().FoundedDate")).toEqual(["League/Clubs/Club.cs::ClubInfo.FoundedDate"]);
    expect(targets("java", "Board.run", "this.club.get().promote")).toEqual(["src/main/java/com/example/league/Club.java::Club.promote"]);
  });

  it("binds each type parameter to the argument at its own position", () => {
    expect(targets("csharp", "ClubReport.Second", "club.Grounds.Second.FoundedDate")).toEqual(["League/Clubs/Club.cs::ClubInfo.FoundedDate"]);
    expect(targets("csharp", "ClubReport.First", "club.Grounds.First.FoundedDate")).toEqual(["League/Clubs/Club.cs::StadiumInfo.FoundedDate"]);
  });

  it("lets no local of a cut path's head's name veto the guess", () => {
    expect(targets("cpp", "Scorer.Score", "type.opt_kind")).toEqual(["include/league/ref.h::Ref.opt_kind"]);
  });

  it("never types a cut path's head as the method's own receiver", () => {
    expect(targets("go", "Fixture.Deadline", "ctx.ctx.Deadline")).toEqual([]);
  });

  it("keeps another local of the cut head's name typing it", () => {
    expect(targets("go", "KitRef.Copy", "r.spare.Clone")).toEqual(["match/kit.go::Kit.Clone"]);
  });

  it("keeps the caller's field of the cut head's name as the guess's veto", () => {
    expect(targets("go", "parser.next", "feed.ReadLine")).toEqual([]);
  });

  it("keeps a local's own type deciding a call made on that local", () => {
    expect(targets("cpp", "Scorer.Decoy", "type.opt_kind")).toEqual([]);
  });

  it("reads a cut head named like the receiver's binding as the receiver's field of that name", () => {
    expect(targets("go", "Bracket.Insert", "b.left.Insert")).toEqual(["match/bracket.go::Bracket.Insert"]);
    expect(targets("go", "Bracket.Rotate", "b.right.Rotate")).toEqual(["match/bracket.go::Bracket.Rotate"]);
    expect(targets("go", "Lineup.Size", "next.next.Size")).toEqual(["match/bracket.go::Lineup.Size"]);
    expect(targets("go", "Bracket.Swap", "b.wheel.Rotate")).toEqual(["match/bracket.go::Wheel.Rotate"]);
  });

  it("guesses no project method for a cut head named like a library-typed parameter", () => {
    expect(targets("rust", "read_brochure", "link.is_empty")).toEqual([]);
  });

  it("reads a cut head named like a parameter of the caller's own type as the caller's field of that name", () => {
    expect(targets("cpp", "Player.Attach", "captain.Touch")).toEqual(["src/player.cc::Player.Touch"]);
  });
});
