import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { afterAll } from "vitest";
import { javascriptReachability, globToRegExp } from "./reachability.js";
import { blankJsComments } from "./own-file-uses.js";
import type { FileAnalysis } from "../../../types/analysis.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A project on disk (manifests are read from it) plus its file list. */
async function model(files: string[], manifests: Record<string, unknown> = {}, subRoots: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "clarifydoc-reach-"));
  roots.push(root);
  for (const [path, body] of Object.entries(manifests)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof body === "string" ? body : JSON.stringify(body));
  }
  return javascriptReachability.load({ projectRoot: root, roots: subRoots, files: new Set(files) });
}

const analysis = (filePath: string, extra: Partial<FileAnalysis> = {}): FileAnalysis =>
  ({ filePath, routes: [], ...extra }) as unknown as FileAnalysis;

describe("JS reachability — module resolution", () => {
  it("probes extensions and index files the way the bundler does", async () => {
    const m = await model(["src/a.ts", "src/b/index.tsx", "src/c.vue", "src/d.ts"]);
    expect(m.resolve("src/main.ts", "./a")).toEqual(["src/a.ts"]);
    expect(m.resolve("src/main.ts", "./b")).toEqual(["src/b/index.tsx"]);
    expect(m.resolve("src/main.ts", "./c.vue?raw")).toEqual(["src/c.vue"]);
    // TS ESM names the emitted file.
    expect(m.resolve("src/main.ts", "./d.js")).toEqual(["src/d.ts"]);
    // A relative path names one place; an asset there is nothing judged.
    expect(m.resolve("src/main.ts", "./styles.css")).toEqual([]);
  });

  it("keeps every React Native platform variant of a module alive", async () => {
    const m = await model(["src/Button.ios.tsx", "src/Button.android.tsx", "src/track.ts", "src/track.native.ts", "src/x.web.ts"]);
    expect(m.resolve("src/App.tsx", "./Button")?.sort()).toEqual(["src/Button.android.tsx", "src/Button.ios.tsx"]);
    expect(m.resolve("src/App.tsx", "./track")?.sort()).toEqual(["src/track.native.ts", "src/track.ts"]);
    expect(m.resolve("src/App.tsx", "./x")).toEqual(["src/x.web.ts"]);
  });

  it("resolves root-relative paths per project and tsconfig-rewritten paths", async () => {
    const m = await model(["web/src/main.ts", "src/lib/x.ts"], {}, ["web"]);
    expect(m.resolve("web/index.html", "/src/main.ts")).toEqual(["web/src/main.ts"]);
    // `@/lib/x` arrives already rewritten to an analyzed-root-relative path.
    expect(m.resolve("src/app.ts", "src/lib/x")).toEqual(["src/lib/x.ts"]);
  });

  it("treats declared dependencies, builtins and virtual modules as external", async () => {
    const m = await model(["src/react.ts", "src/path.ts"], { "package.json": { dependencies: { react: "^18" } } });
    expect(m.resolve("src/a.ts", "react")).toEqual([]);
    expect(m.resolve("src/a.ts", "node:path")).toEqual([]);
    expect(m.resolve("src/a.ts", "path")).toEqual([]);
    expect(m.resolve("src/a.ts", "virtual:pwa-register")).toEqual([]);
    expect(m.resolve("src/a.ts", "$app/navigation")).toEqual([]);
  });

  it("falls back to every path-suffix match for an alias nobody declared", async () => {
    const m = await model(["src/components/Button.vue", "admin/components/Button.vue", "src/lib/index.ts"]);
    expect(m.resolve("src/a.ts", "@components/Button")).toEqual(["src/components/Button.vue", "admin/components/Button.vue"]);
    expect(m.resolve("src/a.ts", "@/lib")).toEqual(["src/lib/index.ts"]);
    // Surely local, yet names nothing analyzed: an unknown, not "external".
    expect(m.resolve("src/a.ts", "~/missing/thing")).toBeNull();
  });

  it("matches a bundler-rooted path that names its file with the extension (real-repo FP)", async () => {
    // `overlayResolver({ roots: [src] })`: `component/…` is `frontend/src/component/…`.
    const m = await model(["frontend/src/component/album/edit/dialog.vue", "frontend/src/component/components.js"]);
    expect(m.resolve("frontend/src/component/components.js", "component/album/edit/dialog.vue")).toEqual([
      "frontend/src/component/album/edit/dialog.vue",
    ]);
  });

  it("resolves workspace packages into their own root", async () => {
    const m = await model(
      ["packages/ui/src/index.ts", "packages/ui/src/button.ts", "apps/web/src/main.ts"],
      { "packages/ui/package.json": { name: "@acme/ui", main: "dist/index.js" } },
      ["packages/ui", "apps/web"],
    );
    expect(m.resolve("apps/web/src/main.ts", "@acme/ui")).toEqual(["packages/ui/src/index.ts"]);
    expect(m.resolve("apps/web/src/main.ts", "@acme/ui/button")).toEqual(["packages/ui/src/button.ts"]);
  });
});

