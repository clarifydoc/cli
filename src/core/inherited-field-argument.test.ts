import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

/** The line of the `Garage` constructor a `new Garage(x)` in `from` links to. */
const ctorLines = (summary: ProjectAnalysis, file: string, from: string): number[] =>
  summary.symbolLinks.filter((l) => l.sourceFile === file && (l.sourceSymbol === from || l.sourceSymbol.endsWith(`.${from}`)) && /Garage|Valet/.test(l.targetSymbol)).map((l) => l.targetLine).sort((a, b) => a - b);

describe("an argument that is a field the caller's class inherits", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      // Java: Config is declared first, so a tie would pick it.
      "java/com/example/car/Config.java": "package com.example.car;\npublic class Config {}\n",
      "java/com/example/car/Engine.java": "package com.example.car;\npublic class Engine {}\n",
      "java/com/example/car/Garage.java": "package com.example.car;\npublic class Garage {\n  public Garage(Config c) {}\n  public Garage(Engine e) {}\n}\n",
      "java/com/example/car/BaseSpec.java": "package com.example.car;\npublic abstract class BaseSpec {\n  protected Engine engine;\n  private Engine hidden;\n  protected Engine both;\n}\n",
      "java/com/example/car/MidSpec.java": "package com.example.car;\npublic abstract class MidSpec extends BaseSpec {}\n",
      "java/com/example/car/FieldSpec.java": "package com.example.car;\npublic class FieldSpec extends MidSpec {\n  public void inherited() { new Garage(engine); }\n  public void viaThis() { new Garage(this.engine); }\n}\n",
      // The subclass redeclares the field with another type: its own wins.
      "java/com/example/car/ShadowSpec.java": "package com.example.car;\npublic class ShadowSpec extends BaseSpec {\n  protected Config both;\n  public void shadowed() { new Garage(both); }\n}\n",
      // A private base field is no one's but the base's.
      "java/com/example/car/PrivateSpec.java": "package com.example.car;\npublic class PrivateSpec extends BaseSpec {\n  public void hiddenOne() { new Garage(hidden); }\n}\n",
      // A base of the same name in another package is not the one the import names.
      "java/com/example/other/BaseSpec.java": "package com.example.other;\npublic abstract class BaseSpec {\n  protected Config engine;\n}\n",
      "java/com/example/other/OtherSpec.java": "package com.example.other;\nimport com.example.car.*;\npublic class OtherSpec extends BaseSpec {\n  public void other() { new Garage(engine); }\n}\n",
      // A field typed by the base's own type parameter says nothing; the declared field beside it and the int parameter still choose.
      "java/com/example/car/Valet.java": "package com.example.car;\npublic class Valet {\n  public Valet(Engine e, String a, String b) {}\n  public Valet(Engine e, String a, int n) {}\n}\n",
      "java/com/example/car/GenericBase.java": "package com.example.car;\nabstract class GenericBase<F extends Engine> {\n  final String path;\n  final F factory;\n}\n",
      "java/com/example/car/GenericSpec.java": "package com.example.car;\nclass GenericSpec extends GenericBase<Engine> {\n  Valet parent(int len) { return new Valet(factory, path, len); }\n}\n",
      // Kotlin
      "kt/car/Garage.kt": "package car\nclass Config\nclass Engine\nclass Garage {\n  constructor(c: Config) {}\n  constructor(e: Engine) {}\n}\n",
      "kt/car/Specs.kt": "package car\nabstract class BaseSpec {\n  protected val engine: Engine = Engine()\n}\nclass KtSpec : BaseSpec() {\n  fun inherited() { Garage(engine) }\n}\n",
      // C#
      "cs/Garage.cs": "namespace Car {\n  public class Config {}\n  public class Engine {}\n  public class Garage {\n    public Garage(Config c) {}\n    public Garage(Engine e) {}\n  }\n}\n",
      "cs/Specs.cs": "namespace Car {\n  public abstract class BaseSpec {\n    protected Engine engine;\n  }\n  public class CsSpec : BaseSpec {\n    public void Inherited() { new Garage(engine); }\n  }\n}\n",
      // Groovy specs hand an inherited field to a Java class's constructors.
      "groovy/car/Garage.java": "package car;\npublic class Garage {\n  public Garage(Config c) {}\n  public Garage(Engine e) {}\n}\n",
      "groovy/car/Config.java": "package car;\npublic class Config {}\n",
      "groovy/car/Engine.java": "package car;\npublic class Engine {}\n",
      "groovy/car/Specs.groovy": "package car\nabstract class BaseSpec {\n  Engine engine = new Engine()\n}\nclass GroovySpec extends BaseSpec {\n  def inherited() { new Garage(engine) }\n}\n",
    }));
  });
  afterAll(async () => { await done(); });

  const show = (file: string, from: string) => ctorLines(summary, file, from);
  it("Java: the base's declared type picks the constructor", () => {
    expect(show("java/com/example/car/FieldSpec.java", "inherited")).toEqual([4]);
  });
  it("Java: this.field too", () => {
    expect(show("java/com/example/car/FieldSpec.java", "viaThis")).toEqual([4]);
  });
  it("Java: the subclass's own field shadows the base's", () => {
    expect(show("java/com/example/car/ShadowSpec.java", "shadowed")).toEqual([3]);
  });
  it("Java: a private base field is not inherited", () => {
    expect(show("java/com/example/car/PrivateSpec.java", "hiddenOne").length).toBeGreaterThan(0);
    expect(show("java/com/example/car/PrivateSpec.java", "hiddenOne")).not.toEqual([4]);
  });
  it("Java: a base of another package is the one the file's package names", () => {
    expect(show("java/com/example/other/OtherSpec.java", "other")).toEqual([3]);
  });
  it("Java: a field typed by the base's type parameter leaves the other arguments to choose", () => {
    expect(show("java/com/example/car/GenericSpec.java", "parent")).toEqual([4]);
  });
  it("Kotlin", () => { expect(show("kt/car/Specs.kt", "inherited")).toEqual([6]); });
  it("C#", () => { expect(show("cs/Specs.cs", "Inherited")).toEqual([6]); });
  it("Groovy", () => { expect(show("groovy/car/Specs.groovy", "inherited")).toEqual([4]); });
});
