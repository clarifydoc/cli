import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempTree } from "./files-testkit.js";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "check-regex-safety.mjs");

/** Runs the check over one file holding `source`, with an optional allow-list; its exit status and report. */
function check(source: string, allow: Record<string, string> = {}, name = "club.ts"): { status: number | null; report: string } {
  const dir = tempTree("regex-safety-", { [name]: source, "allow.json": JSON.stringify(allow) });
  const run = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
  return { status: run.status, report: run.stderr };
}

describe("check-regex-safety", () => {
  // It parses every source file: seconds on a loaded machine.
  it("passes on the sources as they are", () => {
    expect(execFileSync("node", [script], { encoding: "utf8" })).toContain("no unsafe shape");
  }, 60_000);

  it("fails on a hand-rolled escape that leaves the backslash, and passes a glob escape that keeps it", () => {
    const bad = check('const at = new RegExp(`${name.replace(/\\$/g, "\\\\$")}\\\\(`);');
    expect(bad.status).toBe(1);
    expect(bad.report).toContain("club.ts:1  escape");
    expect(check('const glob = pattern.replace(/[.+^${}()|[\\]\\\\]/g, "\\\\$&");').status).toBe(0);
  });

  it("fails on a repeated group whose inner run can swallow an iteration, before something that can fail", () => {
    for (const shape of [
      "/\\(\\s*this\\.car(?:\\s+(?:as|satisfies)\\s+[^()]+?)*\\s*\\)/g",
      "/\\.parse\\(\\)(?:\\s*(?:\\?|\\.ok\\(\\)|\\.map_err\\([\\s\\S]*\\)))*\\s*$/",
      "/^(\\w+\\s?)*$/",
    ]) {
      const run = check(`const CAST = ${shape};`);
      expect(run.status, shape).toBe(1);
      expect(run.report).toContain("nested");
    }
  });

  it("passes runs a delimiter stops, groups at the end of a pattern and separators the run cannot cross", () => {
    for (const shape of [
      `/<(?:"[^"]*"|'[^']*'|[^>'"])*>/`,
      "/^[\\w.]+(?:,\\s*[^\\s,;][^,;]*)*;/",
      "/^(?:\\s+|\\/\\/[^\\n]*)*/",
      "/\\(\\s*this\\.car(?:\\s+(?:as|satisfies)\\s[^()]*|\\s*)\\)/g",
    ])
      expect(check(`const SHAPE = ${shape};`).status, shape).toBe(0);
  });

  /** What the check says of each source, `ok` or its rules. */
  const rulesOf = (sources: string[]): string[] => {
    const dir = tempTree("regex-safety-", Object.fromEntries(sources.map((source, i) => [`club${i}.ts`, source])));
    const { stderr } = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
    return sources.map((_, i) => [...stderr.matchAll(new RegExp(`^club${i}\\.ts:\\d+  (\\w+)`, "gm"))].map((m) => m[1]).join(" ") || "ok");
  };

  it("fails on a repeated group two of whose arms read the same text", () => {
    const shapes = [
      String.raw`(["'])(?:\\.|(?!\1).)*\1`,
      String.raw`(?<quote>["'])(?:\\.|(?!\k<quote>).)*?\k<quote>`,
      String.raw`"(?:\\.|[^"])*"`,
      String.raw`"(?:[^"]|\\"|\\\\)*"`,
      String.raw`^\((?:[^()]|\(\s*[*&][^()]*\)(?:\s*\([^()]*\))?)*\)`,
      // One arm does it too: the space behind a comma is read by either run.
      String.raw`^[\w.]+(?:\s*,\s*[^,;]+)*;`,
      String.raw`\bvar\s(?:\[\]|\*|\[\]\*)*[A-Z]`,
      String.raw`^(?:\\u[0-9a-f]{4}|\\.|[^\\])*$`,
      String.raw`^(?:[a-z][\w-]*\w|[a-z]\w*)(?:::(?:[a-z][\w-]*\w|[a-z]\w*))*\(`,
      // Two arms that can both be empty are two ways to read what follows them.
      String.raw`^(?:(?:\s?|,?)\w)*;`,
      // Neither a limit nor a group that only looks makes it cheap.
      String.raw`^(?:\\.|.){0,200}"`,
      String.raw`^(?=(?:\\.|.)*")\w`,
      String.raw`(?<="(?:\\.|.)*)\w`,
    ];
    expect(rulesOf(shapes.map((shape) => `const SHAPE = /${shape}/;`))).toEqual(shapes.map(() => "arms"));
  });

  it("passes arms that no text can enter twice, and a group nothing behind it can reject", () => {
    const shapes = [
      String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`,
      String.raw`(["'])((?:\\.|(?!\1)[^\\])*)\1`,
      String.raw`"(?:\\.|(?!\\)[^"])*"`,
      String.raw`"(?:\\.|(?![\\"]).)*"`,
      String.raw`"(?:\\.|(?=[^\\"]).)*"`,
      String.raw`^(?:ab|ac|a\d)*$`,
      String.raw`^(?:\*{0,2}\w+,)*$`,
      String.raw`^(?:\\.|.)*`,
      String.raw`^(?:\\u[0-9a-f]{4}|\\[^u]|[^\\])*$`,
      String.raw`^(?:(?:\s*,)?\w)*;`,
      String.raw`^(?:\\.|.){0,4}"`,
      String.raw`^(?!(?:\\.|.)*)\w`,
      String.raw`(?<=(?:\\.|.)*")\w`,
    ];
    expect(rulesOf(shapes.map((shape) => `const SHAPE = /${shape}/;`))).toEqual(shapes.map(() => "ok"));
  });

  it("reads the constants of the file and a choice of two that a pattern is built from", () => {
    const raw = "String.raw";
    const open = `const ITEM = ${raw}\`(?:\\\\.|[^"])\`;`;
    const text = `const TEXT = new RegExp(${raw}\`"\${ITEM}*"\`);`;
    expect(rulesOf([
      `${open} ${text}`,
      'const QUOTED = /(?:\\\\.|[^"])*/; const TEXT = new RegExp(`"${QUOTED.source}"`);',
      `const ID = ${raw}\`[a-z]\\w*\`; const PATH = new RegExp(${raw}\`^(?:\\.\${ID}(?:\\(\${ID}\\))?)*;\`);`,
      `const f = (dot: boolean) => new RegExp(${raw}\`^(?:[a-z]\\w*\${dot ? "\\\\." : "::"})*;\`);`,
      // A name that is declared twice is one letter.
      `${open} ${text} function f() { const ITEM = "a"; }`,
    ])).toEqual(["arms", "arms", "ok", "ok", "ok"]);
  });

  it("fails on two runs around an optional group in a router-mount reader, and passes the run moved into the group", () => {
    const bad = check("const CALL = /([A-Za-z_][\\w.]*)\\s*(?:\\[[^\\]\\n]*\\])?\\s*[({]/g;", {}, "scala/http4s.ts");
    expect(bad.status).toBe(1);
    expect(bad.report).toContain("adjacent");
    expect(check("const CALL = /([A-Za-z_][\\w.]*)(?:\\s*\\[[^\\]\\n]*\\])?\\s*[({]/g;", {}, "scala/http4s.ts").status).toBe(0);
    // Elsewhere the per-line idiom stands, and a pattern the rest absorbs (`.*` after the runs) cannot fail there.
    expect(check("const CALL = /([A-Za-z_][\\w.]*)\\s*(?:\\[[^\\]\\n]*\\])?\\s*[({]/g;").status).toBe(0);
    expect(check("const CALL = /^\\s*(?:\\[[^\\]]*\\])?\\s*(.*)$/;", {}, "scala/http4s.ts").status).toBe(0);
  });

  it("fails on a repeated group whose optional separator lets two runs share the text between items", () => {
    for (const shape of [
      "/^import\\s+((?:\\s*,?\\s*\\w+::\\*)+)\\s*;/m",
      "/^(?:\\w+\\s*(?:,\\s*)?)+;/",
      "/^(?:[A-Za-z_]\\w*\\s*(?:<[^<>]*>)?\\s*::\\s*)+x/",
    ]) {
      const run = check(`const IMPORT = ${shape};`);
      expect(run.status, shape).toBe(1);
      expect(run.report).toContain("separator");
    }
  });

  it("passes a separator read one item at a time, a mandatory separator and a group at the end of a pattern", () => {
    for (const shape of [
      "/^import\\s+(\\w+::\\*(?:\\s*,\\s*\\w+::\\*)*)\\s*;/m",
      "/^(?:\\w+\\s*,\\s*)+;/",
      "/^(?:[A-Za-z_]\\w*\\s*(?:<[^<>]*>\\s*)?::\\s*)+x/",
      "/^\\[x\\]\\n(?:[^\\n]*\\n?)*/",
    ])
      expect(check(`const SHAPE = ${shape};`).status, shape).toBe(0);
  });

  it("fails on a run at the start of a pattern right before `$`, and passes one with a fixed start", () => {
    for (const shape of ["/[\\s(]+$/", "/\\s+$/", "/\\s*$/", "/^\\/+|\\/+$/"]) {
      const run = check(`const TRIM = ${shape};`);
      expect(run.status, shape).toBe(1);
      expect(run.report).toContain("trailing");
    }
    for (const shape of ["/^\\s+$/", "/\\.\\s+$/", "/^\\/+/", "/[\\s(]+(?=x)/"]) expect(check(`const TRIM = ${shape};`).status, shape).toBe(0);
  });

  it("fails on an HTML comment end written as `-->` only, and leaves Mermaid arrows and `--!?>` alone", () => {
    expect(check("const end = /\\*\\/|-->\\s*$/;").report).toContain("comment");
    expect(check("const strip = /<!--[\\s\\S]*?-->/g;").status).toBe(1);
    expect(check("const strip = /<!--[\\s\\S]*?--!?>/g;").status).toBe(0);
    expect(check("const edge = /^ {2}(\\w+) (-->|-\\.->) (\\w+)$/;").status).toBe(0);
  });

  it("reads patterns built by RegExp from strings, String.raw and +, and honours the allow-list", () => {
    expect(check('const re = new RegExp("\\\\.go\\\\(\\\\)(?:\\\\s*(?:\\\\?|\\\\.x\\\\([\\\\s\\\\S]*\\\\)))*" + "\\\\s*$");').status).toBe(1);
    expect(check("const re = new RegExp(String.raw`<!--${tag}-->`);").status).toBe(1);
    const xml = "const strip = /<!--[\\s\\S]*?-->/g;";
    expect(check(xml, { "club.ts:comment:<!--[\\s\\S]*?-->": "XML: a comment ends only at -->" }).status).toBe(0);
  });

  it("fails on an entry without a reason, and on one nothing needs", () => {
    const key = "club.ts:comment:<!--[\\s\\S]*?-->";
    const run = check("const strip = /<!--[\\s\\S]*?-->/g;", { [key]: "" });
    expect(run.status).toBe(1);
    expect(run.report).toContain("club.ts:1  comment");
    const gone = check("const strip = 1;", { [key]: "XML: a comment ends only at -->" });
    expect(gone.status).toBe(1);
    expect(gone.report).toContain(`nothing needs any more, remove it: ${JSON.stringify(key)}`);
  });

  describe("in Rust", () => {
    const rust = (source: string, allow: Record<string, string> = {}, name = "club/src/lib.rs") => check(source, allow, name);
    const NESTED = String.raw`^(\w+\s?)*$`;
    /** What one run reports of each of `sources`, a file each: `<rule> <pattern>`, `separator` left out as it comes with `nested`. */
    const rules = (sources: string[]): string[][] => {
      const dir = tempTree("regex-safety-", Object.fromEntries(sources.map((source, i) => [`club${i}.rs`, source])));
      const { stderr } = spawnSync("node", [script, dir, join(dir, "allow.json")], { encoding: "utf8" });
      return sources.map((_, i) => [...stderr.matchAll(new RegExp(`^club${i}\\.rs:\\d+  (?!separator)(\\w+)  (.*)$`, "gm"))].map((m) => `${m[1]} ${m[2]}`));
    };

    it("sees two arms that begin alike", () => {
      const quoted = (arm: string): string => String.raw`fn f(t: &str) -> bool { js_regex!(r#"(["'])(?:\\.|(?!\1)${arm})*\1"#).test(t) }`;
      expect(rules([quoted("."), quoted(String.raw`[^\\]`)]).map((found) => found.map((f) => f.split(" ")[0]))).toEqual([["arms"], []]);
    });

    it("reads a pattern however it is named, written and wrapped", () => {
      for (const source of [
        `fn f(t: &str) -> bool { assert!(js_regex!(r"${NESTED}", "g").test(t), "no {}", 1); true }`,
        `fn f() { js_regex::js_regex!["^(\\\\w+\\\\s?)*$"]; }`,
        `use js_regex::dynamic as matcher; fn f() { matcher(r#"${NESTED}"#, ""); }`,
        `type Pattern = JsRegex; fn f() { Pattern::new(r"${NESTED}", "").unwrap(); }`,
        `const CLUB: &str = r"(\\w+\\s?)*"; fn f() { dynamic(&(String::from("^") + CLUB + "$"), "g"); }`,
        `macro_rules! club { () => { r"(\\w+\\s?)*" }; } static CLUB: &str = concat!("^", club!(), "$"); fn f() { js_regex!(CLUB) }`,
        `fn f(names: &[String]) { let club = format!(r"\\b(?:{})(\\w+\\s?)*{{2}}$", names.join("|")); dynamic(club.as_str(), "")?; }`,
      ]) {
        const run = rust(source);
        expect(run.report, source).toContain("nested");
        expect(run.status, source).toBe(1);
      }
      expect(rust(`fn f() { js_regex!(r"${NESTED}") }`, { [`club/src/lib.rs:nested:${NESTED}`]: "a", [`club/src/lib.rs:separator:${NESTED}`]: "b" }).status).toBe(0);
    });

    it("fails on a pattern whose text is not where it is compiled", () => {
      for (const [source, written] of [
        ["fn f(club: &str) { dynamic(club, \"g\"); }", "club"],
        ["fn f() { let mut club = String::new(); club.push('x'); dynamic(&club, \"\"); }", "&club"],
        ["fn f() { [\"a\"].map(|club| club); let make = JsRegex::new; }", "JsRegex::new"],
        ["macro_rules! all { ($club:expr) => { js_regex!($club) }; }", "$club"],
        ['macro_rules! all { ($club:literal) => { js_regex!(concat!("^", $club)) }; }', 'concat!(\\"^\\", $club)'],
        ["fn f() { { let club = \"a\"; } dynamic(club, \"\"); }", "club"],
      ]) {
        expect(rust(source).report, source).toContain(`allow key: "club/src/lib.rs:unread:${written}"`);
      }
      // The crate behind `js_regex!` is handed the patterns of the others.
      expect(rust('fn f(club: &str) { JsRegex::new(club, ""); regress::Regex::new(club); }', {}, "js-regex/src/lib.rs").status).toBe(0);
      expect(rust('fn f(club: &str) { regress::Regex::new(club); }').report).toContain("engine");
    });

    it("reads a name as what gives it its value there, not as the last text of that name", () => {
      const bad = `r"${NESTED}"`;
      const sources = [
        `fn a() { const CLUB: &str = ${bad}; js_regex!(CLUB); } fn b() { const CLUB: &str = "goal"; js_regex!(CLUB); }`,
        `const CLUB: &str = ${bad}; fn f() { js_regex!(CLUB); }\n#[cfg(test)]\nmod tests { const CLUB: &str = "goal"; }`,
        `mod a { pub const CLUB: &str = ${bad}; fn f() { js_regex!(CLUB); } } mod b { pub const CLUB: &str = "goal"; fn f() { js_regex!(CLUB); } }`,
        `impl Match { const CLUB: &str = ${bad}; fn f() { dynamic(Self::CLUB, ""); } } impl League { const CLUB: &str = "goal"; }`,
        `const CLUB: &str = ${bad}; impl League { const CLUB: &str = "goal"; fn f() { dynamic(CLUB, ""); } }`,
        `fn f() { let club = r"(\\w+\\s?)*"; let club = format!("^{}$", club); dynamic(&club, ""); }`,
        `fn f() { let club = r"(\\w+\\s?)*"; dynamic(&format!("^{club}$"), ""); }`,
        `fn f(o: Option<&str>) { let club = ${bad}; if let Some(club) = o { goal(club); } o.map(|club| club); let Pair { club: name } = p; dynamic(club, ""); }`,
      ];
      rules(sources).forEach((found, i) => expect(found, sources[i]).toEqual([`nested ${NESTED}`]));
      expect(rules([`fn a() { const CLUB: &str = "goal"; js_regex!(CLUB); } fn b() { const CLUB: &str = r"${NESTED}"; goal(CLUB); }`])).toEqual([[]]);
    });

    it("fails on a name that a nearer pattern or parameter binds, whatever an outer one says", () => {
      const uses = [
        "all.iter().for_each(|club| { dynamic(club, \"\"); });",
        "all.iter().for_each(|(i, club)| dynamic(club, \"\"));",
        "all.iter().for_each(|i, club: &&str| -> Goals<u8, u8> { dynamic(club, \"\") });",
        "if let Some(club) = one { dynamic(club, \"\"); }",
        "if let Some(club) = match one { Some(x) => x, None => return } { dynamic(club, \"\"); }",
        "if goals > 1 && let Some(club) = one { dynamic(club, \"\"); }",
        "while let Some(club) = all.pop() { dynamic(club, \"\"); }",
        "for club in all { dynamic(club, \"\"); }",
        "match one { None => {} Some(club) => dynamic(club, \"\"), }",
        "match one { Match { club, .. } if club.is_empty() => { dynamic(club, \"\"); } _ => {} }",
        "let (club, _) = two; dynamic(club, \"\");",
        "let Some(club) = one else { return }; dynamic(club, \"\");",
        "let club; club = one; dynamic(club, \"\");",
      ];
      rules(uses.map((use) => `fn f(all: &[&str]) { let club = "goal"; ${use} }`)).forEach((found, i) => expect(found, uses[i]).toEqual(["unread club"]));
      expect(
        rules([
          'static club: &str = "goal"; fn f<T: Fn(&str) -> u8>(club: &str) { dynamic(club, ""); }',
          // Two of one block: which one is built is not known here.
          '#[cfg(unix)]\nconst CLUB: &str = "a";\n#[cfg(windows)]\nconst CLUB: &str = "b";\nfn f() { js_regex!(CLUB); }',
        ]),
      ).toEqual([["unread club"], ["unread CLUB"]]);
    });

    it("follows a name to what it is imported from", () => {
      const bad = `pub const CLUB: &str = r"${NESTED}";`;
      const [own, nested, unread] = ['const CLUB: &str = "goal";', `nested ${NESTED}`, "unread CLUB"];
      for (const [found, ...sources] of [
        // Another file has a constant of the new name.
        [nested, 'use crate::club1::CLUB as GOAL; fn f() { dynamic(GOAL, ""); }', bad, 'pub const GOAL: &str = "goal";'],
        [nested, 'use crate::club1::GOAL; fn f() { dynamic(GOAL, ""); }', "pub use crate::club2::CLUB as GOAL;", bad],
        [nested, 'use crate::club1 as goals; fn f() { dynamic(goals::CLUB, ""); }', bad, own],
        [nested, 'fn f() { dynamic(crate::club1::CLUB, ""); }', bad, own],
        [nested, `${own} fn f() { use crate::club1::CLUB; dynamic(CLUB, ""); }`, bad],
        [nested, `${own} mod a { use crate::club1::{GOAL, CLUB}; fn f() { dynamic(CLUB, ""); } }`, bad],
        [nested, `${bad} mod a { use super::*; fn f() { dynamic(CLUB, ""); } } mod b { fn f() { dynamic(super::CLUB, ""); } }`, own],
        [nested, `${own} mod a { ${bad} } fn f() { js_regex!(a::CLUB); }`],
        // Which one these lead to is not known here.
        [unread, `use crate::rules::CLUB; fn f() { js_regex!(CLUB); } mod a { mod rules { ${own} } } mod b { mod rules { ${bad} } }`],
        [unread, `${own} mod a { use crate::club1::*; fn f() { dynamic(CLUB, ""); } }`, bad],
        [unread, `${own} fn f() { use crate::club1::*; dynamic(CLUB, ""); }`, bad],
        [unread, 'use goal_words::CLUB; fn f() { dynamic(CLUB, ""); }', own],
      ] as const) {
        expect([...new Set(rules([...sources]).flat())], sources[0]).toEqual([found]);
      }
    });

    it("reads a constant of a trait only where no implementation has its own", () => {
      const trait = 'trait Rule { const CLUB: &str = "goal"; fn f() { dynamic(Self::CLUB, ""); } }';
      const other = `impl Rule for Match { const CLUB: &str = r"${NESTED}"; }`;
      expect(rules([`${trait} ${other}`])).toEqual([["unread Self::CLUB"]]);
      expect(rules([trait, other])).toEqual([["unread Self::CLUB"], []]);
      expect(rules([`${trait} ${other} impl Rule for League { fn g() { dynamic(Self::CLUB, ""); } }`])).toEqual([["unread Self::CLUB", "unread Self::CLUB"]]);
      expect(rules([trait.replace('"goal"', `r"${NESTED}"`), 'const CLUB: &str = "goal";'])).toEqual([[`nested ${NESTED}`], []]);
    });

    it("fails where the constructors go by another name that it cannot follow", () => {
      const sources = [
        "use js_regex::dynamic; fn f(club: &str) { let make = dynamic; make(club, \"\"); }",
        "use js_regex::dynamic; fn f(all: &[&str]) { build(all, dynamic); }",
        "fn f(club: &str) { <JsRegex>::new(club, \"\"); }",
        "mod a { use js_regex::*; fn f(club: &str) { dynamic(club, \"\"); } } mod b { fn dynamic(goals: u8) {} }",
        "pub use js_regex::dynamic as compile;",
        "pub(crate) use js_regex::{js_regex as pattern, JsRegex};",
        "pub type Pattern = js_regex::JsRegex;",
      ];
      expect(rules(sources)).toEqual([["unread dynamic"], ["unread dynamic"], ["unread club"], ["unread club"], ["unread dynamic as compile"], ["unread js_regex as pattern"], ["unread JsRegex as Pattern"]]);
    });

    it("leaves other things of these names, comments and safe patterns alone", () => {
      for (const source of [
        "use js_regex::{dynamic, js_regex, JsRegex};",
        `/// js_regex!(r"${NESTED}") as \`regress\` runs it\nfn f(c: Club) { c.dynamic(1); Club::dynamic(2); let regress_to = 1; }`,
        "fn dynamic(club: Club) {} fn f(club: Club) { dynamic(club); }",
        "use js_regex::dynamic as matcher; struct Match { matcher: u8 } fn f(m: Match, matcher: u8) { goal(matcher); Match { matcher: 1 }; }",
        'type Pattern = JsRegex; fn f() { let club = "goal"; let other = |club: &str| club.len(); [1].map(|club| club); dynamic(club, ""); }',
        'const CLUB: &str = r"\\bclub\\("; fn f() { js_regex!(CLUB, "g"); dynamic(&format!(r"\\b{CLUB}{}", js_regex::escape("a")), ""); }',
      ]) {
        const run = rust(source);
        expect(run.report, source).toBe("");
      }
    });

    it("fails on an escape written by hand that leaves the backslash", () => {
      for (const source of [
        String.raw`fn f(club: &str) -> String { club.replace('$', "\\$") }`,
        String.raw`fn f(club: &str) -> String { club.trim().replace(".", r"\.") }`,
        String.raw`fn f(club: &str) -> String { js_regex!(r"[.+$]", "g").replace(club, "\\$&") }`,
        String.raw`fn f(club: &str) -> String { js_regex!(r"[.+$]", "g").replace_with(club, |m| format!("\\{}", m.text())) }`,
      ]) {
        expect(rust(source).report, source).toContain("escape");
      }
      for (const source of [
        String.raw`fn f(club: &str) -> String { club.replace('\\', "\\\\").replace('$', "\\$") }`,
        String.raw`fn f(club: &str) -> String { js_regex!(r"[.+$\\]", "g").replace(club, "\\$&") }`,
        String.raw`fn f(club: &str) -> String { club.replace('|', "\\|").replace('"', "\\\"") }`,
      ]) {
        expect(rust(source).report, source).toBe("");
      }
    });

    it("reads two adjacent runs in a file written from one whose patterns run over a whole text", () => {
      const club = 'fn f() { js_regex!(r"\\bclub\\s*(?:\\[[^\\]]*\\])?\\s*\\(") }';
      expect(rust(club).status).toBe(0);
      expect(rust(`// port: src/extractors/plugins/go/huma.ts#readClubs@3f2a9c1d77e0\n${club}`).report).toContain("adjacent");
    });
  });
});
