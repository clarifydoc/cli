import { describe, it, expect } from "vitest";
import { scanSecurity, isVendoredSource, vendoredMinoritySet, isSecretConstant, dropSecretConstants, isPlaceholderSecret } from "./security-scanner.js";

const cats = (src: string, filePath = "src/app.ts") =>
  scanSecurity(src, filePath, "typescript").map((i) => i.category);

// ─── SQL injection: template literals ───────────────────────────────────────
// The rule must require an actual SQL statement shape, not a bare keyword
// substring — `totalSelected` and `effectsOfUpdate` are not SQL (real-repo FPs).

describe("scanSecurity — sql-injection template rule", () => {
  it("does not flag prose or identifiers containing SQL keyword substrings", () => {
    expect(cats("const t = `There are clashes on ${conflictCount} of the ${totalSelected.value} selected fixtures`;"))
      .not.toContain("sql-injection");
    expect(cats("requestUri(`playerinjury/${absenceExternalId}/effectsOfUpdate`),"))
      .not.toContain("sql-injection");
    expect(cats("requestUri(`playerinjury/${absenceExternalId}/effectsOfDelete`)"))
      .not.toContain("sql-injection");
  });

  it("flags interpolation inside a real SQL statement, in either order", () => {
    expect(cats("db.query(`SELECT * FROM players WHERE id = ${id}`);")).toContain("sql-injection");
    expect(cats("db.query(`UPDATE players SET name = ${name}`);")).toContain("sql-injection");
    expect(cats("db.query(`DELETE FROM t WHERE id = ${id}`);")).toContain("sql-injection");
    expect(cats("db.query(`INSERT INTO t (a) VALUES (${v})`);")).toContain("sql-injection");
    // interpolation before the statement
    expect(cats("const q = `${prefix} SELECT id FROM clubs`;")).toContain("sql-injection");
  });

  it("skips test files", () => {
    expect(cats("db.query(`SELECT * FROM players WHERE id = ${id}`);", "src/app.spec.ts"))
      .not.toContain("sql-injection");
  });

  // A large SQL dump has thousands of statements and no backtick: the whole-text gate once read from every
  // statement to the end of the file looking for an interpolation (a 5 MB dump took 80 s). (real-repo FP)
  it("reads a large file of statements with no backtick in linear time", () => {
    const dump = "INSERT INTO clubs (id, name) VALUES (1, 'Rovers');\nSELECT id, name FROM players;\n".repeat(5_000);
    const started = Date.now();
    expect(scanSecurity(dump, "db/league.sql", "sql").map((i) => i.category)).not.toContain("sql-injection");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it.each([["line feeds", "\n"], ["spaces", " "]])("reads a long run of %s behind SELECT in linear time", (_, blank) => {
    const source = `const goal = \`\${club}\`;\nconst q = \`select${blank.repeat(30_000)}\${x} from\`;\n`;
    const started = Date.now();
    expect(cats(source)).not.toContain("sql-injection");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("reads the columns of a statement whatever white space stands around them", () => {
    const one = (statement: string) => scanSecurity(`x;\nq(\`${statement} WHERE id = \${id}\`);\n`, "src/a.ts", "typescript").map((i) => [i.category, i.line]);
    for (const statement of ["SELECT * FROM clubs", "select id,  name   FROM clubs", "SELECT  id\tFROM clubs", "SELECT\n  id,\n  name FROM clubs"]) {
      expect(one(statement), statement).toEqual(statement.includes("\n") ? [] : [["sql-injection", 2]]);
    }
    for (const statement of ["SELECTFROM clubs", "SELECT FROM clubs", "totalSelected a FROM clubs", "SELECT id FROMAGE"]) expect(one(statement), statement).toEqual([]);
  });

  it.each([["\\r", "\r"], ["\\n", "\n"], ["\\r\\n", "\r\n"]])("reports a query over lines that end in %s on the line it begins on", (_, end) => {
    const found = scanSecurity(["// club", "", "db.query(", "  \"SELECT x FROM clubs WHERE id=\" + id);"].join(end), "src/a.ts", "typescript");
    expect(found.map((i) => [i.category, i.line, i.snippet])).toEqual([["sql-injection", 3, "db.query("]]);
  });

  it("still finds a statement and its interpolation on one line of a large file", () => {
    const body = "SELECT id, name FROM players;\n".repeat(20_000);
    expect(cats(`${body}db.query(\`SELECT * FROM clubs WHERE id = \${id}\`);\n`)).toContain("sql-injection");
  });
});

/** The lines the template rule reports in a TypeScript source. */
const templateRows = (src: string) =>
  scanSecurity(src, "src/store.ts", "typescript").filter((i) => i.message.includes("template literal")).map((i) => i.line);

// A tag is called with the text and the values apart, so `sql`…`` is the parameterized query the message asks for. (real-repo FP)
describe("scanSecurity — a tagged SQL template binds its values", () => {
  const where = "SELECT * FROM clubs WHERE id = ${id}";

  it.each([
    ["a name", `sql\`${where}\`;`],
    ["a member", `prisma.$queryRaw\`${where}\`;`],
    ["a client's member", `db.sql\`${where}\`;`],
    ["type arguments", `sql<Club[]>\`${where}\`;`],
    ["a call", `getSql()\`${where}\`;`],
    ["a configuring call", `sql.type(Club)\`${where}\`;`],
    ["an object type with an arrow", `sql<{ id: string; of: () => void }>\`${where}\`;`],
    ["an asserted member", `this.sql!\`${where}\`;`],
    ["a comment before the template", `sql /* clubs */ \`${where}\`;`],
    ["a constant spliced in", `sql\`SELECT * FROM \${sql.raw("clubs")} WHERE id = \${id}\`;`],
    ["a tag on the line above", `const q = sql\n  \`${where}\`;`],
    ["type arguments over lines", `sql<{\n  id: string; // it's a "row"\n}>\`${where}\`;`],
    ["a statement further down", `sql\`\n  ${where}\n\`;`],
  ])("%s: no finding", (_, src) => expect(templateRows(src)).toEqual([]));

  it.each([
    ["no tag", `db.query(\`${where}\`);`],
    ["String.raw", `db.query(String.raw\`${where}\`);`],
    ["String.raw in parentheses", `db.query((String.raw as Tag)\`${where}\`);`],
    ["a call of sql.raw", `sql.raw(\`${where}\`);`],
    ["an unsafe query call", `prisma.$queryRawUnsafe(\`${where}\`);`],
    ["an indentation helper", `db.query(dedent({ width: 2 })\`${where}\`);`],
    ["a keyword", `return \`${where}\`;`],
    ["an arrow", `const q = () => \`${where}\`;`],
    ["a comparison", `const q = a < b && b > \`${where}\`;`],
    ["a cast", `const q = <string>\`${where}\`;`],
    ["a condition", `if (id) \`${where}\`;`],
    ["a comment naming the tag", `db.query(/* sql */ \`${where}\`);`],
    ["a value spliced in as text", `sql\`${where} ORDER BY \${sql.raw(order)}\`;`],
    ["a tagged fragment in a plain template", `db.query(\`SELECT * FROM clubs WHERE \${sql\`id = \${id}\`}\`);`],
    ["a plain template in a tagged one", `sql\`SELECT * FROM clubs WHERE id IN (\${ids(\`SELECT id FROM players WHERE n = \${n}\`)})\`;`],
    ["a plain template after a tagged one", `sql\`${where}\`; db.query(\`${where}\`);`],
  ])("%s: still reported", (_, src) => expect(templateRows(src)).toEqual([1]));

  it("a comment line before an untagged template is no tag", () => {
    expect(templateRows(`db.query(\n  // the club\n  \`${where}\`);`)).toEqual([3]);
  });

  it.each([
    ["an alias of String.raw", "const sql = String.raw;"],
    ["String.raw destructured", "const { raw: sql } = String;"],
    ["a default import of an indentation helper", 'import sql from "dedent";'],
    ["a renamed import", 'import { stripIndent as sql } from "./text";'],
    ["a required helper", 'const sql = require("dedent");'],
    ["a tag function of the file", 'function sql(strings: TemplateStringsArray, ...values: unknown[]) { return strings.join(""); }'],
    ["a tag held in a constant", 'const sql = (strings: TemplateStringsArray, ...values: unknown[]) => strings.join("");'],
    ["a tag function with fixed values", "function sql(strings: TemplateStringsArray, id: string) { return strings[0] + id; }"],
    ["a tag function whose value type holds parentheses", 'function sql<T extends (a: string) => void>(strings: string[], ...values: T[]): string { return strings.join(""); }'],
    ["a tag function in parentheses", 'const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => strings.join("")) as Tag;'],
    ["a typed tag function", 'const sql: Tag<string, Club> = async (strings, ...values) => strings.join("");'],
    ["an exported member", 'exports.sql = function (strings, ...values) { return strings.join(""); };'],
    ["a method", 'class Store { private sql(strings: string[], id: string): Promise<{ id: string }> { return run(strings[0] + id); } }'],
    ["an object's method", 'const text = { of: 1, sql(strings, id) { return strings[0] + id; } };'],
    ["an object's member", 'const text = { sql: (strings, id) => strings[0] + id };'],
    ["a wrapped tag function", 'const sql = traced((strings, ...values) => String.raw(strings, ...values));'],
    ["an alias of the file's tag function", 'const text = (strings, id) => strings[0] + id; const sql = text;'],
    ["a getter handing String.raw out", "class Store { get sql() { return String.raw; } }"],
    ["a tag that writes strings into an expression", 'import { literal, sql } from "@uwdata/mosaic-sql";'],
    ["an indentation helper loaded late", 'const { sql } = await import("dedent");'],
  ])("%s: still reported", (_, head) => expect(templateRows(`${head}\ndb.query(sql\`${where}\`);`)).toEqual([2]));

  it.each([
    ["a member of a namespace", 'import * as SQL from "@uwdata/mosaic-sql";', "SQL.sql"],
    ["what a factory of the file hands out", "function sqlOf(db) { return (strings, ...values) => db.query(strings.join('')); }", "sqlOf(db)"],
  ])("%s: still reported", (_, head, tag) => expect(templateRows(`${head}\n${tag}\`${where}\`;`)).toEqual([2]));

  it.each([
    ["a client", 'import postgres from "postgres";\nconst sql = postgres(url, { onnotice: () => {} });', "sql"],
    ["a client behind the file's own function", "function getSql(): Sql { return neon(url); }", "getSql()"],
    ["a client in parentheses", "async function getSql() { return neon(url); }", "(await getSql())"],
    ["a client's getter", "class Store { get sql() { return this.client; } }", "store.sql"],
    ["a parameter", "function find(sql: Sql, id: string) {}", "sql"],
    ["a call that a condition picks", "const part = id ? sql(id) : { none: true };", "sql"],
    ["a list helper called in one", "const part = id ? sql(id) : none;", "sql"],
  ])("%s: no finding", (_, head, tag) => expect(templateRows(`${head}\n${tag}\`${where}\`;`)).toEqual([]));

  it.each([
    ["one a condition picks", "const order = input.order ? sql.raw(input.order) : sql`name`;", "order"],
    ["one picked over lines", "const order = input.order // by name\n  ? sql.raw(input.order)\n  : sql`name`", "order"],
    ["a default after a typed parameter", "const list = (db: Database, input: Input, order = sql.raw(input.order)) => 0;", "order"],
    ["the second of two declarations", "let where: Where, order = sql.raw(input.order);", "order"],
    ["one given later", "let order: SQL | undefined;\norder = sql.raw(input.order);", "order"],
    ["one given where none was", "order ??= sql.raw(input.order);", "order"],
    ["a fragment holding one", "const order = sql`ORDER BY ${sql.raw(input.order)}`;", "order"],
    ["a fragment holding a local that does", "const by = sql.raw(input.order);\nconst order = sql`ORDER BY ${by}`;", "order"],
    ["a list", "const parts = [sql.raw(input.order)];", "sql.join(parts)"],
    ["a list filled later", "const parts = [];\nparts.push(sql.raw(input.order));", "sql.join(parts, sql`, `)"],
    ["a joined list", "const parts = [sql.raw(input.order)];\nconst order = sql.join(parts);", "order"],
    ["a mapped list", "const parts = input.names.map(sql.raw);", "sql.join(parts)"],
    ["an object's property", "const parts = { order: sql.raw(input.order) };", "parts.order"],
    ["a property given later", "parts.order = sql.raw(input.order);", "parts.order"],
    ["a field", "class Store { private order: SQL = sql.raw(input.order); }", "this.order"],
    ["a private field", "class Store { #order = sql.raw(input.order); }", "this.#order"],
    ["a function that returns one", "function orderBy(name: string): SQL { return sql.raw(name); }", "orderBy(input.order)"],
    ["an arrow that returns one", "const orderBy = (name: string) => sql.raw(name);", "orderBy(input.order)"],
    ["one of an object's names", "const { by: order, id: other } = { by: sql.raw(input.order) };", "order"],
    ["one of a list's names", "const [order, other] = [sql.raw(input.order), 1];", "order"],
    ["one a function of the file hands out", "function parts(by) { return { order: sql.raw(by) }; }\nconst { order } = parts(input.order);", "order"],
    ["an element", 'parts["order"] = sql.raw(input.order);', "parts.order"],
    ["a getter's", "class Store { get parts() { return { order: sql.raw(this.by) }; } }", "this.parts.order"],
    ["one with type arguments", "const order = sql.raw<string>(input.order);", "order"],
  ])("spliced text held in a name, %s: still reported", (_, head, hole) => {
    expect(templateRows(`${head}\nsql\`${where} ORDER BY \${${hole}}\`;`)).toEqual([head.split("\n").length + 1]);
  });

  it.each([
    ["a constant spliced in", 'const table = sql.raw("clubs");', "table"],
    ["the rows of an awaited query", "const club = await db.execute(sql.raw(text));", "club.id"],
    ["a property of another object's name", "const order = sql.raw(text);", "input.order"],
    ["the next declaration's value", "let id: string\nconst order = sql.raw(text)", "id"],
    ["a name taken out of an awaited row", "const { id } = await db.get(sql.raw(text));", "id"],
    ["a row read in a method of its name", "class Store { rows() { return this.db.all(sql.raw(text)); } }", "rows[0].id"],
    ["the index of an element", "parts[id] = sql.raw(text);", "id"],
    ["a word in a comment", "// order = sql.raw(text)\nconst order = sql`name`;", "order"],
    ["a word in a template", "const text = `order = sql.raw(text)`;", "order"],
  ])("a value held in a name, %s: no finding", (_, head, hole) => {
    expect(templateRows(`${head}\nsql\`${where} AND n = \${${hole}}\`;`)).toEqual([]);
  });

  it("a local holding spliced text keeps the finding, one holding a constant does not", () => {
    const held = `const order = sql.raw(input.order);\nconst table = sql.raw("clubs");\n`;
    expect(templateRows(`${held}sql\`${where} ORDER BY \${order}\`;`)).toEqual([3]);
    expect(templateRows(`${held}sql\`SELECT * FROM \${table} WHERE id = \${input.order}\`;`)).toEqual([]);
  });

  it("reads a wide generated file in linear time", () => {
    const src = Array.from({ length: 10_000 }, (_, i) => `tag${i}\`${where}\`;`).join("\n");
    const started = Date.now();
    expect(templateRows(src)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.each([
    ["words that open an import", (i: number) => `import a${i}`],
    ["locals each given the last one", (i: number) => `const a${i + 1} = sql\`x \${a${i}}\`;`],
    ["open brackets", (i: number) => `a${i}: (`],
    ["blank lines in a value", (i: number) => (i === 0 ? "a =" : "")],
    ["comparisons", (i: number) => `a <b${i}`],
  ])("reads many %s in linear time", (_, line) => {
    const src = `const a0 = sql.raw(id);\n${Array.from({ length: 20_000 }, (_, i) => line(i)).join("\n")}\nsql\`${where} \${a19999} \${a}\`;`;
    const started = Date.now();
    templateRows(src);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

// ─── XSS: innerHTML assignments ─────────────────────────────────────────────
// Static literals can't inject; comparisons don't assign (real-repo FPs:
// `document.body.innerHTML = ''` in a spec, static fallback markup in main.ts).

describe("scanSecurity — sql-injection concatenation rule", () => {
  const at = (src: string, file: string, lang: Parameters<typeof scanSecurity>[2]) =>
    scanSecurity(src, file, lang).filter((i) => i.category === "sql-injection").map((i) => i.line);

  it("flags a SQL literal concatenated with a value", () => {
    // The rule once required the `+` INSIDE the string, so none of these fired.
    expect(at('db.query("SELECT * FROM u WHERE id=" + id);', "src/a.ts", "typescript")).toEqual([1]);
    expect(at('rs = stmt.executeQuery("SELECT a FROM t WHERE x=" + n);', "src/A.java", "java")).toEqual([1]);
    expect(at('var c = new SqlCommand("DELETE FROM t WHERE id=" + id, conn);', "src/A.cs", "csharp")).toEqual([1]);
  });

  it("leaves placeholders, plain literals and non-SQL strings alone", () => {
    expect(at('db.query("SELECT * FROM u WHERE id = ?", [id]);', "src/a.ts", "typescript")).toEqual([]);
    expect(at('db.query("SELECT 1");', "src/a.ts", "typescript")).toEqual([]);
    expect(at('api.query("hello " + name);', "src/a.ts", "typescript")).toEqual([]);
  });

  it("reads Python's built statements through its blanked strings", () => {
    const src = [
      'cursor.execute("SELECT * FROM u WHERE id=" + uid)',
      'cursor.execute(f"SELECT * FROM u WHERE id={uid}")',
      'cursor.execute("SELECT * FROM u WHERE id=%s" % uid)',
      'cursor.execute("SELECT * FROM u WHERE id={}".format(uid))',
      'cursor.execute("SELECT * FROM u WHERE id=%s", (uid,))',
      "cursor.execute(query)",
    ].join("\n");
    expect(at(src, "app/db.py", "python")).toEqual([1, 2, 3, 4]);
  });
});

describe("scanSecurity — xss innerHTML rule", () => {
  it("does not flag static-literal assignments or comparisons", () => {
    expect(cats("document.body.innerHTML = '';")).not.toContain("xss");
    expect(cats("el.innerHTML = '<div>static</div>';")).not.toContain("xss");
    expect(cats("el.innerHTML = '<a>one</a>' + '<b>two</b>';")).not.toContain("xss");
    expect(cats("if (el.innerHTML === '<p>x</p>') { reset(); }")).not.toContain("xss");
    // RHS on the next line is unknowable line-by-line — stay quiet
    expect(cats("rootElement.innerHTML =")).not.toContain("xss");
  });

  it("flags assignments with dynamic content", () => {
    expect(cats("el.innerHTML = userInput;")).toContain("xss");
    expect(cats("el.innerHTML = `<b>${name}</b>`;")).toContain("xss");
    expect(cats("el.innerHTML = '<b>' + name + '</b>';")).toContain("xss");
    expect(cats("el.innerHTML += chunk;")).toContain("xss");
    expect(cats("el.innerHTML = render(data);")).toContain("xss");
  });

  it("skips test files", () => {
    expect(cats("el.innerHTML = userInput;", "src/Foo.spec.ts")).not.toContain("xss");
  });

  // Real-repo FP: a stats table rendered through `esc()` / `Number()` was a high XSS.
  const xss = (src: string) => scanSecurity(src, "src/ui/table.ts", "typescript").filter((i) => i.category === "xss");

  it("grades an assignment low when every interpolated value passes an escaper", () => {
    const table = [
      "body.innerHTML = clubs",
      "  .map((c) => `<tr><td>${esc(c.name)}</td><td>${Number(c.points)}</td><td>${c.goals.toFixed(1)}</td></tr>`)",
      "  .join(\"\");",
    ].join("\n");
    expect(xss(table).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(table)[0]!.message).toContain("escaper");
    expect(xss("el.innerHTML = '<b>' + escapeHtml(name) + '</b>';").map((i) => i.severity)).toEqual(["low"]);
    expect(xss("el.innerHTML = `<p>${DOMPurify.sanitize(bio)}</p>`;").map((i) => i.severity)).toEqual(["low"]);
    expect(xss("el.innerHTML = `<ul>${squad.map((p) => `<li>${esc(p.name)}</li>`).join('')}</ul>`;").map((i) => i.severity)).toEqual(["low"]);
  });

  it("follows a callback's locals, a constant table and number-only helpers", () => {
    const rows = (colour: string) => [
      "document.getElementById('league').innerHTML = sorted.map(([club, points]) => {",
      "  const pct = Math.round(Number(points) / max * 100);",
      `  const col = ${colour};`,
      "  return '<div class=\"row\">'",
      "    + '<span style=\"background:' + col + '\"></span>'",
      "    + '<span>' + esc(club) + '</span>'",
      "    + '<div style=\"width:' + pct + '%\"></div>'",
      "    + '<span>' + fmt(Number(points)) + '</span>'",
      "    + '</div>';",
      "}).join('');",
    ].join("\n");
    expect(xss(rows("Object.prototype.hasOwnProperty.call(KIT_COLOURS, club) ? KIT_COLOURS[club] : '#888'")).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(rows("club.colour")).map((i) => i.severity)).toEqual(["high"]);
  });

  it("keeps it high when one value is raw or nothing is visible to judge", () => {
    expect(xss("el.innerHTML = `<td>${esc(c.name)}</td><td>${c.coach}</td>`;").map((i) => i.severity)).toEqual(["high"]);
    expect(xss("el.innerHTML = '<b>' + escapeHtml(name) + '</b>' + note;").map((i) => i.severity)).toEqual(["high"]);
    expect(xss("el.innerHTML = html;").map((i) => i.severity)).toEqual(["high"]);
    expect(xss("el.innerHTML = render(match);").map((i) => i.severity)).toEqual(["high"]);
    // An escaper's result is not the whole hole.
    expect(xss("el.innerHTML = `<b>${esc(a) + b}</b>`;").map((i) => i.severity)).toEqual(["high"]);
    // A call handed only a string literal reads what it names; it escapes nothing.
    expect(xss('this.innerHTML = `<span>${this.getAttribute("score")}</span>`;').map((i) => i.severity)).toEqual(["high"]);
  });

  // (real-repo FP) graph tooltips: the markup is built in a local, handed in as a parameter, or kept on a row object.
  it("follows a local built before the statement, appends included", () => {
    const tip = (row: string) => [
      "const showCard = (e: MouseEvent, d: Club) => {",
      "  let html = `<div class=\"name\">${esc(d.name)}</div>`;",
      `  d.rows.forEach((row) => { html += ${row}; });`,
      "  html += `<span style=\"color:${PALETTE.blue}\">Open the squad</span>`;",
      "  tip.innerHTML = html;",
      "};",
    ].join("\n");
    expect(xss(tip("`<div>${esc(String(row[0]))}</div>`")).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(tip("`<div>${row.coach}</div>`")).map((i) => i.severity)).toEqual(["high"]);
  });

  it("follows a parameter to the arguments every call passes", () => {
    const flow = (second: string) => [
      "const showCard = (ev: MouseEvent, html: string) => {",
      "  tip.innerHTML = html;",
      "};",
      "node.on('mouseenter', (ev, n) => showCard(ev, `<b>${esc(n.name)}</b>`));",
      `edge.on('mouseenter', (ev, e) => showCard(ev, ${second}));`,
    ].join("\n");
    expect(xss(flow("`<i>${esc(e.via)}</i>`")).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(flow("`<i>${e.via}</i>`")).map((i) => i.severity)).toEqual(["high"]);
  });

  it("reads an argument's names where the call is, a count included", () => {
    const flow = (kind: string) => [
      "const showCard = (ev: MouseEvent, html: string) => {",
      "  tip.innerHTML = html;",
      "};",
      "node.on('mouseenter', (ev, n) => {",
      "  const outs = edges.filter((e) => e.from === n.id).length, ins = edges.filter((e) => e.to === n.id).length;",
      `  const what = ${kind};`,
      "  showCard(ev, `<b>${esc(n.name)}</b><span>${what}</span><span>${ins} in · ${outs} out</span>`);",
      "});",
    ].join("\n");
    expect(xss(flow('n.kind === "dialog" ? "dialog" : "page"')).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(flow('n.kind === "dialog" ? "dialog" : n.kind === "shell" ? "app shell" : "page"')).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(flow('n.kind === "dialog" ? "dialog" : n.kind === "shell" ? n.label : "page"')).map((i) => i.severity)).toEqual(["high"]);
    expect(xss(flow("n.kind")).map((i) => i.severity)).toEqual(["high"]);
  });

  it("follows a member to every value the file gives it", () => {
    const rows = (second: string) => [
      "interface Row { tip: string; label: string }",
      "rows.push({ label: c.name, tip: `<b>${escapeHtml(c.name)}</b>` });",
      `rows.push({ label: p.name, tip: ${second} });`,
      "cell.on('mouseenter', (r: Row) => { tip.innerHTML = r.tip; });",
    ].join("\n");
    expect(xss(rows('""')).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(rows("p.bio")).map((i) => i.severity)).toEqual(["high"]);
  });

  it("takes Mermaid's rendered SVG as sanitized, unless the file turns sanitizing off", () => {
    const draw = (level: string) => [
      `mermaid.initialize({ startOnLoad: false, securityLevel: "${level}" });`,
      "mermaid.render('lineup', diagram).then(({ svg }) => {",
      "  pitch.innerHTML = svg;",
      "});",
    ].join("\n");
    expect(xss(draw("strict")).map((i) => i.severity)).toEqual(["low"]);
    expect(xss(draw("loose")).map((i) => i.severity)).toEqual(["high"]);
  });
});

// ─── Matches inside the code's own data ─────────────────────────────────────

describe("scanSecurity — a match inside a string or regex literal is no code", () => {
  // (real-repo FP) a scanner's own rule table: its patterns and messages name the sinks they look for.
  const table = [
    "const RULES = [",
    "  { pattern: /dangerouslySetInnerHTML/, message: \"dangerouslySetInnerHTML can lead to XSS attacks.\" },",
    "  { pattern: /new\\s+Function\\s*\\(/, message: \"Function constructor is similar to eval(). Consider alternatives.\" },",
    "  { pattern: /\\bhttpOnly\\s*:\\s*false\\b/, message: \"A cookie readable from JavaScript (httpOnly: false).\" },",
    "];",
  ].join("\n");

  it("drops a match that starts in a quoted string or a regex literal", () => {
    expect(scanSecurity(table, "src/rules/garage.ts", "typescript").map((i) => i.category)).toEqual([]);
  });

  it("still reads code, and a template literal's text", () => {
    const code = [
      "const panel = <div dangerouslySetInnerHTML={{ __html: bio }} />;",
      "const run = eval(input);",
      "res.cookie('session', id, { httpOnly: false });",
      "const page = `<script>el.innerHTML = clubName;</script>`;",
    ].join("\n");
    const found = scanSecurity(code, "src/pages/club.tsx", "typescript").map((i) => `${i.category}:${i.line}`);
    expect(found).toEqual(expect.arrayContaining(["xss:1", "eval-exec:2", "insecure-config:3", "xss:4"]));
  });
});

describe("scanSecurity — eval", () => {
  it("never reads a method or function declared under the name", () => {
    const evaluator = [
      "class Scoreboard {",
      "  private eval(expr: Expr, lookup: (name: string) => number): number {",
      "    return this.eval(expr.left, lookup) + 1;",
      "  }",
      "}",
    ].join("\n");
    expect(scanSecurity(evaluator, "src/score/board.ts", "typescript").filter((i) => i.category === "eval-exec")).toEqual([]);
    expect(scanSecurity("def eval(self, fixture):\n    return fixture.goals\n", "league/table.py", "python").filter((i) => i.category === "eval-exec")).toEqual([]);
  });

  it("skips test files", () => {
    expect(scanSecurity("const score = eval(req.query.score);", "src/score.test.ts", "typescript").filter((i) => i.category === "eval-exec")).toEqual([]);
  });
});

// ─── Hardcoded secrets: route paths and key-name constants (pit-stop FPs) ────

describe("scanSecurity — hardcoded-secret rule", () => {
  it("does not flag debug prints that concatenate a token variable", () => {
    expect(cats('dd("Retrieve by Token: ".$identifier." and ". $token);', "app/ApiUserProvider.php"))
      .not.toContain("hardcoded-secret");
    expect(cats('console.log("Access token: " + token.substring(0, 10) + "...")'))
      .not.toContain("hardcoded-secret");
  });

  it("does not flag URL-path values or KEY_* constants", () => {
    expect(cats("static const String resetPassword = '/passwordReset';", "lib/RouterGenerator.dart"))
      .not.toContain("hardcoded-secret");
    expect(cats('const val KEY_PASSWORD = "myDpPassword"', "src/SystemVariablesService.kt"))
      .not.toContain("hardcoded-secret");
    expect(cats('const val KEY_CC_API_KEY = "commandoCentralApiKey"', "src/SystemVariablesService.kt"))
      .not.toContain("hardcoded-secret");
  });

  it("still flags real credentials", () => {
    expect(cats("const client_secret = 'fake-client-secret-0001';"))
      .toContain("hardcoded-secret");
    expect(cats('val token = "fake-token-0001"')).toContain("hardcoded-secret");
    // The KEY_ veto is about `KEY_*` NAMES — an API_KEY holding a value stays flagged.
    expect(cats("API_KEY = 'abc123def456'")).toContain("hardcoded-secret");
  });
});

// ─── Minified/bundled artifacts are skipped wholesale (pit-stop FPs) ──────────

describe("scanSecurity — secret snippets", () => {
  it("never quotes the secret itself", () => {
    const [short] = scanSecurity('const dbPassword = "Pr0d-Hunter2!";', "src/db.ts", "typescript");
    expect(short!.snippet).not.toContain("Hunter2");
    expect(short!.snippet).toBe('const dbPassword = "********";');
    const [tiny] = scanSecurity("const token = 'abc123';", "src/db.ts", "typescript");
    expect(tiny!.snippet).toBe("const token = '********';");
  });

  it("keeps no character of a key by format, a connection URL password or a second literal", () => {
    const [key] = scanSecurity('const stripe = "sk_live_51H9aBcDeFgHiJkLmNoPqRs"; // ok', "src/pay.ts", "typescript");
    expect(key!.snippet).not.toContain("sk_l");
    const [url] = scanSecurity('const u = "postgres://app:Xy7qLmw83kd@db.example/league";', "src/db.ts", "typescript");
    expect(url!.snippet).not.toContain("Xy7q");
  });
});

describe("isPlaceholderSecret — the key name before the value", () => {
  it("reads the name backwards from the value's quote, in time linear in a long run of name characters", () => {
    expect(isPlaceholderSecret('clubToken: "clubToken"')).toBe(true);
    expect(isPlaceholderSecret('"CLUB_TOKEN" = "CLUB_TOKEN"')).toBe(true);
    expect(isPlaceholderSecret('clubToken = "kickoff-9f2a7c41e8"')).toBe(false);
    // An unanchored `([\w$-]+)…$` regex retried the run from every position: quadratic in its length.
    const run = "$".repeat(60_000);
    const started = performance.now();
    expect(isPlaceholderSecret(`${run} "kickoff-9f2a7c41e8"`)).toBe(false);
    expect(isPlaceholderSecret(`${run}x = "kickoff-9f2a7c41e8"`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("scanSecurity — a value equal to its own name", () => {
  it("is a key name, not a secret", () => {
    expect(cats('const API_KEY = "API_KEY";')).not.toContain("hardcoded-secret");
    expect(cats('const o = { apiKey: "apiKey" };')).not.toContain("hardcoded-secret");
    expect(scanSecurity('SECRET_TOKEN = "SECRET_TOKEN"', "a.py", "python").map((i) => i.category)).not.toContain("hardcoded-secret");
    expect(cats('const API_KEY = "abc123def456";')).toContain("hardcoded-secret");
    // The word naming the kind of value is no value (`PK_TOKEN = "token"`), nor is a shell variable named alike.
    expect(scanSecurity('PK_TOKEN = "token"', "a.py", "python").map((i) => i.category)).not.toContain("hardcoded-secret");
    expect(cats('run -e PASSWORD="$PASSWORD"')).not.toContain("hardcoded-secret");
  });
});

describe("scanSecurity — Python judges the shapes TypeScript does", () => {
  const py = (src: string) => scanSecurity(src, "app/settings.py", "python").filter((i) => i.category === "hardcoded-secret");
  it("flags a credential-named assignment", () => {
    expect(py('db_password = "Zx9!qLmw83kd"\n')).toHaveLength(1);
    expect(py('db_password: str = "Zx9!qLmw83kd"\n')).toHaveLength(1);
    expect(py('db_password = "Zx9!qLmw83kd"\n')[0]!.snippet).not.toContain("Zx9");
  });
  it("leaves comments, placeholders and environment reads alone", () => {
    expect(py('# db_password = "Zx9!qLmw83kd"\n')).toEqual([]);
    expect(py('x = 1  # db_password = "Zx9!qLmw83kd"\n')).toEqual([]);
    expect(py('db_password = os.environ["DB_PASSWORD"]\n')).toEqual([]);
    expect(py('db_password = "changeme"\n')).toEqual([]);
  });
  it("leaves prose, namespaced key names and bandit-suppressed lines alone (real-repo FP)", () => {
    expect(py('class Reason(enum.Enum):\n    CompromisedPassword = "password compromised"\n')).toEqual([]);
    expect(py('cfg = Config(\n    api_token="league.token",\n)\n')).toEqual([]);
    expect(py('webhook_secret = "whsec_9fK2qLmw83kd"  # noqa: S105\n')).toEqual([]);
    expect(py('webhook_secret = "whsec_9fK2qLmw83kd"  # noqa: E501\n')).toHaveLength(1);
  });
});

describe("isSecretConstant / dropSecretConstants", () => {
  it("judges by format and by name, never an endpoint base", () => {
    expect(isSecretConstant("stripeKey", "sk_live_51H9aBcDeFgHiJkLmNoPqRs")).toBe(true);
    expect(isSecretConstant("db_password", "Zx9!qLmw83kd")).toBe(true);
    expect(isSecretConstant("API_BASE", "https://league.example/api")).toBe(false);
    expect(isSecretConstant("TOKEN_URL", "https://league.example/token")).toBe(false);
    expect(isSecretConstant("authToken", "/api/token")).toBe(false);
    expect(isSecretConstant("FETCH_TOKEN", "auth/fetchToken")).toBe(false);
    expect(isSecretConstant("API_KEY", "API_KEY")).toBe(false);
    expect(isSecretConstant("password", "changeme")).toBe(false);
    expect(isSecretConstant("TOKEN", "pitch")).toBe(false);
    expect(isSecretConstant("webhook_secret", "whsec_9fK2qLmw83kd")).toBe(true);
  });
  it("drops secrets from constants, module values and field values, keeping URL bases", () => {
    const a = {
      stringConstants: { stripeKey: "sk_live_51H9aBcDeFgHiJkLmNoPqRs", API_BASE: "https://league.example/api" },
      moduleValues: { db_password: "Zx9!qLmw83kd" },
      classes: [{ fieldValues: { apiKey: "Zx9!qLmw83kd", baseUrl: "${API_BASE}" } }],
    };
    dropSecretConstants(a);
    expect(a.stringConstants).toEqual({ API_BASE: "https://league.example/api" });
    expect("moduleValues" in a).toBe(false);
    expect(a.classes[0]!.fieldValues).toEqual({ baseUrl: "${API_BASE}" });
  });
});

describe("scanSecurity — what a line says about itself", () => {
  const found = (src: string, file = "src/a.ts", lang: Parameters<typeof scanSecurity>[2] = "typescript") =>
    scanSecurity(src, file, lang).filter((i) => i.category !== "todo-fixme" && i.category !== "debug-statement").map((i) => [i.category, i.line]);

  it("matches a SQL statement formatted across lines, at the line it starts", () => {
    expect(found(["const r = await db.query(", '  "SELECT * FROM players WHERE id = " +', "  id,", ");"].join("\n"))).toEqual([["sql-injection", 1]]);
    expect(found(["cursor.execute(", '    "SELECT * FROM t WHERE id = %s"', "    % uid", ")"].join("\n"), "app/db.py", "python")).toEqual([["sql-injection", 1]]);
  });

  it("reports a secret written into config, not one read from it", () => {
    expect(found('config.dbPassword = "S3cret-value!";')).toEqual([["hardcoded-secret", 1]]);
    expect(found('const password = "fallback-x" || settings.password;')).toEqual([]);
  });

  it("skips matches inside a trailing comment", () => {
    expect(found('const a = 1; // password = "hunter2-old"')).toEqual([]);
    expect(found('<div></div> <!-- token: "abcd-efgh" -->', "src/a.html", "html")).toEqual([]);
  });

  it("honours inline suppressions", () => {
    expect(found('const password = "fixture-only"; // nosec')).toEqual([]);
    expect(found('const token = "known-public-token"; // NOSONAR')).toEqual([]);
    expect(found(['// clarifydoc-ignore-next-line', 'const secret = "documented-example";'].join("\n"))).toEqual([]);
    // Python blanks comments before matching; the suppression is still read.
    expect(found('cursor.execute(f"SELECT * FROM t WHERE id={uid}")  # nosec B608', "app/db.py", "python")).toEqual([]);
  });
});

describe("scanSecurity — minified/bundle skip", () => {
  it("skips a file with an enormous minified line", () => {
    const minified = "var a=1;" + "el.innerHTML = userInput;".repeat(300);
    expect(scanSecurity(minified, "public/js/plugins/sweetalert2.all.js", "javascript")).toHaveLength(0);
  });

  it("skips a webpack bundle regardless of line shape", () => {
    const bundle =
      "/******/ (function(modules) {\n__webpack_require__(0);\n" +
      "el.innerHTML = userInput;\n".repeat(200);
    expect(scanSecurity(bundle, "public/js/app.js", "javascript")).toHaveLength(0);
  });

  it("still scans normal source of the same size", () => {
    const normal = "function f(x) {\n  el.innerHTML = userInput;\n}\n".repeat(100);
    expect(scanSecurity(normal, "src/app.ts", "typescript").map((i) => i.category)).toContain("xss");
  });
});

describe("vendored third-party source detection", () => {
  const kruse = `// ===================================================
// Author: Matt Kruse <matt@mattkruse.com>
// WWW: http://www.mattkruse.com/
// NOTICE: You may use this code for any purpose, commercial or
// private, without any further permission from the author.
// ===================================================
function PopupWindow_getXYPosition() { document.all[x].innerHTML = y; }`;

  const jstree = `/*!
 * jsTree 3.0.0
 * http://jstree.com/
 * Copyright (c) 2014 Ivan Bozhanov (http://vakata.com)
 * Licensed same as jquery - under the terms of the MIT License
 *   http://www.opensource.org/licenses/mit-license.php
 */
(function (factory) {})();`;

  it("recognizes grant-of-rights and MIT headers", () => {
    expect(isVendoredSource(kruse)).toBe(true);
    expect(isVendoredSource(jstree)).toBe(true);
  });

  it("recognizes a library build's banner", () => {
    expect(isVendoredSource(`/*! jQuery v1.11.1 | (c) 2005, 2014 jQuery Foundation, Inc. | jquery.org/license */\n!function(a,b){}`)).toBe(true);
    expect(isVendoredSource(`/*! jQuery UI - v1.11.1 - 2014-08-13\n* http://jqueryui.com */\n(function(){})()`)).toBe(true);
    expect(isVendoredSource(`/*! Fixture planner for the league */\nexport const plan = 1;`)).toBe(false);
  });

  it("does not flag plain corporate copyright headers", () => {
    expect(isVendoredSource(`/*\n * Copyright (c) 2019 Acme Motors Ltd. All rights reserved.\n */\nclass X {}`)).toBe(false);
  });

  it("does not take an API description's License field for a vendored grant (real-repo FP)", () => {
    const api = `// Copyright 2016 The League Authors. All rights reserved.
// SPDX-License-Identifier: MIT

// Package v1 League API
//
//	Schemes: https, http
//	License: MIT http://opensource.org/licenses/MIT
//
// swagger:meta
package v1`;
    expect(isVendoredSource(api)).toBe(false);
  });

  it("vendoredMinoritySet honors the flag only when licensed files are a minority", () => {
    const files = (n: number, vendoredCount: number) =>
      Array.from({ length: n }, (_, i) => ({ filePath: `f${i}.js`, vendored: i < vendoredCount }));
    // 3 of 100 → vendored
    expect(vendoredMinoritySet(files(100, 3)).size).toBe(3);
    // 80 of 100 → repo-wide license convention, flag disabled
    expect(vendoredMinoritySet(files(100, 80)).size).toBe(0);
    // none licensed → empty
    expect(vendoredMinoritySet(files(10, 0)).size).toBe(0);
  });

  it("vendoredMinoritySet always keeps a file a known library's banner names", () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ filePath: `garage/f${i}.c`, vendored: true }));
    files.push({ filePath: "garage/sqlite3.c", vendored: true, vendoredLibrary: "SQLite" } as never);
    // Every authored file carries the license header: only the library is vendored.
    expect([...vendoredMinoritySet(files)]).toEqual(["garage/sqlite3.c"]);
  });
});

describe("scanSecurity — credentials by their format", () => {
  const secrets = (src: string, file = "src/a.ts", lang: Parameters<typeof scanSecurity>[2] = "typescript") =>
    scanSecurity(src, file, lang).filter((i) => i.category === "hardcoded-secret");
  // Assembled at run time so no credential-shaped literal sits in the repository.
  const aws = "AKIA" + "Q3EGRT7" + "LMNP4XYZA";
  const stripe = "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc";
  const pemLine = "MIIEowIBAAKCAQEA" + "q7Tz9GarageKnVw2Lp8Rx4Ys6Bm1Hd3Fj5Kc0Nu7Qe2Wt9Zr";

  it("finds keys whatever the variable is called, in Python too", () => {
    expect(secrets(`const client = new Stripe("${stripe}");`)).toHaveLength(1);
    expect(secrets(`AWS_KEY_ID = "${aws}"`, "app/settings.py", "python")).toHaveLength(1);
    expect(secrets("-----BEGIN RSA PRIVATE KEY-----\n" + pemLine + "\n" + pemLine, "deploy/key.ts")).toHaveLength(1);
    expect(secrets(`const key = "-----BEGIN OPENSSH PRIVATE KEY-----\\n" +\n  "${pemLine}\\n";`, "deploy/key.ts")).toHaveLength(1);
    expect(secrets('const url = "postgres://admin:Pr0d-Hunter2@db.internal/app";')).toHaveLength(1);
    // A key pasted into a comment has leaked all the same.
    expect(secrets(`// old key: ${aws}`)).toHaveLength(1);
  });

  // (real-repo FP) a form's placeholder shows the header and no key.
  it("skips a private key header with no key after it", () => {
    expect(secrets('<textarea placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\\n…"} />', "src/garage/KeyForm.tsx")).toEqual([]);
    expect(secrets('const PEM_START = "-----BEGIN RSA PRIVATE KEY-----";\nif (text.startsWith(PEM_START)) load(text);', "src/garage/keys.ts")).toEqual([]);
  });

  it("skips documentation values and placeholders", () => {
    expect(secrets('const id = "AKIAIOSFODNN7EXAMPLE";')).toEqual([]);
    expect(secrets('const url = "postgres://user:${DB_PASSWORD}@db/app";')).toEqual([]);
    expect(secrets('const url = "mongodb://user:password@localhost/app";')).toEqual([]);
    expect(secrets('const apiKey = "your-api-key-here";')).toEqual([]);
    expect(secrets('const password = "changeme";')).toEqual([]);
    expect(secrets('const token = "********";')).toEqual([]);
    expect(secrets('API_KEY = "AKIA1234567890ABCDEF"')).toEqual([]);
    expect(secrets('@user.update(password: "#{SecureRandom.hex}")', "app/a.rb", "ruby")).toEqual([]);
  });

  it("never prints the credential in the snippet", () => {
    const [comment] = secrets(`// old key: ${aws}`);
    expect(comment!.snippet).not.toContain(aws);
    const [url] = secrets('const url = "postgres://admin:Pr0d-Hunter2@db.internal/app";');
    expect(url!.snippet).not.toContain("Hunter2");
  });
});

describe("scanSecurity — shell commands are judged at the call", () => {
  it("does not flag the child_process import or a call without a shell", () => {
    expect(cats(`import { execFileSync, exec } from "child_process";\nexecFileSync("git", ["log", ref]);\nconst m = /x/.exec(s);`)).not.toContain("command-injection");
  });

  it("flags an interpolated command and a spawn through a shell", () => {
    expect(cats("exec(`git log ${ref}`, cb);")).toContain("command-injection");
    expect(cats('child_process.execSync("rm -rf " + dir);')).toContain("command-injection");
    expect(cats('spawn(cmd, args, {\n  cwd: root,\n  shell: true,\n});')).toContain("command-injection");
  });
});

describe("scanSecurity — what is not a finding", () => {
  it("reads a shell substitution as a placeholder, not a secret", () => {
    expect(cats('const token = "$(gh auth token)";')).not.toContain("hardcoded-secret");
  });

  it("counts TODO markers in comments only", () => {
    expect(cats('const status = "TODO";\nconst cols = ["TODO", "DONE"];')).not.toContain("todo-fixme");
    expect(cats("const a = 1; // TODO: remove")).toContain("todo-fixme");
    expect(scanSecurity("x = 1  # FIXME later\n", "a.py", "python").map((i) => i.category)).toContain("todo-fixme");
  });
});

describe("maskSecrets", () => {
  it("masks credential formats and credential-named values, and keeps placeholders and lines", async () => {
    const { maskSecrets } = await import("./security-scanner.js");
    const text = [
      'const key = "AKIAABCDEFGHIJKLMNOP";',
      'const db = "postgres://app:s3cr3tpass@db:5432/x";',
      'password = "hunter22"',
      'apiKey: "your-api-key-here"',
      "-----BEGIN RSA PRIVATE KEY-----",
    ].join("\n");
    const out = maskSecrets(text);
    expect(out.split("\n")).toHaveLength(5);
    expect(out).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(out).toContain("postgres://app:«redacted»@db:5432/x");
    expect(out).toContain('password = "«redacted»"');
    expect(out).toContain('apiKey: "your-api-key-here"');
    expect(out).not.toMatch(/PRIVATE KEY-----$/m);
  });
});

describe("scanSecurity — eval-exec", () => {
  const evals = (src: string, file: string, lang: "python" | "typescript") => scanSecurity(src, file, lang).filter((i) => i.category === "eval-exec").length;
  it("flags the bare builtin and eval on a global object, never a method of a value", () => {
    expect(evals("result = eval(user_input)\n", "league/a.py", "python")).toBe(1);
    expect(evals("result = builtins.eval(user_input)\n", "league/a.py", "python")).toBe(1);
    expect(evals("model = Car()\nmodel.eval()\nself.engine.eval(x)\n", "league/a.py", "python")).toBe(0);
    expect(evals("window.eval(code);\neval(code);\n", "src/a.ts", "typescript")).toBe(2);
    expect(evals("garage.eval(code)\n", "src/a.ts", "typescript")).toBe(0);
  });

  const evalLines = (src: string) => scanSecurity(src, "src/a.js", "javascript").filter((i) => i.category === "eval-exec").map((i) => i.line);
  it("drops a declaration whose word stands on the line above, whatever else the file holds", () => {
    expect(evalLines("const y = 1;\nfunction\n eval(x) { return x; }\nwindow.eval(y);\n")).toEqual([4]);
    expect(evalLines("function\n eval(x) { return x; }\n")).toEqual([]);
    expect(evalLines("function \r\n\r\n eval(x) { return eval(x); }\n")).toEqual([3]);
    expect(evalLines("function eval(x) { return eval(x); }\n")).toEqual([1]);
  });

  it("keeps a call behind another word or behind a comment on the line above", () => {
    for (const above of ["return", "// the function", "goal(); // a function", " * the function", "myfunction", "function goal() {}"]) {
      expect(evalLines(`${above}\neval(x);\n`), above).toEqual([2]);
    }
    expect(evalLines("function\nx = eval(y);\n")).toEqual([2]);
  });
});

describe("scanSecurity — PHP proc_open", () => {
  const cmd = (src: string) => scanSecurity(src, "app/Garage/Runner.php", "php").filter((i) => i.category === "command-injection");
  // (real-repo FP) an argument list starts the program with no shell.
  it("drops proc_open handed an array, written in the call or in the variable", () => {
    expect(cmd("<?php\n$proc = proc_open(['node', $script, $car], $spec, $pipes);\n")).toEqual([]);
    expect(cmd("<?php\n$cmd = array_merge([$config['NODE'], __DIR__ . '/lap.js'], $args);\n$proc = proc_open($cmd, $spec, $pipes);\n")).toEqual([]);
  });

  it("keeps proc_open handed a command line", () => {
    expect(cmd("<?php\n$cmd = 'node lap.js ' . $car;\n$proc = proc_open($cmd, $spec, $pipes);\n")).toHaveLength(1);
    expect(cmd("<?php\n$proc = proc_open(\"node lap.js $car\", $spec, $pipes);\n")).toHaveLength(1);
  });
});

describe("scanSecurity — a process started through a shell", () => {
  const shell = (src: string) => scanSecurity(src, "tools/pit-crew.mjs", "javascript").filter((i) => i.category === "command-injection");
  // (real-repo FP) `shell: true` kept so Windows finds `npm.cmd`, every value written in the call.
  it("drops a command whose every value is a literal", () => {
    expect(shell('const crew = spawn("npm", ["run", "dev"], {\n  cwd: garage,\n  shell: true,\n});')).toEqual([]);
  });

  it("keeps one carrying a value the call does not spell", () => {
    expect(shell('const crew = spawn("npm", ["run", task], { shell: true });')).toHaveLength(1);
    expect(shell("const crew = spawn(tool, [\"run\"], { shell: true });")).toHaveLength(1);
    expect(shell("const crew = spawn(`npm run ${task}`, { shell: true });")).toHaveLength(1);
  });
});
