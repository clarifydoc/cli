import { EntityExtractor, type EntityExtractContext, type EntityExtractResult } from "../../entities/base.js";
import { attributeRepositoryAccesses, type RepositoryAccessKnobs } from "../shared/repository-access.js";
import { splitTypeArgs } from "../shared/element-chain.js";
import { underscore } from "../shared/inflection.js";
import { alembicSchemaOf } from "./alembic-schema.js";
import { fkRelation, replaySchema } from "../shared/schema-replay.js";
import { PythonClassIndex } from "./django/drf.js";
import type { ClassInfo, EntityRelation, FileAnalysis, FunctionInfo, Language, PropertyInfo } from "../../../types/analysis.js";
import { isName } from "./identifiers.js";

/**
 * Extracts ORM entities + relations from Python source for the major
 * declarative ORMs: Django, SQLAlchemy (declarative — both classic `Column`
 * and SQLAlchemy 2.0 `Mapped[...] = mapped_column(...)` style), Pony ORM,
 * Peewee and Tortoise ORM.
 *
 * Class bodies are collapsed into balanced *logical* statements via
 * `this.logicalLines(body, { lineComment: ["#"] })` so that multiline field /
 * relationship calls (which span several physical lines in real code, and
 * which `PropertyInfo` does not carry) are recognized as a single statement.
 *
 * Returned entities reuse the existing class name so the project-level merge
 * enriches the existing node; related entity names are also placed in
 * `implementsList` for the class graph.
 *
 * Deliberately OUT OF SCOPE (documented limitations, not bugs):
 *   - Imperative SQLAlchemy `Table(...)` definitions (non-declarative). Only
 *     class-based declarative mappings are surfaced.
 *   - Django/SQLAlchemy *reverse* relations (e.g. Django's auto `*_set`,
 *     SQLAlchemy `backref` inverse side). We capture the owning side and record
 *     the inverse field name (`inverseField`) for project-level correlation,
 *     but do not synthesize a separate reverse `EntityRelation`.
 *   - pydantic `BaseModel`, `dataclass`/attrs, plain classes, and SQLModel
 *     classes without `table=True` (read/write schemas) are NOT entities — a
 *     nested `league: LeagueRead` field on a schema is never a relation.
 *   - Inner `Meta` classes, hybrid_property / synonym computed fields, and
 *     per-column constraint flags (unique=, db_index=, cascade=, lazy=,
 *     viewonly=) are not surfaced. `@declared_attr` methods that return
 *     `relationship(...)` / `orm.relationship(...)` ARE relations (same as a
 *     field assignment); a `@declared_attr` whose body returns anything else
 *     is ignored.
 *   - Inherited fields from abstract base models are not merged (each class is
 *     scanned in isolation).
 *
 * Schemas: a model's `__table_args__ = {"schema": "league"}` prefixes its `__tablename__`.
 * SQLModel: `class Club(SQLModel, table=True)` with `league: Optional["League"] = Relationship(…)` is an entity
 * relation; a non-`table` SQLModel schema with the same nested shape (`league: Optional[LeagueRead] = None`) is not an
 * entity and yields no relation.
 * Generic repository: the entity pass types a base repository's `self.model` from the constructors of its subclasses
 * that set it (`self.model = Club` in `__init__`, read from the assignment rows), so `filter_by(**{key: value})` in the
 * base gets its entity; every same-named class must agree, and one storing another class or a non-entity leaves it
 * unlinked. A column the repository takes as a parameter (`DataSourceInfo.whereFields[].fieldParam`) is the string
 * literal the call walked through hands it (`repo.get_one(slug, "slug")`); a key no call states as a literal gives no
 * row. Repository-pattern attribution over `Generic[…]` bases goes through the shared `attributeRepositoryAccesses`
 * with this plugin's spelling knobs.
 * A qualified base written `base.Club` / `models.Car` resolves through the class index, never a namesake beside it.
 */
export class PythonEntityExtractor extends EntityExtractor {
  readonly languages: Language[] = ["python"];

  /**
   * Project-level pass: the repository pattern over a generic base. A service
   * reaches the database as `self.repos.tactics.create(…)`: `repos` is a
   * property typed `AllRepositories` (declared on a base class in another
   * file), `tactics` a `@cached_property` returning `RepositoryTactics`, and
   * `RepositoryTactics(LeagueRepositoryGeneric[Tactic, TacticModel])` names
   * its table only through the type argument that is an entity. The per-file
   * pass sees none of that; this walks the typed member chain across files and
   * puts the entity on the call (a real FastAPI app: 42 of 277 routes reached the database).
   */
  override reconcileProject(analyses: FileAnalysis[]): void {
    attributeRepositoryAccesses(analyses, PY_REPOSITORY_KNOBS);
    resolveEntityAttributes(analyses);
    unnameSavedForms(analyses);
    inheritDjangoModels(analyses);
    resolveDjangoRelatedManagers(analyses);
    resolveDjangoUserModel(analyses);
    replayAlembicChains(analyses);
  }

  extract(ctx: EntityExtractContext): EntityExtractResult {
    const entities: ClassInfo[] = [];
    const relations: EntityRelation[] = [];

    const importMods = this.importModules(ctx);
    const hasDjango = importMods.some((m) => m.startsWith("django"));
    const hasTortoise = importMods.some((m) => m.startsWith("tortoise"));
    const hasPeewee = importMods.some((m) => m.startsWith("peewee"));
    const hasPony = importMods.some((m) => m.startsWith("pony"));
    // Non-ORM `Model`-ish bases that must never be treated as entities.
    const nonOrmBases = this.collectNonOrmBases(ctx);
    // An Alembic revision (`revision = "…"` beside `down_revision = …`) declares copies of the models
    // as they were at that point, for its data migration: the models are the application's, not these.
    // Its `op.create_table(…, schema="x")` / `op.drop_table` rows still build the schema.
    if (/^revision\s*[:=]/m.test(ctx.sourceText) && /^down_revision\s*[:=]/m.test(ctx.sourceText)) {
      const { tables, ops } = alembicSchemaOf(ctx.sourceText);
      const fks = ops.filter((o) => o.op === "add-foreign-key" && o.column && o.to).map((o) => fkRelation(o.table, o.column!, o.to!));
      return { entities: tables, relations: fks, ...(ops.length ? { schemaOps: ops } : {}) };
    }

    for (const cls of ctx.analysis.classes) {
      try {
        const body = this.bodyOf(ctx, cls);
        // Collapse physical lines into balanced logical statements so multiline
        // field / relationship calls become a single entry. `line` is the
        // 0-based offset within `body`.
        const logical = this.logicalLines(body, { lineComment: ["#"] });
        const declLine = logical[0]?.text ?? body[0] ?? "";
        // Skip the class declaration statement itself; members are the rest.
        // A statement inside a class nested in this one is the nested class's own (Ruby nested-statement exclusion).
        const nested = ctx.analysis.classes.filter((c) => c !== cls && c.line > cls.line && c.endLine <= cls.endLine);
        const members = logical.slice(1).filter((ll) => {
          const at = cls.line + ll.line;
          return !nested.some((c) => c.line <= at && at <= c.endLine);
        }).map((ll) => ll.text);

        const orm = this.classifyOrm(cls, declLine, members, {
          hasDjango,
          hasTortoise,
          hasPeewee,
          hasPony,
          nonOrmBases,
        });
        if (!orm) continue;

        const properties: PropertyInfo[] = [];
        const targets = new Set<string>();
        const classRelations: EntityRelation[] = [];
        // Bare-`Model` bases with no import context are AMBIGUOUS — we record
        // that on every relation derived from such a class.
        const ambiguous = orm.ambiguous === true;

        switch (orm.id) {
          case "django":
            this.extractDjango(cls, members, properties, classRelations, targets, ambiguous);
            break;
          case "sqlalchemy":
            this.extractSqlAlchemy(cls, members, properties, classRelations, targets, declLine);
            break;
          case "pony-orm":
            this.extractPony(cls, members, properties, classRelations, targets);
            break;
          case "peewee":
            this.extractPeewee(cls, members, properties, classRelations, targets, ambiguous);
            break;
          case "tortoise-orm":
            this.extractTortoise(cls, members, properties, classRelations, targets, ambiguous);
            break;
        }

        entities.push(
          this.entity({
            name: cls.name,
            orm: orm.id,
            properties,
            implementsList: [...targets],
            line: cls.line,
            endLine: cls.endLine,
            tableName: pythonTableName(body.join("\n")) ?? (orm.id === "sqlalchemy" ? flaskImplicitTable(cls.name, declLine, members) : null),
          }),
        );
        for (const rel of classRelations) relations.push({ ...rel, fromLine: cls.line });
      } catch {
        // Never throw — skip anything we can't parse.
      }
    }

    return { entities, relations };
  }

