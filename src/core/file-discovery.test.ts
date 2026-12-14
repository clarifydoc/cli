import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { discoverFiles } from "./file-discovery.js";

// A scanned repository controls its own symlinks: an analysis of a clone runs
// on whatever a git URL checks out. Discovery must neither read through a link out
// of the tree nor multiply a self-referencing one.
describe.skipIf(process.platform === "win32")("discoverFiles — symlinks", () => {
  let base: string;
  let root: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "clarifydoc-discovery-"));
    root = join(base, "repo");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(base, "outside", "dir"), { recursive: true });
    writeFileSync(join(base, "outside", "leak.py"), "TOKEN = 'not yours'\n");
    writeFileSync(join(base, "outside", "dir", "deep.py"), "x = 1\n");
    writeFileSync(join(root, "src", "real.py"), "a = 1\n");
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const paths = async () => {
    const r = await discoverFiles(root);
    return { files: r.files.map((f) => f.relativePath), skipped: r.skippedSymlinks };
  };

  it("does not read a linked file that leaves the root", async () => {
    symlinkSync(join(base, "outside", "leak.py"), join(root, "src", "leak.py"));
    const { files, skipped } = await paths();
    expect(files).toEqual(["src/real.py"]);
    expect(skipped).toEqual(["src/leak.py"]);
  });

  it("does not descend a linked directory, inside or outside the root", async () => {
    symlinkSync(join(base, "outside", "dir"), join(root, "src", "linkdir"));
    symlinkSync(join(root, "src"), join(root, "src", "loop"));
    const { files } = await paths();
    // Followed, `loop` alone would repeat every file at each of ~32 levels.
    expect(files).toEqual(["src/real.py"]);
  });

  it("skips a dangling link", async () => {
    symlinkSync(join(root, "src", "gone.py"), join(root, "src", "dangling.py"));
    const { files, skipped } = await paths();
    expect(files).toEqual(["src/real.py"]);
    expect(skipped).toEqual(["src/dangling.py"]);
  });

  it("keeps a linked file that stays inside the root", async () => {
    symlinkSync("real.py", join(root, "src", "alias.py"));
    const { files, skipped } = await paths();
    expect(files).toEqual(["src/alias.py", "src/real.py"]);
    expect(skipped).toEqual([]);
  });

  it("checks containment against the resolved root when the root path is itself a link", async () => {
    symlinkSync(root, join(base, "repo-link"));
    symlinkSync("real.py", join(root, "src", "alias.py"));
    symlinkSync(join(base, "outside", "leak.py"), join(root, "src", "leak.py"));
    const r = await discoverFiles(join(base, "repo-link"));
    expect(r.files.map((f) => f.relativePath)).toEqual(["src/alias.py", "src/real.py"]);
    expect(r.skippedSymlinks).toEqual(["src/leak.py"]);
  });
});

