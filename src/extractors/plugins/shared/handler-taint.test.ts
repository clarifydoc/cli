import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { pythonTaint } from "../python/taint.js";
import { javascriptTaint } from "../javascript/taint.js";
import { negatedGuard } from "./handler-taint.js";
import type { Node } from "web-tree-sitter";

async function py(src: string) {
  return pythonTaint(await parseSource(src, "python" as never, "app/views.py"), src, "app/views.py").map((i) => [i.category, i.line]);
}
async function js(src: string) {
  return javascriptTaint(await parseSource(src, "javascript" as never, "src/routes.js"), src, "src/routes.js").map((i) => [i.category, i.line]);
}

describe("handler taint — Python", () => {
  it("follows Flask request input through assignments to the sinks", async () => {
    expect(await py(`
@app.route("/report")
def report():
    name = request.args.get("name")
    path = os.path.join(BASE, name)
    with open(path) as f:
        data = f.read()
    url = request.args["callback"]
    requests.get(url)
    return redirect(request.args.get("next"))
`)).toEqual([["path-traversal", 6], ["ssrf", 9], ["open-redirect", 10]]);
  });

  it("taints FastAPI parameters but not validated, injected or typed ones", async () => {
    expect(await py(`
@router.get("/items")
def items(q: str, limit: int, db: Session = Depends(get_db)):
    db.execute(f"SELECT * FROM items WHERE name = '{q}' LIMIT {limit}")
    db.execute(f"SELECT * FROM items LIMIT {limit}")
`)).toEqual([["sql-injection", 4]]);
  });

  it("stops at a sanitizer, a reassignment, and a parameterized query", async () => {
    expect(await py(`
def view(request):
    uid = int(request.GET["id"])
    cursor.execute(f"SELECT * FROM t WHERE id = {uid}")
    name = request.GET["name"]
    cursor.execute("SELECT * FROM t WHERE name = %s", (name,))
    cmd = request.GET["cmd"]
    cmd = "ls"
    os.system(cmd)
    safe = shlex.quote(request.GET["arg"])
    os.system("echo " + safe)
`)).toEqual([]);
  });

  it("treats a checked value as safe, and does not follow an arbitrary function's result", async () => {
    expect(await py(`
@router.get("/files/{name}")
def get_file(name: str, kind: ImageType):
    if not name.startswith("audit_"):
        raise HTTPException(400)
    open(os.path.join(BASE, name))
    out = service.render(kind, name)
    open(out)
    url = request.args["next"]
    if url_has_allowed_host_and_scheme(url, allowed_hosts=None):
        return redirect(url)
`)).toEqual([]);
  });

  it("does not treat a function without request input as a handler", async () => {
    expect(await py(`
def helper(name):
    os.system("echo " + name)
`)).toEqual([]);
  });
});