describe("JS reachability — entry points", () => {
  it("treats every file under vite_ruby's entrypoints directory as an entry (real-repo FP)", async () => {
    const m = await model(
      ["app/javascript/entrypoints/dashboard.js", "app/javascript/entrypoints/v3app.js", "app/javascript/v3/App.vue"],
      { "config/vite.json": { all: { sourceCodeDir: "app/javascript" } } },
    );
    expect(m.manifestEntries).toEqual([
      { file: "app/javascript/entrypoints/dashboard.js", reason: "vite_ruby entrypoint" },
      { file: "app/javascript/entrypoints/v3app.js", reason: "vite_ruby entrypoint" },
    ]);
  });

  it("reads package.json fields and script paths, mapping build output back to source", async () => {
    const m = await model(
      ["src/index.ts", "src/cli.ts", "src/worker.ts", "ops/report.ts", "src/feature/x.ts", "prisma/seed.ts", "test/setup.ts"],
      {
        "package.json": {
          main: "dist/index.js",
          bin: { tool: "./dist/cli.js" },
          exports: { ".": { import: "./dist/index.js" }, "./worker": "./dist/worker.js" },
          scripts: { report: "tsx ops/report.ts --verbose", build: "tsc -p ." },
          prisma: { seed: 'ts-node --compiler-options {"module":"CommonJS"} prisma/seed.ts' },
          jest: { setupFiles: ["<rootDir>/test/setup.ts"] },
        },
      },
    );
    expect(m.manifestEntries).toEqual([
      { file: "ops/report.ts", reason: 'package.json script "report"' },
      { file: "prisma/seed.ts", reason: "package.json prisma" },
      { file: "src/cli.ts", reason: "package.json bin" },
      { file: "src/index.ts", reason: "package.json exports" },
      { file: "src/index.ts", reason: "package.json main" },
      { file: "src/worker.ts", reason: "package.json exports" },
      { file: "test/setup.ts", reason: "package.json jest" },
    ]);
  });

  it("never takes a declaration file of any module kind for a wildcard export's entry", async () => {
    const m = await model(["src/club.ts", "src/club.d.ts", "src/match.d.cts", "src/pitch.d.mts"], {
      "package.json": { exports: { "./*": { types: "./dist/*.d.mts", import: "./dist/*.mjs" } } },
    });
    expect(m.manifestEntries).toEqual([
      { file: "src/club.ts", reason: "package.json exports" },
      { file: "src/club.ts", reason: "package.json exports" },
    ]);
  });

  it("knows tool and framework conventions, gating directory conventions on the framework", async () => {
    const m = await model([]);
    const none = new Set<string>();
    // Run by a tool: alive, never reported, but no evidence of where the program starts.
    expect(m.entryReason(analysis("vite.config.ts"), "vite.config.ts", none)).toBeNull();
    expect(m.passiveReason?.(analysis("vite.config.ts"), "vite.config.ts", none)).toBe("tool config");
    expect(m.passiveReason?.(analysis("src/Button.stories.tsx"), "src/Button.stories.tsx", none)).toBe("Storybook story");
    expect(m.entryReason(analysis("src/main.ts"), "src/main.ts", none)).toBe("conventional entry file");
    expect(m.entryReason(analysis("src/routes/+page.svelte"), "src/routes/+page.svelte", none)).toBe("SvelteKit route module");
    // `pages/` is only an entry directory under a framework that routes by file.
    expect(m.entryReason(analysis("pages/about.tsx"), "pages/about.tsx", none)).toBeNull();
    expect(m.entryReason(analysis("pages/about.tsx"), "pages/about.tsx", new Set(["nextjs"]))).toBe("Next.js page");
    // A file the router generates a route from is its own route component.
    const page = analysis("src/pages/x.vue", {
      routes: [{ path: "/x", httpMethod: null, kind: "frontend", handler: "x", componentPath: null, calls: [], middleware: [], line: 1 }],
    });
    expect(m.entryReason(page, "src/pages/x.vue", none)).toBe("file-based route");
    expect(m.isAmbient?.("src/env.d.ts")).toBe(true);
  });

  it("resolves path references: globs, <rootDir>, bare siblings", async () => {
    const m = await model(["src/pages/a.vue", "src/pages/nested/b.vue", "jest.setup.ts", "electron/preload.js"]);
    expect(m.resolvePath("src/router.ts", "./pages/*.vue")).toEqual(["src/pages/a.vue"]);
    expect(m.resolvePath("src/router.ts", "./pages/**/*.vue")).toEqual(["src/pages/a.vue", "src/pages/nested/b.vue"]);
    expect(m.resolvePath("jest.config.js", "<rootDir>/jest.setup.ts")).toEqual(["jest.setup.ts"]);
    expect(m.resolvePath("electron/main.js", "preload.js")).toEqual(["electron/preload.js"]);
    // A worker spawned from build output is the source file it was built from.
    const w = await model(["core/src/parse-worker.ts", "cli/src/ingest.ts"]);
    expect(w.resolvePath("cli/src/ingest.ts", "../../core/dist/parse-worker.js")).toEqual(["core/src/parse-worker.ts"]);
  });

  it("matches template tags to component files by normalized name", async () => {
    const m = await model(["src/components/PlayerCard.vue", "src/widgets/date-picker/index.vue", "src/util.ts"]);
    expect(m.resolveTag?.("src/App.vue", "PlayerCard")).toEqual(["src/components/PlayerCard.vue"]);
    expect(m.resolveTag?.("src/App.vue", "player-card")).toEqual(["src/components/PlayerCard.vue"]);
    expect(m.resolveTag?.("src/App.vue", "DatePicker")).toEqual(["src/widgets/date-picker/index.vue"]);
    expect(m.resolveTag?.("src/App.vue", "Util")).toEqual([]);
  });
});

