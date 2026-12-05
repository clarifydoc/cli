import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { scanFiles as scan } from "../../../core/scan-testkit.js";

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => (l.sourceSymbol === from || l.sourceSymbol.endsWith(`.${from}`)) && l.callName === callName).map((l) => l.targetSymbol).sort();

const PKG = "src/main/java/com/example/league";

const MODEL = {
  [`${PKG}/Club.java`]: `package com.example.league;
import java.util.List;
import reactor.core.publisher.Mono;
public class Club {
  public League league() { return null; }
  public Mono<Boolean> eligible() { return null; }
  public List<Player> squad() { return null; }
  public void rename() {}
}
`,
  [`${PKG}/League.java`]: "package com.example.league;\npublic class League { public void relegate() {} }\n",
  // The namesake decoy: every member a lambda above could reach by name alone.
  [`${PKG}/Player.java`]: `package com.example.league;
public class Player {
  public Player league() { return null; }
  public void rename() {}
  public void relegate() {}
  public void retire() {}
}
`,
  [`${PKG}/Coach.java`]: "package com.example.league;\npublic class Coach { public void rename() {} public void relegate() {} }\n",
  [`${PKG}/ClubRepo.java`]: `package com.example.league;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
public interface ClubRepo { Mono<Club> findById(long id); Flux<Club> findAll(); }
`,
};

