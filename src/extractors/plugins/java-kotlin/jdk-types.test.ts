/** What Java states of the JDK's own types, and the overloads that choose by it. */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { javaLibraryAncestors, javaLibraryMemberResult, javaLibraryStaticResult } from "../shared/jdk-types.js";

describe("JDK types", () => {
  it("states the supertypes of streams, readers, collections and exceptions, nearest first", () => {
    expect(javaLibraryAncestors("ByteArrayInputStream")).toEqual(["InputStream", "Closeable", "AutoCloseable"]);
    expect(javaLibraryAncestors("StringReader")).toEqual(["Reader", "Closeable", "AutoCloseable"]);
    expect(javaLibraryAncestors("LinkedHashMap")).toEqual(["HashMap", "Map"]);
    expect(javaLibraryAncestors("IllegalStateException")).toContain("RuntimeException");
    expect(javaLibraryAncestors("Club")).toBeUndefined();
    expect(javaLibraryAncestors("constructor")).toBeUndefined();
  });

  it("states what a member returns: of a class, of a container's type argument, of any object", () => {
    expect(javaLibraryMemberResult("ResultSet", "getBinaryStream")).toBe("InputStream");
    expect(javaLibraryMemberResult("ResultSet", "getObject")).toBeNull();
    expect(javaLibraryMemberResult("IOException", "getMessage")).toBe("String");
    expect(javaLibraryMemberResult("Number", "floatValue")).toBe("float");
    expect(javaLibraryMemberResult("Map<String, Club>", "get")).toBe("Club");
    expect(javaLibraryMemberResult("HashMap<String, Club>", "values")).toBe("Collection<Club>");
    expect(javaLibraryMemberResult("ArrayList<Club>", "stream")).toBe("Stream<Club>");
    expect(javaLibraryMemberResult("Stream<Club>", "findFirst")).toBe("Optional<Club>");
    expect(javaLibraryMemberResult("Set<Club>", "get")).toBeNull();
    expect(javaLibraryMemberResult("List", "get")).toBeNull();
    expect(javaLibraryMemberResult("", "toString")).toBe("String");
    expect(javaLibraryMemberResult("", "getName")).toBeNull();
  });

  it("states what a static factory returns", () => {
    expect(javaLibraryStaticResult("Paths", "get")).toBe("Path");
    expect(javaLibraryStaticResult("LocalDate", "ofEpochDay")).toBe("LocalDate");
    expect(javaLibraryStaticResult("Integer", "valueOf")).toBe("Integer");
    expect(javaLibraryStaticResult("Club", "of")).toBeNull();
  });
});

describe("Java overloads chosen by a JDK argument", () => {
  /** A test base declaring overloads of a name its library base declares too (real-repo FP): only an argument that says it is one of theirs links. */
  const source = `package league;
import java.io.*;
import java.sql.*;
abstract class LeagueCase extends org.example.lib.TestCase {
  static void assertEquals(InputStream a, InputStream b) { }
  static void assertEquals(Reader a, Reader b) { }
  static void assertEquals(Blob a, Blob b) { }
  static void show(File crest) { }
  static void show(String name) { }
  static void show(Referee referee) { }
  static void list(java.util.List<Referee> referees) { }
  static void list(Referee referee) { }
}
class Referee { }
class CrestCase<T extends Referee> extends LeagueCase {
  void streams(ResultSet rs) { assertEquals(new ByteArrayInputStream(BYTES), rs.getBinaryStream(1)); }
  void readers(Clob crest) { assertEquals(new StringReader("x"), crest.getCharacterStream()); }
  void names(ResultSet rs) { assertEquals("Rovers", rs.getString(1)); }
  void numbers(ResultSet rs) { assertEquals(3, rs.getInt(1)); }
  void text(Object any) { show(any.toString()); }
  void joined(Object any) { show(String.valueOf(any)); }
  void file(java.nio.file.Path at) { show(at.toFile()); }
  void library(Library lib) { show(lib.crest()); }
  void element(java.util.List<Referee> all) { list(all.get(0)); }
  void bounded(java.util.List<T> all) { list(all.get(0)); }
  void found(java.util.Optional<T> one) { list(one.get()); }
}
`;

  it("links the overload the JDK type fits, and none of the project's where it fits none", async () => {
    const root = await mkdtemp(join(tmpdir(), "jdk-types-"));
    const out = await mkdtemp(join(tmpdir(), "jdk-types-out-"));
    await writeFile(join(root, "CrestCase.java"), source);
    const result = await analyzeFile({
      file: { absolutePath: join(root, "CrestCase.java"), relativePath: "CrestCase.java", language: "java" as never },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    const lines = source.split("\n");
    const rows = buildSymbolLinks([result!.analysis])
      .filter((l) => /assertEquals|show|^list/.test(l.callName))
      .map((l) => `${l.sourceSymbol.split(".").pop()} -> ${l.confidence === "AMBIGUOUS" ? "tie" : /\((\w+)/.exec(lines[l.targetLine! - 1]!)![1]}`);
    // The element of a `List<T>` is no class `T`.
    expect(rows.sort()).toEqual(["bounded -> tie", "element -> Referee", "file -> File", "found -> tie", "joined -> String", "library -> tie", "readers -> Reader", "streams -> InputStream", "text -> String"]);
  });
});
