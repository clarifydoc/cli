import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeFile } from "../../core/file-analyzer.js";
import type { FileAnalysis } from "../../types/analysis.js";
import { EXTENSION_TO_LANGUAGE, loadAllPlugins } from "../registry.js";

let root = "";
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "clarifydoc-settings-"));
  await loadAllPlugins();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The columns of each entity of a file. */
async function columnsOf(name: string, text: string): Promise<Record<string, string[]>> {
  const absolutePath = join(root, name);
  writeFileSync(absolutePath, text);
  const language = EXTENSION_TO_LANGUAGE[name.slice(name.lastIndexOf("."))]!;
  const outcome = await analyzeFile({ file: { absolutePath, relativePath: name, language }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: root, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(), deferWrite: true });
  const { classes } = JSON.parse(new TextDecoder().decode(outcome!.json)) as FileAnalysis;
  const entities = classes.filter((cls) => cls.markers?.includes("entity"));
  return Object.fromEntries(entities.map((cls) => [cls.name, cls.properties.map((p) => p.name)]));
}

describe("settings of a mapper among the members of an entity", () => {
  it("keeps the columns of a JPA entity that are named like settings of Eloquent", async () => {
    const text = `package com.example.league;
import jakarta.persistence.*;
@Entity
public class Club {
  @Id private Long id;
  private boolean hidden;
  @Column(name = "table_no") private int table;
}
`;
    expect(await columnsOf("Club.java", text)).toEqual({ Club: ["id", "hidden", "table"] });
  });

  it("drops what sets up a Drift table, and keeps a column of such a name", async () => {
    const text = `import 'package:drift/drift.dart';

class Clubs extends Table {
  TextColumn get id => text()();
  BoolColumn get isStrict => boolean()();
  String get homeGround => 'league';
  @override
  String get tableName => 'clubs';
  @override
  Set<Column> get primaryKey => {id};
}

@collection
class Cup {
  Id id = Isar.autoIncrement;
  late String primaryKey;
}
`;
    expect(await columnsOf("clubs.dart", text)).toEqual({ Clubs: ["id", "isStrict", "homeGround"], Cup: ["id", "primaryKey"] });
  });

  it("keeps them in a schema", async () => {
    expect(await columnsOf("club.graphql", "type Club {\n  hidden: Boolean\n  table: Int\n}\n")).toEqual({ Club: ["hidden", "table"] });
  });

  it("keeps them in a Doctrine entity and drops them from an Eloquent model", async () => {
    const doctrine = `<?php
namespace App\\Entity;
use Doctrine\\ORM\\Mapping as ORM;
#[ORM\\Entity]
class Club {
    #[ORM\\Column]
    private int $id;
    #[ORM\\Column]
    private bool $hidden;
}
`;
    expect(await columnsOf("Club.php", doctrine)).toEqual({ Club: ["id", "hidden"] });
    const eloquent = `<?php
namespace App\\Models;
use Illuminate\\Database\\Eloquent\\Model;
class Club extends Model {
    protected $table = 'clubs';
    protected $hidden = ['secret'];
    protected $fillable = ['name', 'visible'];
    protected $visible = ['name'];
}
`;
    // `visible` is a setting and, as the list of the columns says, a column too.
    expect(await columnsOf("Club.php", eloquent)).toEqual({ Club: ["visible", "name"] });
  });
});