describe("reactive and stream chains hand their element to a lambda (Java)", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      ...MODEL,
      [`${PKG}/Season.java`]: `package com.example.league;
import java.util.List;
import java.util.Optional;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
public class Season {
  private ClubRepo repo;
  // Operators that keep the element between the source and the lambda.
  public void kept() { repo.findAll().switchIfEmpty(Flux.empty()).onErrorResume(e -> Flux.empty()).doOnNext(c -> c.rename()); }
  public void nextThenOptional() { repo.findAll().next().blockOptional().map(c -> c.league()).ifPresent(l -> l.relegate()); }
  // Operators whose lambda takes the element, and map-like ones that hand on its result.
  public void mapNotNull() { repo.findAll().mapNotNull(c -> c.league()).subscribe(l -> l.relegate()); }
  public void filterWhen() { repo.findAll().filterWhen(c -> c.eligible()).subscribe(c -> c.rename()); }
  public void sequential(Flux<Long> ids) { ids.flatMapSequential(id -> repo.findById(id)).doOnNext(c -> c.rename()); }
  // A lambda whose body is a call on no parameter hands on that call's result.
  public void bodyCall(Mono<Long> id) { id.flatMap(x -> repo.findById(x)).map(c -> c.league()).subscribe(l -> l.relegate()); }
  // Sources built from a value or a collection the method states.
  public void wrapValue(Club club) { Optional.ofNullable(club).map(c -> c.league()).ifPresent(l -> l.relegate()); }
  public void justCall(Club club) { Mono.just(club.league()).doOnNext(l -> l.relegate()); }
  public void fromIterable(Club club) { Flux.fromIterable(club.squad()).doOnNext(p -> p.retire()); }
  // A block body hands on what its returns agree on.
  public void blockBody() { repo.findAll().map(c -> { audit(); return c.league(); }).subscribe(l -> l.relegate()); }
  public void blockBranches(boolean b) { repo.findAll().map(c -> { if (b) { return c.league(); } return c.league(); }).subscribe(l -> l.relegate()); }
  public void blockDisagrees() { repo.findAll().map(c -> { if (c.eligible() == null) { return c.league(); } return null; }).subscribe(l -> l.relegate()); }
  public void blockNested() { repo.findAll().map(c -> { Runnable r = () -> { return; }; return c.league(); }).subscribe(l -> l.relegate()); }
  public void blockFlat(Flux<Long> ids) { ids.flatMap(id -> { audit(); return repo.findById(id); }).subscribe(c -> c.rename()); }
  private void audit() {}
  public void streamOfList(List<Club> clubs) { clubs.stream().map(c -> c.league()).forEach(l -> l.relegate()); }
}
`,
    }));
  });
  afterAll(async () => done());

  it("peels element-keeping reactive operators", () => {
    expect(targets(summary, "Season.kept", "c.rename")).toEqual(["Club.rename"]);
    expect(targets(summary, "Season.nextThenOptional", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.nextThenOptional", "l.relegate")).toEqual(["League.relegate"]);
  });

  it("types the lambdas of mapNotNull, filterWhen and flatMapSequential", () => {
    expect(targets(summary, "Season.mapNotNull", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.filterWhen", "c.eligible")).toEqual(["Club.eligible"]);
    expect(targets(summary, "Season.filterWhen", "c.rename")).toEqual(["Club.rename"]);
    expect(targets(summary, "Season.sequential", "c.rename")).toEqual(["Club.rename"]);
  });

  it("hands on the result of a lambda body that is a call on no parameter", () => {
    expect(targets(summary, "Season.bodyCall", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.bodyCall", "l.relegate")).toEqual(["League.relegate"]);
  });

  it("hands on the value the returns of a block body agree on", () => {
    expect(targets(summary, "Season.blockBody", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.blockBody", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.blockBranches", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.blockNested", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.blockFlat", "c.rename")).toEqual(["Club.rename"]);
  });

  it("types nothing from a block whose returns differ", () => {
    expect(targets(summary, "Season.blockDisagrees", "l.relegate")).toEqual([]);
  });

  it("reads the element of a source built from a value or a collection", () => {
    expect(targets(summary, "Season.wrapValue", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.wrapValue", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.justCall", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.fromIterable", "p.retire")).toEqual(["Player.retire"]);
    expect(targets(summary, "Season.streamOfList", "l.relegate")).toEqual(["League.relegate"]);
  });

  it("never reaches the namesakes", () => {
    const decoy = summary.symbolLinks.filter((l) => l.sourceSymbol.startsWith("Season.")
      && (l.targetSymbol.startsWith("Coach.") || (l.targetSymbol.startsWith("Player.") && l.callName !== "p.retire")));
    expect(decoy).toEqual([]);
  });
});

describe("a lambda over a reactive result a Class<T> argument binds (Java and Kotlin)", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      ...MODEL,
      [`${PKG}/Vault.java`]: `package com.example.league;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
public interface Vault {
  <T> Mono<T> fetch(Class<T> type, String name);
  <T> Flux<T> listAll(Class<T> type);
  Mono<Object> raw(Class<?> type);
}
`,
      [`${PKG}/Season.java`]: `package com.example.league;
import reactor.core.publisher.Mono;
public class Season {
  private Vault vault;
  public void direct() { vault.fetch(Club.class, "x").map(c -> c.league()).subscribe(l -> l.relegate()); }
  public void listed() { vault.listAll(Club.class).filter(c -> c.eligible() != null).doOnNext(c -> c.rename()); }
  public void optional() { vault.fetch(Club.class, "x").blockOptional().ifPresent(c -> c.rename()); }
  public void deferred() { Mono.defer(() -> vault.fetch(Club.class, "x").flatMap(c -> c.eligible())); }
  public void inBody(Mono<String> name) { name.flatMap(n -> vault.fetch(Club.class, n)).map(c -> c.league()).subscribe(l -> l.relegate()); }
  // Another class literal binds another class; a Class<?> binds none.
  public void other() { vault.fetch(Player.class, "x").map(p -> p.league()).subscribe(q -> q.retire()); }
  // A head written through this.vault is a three-segment one.
  public void viaThis() { this.vault.fetch(Club.class, "x").map(c -> c.league()).subscribe(l -> l.relegate()); }
  public void wildcard() { vault.raw(Club.class).doOnNext(o -> o.rename()); }
}
`,
      "src/main/kotlin/league/Fixtures.kt": `package com.example.league
class Fixtures(private val vault: Vault) {
  fun kotlinDirect() { vault.fetch(Club::class.java, "x").map { it.league() }.subscribe { l -> l.relegate() } }
}
`,
    }));
  });
  afterAll(async () => done());

  it("types the parameter of a lambda on the generic call's result", () => {
    expect(targets(summary, "Season.direct", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.listed", "c.eligible")).toEqual(["Club.eligible"]);
    expect(targets(summary, "Season.listed", "c.rename")).toEqual(["Club.rename"]);
    expect(targets(summary, "Season.optional", "c.rename")).toEqual(["Club.rename"]);
    expect(targets(summary, "Season.deferred", "c.eligible")).toEqual(["Club.eligible"]);
  });

  it("follows the chain on from the generic call", () => {
    expect(targets(summary, "Season.direct", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Season.inBody", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.inBody", "l.relegate")).toEqual(["League.relegate"]);
    expect(targets(summary, "Fixtures.kotlinDirect", "it.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Fixtures.kotlinDirect", "l.relegate")).toEqual(["League.relegate"]);
  });

  it("reads a head written through this.field", () => {
    expect(targets(summary, "Season.viaThis", "c.league")).toEqual(["Club.league"]);
    expect(targets(summary, "Season.viaThis", "l.relegate")).toEqual(["League.relegate"]);
  });

  it("binds the class the literal names, and nothing through Class<?>", () => {
    expect(targets(summary, "Season.other", "p.league")).toEqual(["Player.league"]);
    expect(targets(summary, "Season.other", "q.retire")).toEqual(["Player.retire"]);
    expect(targets(summary, "Season.wildcard", "o.rename")).toEqual([]);
  });
});