describe("handler taint — a tagged SQL template", () => {
  it("binds its values, held in a local or handed over directly", async () => {
    expect(await js(`
app.get("/clubs/:id", async (req, res) => {
  await db.execute(sql\`SELECT * FROM clubs WHERE id = \${req.params.id}\`);
  const q = sql\`SELECT * FROM players WHERE club = \${req.params.id}\`;
  await db.execute(q);
  await db.execute(\`SELECT * FROM cars WHERE id = \${req.params.id}\`);
});
`)).toEqual([["sql-injection", 6]]);
  });

  it("binds nothing it splices in as text, nor what is added to it", async () => {
    expect(await js(`
app.get("/clubs", async (req, res) => {
  await db.execute(sql\`SELECT * FROM clubs WHERE \${sql.unsafe(req.query.where)}\`);
  await db.execute(sql\`SELECT * FROM clubs \` + req.query.order);
});
`)).toEqual([["sql-injection", 3], ["sql-injection", 4]]);
  });

  it("binds the request beside a constant or a fragment, and behind a client's call", async () => {
    expect(await js(`
app.get("/clubs/:id", async (req, res) => {
  await db.execute(getSql()\`SELECT * FROM clubs WHERE id = \${req.params.id}\`);
  await db.execute(sql\`SELECT * FROM \${sql.raw("clubs")} WHERE id = \${req.params.id}\`);
  await db.execute(sql\`SELECT * FROM clubs WHERE \${req.query.id ? sql\`id = \${req.query.id}\` : sql\`true\`}\`);
});
`)).toEqual([]);
  });

  it("binds nothing where a local holding spliced text stands beside it", async () => {
    expect(await js(`
app.get("/clubs", async (req, res) => {
  const by = sql.unsafe(req.query.by);
  await db.execute(sql\`
    SELECT * FROM clubs
    WHERE id = \${req.query.id}
    ORDER BY \${by}
  \`);
});
`)).toEqual([["sql-injection", 4]]);
  });

  it.each([
    ["a method", "class Store { sql(strings, ...values) { return String.raw(strings, ...values); } }", "store.sql"],
    ["a tag with fixed values", "function sql(strings, id) { return strings[0] + id; }", "sql"],
    ["an object's member", "const text = { sql: (strings, ...values) => String.raw(strings, ...values) };", "text.sql"],
    ["a tag that is no query's", "", "text"],
  ])("binds nothing where the tag may join the text: %s", async (_, head, tag) => {
    expect(await js(`${head}
app.get("/clubs/:id", async (req, res) => {
  await db.query(${tag}\`SELECT * FROM clubs WHERE id = \${req.params.id}\`);
});
`)).toEqual([["sql-injection", 3]]);
  });

  it("is no tag that binds where the file names String.raw so", async () => {
    expect(await js(`
const sql = String.raw;
app.get("/clubs/:id", async (req, res) => {
  await db.query(sql\`SELECT * FROM clubs WHERE id = \${req.params.id}\`);
});
`)).toEqual([["sql-injection", 4]]);
  });
});