describe("JS reachability — tool-loaded files named by convention or config", () => {
  it("keeps Histoire stories and their setup alive without anchoring them", async () => {
    const m = await model([]);
    const none = new Set<string>();
    expect(m.passiveReason?.(analysis("src/Button.story.vue"), "src/Button.story.vue", none)).toBe("Histoire story");
    expect(m.passiveReason?.(analysis("app/javascript/histoire.setup.ts"), "app/javascript/histoire.setup.ts", none)).toBe("Histoire setup");
  });

  it("keeps the config files Ember's build loads by name alive, under Ember only (real-repo FP)", async () => {
    const m = await model([]);
    const passive = (path: string, frameworks: string[]) =>
      m.passiveReason?.(analysis(path, { imports: [], exports: [{ name: "default" }] as never }), path, new Set(frameworks), () => undefined);
    for (const p of ["config/environment.js", "web/config/targets.js", "ember-cli-build.js"]) {
      expect(passive(p, ["ember"]), p).toBe("Ember build config");
      expect(passive(p, ["react"]), p).toBeNull();
    }
    expect(passive("app/config/garage.js", ["ember"])).toBeNull();
  });

  it("anchors the locale files @nuxtjs/i18n loads from langDir (real-repo FP)", async () => {
    const m = await model(
      ["frontend/app/lang/locales/en-US.ts", "frontend/app/lang/locales/da-DK.ts", "frontend/app/lang/locales/unused.ts", "frontend/app/other/en-US.ts"],
      {
        "frontend/nuxt.config.ts": `export default defineNuxtConfig({ i18n: {
          locales: [{ code: "en-US", file: "en-US.ts" }, { code: "da-DK", file: "da-DK.ts" }],
          langDir: "./../app/lang/locales",
        } });`,
      },
      ["frontend"],
    );
    expect(m.manifestEntries).toEqual([
      { file: "frontend/app/lang/locales/da-DK.ts", reason: "nuxt.config.ts i18n locale" },
      { file: "frontend/app/lang/locales/en-US.ts", reason: "nuxt.config.ts i18n locale" },
    ]);
  });
});

