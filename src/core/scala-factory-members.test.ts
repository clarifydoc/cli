import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * E-606: a field built by a library factory (`val all = NonEmptyList.of[Column[_]](…)`, the call wrapped over lines) is a
 * `NonEmptyList`, so `select(T.all)` takes the overload for a non-empty list and not the ones for a column or an expression
 * (real-repo shape, renamed). A chain after the wrapped call states no type.
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/qb/Dsl.scala": `package com.example.league.qb

import cats.data.{NonEmptyList => Nel}

class Column[A](val name: String)
class SelectExpr(val text: String)

object Dsl {
  def select(c: Column[_], cs: Column[_]*): Nel[SelectExpr] = ???

  def select(e: SelectExpr, es: SelectExpr*): Nel[SelectExpr] = ???

  def select(seq: Nel[Column[_]], seqs: Nel[Column[_]]*): Nel[SelectExpr] = ???
}
`,
  "src/main/scala/com/example/league/qb/ClubTable.scala": `package com.example.league.qb

import cats.data.NonEmptyList

object ClubTable {
  final case class Table(alias: Option[String]) {
    val name = new Column[String]("name")
    val city = new Column[String]("city")

    val all = NonEmptyList.of[Column[_]](
      name,
      city
    )

    val starters =
      NonEmptyList
        .of[Column[_]](name, city)

    val bench = NonEmptyList
      .of[Column[_]](name, city)

    val chained = NonEmptyList.of[Column[_]](
      name,
      city
    ).map(identity)
  }

  val T = Table(None)

  def everyone = Dsl.select(T.all)

  def starting = Dsl.select(T.starters)

  def reserve = Dsl.select(T.bench)
}
`,
  "src/main/scala/com/example/league/qb/PlayerTable.scala": `package com.example.league.qb

import cats.data.NonEmptyList

object PlayerTable {
  final case class Table(alias: Option[String]) {
    val name = new Column[String]("name")

    val all = NonEmptyList.of[Column[_]](
      name
    )
  }

  val T = Table(None)

  def everyone = Dsl.select(T.all)
}
`,
  "src/main/scala/com/example/league/qb/Query.scala": `package com.example.league.qb

import com.example.league.qb.Dsl._

object Query {
  def everyone = select(ClubTable.T.all)

  def chained = select(ClubTable.T.chained)
}
`,
};

describe("a field built by a library factory", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const picks = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && /(^|\.)select$/.test(l.callName)).map((l) => `${l.targetSymbol}:${l.confidence}`);

  it("picks the overload of a non-empty list, not a tie", () => {
    const all = picks("Query.everyone");
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/^Dsl\.select\(Nel\[Column\[_\]\],Nel\[Column\[_\]\]\*\):(EXTRACTED|INFERRED)$/);
  });

  it("picks it for a table read inside its own object, beside a namesake table of another object", () => {
    for (const caller of ["ClubTable.everyone", "PlayerTable.everyone"]) {
      const all = picks(caller);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/^Dsl\.select\(Nel\[Column\[_\]\],Nel\[Column\[_\]\]\*\):(EXTRACTED|INFERRED)$/);
    }
  });

  it("picks it for a factory call that starts on the line below the field", () => {
    for (const caller of ["ClubTable.starting", "ClubTable.reserve"]) {
      const all = picks(caller);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/^Dsl\.select\(Nel\[Column\[_\]\],Nel\[Column\[_\]\]\*\):(EXTRACTED|INFERRED)$/);
    }
  });

  it("states no type for a call with a chain after it", () => {
    expect(picks("Query.chained").every((p) => p.endsWith(":AMBIGUOUS"))).toBe(true);
  });
});