describe("discoverFiles — secret-looking names and skipped source directories", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "clarifydoc-discovery-names-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel: string, text = "x\n") => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };

  it("reads code named like a secret, and still skips data and key files", async () => {
    write("src/password-reset.controller.ts", "export class C {}\n");
    write("src/internal/token/count.go", "package token\n");
    write("config/secrets.yaml", "openapi: 3.0.0\n");
    write(".env.local", "A=1\n");
    write("certs/server.key", "k\n");
    const r = await discoverFiles(root);
    expect(r.files.map((f) => f.relativePath)).toEqual(["src/internal/token/count.go", "src/password-reset.controller.ts"]);
    expect(r.skippedSensitive).toContain("config/secrets.yaml");
  });

  it("reads a page about a password, and still skips a page of passwords", async () => {
    write("templates/email/password-reset.html", "<p>Reset</p>\n");
    write("templates/forgot-password.html", "<p>Forgot</p>\n");
    write("export/passwords.html", "<p>x</p>\n");
    // A component's template and a migration directory named for what they handle (real-repo FP).
    write("src/app/admin/manage-club-tokens/manage-club-tokens.component.html", "<button>Revoke</button>\n");
    write("migrations/2020-01-01-000000_password-reset-token/up.sql", "CREATE TABLE password_reset (id INT);\n");
    write("deploy/secrets/league.json", "{}\n");
    // An Angular component's template named for the one password it changes.
    write("src/app/account/password/password.html", "<form>New password</form>\n");
    const r = await discoverFiles(root);
    expect(r.files.map((f) => f.relativePath)).toEqual([
      "migrations/2020-01-01-000000_password-reset-token/up.sql",
      "src/app/account/password/password.html",
      "src/app/admin/manage-club-tokens/manage-club-tokens.component.html",
      "templates/email/password-reset.html",
      "templates/forgot-password.html",
    ]);
    expect(r.skippedSensitive.sort()).toEqual(["deploy/secrets/league.json", "export/passwords.html"]);
  });

  it("skips a build tool's build/ output, not a package or a build project named build (real-repo FP)", async () => {
    write("league-api/pom.xml", "<project/>\n");
    write("league-api/src/main/java/com/example/league/build/ApiResolver.java", "package com.example.league.build;\nclass ApiResolver {}\n");
    write("league-api/build/generated/Stub.java", "class Stub {}\n");
    write("garage-ui/package.json", "{}\n");
    write("garage-ui/build/static/main.js", "console.log(1);\n");
    write("tools/build/_build.csproj", "<Project/>\n");
    write("tools/build/Build.cs", "class Build {}\n");
    write("build/output.js", "x();\n");
    const r = await discoverFiles(root);
    const files = r.files.map((f) => f.relativePath);
    expect(files).toEqual(expect.arrayContaining(["league-api/src/main/java/com/example/league/build/ApiResolver.java", "tools/build/Build.cs"]));
    expect(files.filter((f) => /(?:^|\/)build\/(?:generated|static|output)/.test(f))).toEqual([]);
  });

  it("reads a Rust crate's src/bin and a package's declared bin/, not other bin/ folders", async () => {
    write("server/Cargo.toml", "[package]\nname = \"s\"\n");
    write("server/src/main.rs", "fn main() {}\n");
    write("server/src/bin/admin.rs", "fn main() {}\n");
    write("tool/package.json", '{ "name": "t", "bin": { "t": "bin/t.js" } }\n');
    write("tool/bin/t.js", "console.log(1)\n");
    write("lib/package.json", '{ "name": "l" }\n');
    write("lib/bin/build-output.js", "x\n");
    write("App/bin/Debug/Gen.cs", "class G {}\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toContain("server/src/bin/admin.rs");
    expect(files).toContain("tool/bin/t.js");
    expect(files).not.toContain("lib/bin/build-output.js");
    expect(files).not.toContain("App/bin/Debug/Gen.cs");
  });

  it("reads a Ruby project's bin/ beside a Gemfile or gemspec, never a .NET project's", async () => {
    write("app/Gemfile", "source 'https://rubygems.org'\n");
    write("app/lib/club.rb", "class Club; end\n");
    write("app/bin/club.rb", "Club.run\n");
    // A Gemfile kept only for tooling: no app/, lib/ or gemspec beside it.
    write("tooling/Gemfile", "gem 'rubocop'\n");
    write("tooling/bin/Gen.rb", "x\n");
    write("gem/league.gemspec", "Gem::Specification.new\n");
    write("gem/bin/league.rb", "League.run\n");
    write("Dotnet/Dotnet.csproj", "<Project/>\n");
    write("Dotnet/bin/Gen.rb", "x\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toContain("app/bin/club.rb");
    expect(files).toContain("gem/bin/league.rb");
    expect(files).not.toContain("Dotnet/bin/Gen.rb");
    expect(files).not.toContain("tooling/bin/Gen.rb");
  });

  it("reads bin/ beside a Gemfile naming Sinatra or Rack with neither app/ nor lib/, not a tooling Gemfile", async () => {
    write("web/Gemfile", "source 'https://rubygems.org'\ngem 'sinatra'\n");
    write("web/bin/club.rb", "require 'sinatra'\nget('/clubs') { 'ok' }\n");
    write("rackapp/Gemfile", "gem \"rack\", \"~> 3\"\n");
    write("rackapp/bin/match.rb", "run Rack::Builder.new\n");
    write("tooling/Gemfile", "gem 'rubocop'\n");
    write("tooling/bin/lint.rb", "puts 1\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toContain("web/bin/club.rb");
    expect(files).toContain("rackapp/bin/match.rb");
    expect(files).not.toContain("tooling/bin/lint.rb");
  });

  it("reads Markdown pages under pages/ only in a project whose framework routes them", async () => {
    write("site/package.json", '{ "dependencies": { "astro": "^4" } }\n');
    write("site/README.md", "# Club\n");
    write("site/docs/guide.md", "# Guide\n");
    write("site/src/pages/club.md", "# Club page\n");
    write("site/src/pages/league.mdx", "# League page\n");
    write("next/package.json", '{ "dependencies": { "next": "14", "@next/mdx": "14" } }\n');
    write("next/pages/match.mdx", "# Match\n");
    write("next/pages/notes.md", "# not routed by Next MDX\n");
    // Decoys: a docs repo, a wiki and a Python project with a pages/ folder.
    write("docs/package.json", '{ "name": "club-docs" }\n');
    write("docs/pages/notes.md", "# Notes\n");
    write("wiki/pages/home.md", "# Home\n");
    write("py/pyproject.toml", "[project]\nname='club'\n");
    write("py/pages/x.md", "# x\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toContain("site/src/pages/club.md");
    expect(files).toContain("site/src/pages/league.mdx");
    expect(files).toContain("next/pages/match.mdx");
    for (const out of ["site/README.md", "site/docs/guide.md", "next/pages/notes.md", "docs/pages/notes.md", "wiki/pages/home.md", "py/pages/x.md"]) {
      expect(files).not.toContain(out);
    }
  });

  it("admits an extension-less script whose #! line names a declared interpreter", async () => {
    write("Gemfile", "source 'https://rubygems.org'\n");
    write("lib/club.rb", "class Club; end\n");
    write("bin/club", "#!/usr/bin/env ruby\nrequire_relative '../lib/club'\nClub.new\n");
    write("bin/league", "#!/usr/bin/env -S ruby -w\nputs 1\n");
    write("scripts/sync", "#!/usr/bin/python3\nprint(1)\n");
    write("script/serve", "#!/usr/bin/env node\nconsole.log(1)\n");
    write("bin/deploy", "#!/bin/bash\necho go\n");
    write("bin/trim", "#!/usr/bin/perl\nprint 1;\n");
    write("run-it", "#!/bin/sh\necho root\n");
    // Decoys: no shebang, an undeclared interpreter, a credential name, a dotfile, a dotted name,
    // a script outside the script directories, a `#!` that is not first.
    write("bin/notes", "Club notes\n#!/usr/bin/env ruby\n");
    write("bin/other", "#!/usr/bin/env ocamlrun\nx\n");
    write("bin/api_token", "#!/usr/bin/env ruby\nputs 1\n");
    write("bin/.hidden", "#!/usr/bin/env ruby\nputs 1\n");
    write("bin/readme.txt", "#!/usr/bin/env ruby\n");
    write("lib/helper", "#!/usr/bin/env ruby\nputs 1\n");
    write("bin/.env", "#!/usr/bin/env ruby\nSECRET=1\n");
    write("node_modules/.bin/tsc", "#!/usr/bin/env node\n");
    write("configure", "#!/bin/sh\n# Generated by GNU Autoconf 2.71 for league.\necho 1\n");
    write("bin/env-opts", "#!/usr/bin/env -u CLUB_HOME ruby\nputs 1\n");
    const r = await discoverFiles(root);
    const lang = Object.fromEntries(r.files.map((f) => [f.relativePath, f.language]));
    expect(lang["bin/club"]).toBe("ruby");
    expect(lang["bin/league"]).toBe("ruby");
    expect(lang["scripts/sync"]).toBe("python");
    expect(lang["script/serve"]).toBe("javascript");
    expect(lang["bin/deploy"]).toBe("bash");
    expect(lang["bin/trim"]).toBe("perl");
    expect(lang["run-it"]).toBe("bash");
    expect(lang["bin/env-opts"]).toBe("ruby");
    expect(lang["configure"]).toBeUndefined();
    for (const no of ["bin/notes", "bin/other", "bin/api_token", "bin/.hidden", "bin/readme.txt", "lib/helper", "bin/.env", "node_modules/.bin/tsc"]) {
      expect(lang[no], no).toBeUndefined();
    }
  });

  it("admits an extension-less script in libexec, and not in a folder no plugin names", async () => {
    write("libexec/car-park", "#!/usr/bin/env bash\necho parked\n");
    write("libexec/car-notes", "Car notes\n");
    write("etc/car-wash", "#!/usr/bin/env bash\necho washed\n");
    write("libexec/car-tune", "#!/usr/bin/env python3\nprint(1)\n");
    write("libexec/car-sync", "#!/usr/bin/env ruby\nputs 1\n");
    write("node_modules/car-kit/libexec/car-lift", "#!/usr/bin/env bash\necho lifted\n");
    const lang = Object.fromEntries((await discoverFiles(root)).files.map((f) => [f.relativePath, f.language]));
    // The folder is a place for scripts of any language the `#!` line names, and a vendored one stays out.
    expect(lang["libexec/car-tune"]).toBe("python");
    expect(lang["libexec/car-sync"]).toBe("ruby");
    expect(lang["node_modules/car-kit/libexec/car-lift"]).toBeUndefined();
    expect(lang["libexec/car-park"]).toBe("bash");
    expect(lang["libexec/car-notes"]).toBeUndefined();
    expect(lang["etc/car-wash"]).toBeUndefined();
  });

  it("does not read a linked script, and records the refusal", async () => {
    write("elsewhere/club", "#!/usr/bin/env ruby\nputs 1\n");
    write("elsewhere/notes", "Club notes\n");
    write("elsewhere/kit/boots", "#!/usr/bin/env ruby\nputs 1\n");
    const outside = mkdtempSync(join(tmpdir(), "clarifydoc-outside-"));
    writeFileSync(join(outside, "transfer"), "#!/usr/bin/env ruby\nputs 1\n");
    mkdirSync(join(root, "bin"), { recursive: true });
    try {
      symlinkSync(join(root, "elsewhere", "club"), join(root, "bin", "club")); // a script inside the root
      symlinkSync(join(outside, "transfer"), join(root, "bin", "transfer")); // leaves the root: never opened
      symlinkSync(join(root, "elsewhere", "gone"), join(root, "bin", "gone")); // dangling
      // Decoys: a linked non-script inside the root, and a linked directory — no file was refused.
      symlinkSync(join(root, "elsewhere", "notes"), join(root, "bin", "notes"));
      symlinkSync(join(root, "elsewhere", "kit"), join(root, "kit"));
    } catch {
      rmSync(outside, { recursive: true, force: true });
      return; // no symlink permission (Windows)
    }
    try {
      const r = await discoverFiles(root);
      const files = r.files.map((f) => f.relativePath);
      for (const no of ["bin/club", "bin/transfer", "bin/gone", "bin/notes", "kit/boots"]) expect(files, no).not.toContain(no);
      expect(r.skippedSymlinks).toEqual(["bin/club", "bin/gone", "bin/transfer"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reads a JVM package named like build output, never a build tool's output (real-repo FP)", async () => {
    write("league/pom.xml", "<project/>\n");
    for (const pkg of ["target", "out", "bin", "obj", "dist", "vendor"]) {
      write(`league/src/main/java/com/example/league/${pkg}/Club.java`, `package com.example.league.${pkg};\nclass Club {}\n`);
    }
    write("league/src/main/java/com/example/league/vendor/target/Kit.java", "class Kit {}\n");
    write("league/src/test/kotlin/com/example/league/out/CarTest.kt", "class CarTest\n");
    write("league/target/classes/Gen.java", "class Gen {}\n");
    write("league/vendor/lib/src/main/java/com/example/Lib.java", "class Lib {}\n");
    write("garage/dist/main.js", "x();\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toEqual([
      "league/pom.xml",
      "league/src/main/java/com/example/league/bin/Club.java",
      "league/src/main/java/com/example/league/dist/Club.java",
      "league/src/main/java/com/example/league/obj/Club.java",
      "league/src/main/java/com/example/league/out/Club.java",
      "league/src/main/java/com/example/league/target/Club.java",
      "league/src/main/java/com/example/league/vendor/Club.java",
      "league/src/main/java/com/example/league/vendor/target/Kit.java",
      "league/src/test/kotlin/com/example/league/out/CarTest.kt",
    ]);
  });

  it("skips a linked worktree of the repository it reads, and keeps a submodule and a foreign worktree", async () => {
    write("src/club.ts", "export const club = 1;\n");
    write(".git/worktrees/wt-feature/HEAD", "ref: refs/heads/feature\n");
    write("wt-feature/.git", `gitdir: ${join(root, ".git", "worktrees", "wt-feature")}\n`);
    write("wt-feature/src/club.ts", "export const club = 2;\n");
    write("vendor-kit/.git", "gitdir: ../.git/modules/vendor-kit\n");
    write("vendor-kit/garage.ts", "export const garage = 1;\n");
    write("elsewhere/.git", "gitdir: /nowhere/league/.git/worktrees/elsewhere\n");
    write("elsewhere/car.ts", "export const car = 1;\n");
    const files = (await discoverFiles(root)).files.map((f) => f.relativePath);
    expect(files).toEqual(["elsewhere/car.ts", "src/club.ts", "vendor-kit/garage.ts"]);
    // The worktree itself, pointed at, is read.
    const own = (await discoverFiles(join(root, "wt-feature"))).files.map((f) => f.relativePath);
    expect(own).toEqual(["src/club.ts"]);
  });
});

describe("discoverFiles — a hand-written types package", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "clarifydoc-dts-"));
    mkdirSync(join(root, "types"), { recursive: true });
    writeFileSync(join(root, "types", "package.json"), JSON.stringify({ name: "@league/match-events", types: "index.d.ts" }));
    writeFileSync(join(root, "types", "index.d.ts"), "export * from './Match';\n");
    writeFileSync(join(root, "types", "Match.d.ts"), "export interface Match { id: string }\n");
    mkdirSync(join(root, "app", "dist"), { recursive: true });
    writeFileSync(join(root, "app", "package.json"), JSON.stringify({ name: "league-app", main: "dist/index.js", types: "dist/index.d.ts" }));
    writeFileSync(join(root, "app", "club.ts"), "export const club = 1;\n");
    writeFileSync(join(root, "app", "club.d.ts"), "export declare const club: number;\n");
    writeFileSync(join(root, "app", "dist", "index.d.ts"), "export {};\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("reads the declaration files of a package that ships only types, never a compiled package's", async () => {
    const files = (await discoverFiles(root)).files.filter((f) => !f.relativePath.endsWith(".json")).map((f) => `${f.relativePath} ${f.language}`);
    expect(files).toEqual(["app/club.ts typescript", "types/Match.d.ts typescript", "types/index.d.ts typescript"]);
  });

  it("skips a .d.cts or .d.mts declaration like a .d.ts, and reads one in a package that ships only types", async () => {
    // A declaration beside the CommonJS or ES module it types: `export function` with no body.
    writeFileSync(join(root, "app", "garage.cjs"), "function parkCar(bay) { return bay; }\nmodule.exports = { parkCar };\n");
    writeFileSync(join(root, "app", "garage.d.cts"), "export function parkCar(bay?: string): string;\n");
    writeFileSync(join(root, "app", "pitch.mjs"), "export function markPitch(size) { return size; }\n");
    writeFileSync(join(root, "app", "pitch.d.mts"), "export function markPitch(size: number): number;\n");
    // Decoys: a `.cts` / `.mts` module is source.
    writeFileSync(join(root, "app", "referee.cts"), "export function whistle(): void {}\n");
    writeFileSync(join(root, "app", "referee.mts"), "export function booking(): void {}\n");
    mkdirSync(join(root, "car-types"), { recursive: true });
    writeFileSync(join(root, "car-types", "package.json"), JSON.stringify({ name: "@league/car-types", types: "index.d.cts" }));
    writeFileSync(join(root, "car-types", "index.d.cts"), "export interface Car { id: string }\n");
    writeFileSync(join(root, "types", "Card.d.mts"), "export interface Card { minute: number }\n");
    const files = (await discoverFiles(root)).files.filter((f) => !f.relativePath.endsWith(".json")).map((f) => f.relativePath).sort();
    expect(files).toEqual([
      "app/club.ts", "app/garage.cjs", "app/pitch.mjs", "app/referee.cts", "app/referee.mts",
      "car-types/index.d.cts", "types/Card.d.mts", "types/Match.d.ts", "types/index.d.ts",
    ]);
  });
});