describe("globToRegExp", () => {
  it("spans directories only with **, alternates braces", () => {
    expect(globToRegExp("src/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/x/a.ts")).toBe(false);
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/x/y/a.ts")).toBe(true);
    expect(globToRegExp("src/*.{vue,ts}").test("src/a.vue")).toBe(true);
    expect(globToRegExp("src/*.{vue,ts}").test("src/a.js")).toBe(false);
  });
});

describe("JS reachability — tool-run folders, generators and output subpaths", () => {
  it("treats folders named for migrations or seeds as tool-loaded, but not look-alikes", async () => {
    const m = await model([]);
    const passive = (p: string) => m.passiveReason?.(analysis(p, { imports: [{ source: "x" }] as never, exports: [{ name: "a" }] as never }), p, new Set(), () => undefined);
    for (const p of ["src/migrations/1.ts", "src/data-migrations/1.ts", "src/typeorm_migrations/1.ts", "src/migration-scripts/1.ts", "src/db/migrate/1.ts", "db/seeds/a.ts"]) {
      expect(passive(p), p).not.toBeNull();
    }
    for (const p of ["src/migration.ts", "src/migrationsHelper.ts", "src/premigrations/1.ts", "src/migrate/feature.ts", "src/seed-data/x.ts"]) expect(passive(p), p).toBeNull();
  });

  it("treats a code generator's configured outputs as generated and its config as a tool config", async () => {
    const m = await model(["src/gql/types.ts", "src/gql/preset/a.ts", "src/gen/out.ts", "src/other.ts", "codegen.ts"], {
      "codegen.yml": "schema: x\ngenerates:\n  src/gql/types.ts:\n    plugins: [typescript]\n  src/gql/preset/:\n    preset: client\n",
    });
    const passive = (p: string) => m.passiveReason?.(analysis(p, { imports: [{ source: "x" }] as never, exports: [{ name: "a" }] as never }), p, new Set(), () => undefined);
    expect(passive("src/gql/types.ts")).not.toBeNull();
    expect(passive("src/gql/preset/a.ts")).not.toBeNull();
    expect(passive("src/other.ts")).toBeNull();
    expect(passive("codegen.ts")).not.toBeNull();
    const ts = await model(["src/gen/out.ts"], { "codegen.ts": "export default { generates: { 'src/gen/out.ts': { plugins: ['typescript'] } } };" });
    expect(ts.passiveReason?.(analysis("src/gen/out.ts", { imports: [{ source: "x" }] as never, exports: [{ name: "a" }] as never }), "src/gen/out.ts", new Set(), () => undefined)).not.toBeNull();
  });

  it("maps a workspace package's output-folder subpath back to its source", async () => {
    const m = await model(["packages/web/src/widget.ts", "packages/web/src/routers/app.ts"], {
      "package.json": { name: "root", workspaces: ["packages/*"] },
      "packages/web/package.json": { name: "@club/web" },
      "packages/web/tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["src/*"] }, "outDir": "dist", "declarationDir": "types/server" } }',
    }, ["packages/web"]);
    expect(m.resolve("app/main.ts", "@club/web/dist/widget")).toEqual(["packages/web/src/widget.ts"]);
    expect(m.resolve("app/main.ts", "@club/web/types/server/routers/app")).toEqual(["packages/web/src/routers/app.ts"]);
  });
});

describe("JS reachability — Lightning and Aura bundles", () => {
  const sfdx = { "sfdx-project.json": { packageDirectories: [{ path: "force-app" }] } };
  const lwc = "force-app/main/default/lwc/clubList/clubList.js";
  const aura = "force-app/main/default/aura/clubBoard/clubBoardController.js";
  const passive = (m: Awaited<ReturnType<typeof model>>, p: string) => m.passiveReason?.(analysis(p, { imports: [{}], exports: [{}] } as never), p, new Set());

  it("keeps a bundle's main file alive (passive, not an entry) inside an SFDX project", async () => {
    const m = await model([lwc, aura], sfdx);
    expect(passive(m, lwc)).toMatch(/Lightning web component/);
    expect(passive(m, aura)).toMatch(/Aura bundle/);
    expect(m.entryReason?.(analysis(lwc), lwc, new Set())).toBeNull();
  });

  it("names Helper and Renderer too, and leaves a stray file of the folder to the import graph", async () => {
    const base = "force-app/main/default/";
    const m = await model([], sfdx);
    expect(passive(m, `${base}aura/clubBoard/clubBoardHelper.js`)).toMatch(/Aura/);
    expect(passive(m, `${base}aura/clubBoard/clubBoardRenderer.js`)).toMatch(/Aura/);
    expect(passive(m, `${base}lwc/clubList/formatClub.js`)).toBeNull();
    expect(passive(m, `${base}aura/clubBoard/stray.js`)).toBeNull();
  });

  it("does not apply outside an SFDX project, nor outside its package directories", async () => {
    const plain = await model(["src/lwc/clubList/clubList.js"]);
    expect(passive(plain, "src/lwc/clubList/clubList.js")).toBeNull();
    const m = await model([], sfdx);
    expect(passive(m, "unpackaged/lwc/clubList/clubList.js")).toBeNull();
  });

  it("finds sfdx-project.json at a sub-project root", async () => {
    const m = await model([], { "apps/sf/sfdx-project.json": { packageDirectories: [{ path: "force-app" }] } }, ["apps/sf"]);
    expect(passive(m, "apps/sf/force-app/main/default/lwc/clubList/clubList.js")).toMatch(/Lightning/);
    expect(passive(m, "src/lwc/clubList/clubList.js")).toBeNull();
  });
});

describe("JS reachability — own-file uses", () => {
  it("blanks comments for the own-file scan and keeps code, strings and a URL's slashes", async () => {
    const out = blankJsComments(
      ["/** Use `transferFee`. */", "// transferFee again", "const url = `https://x/${transferFee}`; // tail", "const k = 'transferFee';", "const o = \"http://x\" + kickoff;"].join("\n"),
    );
    const lines = out.split("\n");
    expect(lines[0]!.trim()).toBe("");
    expect(lines[1]!.trim()).toBe("");
    expect(lines[2]).toContain("${transferFee}");
    expect(lines[2]).not.toContain("tail");
    expect(lines[3]).toContain("'transferFee'");
    expect(lines[4]).toContain("kickoff");
    expect(out.length).toBe(
      ["/** Use `transferFee`. */", "// transferFee again", "const url = `https://x/${transferFee}`; // tail", "const k = 'transferFee';", "const o = \"http://x\" + kickoff;"].join("\n").length,
    );
  });

  it("keeps code after a `//` inside a regex literal or a template line", async () => {
    const out = blankJsComments(["const re = /\\/\\//; const q = Player;", "const t = `a", "Visit http://club.example/${Match}`;", "const z = 1; // Referee"].join("\n"));
    const lines = out.split("\n");
    expect(lines[0]).toContain("Player");
    expect(lines[2]).toContain("${Match}");
    expect(lines[3]).not.toContain("Referee");
  });

  it("is the model's own-file scan: a comment naming an export is no use, a real use is", async () => {
    const m = await model(["src/club.ts"]);
    const source = ["/** Use `transferFee`. */", "export function transferFee() {}", "export function kickoff() {}", "kickoff();"].join("\n");
    expect([...m.ownFileUses!(source, ["transferFee", "kickoff"], new Set([2, 3]))]).toEqual(["kickoff"]);
  });
});