  // ─── ORM classification ──────────────────────────────────────────────────

  /**
   * Decide whether a class is a genuine ORM entity, and which ORM. Returns the
   * ORM id plus an `ambiguous` flag (true when a bare `Model` base could not be
   * disambiguated from imports and had to be resolved by body heuristics).
   *
   * False-positive guard: pydantic `BaseModel`, `dataclass`/attrs, and plain
   * classes are explicitly rejected — a real ORM marker (recognized base or an
   * ORM field/relationship call in the body) is required.
   */
  private classifyOrm(
    cls: ClassInfo,
    declLine: string,
    members: string[],
    flags: {
      hasDjango: boolean;
      hasTortoise: boolean;
      hasPeewee: boolean;
      hasPony: boolean;
      nonOrmBases: Set<string>;
    },
  ): { id: string; ambiguous?: boolean } | null {
    const base = cls.extends ?? "";
    const bases = `${base} ${declLine}`;
    const bodyText = members.join("\n");

    // Hard reject: known non-ORM bases (pydantic, dataclasses, plain object).
    const lastBaseSeg = (base.split(".").pop() ?? base).trim();
    if (flags.nonOrmBases.has(lastBaseSeg)) return null;
    // A Django migration (`class Migration(migrations.Migration)`) names model fields in its
    // operations (`field=models.DecimalField(…)`), but is no model.
    if (/^migrations\.Migration$/.test(base.trim())) return null;
    if (/\bBaseModel\b/.test(bases)) return null; // pydantic / starlette / FastAPI

    // Pony: subclasses `db.Entity` (the db instance name varies → match *.Entity).
    if (/\bdb\.Entity\b/.test(bases) || /\.Entity\b/.test(declLine) || /\(\s*db\.Entity\b/.test(declLine)) {
      return { id: "pony-orm" };
    }

    // The declarative base itself (`class Base(DeclarativeBase): pass`) maps no
    // table — it is what the entities extend.
    if (/^(?:DeclarativeBase|DeclarativeBaseNoMeta|AsyncAttrs|MappedAsDataclass)$/.test(lastBaseSeg) &&
      !/\b__tablename__\s*=|\bmapped_column\s*\(|=\s*(?:\w+\.)?Column\s*\(|\bMapped\s*\[/.test(bodyText)) {
      return null;
    }

    // Flask-SQLAlchemy: `class User(db.Model)` with `db.Column(...)` fields.
    if (/\bdb\.Model\b/.test(base) || /=\s*(?:db|sa)\.Column\s*\(/.test(bodyText)) {
      return { id: "sqlalchemy" };
    }

    // SQLModel: only `table=True` (or an explicit `__tablename__`) maps a table.
    // A bare `class ClubRead(SQLModel):` with nested `league: LeagueRead` is a
    // serializer-style schema — never an entity, and never a relation source.
    if (/\bSQLModel\b/.test(base) || /\bSQLModel\b/.test(declLine)) {
      if (/\btable\s*=\s*True\b/.test(declLine) || /\b__tablename__\s*=/.test(bodyText)) {
        return { id: "sqlalchemy" };
      }
      return null;
    }

    // `models.Model` is shared by Django and Tortoise — disambiguate via imports.
    if (/\bmodels\.Model\b/.test(base) || /\bmodels\.Model\b/.test(declLine)) {
      return flags.hasTortoise ? { id: "tortoise-orm" } : { id: "django" };
    }

    // A Django model with a project base (`class Fixture(ScheduledModel, OwnedModel)`): its body
    // declares Django fields, and the file is Django's.
    if (flags.hasDjango && !flags.hasTortoise && /\bmodels\.(?:\w*Field|ForeignKey|OneToOneField|ManyToManyField)\s*\(/.test(bodyText)) {
      return { id: "django" };
    }

    // SQLAlchemy declarative: a `Base`/`DeclarativeBase` base, OR a body marker
    // (`__tablename__`, `mapped_column(`, classic `Column(`, `relationship(`).
    if (
      /\b(Base|DeclarativeBase)\b/.test(base) ||
      /\b__tablename__\s*=/.test(bodyText) ||
      /\bmapped_column\s*\(/.test(bodyText) ||
      /=\s*Column\s*\(/.test(bodyText) ||
      /\bMapped\s*\[/.test(bodyText)
    ) {
      return { id: "sqlalchemy" };
    }

    // Bare `Model` base (e.g. `from django.db.models import Model`, Tortoise's
    // `Model`, or Peewee's `Model`). Prefer import-derived ORM, then body
    // heuristics; flag AMBIGUOUS when only heuristics could resolve it.
    if (/\bModel\b/.test(base) || /\(\s*Model\s*[),]/.test(declLine)) {
      if (flags.hasTortoise && !flags.hasDjango && !flags.hasPeewee) return { id: "tortoise-orm" };
      if (flags.hasPeewee && !flags.hasDjango && !flags.hasTortoise) return { id: "peewee" };
      if (flags.hasDjango && !flags.hasTortoise && !flags.hasPeewee) return { id: "django" };

      // Imports ambiguous or absent → fall back to body field syntax.
      if (/\bfields\.\w+\s*\(/.test(bodyText)) return { id: "tortoise-orm", ambiguous: true };
      if (/\bmodels\.\w*Field\s*\(/.test(bodyText)) return { id: "django", ambiguous: true };
      if (/=\s*\w+Field\s*\(/.test(bodyText)) return { id: "peewee", ambiguous: true };
      // Recognized base but no parseable fields — still an entity, AMBIGUOUS.
      if (flags.hasDjango || flags.hasTortoise || flags.hasPeewee) {
        return { id: flags.hasTortoise ? "tortoise-orm" : flags.hasPeewee ? "peewee" : "django", ambiguous: true };
      }
      return null;
    }

    return null;
  }

  // ─── Django ────────────────────────────────────────────────────────────────

  private extractDjango(
    cls: ClassInfo,
    members: string[],
    properties: PropertyInfo[],
    relations: EntityRelation[],
    targets: Set<string>,
    ambiguous: boolean,
  ): void {
    const confidence: EntityRelation["confidence"] = ambiguous ? "AMBIGUOUS" : "EXTRACTED";
    for (const raw of members) {
      // `name = models.<Kind>(<args>)` — args may span lines (already collapsed).
      const m = raw.match(/^\s*([A-Za-z_]\w*)\s*=\s*models\.(\w+)\s*\(([\s\S]*)\)\s*$/);
      if (!m) continue;
      const field = m[1]!;
      const kind = m[2]!;
      const args = m[3] ?? "";

      // Django relations accept the target as a positional arg or `to=`.
      const target = this.djangoTarget(args);
      const relatedName = this.kwargString(args, "related_name");

      if (kind === "ForeignKey") {
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "many-to-one", {
            foreignKey: `${field}_id`,
            inverseField: relatedName,
            optional: /\bnull\s*=\s*True\b/.test(args),
            orm: "django",
            confidence,
          }),
        );
        targets.add(target);
      } else if (kind === "OneToOneField") {
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "one-to-one", {
            foreignKey: `${field}_id`,
            inverseField: relatedName,
            optional: /\bnull\s*=\s*True\b/.test(args),
            orm: "django",
            confidence,
          }),
        );
        targets.add(target);
      } else if (kind === "ManyToManyField") {
        if (!target) continue;
        // `through=` names an explicit join/through model.
        const through = this.kwargTarget(args, "through");
        relations.push(
          this.relation(cls.name, field, target, "many-to-many", {
            inverseField: relatedName,
            joinTable: through,
            orm: "django",
            confidence,
          }),
        );
        targets.add(target);
      } else if (/Field$/.test(kind)) {
        // Scalar / value column (CharField, IntegerField, JSONField, …).
        properties.push(this.column(field, kind));
      }
    }
  }

  // ─── SQLAlchemy (classic Column + 2.0 Mapped/mapped_column) ──────────────

  private extractSqlAlchemy(
    cls: ClassInfo,
    members: string[],
    properties: PropertyInfo[],
    relations: EntityRelation[],
    targets: Set<string>,
    declLine: string,
  ): void {
    // SQLModel `table=True` classes use Field / Relationship and bare typed
    // attributes; classic declarative uses Column / mapped_column / relationship.
    const sqlmodel = /\bSQLModel\b/.test(declLine) && (/\btable\s*=\s*True\b/.test(declLine) || members.some((m) => /^\s*__tablename__\s*=/.test(m)));
    for (const raw of members) {
      // Capture an optional `: <annotation>` and the RHS call separately so we
      // can use the SQLAlchemy 2.0 `Mapped[...]` annotation for cardinality.
      // SQLModel also writes bare columns as `name: str` with no `=`.
      const m = raw.match(/^\s*([A-Za-z_]\w*)\s*(?::\s*([^=]+?))?\s*(?:=\s*([\s\S]*))?$/);
      if (!m) continue;
      const field = m[1]!;
      const annotation = (m[2] ?? "").trim();
      // `db.Column(db.Integer, db.ForeignKey("users.id"))` (Flask-SQLAlchemy),
      // `sa.Column(sa.String)`, and `sqlmodel.Field` / `Relationship` read as
      // their bare names.
      const rhs = (m[3] ?? "").trim().replace(/\b(?:db|sa|sqlalchemy|orm|sqlmodel)\.(?=[A-Za-z_])/g, "");
      if (!rhs && !annotation) continue;

      // ── relationship(...) / Relationship(...) ── (classic, 2.0 Mapped, or
      // SQLModel's serializer-style `league: Optional["League"] = Relationship(...)`)
      const relM = rhs.match(/^[Rr]elationship\s*\(([\s\S]*)\)\s*$/);
      if (relM) {
        this.pushSqlAlchemyRelationship(cls, field, relM[1] ?? "", annotation, members, relations, targets);
        continue;
      }

      // ── Column(...) / mapped_column(...) ──
      const colM = rhs.match(/^(?:Column|mapped_column)\s*\(([\s\S]*)\)\s*$/);
      if (colM) {
        const args = colM[1] ?? "";
        // Type fidelity: prefer the explicit column type; fall back to the
        // Mapped[...] annotation's core type; for an FK-only column keep
        // "ForeignKey" rather than dropping the type entirely.
        const inlineFk = args.match(/ForeignKey\s*\(\s*["']([^"']+)["']/);
        let type = this.sqlaColumnType(args);
        if (!type) type = this.coreType(annotation);
        if (!type && inlineFk) type = "ForeignKey";
        properties.push(this.column(field, type));

        // Inline `ForeignKey("table.col")` → many-to-one relation.
        if (inlineFk) {
          const table = (inlineFk[1]!.split(".")[0] ?? "").trim();
          const target = this.tableToEntity(table);
          if (target) {
            relations.push(
              this.relation(cls.name, field, target, "many-to-one", {
                foreignKey: field,
                optional: /\bnullable\s*=\s*True\b/.test(args),
                orm: "sqlalchemy",
                // Target inferred from the table name by convention.
                confidence: "INFERRED",
              }),
            );
            targets.add(target);
          }
        }
        continue;
      }

      // ── SQLModel Field(...) ── columns; `foreign_key="league.id"` is many-to-one.
      const fieldM = rhs.match(/^Field\s*\(([\s\S]*)\)\s*$/);
      if (fieldM) {
        const args = fieldM[1] ?? "";
        const type = this.coreType(annotation);
        properties.push(this.column(field, type));
        const fk = this.kwargString(args, "foreign_key");
        if (fk) {
          const table = (fk.split(".")[0] ?? "").trim();
          const target = this.tableToEntity(table);
          if (target) {
            relations.push(
              this.relation(cls.name, field, target, "many-to-one", {
                foreignKey: field,
                optional: /\bdefault\s*=\s*None\b/.test(args) || /^Optional\b/.test(annotation) || /\|\s*None\b/.test(annotation),
                orm: "sqlalchemy",
                confidence: "INFERRED",
              }),
            );
            targets.add(target);
          }
        }
        continue;
      }

      // SQLModel bare column: `name: str` (no call). A nested schema-typed
      // annotation without Relationship is the decoy — never a relation.
      if (sqlmodel && annotation && !rhs) {
        const type = this.coreType(annotation);
        if (type && this.isScalarType(type)) properties.push(this.column(field, type));
      }
    }

    // `@declared_attr` / `@orm.declared_attr` methods whose body is a sole
    // `return relationship(...)` — same relation as a field assignment. A
    // declared_attr that returns a string, column_property, etc. is the decoy.
    this.extractDeclaredAttrRelationships(cls, members, relations, targets);
  }

  /**
   * `@declared_attr def league(cls): return relationship("League", …)` (and
   * `orm.relationship` / `@orm.declared_attr` / `@declared_attr.cascading`).
   * Logical lines split the decorator, `def` and `return` into separate
   * members, so this walks them in order rather than matching field assigns.
   */
  private extractDeclaredAttrRelationships(
    cls: ClassInfo,
    members: string[],
    relations: EntityRelation[],
    targets: Set<string>,
  ): void {
    for (let i = 0; i < members.length; i++) {
      const dec = members[i]!.trim();
      // `@declared_attr`, `@orm.declared_attr`, `@declared_attr.cascading`,
      // `@declared_attr(cascading=True)`.
      if (!/^@(?:\w+\.)*declared_attr(?:\.\w+)?(?:\s*\([\s\S]*\))?\s*$/.test(dec)) continue;
      const defLine = (members[i + 1] ?? "").trim();
      const defM = defLine.match(/^def\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*:\s*([\s\S]*)$/);
      if (!defM) continue;
      const field = defM[1]!;
      let body = (defM[2] ?? "").trim();
      let j = i + 2;
      if (!body) {
        const parts: string[] = [];
        while (j < members.length) {
          const next = members[j]!;
          const t = next.trim();
          // Next class member: decorator, another def, or a field assign / annotated attr.
          if (/^@/.test(t) || /^def\s+/.test(t) || /^[A-Za-z_]\w*\s*(?::|=)/.test(t)) break;
          parts.push(next);
          j++;
        }
        body = parts.join("\n").trim();
      }
      const cleaned = body.replace(/\b(?:db|sa|sqlalchemy|orm|sqlmodel)\.(?=[A-Za-z_])/g, "");
      const retM = cleaned.match(/^return\s+[Rr]elationship\s*\(([\s\S]*)\)\s*$/);
      if (!retM) continue;
      this.pushSqlAlchemyRelationship(cls, field, retM[1] ?? "", "", members, relations, targets);
    }
  }

  /** Shared cardinality / inverse / secondary rules for a relationship(...) call. */
  private pushSqlAlchemyRelationship(
    cls: ClassInfo,
    field: string,
    args: string,
    annotation: string,
    members: string[],
    relations: EntityRelation[],
    targets: Set<string>,
  ): void {
    // Target: positional/`argument=` arg, else from the Mapped[...] / list[X] annotation.
    const target = this.firstTarget(args) ?? this.coreType(annotation);
    if (!target) return;

    // Cardinality: a `Mapped[list[X]]`/`List[X]` annotation, or a `uselist`
    // arg, indicates the collection side; otherwise scalar (one-to-one).
    const annIsCollection = /\b(list|List|set|Set)\b/.test(annotation);
    const uselistFalse = /\buselist\s*=\s*False\b/.test(args);
    const uselistTrue = /\buselist\s*=\s*True\b/.test(args);
    let cardinality: EntityRelation["cardinality"];
    if (uselistFalse) cardinality = "one-to-one";
    else if (annIsCollection || uselistTrue) cardinality = "one-to-many";
    else if (annotation) cardinality = "many-to-one";
    // A classic relationship beside a foreign key to its target is the scalar, owning side.
    else if (this.fkTargets(members).has(target)) cardinality = "many-to-one";
    else cardinality = "one-to-many"; // SQLAlchemy default is a collection

    // back_populates / backref name the inverse field; secondary is the
    // join table (→ many-to-many).
    const inverse = this.kwargString(args, "back_populates") ?? this.backrefName(args);
    const secondary = this.kwargTarget(args, "secondary");
    if (secondary) cardinality = "many-to-many";

    relations.push(
      this.relation(cls.name, field, target, cardinality, {
        inverseField: inverse,
        joinTable: secondary,
        orm: "sqlalchemy",
        // EXTRACTED when target came from an explicit arg; INFERRED when it
        // was derived from the Mapped[...] annotation only.
        confidence: this.firstTarget(args) ? "EXTRACTED" : "INFERRED",
      }),
    );
    targets.add(target);
  }

  // ─── Pony ORM ──────────────────────────────────────────────────────────────

  private extractPony(
    cls: ClassInfo,
    members: string[],
    properties: PropertyInfo[],
    relations: EntityRelation[],
    targets: Set<string>,
  ): void {
    for (const raw of members) {
      const m = raw.match(/^\s*([A-Za-z_]\w*)\s*=\s*(Required|Optional|Set|PrimaryKey)\s*\(([\s\S]*)\)\s*$/);
      if (!m) continue;
      const field = m[1]!;
      const kind = m[2]!;
      const args = m[3] ?? "";
      const firstArg = this.firstArg(args);

      if (kind === "Set") {
        // `Set(X)` is the collection side — one-to-many (or the owning side of a
        // many-to-many when the inverse is also a Set; resolved at project level).
        const target = this.targetFromArg(firstArg);
        if (target) {
          relations.push(
            this.relation(cls.name, field, target, "one-to-many", {
              inverseField: this.kwargString(args, "reverse"),
              orm: "pony-orm",
            }),
          );
          targets.add(target);
        }
        continue;
      }

      // Required/Optional/PrimaryKey: entity-typed arg ⇒ relation, else a column.
      const entityTarget = this.entityTypedArg(firstArg);
      if (entityTarget) {
        relations.push(
          this.relation(cls.name, field, entityTarget, "many-to-one", {
            inverseField: this.kwargString(args, "reverse"),
            orm: "pony-orm",
            optional: kind === "Optional",
          }),
        );
        targets.add(entityTarget);
      } else {
        properties.push(this.column(field, this.scalarType(firstArg)));
      }
    }
  }

  // ─── Peewee ──────────────────────────────────────────────────────────────

  private extractPeewee(
    cls: ClassInfo,
    members: string[],
    properties: PropertyInfo[],
    relations: EntityRelation[],
    targets: Set<string>,
    ambiguous: boolean,
  ): void {
    const confidence: EntityRelation["confidence"] = ambiguous ? "AMBIGUOUS" : "EXTRACTED";
    for (const raw of members) {
      const m = raw.match(/^\s*([A-Za-z_]\w*)\s*=\s*(\w+)\s*\(([\s\S]*)\)\s*$/);
      if (!m) continue;
      const field = m[1]!;
      const kind = m[2]!;
      const args = m[3] ?? "";

      if (kind === "ForeignKeyField" || kind === "DeferredForeignKey") {
        const target = this.firstTarget(args);
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "many-to-one", {
            foreignKey: `${field}_id`,
            // `backref` / legacy `related_name` name the reverse accessor.
            inverseField: this.kwargString(args, "backref") ?? this.kwargString(args, "related_name"),
            orm: "peewee",
            confidence,
          }),
        );
        targets.add(target);
      } else if (kind === "ManyToManyField") {
        const target = this.firstTarget(args);
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "many-to-many", {
            // Peewee names the join model via `through_model=`.
            joinTable: this.kwargTarget(args, "through_model"),
            inverseField: this.kwargString(args, "backref"),
            orm: "peewee",
            confidence,
          }),
        );
        targets.add(target);
      } else if (/Field$/.test(kind)) {
        // Scalar / value column. (Non-Field calls are ignored to avoid false
        // positives from unrelated assignments.)
        properties.push(this.column(field, kind));
      }
    }
  }

  // ─── Tortoise ORM ──────────────────────────────────────────────────────────

  private extractTortoise(
    cls: ClassInfo,
    members: string[],
    properties: PropertyInfo[],
    relations: EntityRelation[],
    targets: Set<string>,
    ambiguous: boolean,
  ): void {
    const confidence: EntityRelation["confidence"] = ambiguous ? "AMBIGUOUS" : "EXTRACTED";
    for (const raw of members) {
      const m = raw.match(/^\s*([A-Za-z_]\w*)\s*=\s*fields\.(\w+)\s*\(([\s\S]*)\)\s*$/);
      if (!m) continue;
      const field = m[1]!;
      const kind = m[2]!;
      const args = m[3] ?? "";

      if (kind === "ForeignKeyField") {
        const target = this.firstTarget(args);
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "many-to-one", {
            foreignKey: `${field}_id`,
            inverseField: this.kwargString(args, "related_name"),
            optional: /\bnull\s*=\s*True\b/.test(args),
            orm: "tortoise-orm",
            confidence,
          }),
        );
        targets.add(target);
      } else if (kind === "OneToOneField") {
        const target = this.firstTarget(args);
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "one-to-one", {
            foreignKey: `${field}_id`,
            inverseField: this.kwargString(args, "related_name"),
            optional: /\bnull\s*=\s*True\b/.test(args),
            orm: "tortoise-orm",
            confidence,
          }),
        );
        targets.add(target);
      } else if (kind === "ManyToManyField") {
        const target = this.firstTarget(args);
        if (!target) continue;
        relations.push(
          this.relation(cls.name, field, target, "many-to-many", {
            // `through=` names the explicit join model.
            joinTable: this.kwargTarget(args, "through"),
            inverseField: this.kwargString(args, "related_name"),
            orm: "tortoise-orm",
            confidence,
          }),
        );
        targets.add(target);
      } else if (/Field$/.test(kind)) {
        properties.push(this.column(field, kind));
      }
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /** Module names imported in this file (import source strings). */
  private importModules(ctx: EntityExtractContext): string[] {
    const mods: string[] = [];
    for (const imp of ctx.analysis.imports) {
      if (imp.source) mods.push(imp.source);
    }
    return mods;
  }

  /**
   * Collect base-class names that are imported from known non-ORM libraries
   * (pydantic / starlette / FastAPI `BaseModel`, dataclasses). Used to hard-
   * reject schema/value classes that look like models but are not entities.
   */
  private collectNonOrmBases(ctx: EntityExtractContext): Set<string> {
    const bases = new Set<string>();
    for (const imp of ctx.analysis.imports) {
      const src = imp.source ?? "";
      const fromPydantic = /^pydantic\b/.test(src) || /^starlette\b/.test(src) || /^fastapi\b/.test(src);
      const fromDataclasses = /^dataclasses\b/.test(src) || /^attr\b/.test(src) || /^attrs\b/.test(src);
      if (!fromPydantic && !fromDataclasses) continue;
      for (const spec of imp.specifiers ?? []) {
        // `specifiers` may be plain names or "orig as alias" — keep the alias.
        const name = (spec.split(/\s+as\s+/).pop() ?? spec).trim();
        if (name) bases.add(name);
      }
    }
    // Always treat pydantic's canonical name as non-ORM even if aliased away.
    bases.add("BaseModel");
    return bases;
  }

  /** Build an EntityRelation with EXTRACTED confidence by default. */
  private relation(
    fromEntity: string,
    fromField: string,
    toEntity: string,
    cardinality: EntityRelation["cardinality"],
    opts: {
      foreignKey?: string | null;
      inverseField?: string | null;
      joinTable?: string | null;
      optional?: boolean;
      orm?: string;
      confidence?: EntityRelation["confidence"];
    } = {},
  ): EntityRelation {
    return {
      fromEntity,
      fromField,
      toEntity,
      cardinality,
      foreignKey: opts.foreignKey ?? null,
      inverseField: opts.inverseField ?? null,
      joinTable: opts.joinTable ?? null,
      optional: opts.optional ?? false,
      orm: opts.orm,
      confidence: opts.confidence ?? "EXTRACTED",
    };
  }

  /**
   * Resolve a relation target from a call's argument list — picks the first
   * positional argument and derives an entity name from it (quoted string ref
   * like "app.User" / "models.User" or a bare/dotted identifier).
   */
  private firstTarget(args: string): string | null {
    return this.targetFromArg(this.firstArg(args));
  }

  /**
   * Django target resolution: the related model is the first positional arg OR
   * the `to=` keyword arg (`models.ForeignKey(to="Author", ...)`).
   */
  private djangoTarget(args: string): string | null {
    return this.firstTarget(args) ?? this.kwargTarget(args, "to");
  }

  /** The first *positional* argument token of an argument list (best-effort). */
  private firstArg(args: string): string {
    const first = this.splitArgs(args)[0] ?? "";
    // A leading keyword argument is not positional.
    return /^[A-Za-z_]\w*\s*=/.test(first) ? "" : first;
  }

  /**
   * Split an argument list into top-level arguments, ignoring commas inside
   * brackets and string literals (string-aware, escape-aware).
   */
  private splitArgs(args: string): string[] {
    const out: string[] = [];
    const trimmed = args.trim();
    if (!trimmed) return out;
    let depth = 0;
    let quote = "";
    let start = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (quote) {
        if (ch === "\\") { i++; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth--;
      } else if (ch === "," && depth === 0) {
        out.push(trimmed.slice(start, i).trim());
        start = i + 1;
      }
    }
    out.push(trimmed.slice(start).trim());
    return out;
  }

  /** Raw value of a `name=...` keyword arg in an argument list, or null. */
  private kwargValue(args: string, name: string): string | null {
    for (const arg of this.splitArgs(args)) {
      const m = arg.match(/^([A-Za-z_]\w*)\s*=\s*([\s\S]*)$/);
      if (m && m[1] === name) return (m[2] ?? "").trim();
    }
    return null;
  }

  /** String value of a keyword arg (unwrapping quotes), or null. */
  private kwargString(args: string, name: string): string | null {
    const v = this.kwargValue(args, name);
    if (!v) return null;
    const q = v.match(/^["']([^"']*)["']$/);
    const s = q ? q[1]! : v;
    return s ? s : null;
  }

  /** Entity-name value of a keyword arg (e.g. `through="app.PostTag"`), or null. */
  private kwargTarget(args: string, name: string): string | null {
    const v = this.kwargValue(args, name);
    return v ? this.targetFromArg(v) : null;
  }

  /**
   * SQLAlchemy `backref="name"` may be a plain string or `backref("name", ...)`.
   * Extract the inverse field name from either form.
   */
  private backrefName(args: string): string | null {
    const v = this.kwargValue(args, "backref");
    if (!v) return null;
    const call = v.match(/^backref\s*\(\s*["']([^"']+)["']/);
    if (call) return call[1]!;
    const q = v.match(/^["']([^"']+)["']$/);
    return q ? q[1]! : null;
  }

  /**
   * Derive an entity name from a target argument: strips quotes, takes the last
   * dotted segment ("app.User" / "models.User" → "User"). Returns null when the
   * argument isn't a usable target (e.g. "self", a keyword arg, empty).
   */
  private targetFromArg(arg: string): string | null {
    let a = arg.trim();
    if (!a) return null;
    // Drop a trailing keyword-arg assignment if present (e.g. `to=...`).
    if (/^\w+\s*=/.test(a)) return null;
    const quoted = a.match(/^["']([^"']+)["']$/);
    if (quoted) a = quoted[1]!;
    // Take the last dotted segment ("app.User" → "User").
    const seg = a.split(".").pop() ?? a;
    const name = seg.trim();
    if (!name || name === "self" || name === "this") return null;
    // Reject scalar / python builtin types — these aren't entity references.
    if (this.isScalarType(name)) return null;
    if (!isName(name)) return null;
    return name;
  }

  /**
   * For Pony Required/Optional: only treat the arg as an entity relation when
   * it is a Capitalized identifier or a quoted name (not str/int/datetime/…).
   */
  private entityTypedArg(arg: string): string | null {
    const a = arg.trim();
    if (!a) return null;
    const quoted = a.match(/^["']([^"']+)["']$/);
    if (quoted) {
      const seg = quoted[1]!.split(".").pop() ?? quoted[1]!;
      return this.isScalarType(seg) ? null : seg;
    }
    const seg = a.split(".").pop() ?? a;
    const name = seg.trim();
    if (!/^[A-Z]\w*$/.test(name)) return null; // entity types are Capitalized
    if (this.isScalarType(name)) return null;
    return name;
  }

  /** First positional arg of a SQLAlchemy `Column(...)` as the column type token. */
  private sqlaColumnType(args: string): string | null {
    const first = this.firstArg(args);
    if (!first) return null;
    // A column whose first positional arg is `ForeignKey(...)` carries no own
    // type token here — the caller falls back to the Mapped annotation or
    // "ForeignKey" so the type is never dropped.
    if (/^ForeignKey\b/.test(first)) return null;
    // Strip a call's parens: String(50) → String, Numeric(10, 2) → Numeric.
    const m = first.match(/^([A-Za-z_]\w*)/);
    return m ? m[1]! : null;
  }

  /** Map a Pony scalar arg (str/int/…) to a type token, else null. */
  private scalarType(arg: string): string | null {
    const m = arg.trim().match(/^([A-Za-z_]\w*)/);
    const t = m ? m[1]! : "";
    return this.isScalarType(t) ? t : (t || null);
  }

  /**
   * Loose check for Python scalar / stdlib value types (not entities). Unwraps
   * `Optional[...]`, `List[...]`, `int | None`, quotes and dotted prefixes via
   * `coreType` first so annotated 2.0-style fields classify correctly.
   */
  private isScalarType(name: string): boolean {
    // Reduce wrappers (`Optional[int]`, `int | None`, `list[str]`) to the core.
    const core = this.coreType(name) ?? name;
    return /^(str|int|float|bool|bytes|bytearray|complex|datetime|date|time|timedelta|Decimal|UUID|uuid|Json|json|LongStr|LongUnicode|object|None|dict|list|set|tuple)$/i.test(
      core,
    );
  }

  /** The entities this class's `ForeignKey("clubs.id")` / `foreign_key=` columns point at. */
  private fkTargets(members: string[]): Set<string> {
    const out = new Set<string>();
    for (const m of members) {
      for (const fk of m.matchAll(/ForeignKey\s*\(\s*["']([^"']+)["']/g)) {
        const t = this.tableToEntity((fk[1]!.split(".").slice(0, -1).pop() ?? fk[1]!));
        if (t) out.add(t);
      }
      for (const fk of m.matchAll(/foreign_key\s*=\s*["']([^"']+)["']/g)) {
        const t = this.tableToEntity((fk[1]!.split(".")[0] ?? "").trim());
        if (t) out.add(t);
      }
    }
    return out;
  }

  /**
   * Derive an entity name from a SQLAlchemy table name ("user" / "users" →
   * "User"). Loose singularize (drop a trailing "s") + capitalize. INFERRED.
   */
  private tableToEntity(table: string): string | null {
    let t = table.trim();
    if (!t) return null;
    // Drop schema prefix if present ("public.user" → "user").
    t = t.split(".").pop() ?? t;
    if (!isName(t)) return null;
    // Loose singularize.
    if (/ies$/.test(t)) t = t.replace(/ies$/, "y");
    else if (/sses$/.test(t)) t = t.replace(/es$/, "");
    else if (/s$/.test(t) && !/ss$/.test(t)) t = t.replace(/s$/, "");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
}

// ─── Generic repository access (project-level) ──────────────────────────────

/** The Python spelling: `RepositoryTactics(LeagueRepositoryGeneric[Tactic, TacticModel])`, `self.` members, `__init__`. */
const PY_REPOSITORY_KNOBS: RepositoryAccessKnobs = {
  language: "python",
  genericArgs: (written) => {
    const m = /\b\w*(?:Repository|Repo|Store|Dao)\w*\s*\[(.+)\]\s*$/.exec(written.trim());
    return m ? splitTypeArgs(m[1]!) : null;
  },
  selfHeads: new Set(["self", "cls"]),
  memberKey: (name) => name,
  isConstructor: (m) => m.name === "__init__",
  verbs: /^(get|find|fetch|create|update|delete|patch|save|add|remove|insert|upsert|list|page|count|exists|query|multi_query|all|first|by_|search)\w*$/,
  writeVerbs: /^(create|update|delete|patch|save|add|remove|insert|upsert)/,
};

/**
 * The table a model names: SQLAlchemy `__tablename__ = "…"`, Django's
 * `class Meta: db_table = "…"`, peewee `table_name`, tortoise `table`, Pony
 * `_table_`. The Meta forms only inside a nested `class Meta`. A SQLAlchemy
 * `__table_args__ = {"schema": "league"}` (or a trailing dict in a tuple)
 * prefixes the name so it joins an Alembic `op.create_table(…, schema=…)`.
 */
function pythonTableName(body: string): string | null {
  const direct = /^[^\S\r\n\u2028\u2029]*(?:__tablename__|_table_)\s*(?::\s*\w+\s*)?=\s*["']([^"']+)["']/m.exec(body);
  const meta = /^([ \t]*)class[ \t]+Meta\b[^\n]*:[ \t]*\n((?:\1[ \t]+[^\n]*(?:\n|$))*)/m.exec(body);
  const inMeta = meta ? /^[^\S\r\n\u2028\u2029]*(?:db_table|table_name|table)\s*=\s*["']([^"']+)["']/m.exec(meta[2]!) : null;
  const table = direct?.[1] ?? inMeta?.[1] ?? null;
  if (!table) return null;
  const schema = tableArgsSchema(body);
  return schema ? `${schema}.${table}` : table;
}

/** `__table_args__ = {"schema": "x"}` or `(__table_args__ = (…, {"schema": "x"}))`. */
function tableArgsSchema(body: string): string | null {
  const m = /__table_args__\s*=\s*(?:\([^;]*?\{\s*["']schema["']\s*:\s*["']([^"']+)["']|\{\s*["']schema["']\s*:\s*["']([^"']+)["'])/s.exec(body);
  return m?.[1] ?? m?.[2] ?? null;
}

/**
 * Replay Alembic version directories whose files carry `schemaOps`, in filename
 * order (revision ids sort with the hex prefix Alembic writes). A lone
 * revision with no chain neighbours still ends as the schema it states.
 */
function replayAlembicChains(analyses: FileAnalysis[]): void {
  const byDir = new Map<string, FileAnalysis[]>();
  for (const a of analyses) {
    if (a.language !== "python" || !a.schemaOps?.length) continue;
    const m = a.filePath.match(/^(.*(?:^|\/)(?:alembic\/)?versions\/)/i);
    if (!m) {
      replaySchema([a]);
      continue;
    }
    (byDir.get(m[1]!) ?? byDir.set(m[1]!, []).get(m[1]!)!).push(a);
  }
  for (const chain of byDir.values()) {
    chain.sort((x, y) => (x.filePath < y.filePath ? -1 : 1));
    replaySchema(chain);
  }
}

/**
 * Flask-SQLAlchemy names the table of a `db.Model` subclass without `__tablename__` after the class,
 * snake-cased (`MatchReport` → `match_report`). Only a direct `db.Model` base: a subclass of another model shares its table.
 */
function flaskImplicitTable(name: string, declLine: string, members: string[]): string | null {
  if (!/\(\s*(?:db|sa)\.Model\s*[),]/.test(declLine) || members.some((m) => /^\s*__abstract__\s*=\s*True/.test(m))) return null;
  return underscore(name);
}

/** A class named as written, module path and type arguments dropped (`models.Club`, `Generic[A, B]`). */
const classNamed = (written: string): string => written.replace(/\[.*$/s, "").trim().split(".").pop() ?? "";
/** An argument naming a class: `Club`, `models.Club`. */
const CLASS_ARG = /^(?:[a-z_]\w*\.)*[A-Z]\w*$/;

/**
 * A statement on the model an attribute of the instance holds
 * (`select(self.model)` in a generic repository, or in a mixin of one —
 * `DataSourceInfo.entityAttribute`). The model is what each construction of
 * the class, or of a subclass, hands the constructor parameter the attribute
 * is assigned from (`PropertyInfo.assignedFrom`, followed through
 * `super().__init__(…)`), read off the construction's arguments
 * (`CallInfo.args`); a class-level `model: type[Club]` states it outright.
 * Every class of the hierarchy that is constructed must name a project entity,
 * and all the same one: a base that each repository constructs with its own
 * model names none (those calls are attributed where the repository is used).
 */
function resolveEntityAttributes(analyses: FileAnalysis[]): void {
  const python = analyses.filter((a) => a.language === "python");
  if (!python.some((a) => a.dataSources?.some((d) => d.entityAttribute))) return;
  const classes = new Map<string, ClassInfo[]>();
  const fileOfClass = new Map<ClassInfo, FileAnalysis>();
  const entities = new Set<string>();
  const subclasses = new Map<string, Set<string>>();
  const basesOf = (c: ClassInfo): string[] => [c.extends ?? "", ...(c.implements ?? [])].map(classNamed).filter(Boolean);
  for (const a of python) {
    for (const c of a.classes ?? []) {
      (classes.get(c.name) ?? classes.set(c.name, []).get(c.name)!).push(c);
      fileOfClass.set(c, a);
      if (c.markers?.includes("entity")) entities.add(c.name);
      for (const b of basesOf(c)) (subclasses.get(b) ?? subclasses.set(b, new Set()).get(b)!).add(c.name);
    }
  }
  const constructions = new Map<string, string[][]>();
  const visit = (fn: FunctionInfo): void => {
    for (const c of fn.calls ?? []) {
      const name = c.args ? classNamed(c.name) : "";
      if (name && classes.has(name)) (constructions.get(name) ?? constructions.set(name, []).get(name)!).push(c.args!);
    }
  };
  for (const a of python) {
    for (const fn of a.functions ?? []) visit(fn);
    for (const c of a.classes ?? []) for (const m of c.methods ?? []) visit(m);
  }

  const ctorOf = (name: string, depth = 0): { cls: ClassInfo; init: FunctionInfo } | null => {
    if (depth > 8) return null;
    for (const c of classes.get(name) ?? []) {
      const init = c.methods.find((m) => m.name === "__init__");
      if (init) return { cls: c, init };
    }
    for (const c of classes.get(name) ?? []) {
      for (const b of basesOf(c)) {
        const found = ctorOf(b, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  /** Where the class `attr` holds comes from when `name` is constructed: a positional argument, or a class a constructor passes itself. */
  const sourceOf = (name: string, attr: string, depth = 0): { index: number } | { model: string } | null => {
    const ctor = depth > 8 ? null : ctorOf(name);
    if (!ctor) return null;
    const prop = ctor.cls.properties.find((p) => p.name === attr && p.assignedFrom);
    if (prop) {
      const i = ctor.init.params.findIndex((p) => p.name === prop.assignedFrom);
      return i >= 0 ? { index: i } : null;
    }
    // An untyped parameter the constructor stores there: a class only if every construction hands one (`modelsOf`).
    const untyped = ctor.init.params.findIndex((p) => p.assignedTo === attr);
    if (untyped >= 0) return { index: untyped };
    // Handed on to the base: `super().__init__(session, model)`, `Base.__init__(self, session, model)`.
    const forward = ctor.init.calls?.find((c) => c.args && /^(?:super\(\)|[A-Z]\w*)\.__init__$/.test(c.name));
    const explicit = forward ? /^([A-Z]\w*)\.__init__$/.exec(forward.name)?.[1] : undefined;
    const base = explicit ?? basesOf(ctor.cls)[0];
    const up = forward && base ? sourceOf(base, attr, depth + 1) : null;
    if (!up || "model" in up) return up;
    const arg = forward!.args![up.index + (explicit ? 1 : 0)];
    if (!arg) return null;
    const i = ctor.init.params.findIndex((p) => p.name === arg);
    if (i >= 0) return { index: i };
    return CLASS_ARG.test(arg) ? { model: classNamed(arg) } : null;
  };
  /** A class-level `attr: type[Club]` on the class or a base. */
  const declaredOn = (name: string, attr: string, depth = 0): string | null => {
    if (depth > 8) return null;
    for (const c of classes.get(name) ?? []) {
      const m = /^(?:typing\.)?[Tt]ype\s*\[\s*([\w.]+)\s*\]$/.exec(c.properties.find((p) => p.name === attr && !p.assignedFrom)?.type ?? "");
      if (m && entities.has(classNamed(m[1]!))) return classNamed(m[1]!);
    }
    for (const c of classes.get(name) ?? []) {
      for (const b of basesOf(c)) {
        const found = declaredOn(b, attr, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  /**
   * The entity a class's own constructor stores in `attr` by naming it (`self.model = Club`).
   * Every class of that name must agree: a namesake in another file that stores something else
   * makes the class unknowable (null), and one that stores nothing is no evidence either way.
   */
  const assignedIn = (name: string, attr: string): Set<string> | null => {
    const found = new Set<string>();
    for (const c of classes.get(name) ?? []) {
      const init = c.methods.find((m) => m.name === "__init__");
      if (!init) continue;
      for (const m of fileOfClass.get(c)?.dataMutations ?? []) {
        if (m.kind !== "assignment" || m.line < init.line || m.line > init.endLine || !/^(?:self|cls)\./.test(m.target) || m.target.replace(/^\w+\./, "") !== attr) continue;
        const value = (m.value ?? "").trim();
        if (!CLASS_ARG.test(value)) continue;
        // A class that is no project entity stored there: a namesake may hold something else.
        if (!entities.has(classNamed(value))) return null;
        found.add(classNamed(value));
      }
    }
    return found.size > 1 ? null : found;
  };
  /** The models constructions of `name` put in `attr`; null when one cannot be told, empty when it is never constructed. */
  const modelsOf = (name: string, attr: string): Set<string> | null => {
    const assigned = assignedIn(name, attr);
    if (!assigned) return null;
    if (assigned.size > 0) return assigned;
    const builds = constructions.get(name) ?? [];
    if (builds.length === 0) return new Set();
    const declared = declaredOn(name, attr);
    if (declared) return new Set([declared]);
    const source = sourceOf(name, attr);
    if (!source) return null;
    if ("model" in source) return entities.has(source.model) ? new Set([source.model]) : null;
    const out = new Set<string>();
    for (const args of builds) {
      const arg = args[source.index];
      if (!arg || !CLASS_ARG.test(arg) || !entities.has(classNamed(arg))) return null;
      out.add(classNamed(arg));
    }
    return out;
  };
  const resolved = new Map<string, string | null>();
  const modelFor = (owner: string, attr: string): string | null => {
    const key = `${owner}\0${attr}`;
    if (resolved.has(key)) return resolved.get(key)!;
    const family = new Set([owner]);
    for (const name of family) for (const sub of subclasses.get(name) ?? []) if (family.size < 500) family.add(sub);
    const models = new Set<string>();
    let known = true;
    for (const name of family) {
      const found = modelsOf(name, attr);
      if (!found) { known = false; break; }
      for (const m of found) models.add(m);
    }
    const model = known && models.size === 1 ? [...models][0]! : null;
    resolved.set(key, model);
    return model;
  };

  for (const a of python) {
    for (const d of a.dataSources ?? []) {
      if (!d.entityAttribute || d.entity) continue;
      let owner: ClassInfo | null = null;
      for (const c of a.classes ?? []) if (c.line <= d.line && d.line <= c.endLine && (!owner || c.line > owner.line)) owner = c;
      const model = owner ? modelFor(owner.name, d.entityAttribute) : null;
      if (!model) continue;
      d.entity = model;
      d.target = model;
    }
  }
}

/**
 * A Django model whose fields come from its bases (`class Club(MatchingModel)`,
 * `MatchingModel(OwnedModel)`, `OwnedModel(models.Model)`): an entity too, with
 * the columns it inherits. Bases are found by name among the Python classes —
 * a name two classes share decides nothing.
 */
/**
 * A Django related manager queried (`trigger.filter_has_tags.all()`,
 * `doc.custom_fields.all()`, `self.tags.filter(…)`) reads the model its field
 * relates to — `DataSourceInfo.relatedField` names the field, never a table.
 * The field is looked up on the receiver's model when the code states it (a
 * model's own `self`, a parameter or local typed as a model), else on every
 * model: a forward relation field, or a reverse accessor (`related_name`, by
 * default `<model>_set`). Only a model the project declares counts, and only
 * one: a field several models relate through to different models, or that
 * relates to a model from a dependency (`user.groups`, `socialaccount_set`),
 * names no table.
 */
function resolveDjangoRelatedManagers(analyses: FileAnalysis[]): void {
  const python = analyses.filter((a) => a.language === "python");
  if (!python.some((a) => a.dataSources.some((d) => d.relatedField))) return;
  const models = new Set<string>();
  for (const a of python) for (const c of a.classes) if (c.markers?.includes("entity") && c.markers.includes("django")) models.add(c.name);
  /** model → accessor → related model; accessor → every related model. */
  const onModel = new Map<string, Map<string, string>>();
  const byAccessor = new Map<string, Set<string>>();
  const add = (owner: string, accessor: string, target: string): void => {
    (onModel.get(owner) ?? onModel.set(owner, new Map()).get(owner)!).set(accessor, target);
    (byAccessor.get(accessor) ?? byAccessor.set(accessor, new Set()).get(accessor)!).add(target);
  };
  for (const a of python) {
    for (const r of a.entityRelations ?? []) {
      if (r.orm !== "django") continue;
      const from = r.fromEntity.split(".").pop()!;
      const to = r.toEntity.split(".").pop()!;
      add(from, r.fromField, to);
      // The reverse accessor: `related_name`, else `<model>_set` for a foreign key or many-to-many; `+` has none.
      const reverse = r.inverseField ?? (r.cardinality === "one-to-one" ? null : `${from.toLowerCase()}_set`);
      if (reverse && reverse !== "+" && !reverse.endsWith("+")) add(to, reverse, from);
    }
  }
  const declared = (m: string | undefined): string | undefined => (m && models.has(m) ? m : undefined);
  for (const a of python) {
    for (const ds of a.dataSources) {
      const field = ds.relatedField;
      if (!field || ds.entity) continue;
      const chain = ds.name.split(".");
      const root = chain.length === 3 ? chain[0]! : chain.length === 4 && chain[0] === "self" ? chain[1]! : null;
      // The receiver's model, where the code states it.
      let owner: string | undefined;
      if (chain.length === 3 && root === "self") {
        owner = a.classes.find((c) => c.line <= ds.line && ds.line <= c.endLine && models.has(c.name))?.name;
      } else if (root) {
        const fn = [...a.functions, ...a.classes.flatMap((c) => c.methods ?? [])].find((f) => f.line <= ds.line && ds.line <= f.endLine);
        const typed = fn?.params.find((p) => p.name === root)?.type ?? fn?.localTypes?.find((l) => l.name === root && l.type)?.type;
        const t = typed?.replace(/^Optional\[(.*)\]$/, "$1").split(/[.|[\s]/).filter(Boolean).pop();
        // A model the project does not declare (`user: User`, Django's own) still names the relations pointing at it.
        if (t && (models.has(t) || onModel.has(t))) owner = t;
      }
      const viaOwner = owner ? onModel.get(owner)?.get(field) : undefined;
      const anywhere = byAccessor.get(field);
      const model = declared(viaOwner) ?? (owner && onModel.get(owner)?.has(field) ? undefined : anywhere?.size === 1 ? declared([...anywhere][0]) : undefined);
      if (model) {
        // As a manager on the model itself would (`Tag.objects.filter`): the model is the target too.
        ds.entity = model;
        ds.target ??= model;
      }
    }
  }
}

/**
 * The signed-in user saved (`request.user.save()`, `DataSourceInfo.authUser`)
 * is a row of the project's user model: the one Django model the project
 * declares on Django's user bases (`AbstractUser`, `AbstractBaseUser`), else
 * Django's own `User`. Several such models name none.
 */
function resolveDjangoUserModel(analyses: FileAnalysis[]): void {
  const python = analyses.filter((a) => a.language === "python");
  if (!python.some((a) => a.dataSources.some((d) => d.authUser))) return;
  const own = new Set<string>();
  for (const a of python) {
    for (const c of a.classes) {
      if (c.markers?.includes("entity") && [c.extends, ...c.implements].some((b) => /(?:^|\.)Abstract(?:Base)?User$/.test(b ?? ""))) own.add(c.name);
    }
  }
  if (own.size === 0) return;
  const model = own.size === 1 ? [...own][0]! : null;
  for (const a of python) {
    for (const ds of a.dataSources) {
      if (!ds.authUser) continue;
      if (model) ds.entity = ds.target = model;
      else { delete ds.entity; ds.target = null; }
    }
  }
}

/**
 * `serializer = ClubSerializer(data=…); serializer.save()`, `form.save()` on a local: the class the local is built from
 * saves a model of its own and is no table. Only a project class that inherits a library's serializer or form is one;
 * a model may be named `TransferForm` too.
 */
function unnameSavedForms(analyses: FileAnalysis[]): void {
  const python = analyses.filter((a) => a.language === "python");
  const saved = python.flatMap((file) => file.dataSources
    .filter((ds) => ds.kind === "database" && ds.entity && /(?:Serializer|Form)$/.test(ds.entity) && /^[\w.]+\.save$/.test(ds.name))
    .map((ds) => ({ file, ds })));
  if (saved.length === 0) return;
  const index = new PythonClassIndex(python);
  for (const { file, ds } of saved) {
    const cls = index.classNamed(ds.entity!, file);
    if (!cls) continue;
    const { chain, external } = index.chainOf(cls);
    if (chain.some((c) => c.cls.markers?.includes("entity")) || !external.some((b) => /(?:Serializer|Form)$/.test(b))) continue;
    delete ds.entity;
    ds.target = null;
    ds.receiverIsInstance = true;
  }
}

function inheritDjangoModels(analyses: FileAnalysis[]): void {
  const python = analyses.filter((a) => a.language === "python");
  const byName = new Map<string, ClassInfo[]>();
  for (const a of python) for (const c of a.classes) (byName.get(c.name) ?? byName.set(c.name, []).get(c.name)!).push(c);
  const isDjango = (c: ClassInfo) => !!c.markers?.includes("entity") && c.markers.includes("django");
  // `implements` also carries the models a class relates to (`ForeignKey(Club)`): those are no bases.
  const relatedTo = new Map<ClassInfo, Set<string>>();
  for (const a of python) {
    for (const c of a.classes) relatedTo.set(c, new Set((a.entityRelations ?? []).filter((r) => r.fromEntity === c.name).map((r) => r.toEntity.split(".").pop()!)));
  }
  const basesOf = (c: ClassInfo) => [c.extends, ...c.implements]
    .filter((b): b is string => !!b)
    .map((b) => b.split(".").pop()!.trim())
    .filter((b) => b === c.extends?.split(".").pop()?.trim() || !relatedTo.get(c)?.has(b));
  const one = (name: string) => {
    const cs = byName.get(name);
    return cs?.length === 1 ? cs[0]! : null;
  };
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const a of python) {
      for (const c of a.classes) {
        const bases = basesOf(c).map(one).filter((b): b is ClassInfo => b !== null && b !== c && isDjango(b));
        if (bases.length === 0) continue;
        if (!isDjango(c)) {
          (c.markers ??= []).push("entity", "django");
          changed = true;
        }
        const own = new Set(c.properties.map((p) => p.name));
        for (const b of bases) {
          for (const p of b.properties) {
            if (own.has(p.name)) continue;
            own.add(p.name);
            c.properties.push({ ...p });
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
}