describe("handler taint — Express", () => {
  it("follows req input, destructuring included, to the sinks", async () => {
    expect(await js(`
app.get("/files", async (req, res) => {
  const { file } = req.query;
  const full = path.join(ROOT, file);
  res.sendFile(full);
  const rows = await db.query("SELECT * FROM t WHERE id = " + req.params.id);
  const ok = await db.query("SELECT * FROM t WHERE id = $1", [req.params.id]);
  exec(\`convert \${req.body.name}\`);
  res.redirect(req.query.next);
});
`)).toEqual([["path-traversal", 5], ["sql-injection", 6], ["command-injection", 8], ["open-redirect", 9]]);
  });

  it("honours an early-exit guard", async () => {
    expect(await js(`
router.get("/f", (req, res) => {
  const resolved = path.resolve(ROOT, req.query.path);
  if (!resolved.startsWith(ROOT + path.sep)) throw new Error("no");
  res.sendFile(resolved);
});
`)).toEqual([]);
  });

  it("lets a file name clear a path traversal only, never a command injection", async () => {
    expect(await js(`
app.get("/kits", (req, res) => {
  const name = path.basename(req.query.file);
  fs.readFileSync(name);
  exec("cat " + name);
  res.sendFile(path.join(KITS, path.basename(req.query.kit)));
  exec(\`zip \${path.join(KITS, path.basename(req.query.kit))}\`);
  fs.readFileSync(path.join(KITS, req.query.raw));
});
`)).toEqual([["command-injection", 5], ["command-injection", 7], ["path-traversal", 8]]);
  });

  it("clears taint through parseInt", async () => {
    expect(await js(`
router.get("/n", (req, res) => {
  const n = parseInt(req.query.n, 10);
  db.query("SELECT * FROM t LIMIT " + n);
});
`)).toEqual([]);
  });

  it("clears a validated name only when the failing branch leaves", async () => {
    const handler = (guard: string) => `
app.get("/clubs/:id", (req, res) => {
  const id = req.params.id;
${guard}
  db.query("SELECT * FROM clubs WHERE id = " + id);
});
`;
    const cases: Array<[string, string, number]> = [
      ["return", `  if (!isValidClubId(id)) return res.status(400).end();`, 0],
      ["block with return", `  if (!isValidClubId(id)) {\n    log("bad");\n    return res.status(400).end();\n  }`, 0],
      ["throw", `  if (!isValidClubId(id)) throw new Error("bad");`, 0],
      ["next(err)", `  if (!isValidClubId(id)) { next(new Error("bad")); }`, 0],
      ["log only", `  if (!isValidClubId(id)) {\n    log("bad");\n  }`, 1],
      ["response without return", `  if (!isValidClubId(id)) {\n    res.status(400).send("bad");\n  }`, 1],
      ["return only in a nested if", `  if (!isValidClubId(id)) {\n    if (debug) return;\n  }`, 1],
      ["guard on another name", `  if (!isValidClubId(other)) return;`, 1],
      ["positive check that returns", `  if (isValidClubId(id)) return res.send(1);`, 1],
      ["positive check compared with false", `  if (isValidClubId(id) === false) return res.status(400).end();`, 0],
      ["positive check and another flag", `  if (isValidClubId(id) && !flag) return res.send(1);`, 1],
      ["negated check with an else keeps its own branch tainted", `  if (!isValidClubId(id)) {\n    db.query("SELECT 0 WHERE id = " + id);\n  } else {\n    ok();\n  }`, 2],
      ["each name reads its own guard", `  const other = req.params.other;\n  if (isValidClubId(id) && !isValidClubId(other)) return;\n  db.query("SELECT * FROM clubs WHERE id = " + other);`, 1],
      ["positive guard around the sink", `  if (isValidClubId(id)) {\n    db.query("SELECT * FROM clubs WHERE id = " + id);\n  }`, 1],
      ["negated check through optional chaining", `  if (!id?.startsWith("club-")) return res.status(400).end();`, 0],
      ["negated check through a non-null receiver", `  if (!id!.startsWith("club-")) return res.status(400).end();`, 0],
      ["nested call inside a comparison with false", `  if (isValidClubId(id.trim()) === false) return res.status(400).end();`, 0],
      ["negation over another call that holds the guard as an argument", `  if (!audit(isValidClubId(id))) return res.send(1);`, 1],
      ["negation over a parenthesised guard", `  if (!(isValidClubId(id))) return res.status(400).end();`, 0],
      ["inequality with false is not a flip", `  if (isValidClubId(id) != false) return res.send(1);`, 1],
      ["positive check through optional chaining", `  if (id?.startsWith("club-")) return res.send(1);`, 1],
    ];
    for (const [name, guard, count] of cases) {
      const got = (await js(handler(guard))).filter(([c]) => c === "sql-injection");
      // The positive case holds its own sink inside the branch (one finding at the trailing query, none inside).
      expect([name, got.length]).toEqual([name, count]);
    }
  });

  it("finds a negation the grammar nests in the guard's receiver (TypeScript non-null, C# conditional access)", async () => {
    const polarity = async (language: string, file: string, src: string, name: string): Promise<boolean> => {
      const tree = await parseSource(src, language as never, file);
      const find = (n: Node): Node | null => n.childForFieldName("condition") ?? n.namedChildren.map(find).find((c) => !!c) ?? null;
      const cond = find(tree!.rootNode)!;
      return negatedGuard([cond], cond.text, undefined, name);
    };
    expect(await polarity("typescript", "a.ts", `if (!id!.startsWith("club-")) {}`, "id")).toBe(true);
    expect(await polarity("typescript", "a.ts", `if (id!.startsWith("club-")) {}`, "id")).toBe(false);
    expect(await polarity("typescript", "a.ts", `if ((!id).startsWith("club-")) {}`, "id")).toBe(false);
    expect(await polarity("csharp", "A.cs", `class A { void M() { if (!id?.StartsWith("club-") ?? true) {} } }`, "id")).toBe(true);
    expect(await polarity("csharp", "A.cs", `class A { void M() { if (!id?.StartsWith("club-")) {} } }`, "id")).toBe(true);
    expect(await polarity("csharp", "A.cs", `class A { void M() { if (id?.StartsWith("club-") == true) {} } }`, "id")).toBe(false);
  });

  it("reads a guard in an initializer by the rules of any guard, where a later root reads its flag", async () => {
    // Two condition roots, as a spec's `condition` hook names them (`if ok := …; !ok`): the first statement of the source is
    // the initializer, the `if`'s condition the root that reads the flag. Python stands in for the grammar shapes.
    const polarity = async (src: string, name: string): Promise<boolean> => {
      const top = (await parseSource(src, "python" as never, "app/views.py"))!.rootNode.namedChildren;
      const roots = [top[0]!.namedChildren[0]!, top[1]!.childForFieldName("condition")!];
      return negatedGuard(roots, roots.map((r) => r.text).join("; "), undefined, name);
    };
    const plain = async (src: string, name: string): Promise<boolean> => {
      const cond = (await parseSource(src, "python" as never, "app/views.py"))!.rootNode.namedChildren[0]!.childForFieldName("condition")!;
      return negatedGuard([cond], cond.text, undefined, name);
    };
    // A `not in` counts at the comparison the flag is an operand of; the enclosing one tests that comparison's result.
    expect(await polarity("ok = club in ALLOWED\nif (ok not in FLAGS) not in MARKS:\n    pass\n", "club")).toBe(true);
    expect(await plain("if (club not in ALLOWED) not in MARKS:\n    pass\n", "club")).toBe(true);
    // A guard that is no call is the node that holds its text: the string's content, not the string with its `f` prefix,
    // which names no variable, so the guard on `f` itself decides.
    expect(await polarity(String.raw`ok = names[f"isValid(x) \n"]` + "\nif not ok and is_valid(f):\n    pass\n", "f")).toBe(false);
    expect(await plain(String.raw`if not names[f"isValid(x) \n"] and is_valid(f):` + "\n    pass\n", "f")).toBe(false);
    // The negation on the flag's own receiver counts once: the call around the flag is not the guard.
    const top = (await parseSource(`ok = isValidClub(club); if (!ok!.valueOf()) {}`, "typescript" as never, "src/a.ts"))!.rootNode.namedChildren;
    const roots = [top[0]!.namedChildren[0]!, top[1]!.childForFieldName("condition")!];
    expect(negatedGuard(roots, roots.map((r) => r.text).join("; "), undefined, "club")).toBe(true);
  });

  it("reads Python guard polarity from the condition tree", async () => {
    const view = (guard: string) => `
@app.route("/clubs")
def clubs():
    club = request.args.get("club")
${guard}
    cursor.execute("SELECT * FROM clubs WHERE name = '" + club + "'")
`;
    const cases: Array<[string, string, number]> = [
      ["not in a table", `    if club not in ALLOWED:
        return "bad"`, 0],
      ["in a table", `    if club in ALLOWED:\n        return "ok"`, 1],
      ["not before the call", `    if not is_valid_club(club):
        abort(400)`, 0],
      ["compared with False", `    if is_valid_club(club) is False:
        abort(400)`, 0],
      ["not over another call", `    if not audit(is_valid_club(club)):
        return "ok"`, 1],
    ];
    for (const [name, guard, count] of cases) {
      const got = (await py(view(guard))).filter(([c]) => c === "sql-injection");
      expect([name, got.length]).toEqual([name, count]);
    }
  });

  it("clears a positive guard inside its own block and an else of a failed check", async () => {
    expect(await js(`
app.get("/a/:id", (req, res) => {
  const id = req.params.id;
  if (isValidClubId(id)) {
    db.query("SELECT 1 WHERE id = " + id);
  }
  if (!isValidClubId(id)) {
    log("bad");
  } else {
    db.query("SELECT 2 WHERE id = " + id);
  }
  db.query("SELECT 3 WHERE id = " + id);
});
`)).toEqual([["sql-injection", 12]]);
  });

  it("does not read another language's answer call as an exit", async () => {
    const sink = `    cursor.execute(f"SELECT * FROM clubs WHERE id = '{uid}'")`;
    expect(await py(`
@app.route("/c")
def club():
    uid = request.args.get("uid")
    if not is_valid(uid):
        render(request, "err.html")
${sink}
`)).toEqual([["sql-injection", 7]]);
    expect(await py(`
@app.route("/c")
def club():
    uid = request.args.get("uid")
    if not is_valid(uid):
        head = 1
${sink}
`)).toEqual([["sql-injection", 7]]);
    expect(await js(`
app.get("/c", (req, res) => {
  const id = req.query.id;
  if (!isValid(id)) { render(); }
  db.query("SELECT * FROM clubs WHERE id = " + id);
});
`)).toEqual([["sql-injection", 5]]);
  });
});
