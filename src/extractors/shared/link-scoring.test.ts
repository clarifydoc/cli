import { describe, it, expect } from "vitest";
import "../registry.js"; // side effect: registers external-module prefixes
import { isExternalPackage, buildFilePathMap, resolveTarget } from "./link-scoring.js";
import { ALL_EXTERNAL_MODULE_PREFIXES } from "../registry.js";

describe("isExternalPackage", () => {
  it("answers as a scan over every registered prefix does", () => {
    const scan = (source: string) =>
      ALL_EXTERNAL_MODULE_PREFIXES.some((p) => (/[./\\:]$/.test(p) ? source.startsWith(p) : source === p || source.startsWith(p + ".") || source.startsWith(p + "/")));
    const sources = [
      ...ALL_EXTERNAL_MODULE_PREFIXES.flatMap((p) => [p, `${p}x`, `${p}.Club`, `${p}/club`, `${p}::Club`, `${p}\\Club`, p.slice(0, -1), `x${p}`]),
      "", ".", "/", "./club", "../garage/car", "@league/clubs", "league.clubs.Club", "github.com/league/clubs", "Garage::Car", "App\\Garage\\Car",
    ];
    for (const s of sources) expect(isExternalPackage(s), s).toBe(scan(s));
  });

  it("matches delimiter-suffixed prefixes literally (java., std::, Illuminate\\)", () => {
    expect(isExternalPackage("java.util.List")).toBe(true);
    expect(isExternalPackage("javax.servlet.http.HttpServlet")).toBe(true);
    expect(isExternalPackage("std::collections::HashMap")).toBe(true);
    expect(isExternalPackage("Illuminate\\Support\\Str")).toBe(true);
    expect(isExternalPackage("net/http")).toBe(true);
    expect(isExternalPackage("Microsoft.EntityFrameworkCore")).toBe(true);
  });

  it("matches Delphi unit-scope namespaces and classic RTL units", () => {
    expect(isExternalPackage("System.SysUtils")).toBe(true);
    expect(isExternalPackage("FMX.Forms")).toBe(true);
    expect(isExternalPackage("Vcl.Controls")).toBe(true);
    expect(isExternalPackage("FireDAC.Comp.Client")).toBe(true);
    expect(isExternalPackage("Windows")).toBe(true);
    expect(isExternalPackage("wintypes")).toBe(true);
    expect(isExternalPackage("IdHTTP")).toBe(true);
  });

  it("keeps bare-root semantics: a root matches itself and dotted/slashed children only", () => {
    expect(isExternalPackage("System")).toBe(true);
    // A project unit that merely STARTS with a root name is not external.
    expect(isExternalPackage("SystemHelpers")).toBe(false);
    expect(isExternalPackage("FormsBuilder")).toBe(false);
    expect(isExternalPackage("PlayerService")).toBe(false);
    expect(isExternalPackage("UMainForm")).toBe(false);
  });
});

describe("resolveTarget — bare-name proximity", () => {
  const analyses = [
    { filePath: "calmira/SRC/DESK.PAS" },
    { filePath: "calmira/SRC/PROGRESS.PAS" },
    { filePath: "lzw/lzw_compress/Progress.pas" },
    { filePath: "proj-a/Unit1.pas" },
    { filePath: "proj-b/Unit1.pas" },
    { filePath: "proj-b/main.dpr" },
  ] as any[];
  const map = buildFilePathMap(analyses);

  it("picks the same-project file over another project's same-named unit", () => {
    expect(resolveTarget("Progress", "calmira/SRC/DESK.PAS", map)).toBe("calmira/SRC/PROGRESS.PAS");
    expect(resolveTarget("Progress", "lzw/lzw_compress/other.pas", map)).toBe("lzw/lzw_compress/Progress.pas");
  });

  it("matches basenames case-insensitively (Pascal is)", () => {
    expect(resolveTarget("progress", "calmira/SRC/DESK.PAS", map)).toBe("calmira/SRC/PROGRESS.PAS");
  });

  it("disambiguates IDE-default names per project", () => {
    expect(resolveTarget("Unit1", "proj-b/main.dpr", map)).toBe("proj-b/Unit1.pas");
    expect(resolveTarget("Unit1", "proj-a/app.dpr", map)).toBe("proj-a/Unit1.pas");
  });
});

describe("resolveTarget — one answer per importing file, whichever file asks first", () => {
  const files = (...paths: string[]) => paths.map((filePath) => ({ filePath })) as any[];
  /** Each `[importer, import, target]` asked in this order and in the reverse one, on a fresh map each time. */
  const inBothOrders = (paths: string[], asked: [string, string, string | null][]) => {
    for (const order of [asked, [...asked].reverse()]) {
      const map = buildFilePathMap(files(...paths));
      expect(order.map(([from, source]) => [from, source, resolveTarget(source, from, map)])).toEqual(order);
    }
  };

  it("gives two neighbours each the module of its own folder", () => {
    inBothOrders(["desk/home.lua", "desk/away.lua", "desk/home/contract.lua", "desk/away/contract.lua"], [
      ["desk/home.lua", "contract", "desk/home/contract.lua"],
      ["desk/away.lua", "contract", "desk/away/contract.lua"],
    ]);
  });

  it.each([".ts", ".lua", ".hs", ".pas", ".pm", ".rb"])("takes the file beside the importer before one in a folder named after it (%s)", (ext) => {
    const at = (path: string) => `src/${path}${ext}`;
    inBothOrders([at("match/kit"), at("kit"), at("match"), at("Match"), at("away")], [
      [at("match"), "kit", at("kit")],
      [at("Match"), "kit", at("kit")],
      [at("away"), "kit", at("kit")],
    ]);
  });

  it("gives the importer itself for an import of its own name, its neighbours the first file of it", () => {
    inBothOrders(["bay/barrier.cc", "bay/barrier.h", "bay/garage.cc"], [
      ["bay/barrier.h", "barrier", "bay/barrier.h"],
      ["bay/garage.cc", "barrier", "bay/barrier.cc"],
    ]);
  });

  it("takes the file beside the importer, not one in a folder that starts with the same letters", () => {
    inBothOrders(["desk/super/kickoff.rb", "desk/kickoff.rb", "desk/supporter.rb", "desk/league.rb"], [
      ["desk/supporter.rb", "kickoff", "desk/kickoff.rb"],
      ["desk/league.rb", "kickoff", "desk/kickoff.rb"],
    ]);
  });

  it("answers alike for neighbours with no folder of their own", () => {
    inBothOrders(["desk/away/contract.rs", "desk/home/contract.rs"], [
      ["desk/hotel.rs", "contract", "desk/away/contract.rs"],
      ["desk/ball.rs", "contract", "desk/away/contract.rs"],
    ]);
  });

  it("takes the folders a dotted import spells, not the importer's own", () => {
    inBothOrders(["league/cup/rules.ex", "league/kick-off/rules.ex", "league/match/rules.ex", "league/rules.ex"], [
      ["league/match.ex", "League.Cup.Rules", "league/cup/rules.ex"],
      ["league/cup.ex", "League.KickOff.Rules", "league/kick-off/rules.ex"],
      ["league/match.ex", "League.Match.Rules", "league/match/rules.ex"],
      ["league/cup.ex", "League.Match.Rules", "league/match/rules.ex"],
      ["league/match.ex", "League.Rules", "league/rules.ex"],
    ]);
    inBothOrders(["league/match/transfer.ex", "league/transfer/transfer.ex"], [
      ["league/match.ex", "League.Transfer", "league/transfer/transfer.ex"],
      ["league/cup.ex", "League.Transfer", "league/transfer/transfer.ex"],
    ]);
  });

  it.each([".ex", ".cs", ".kt", ".hs", ".swift", ".scala"])("takes the file whose folders a dotted import spells before a nearer one that spells none (%s)", (ext) => {
    const at = (path: string) => `league/${path}${ext}`;
    inBothOrders([at("rules"), at("domain/cup/rules"), at("match"), at("away")], [
      [at("match"), "League.Cup.Rules", at("domain/cup/rules")],
      [at("rules"), "League.Cup.Rules", at("domain/cup/rules")],
      [at("away"), "League.Rules", at("rules")],
    ]);
  });

  it("answers by the importer's extension where two languages share a directory", () => {
    inBothOrders(["desk/kit/Badge.qml", "desk/page.html", "desk/Page.qml"], [
      ["desk/page.html", "kit/Badge.qml", null],
      ["desk/Page.qml", "kit/Badge.qml", "desk/kit/Badge.qml"],
    ]);
  });

  it("keeps one answer per directory for a relative import, an exact path and a barrel", () => {
    inBothOrders(["desk/home.ts", "desk/away.ts", "desk/contract.ts", "desk/home/contract.ts", "desk/away/contract.ts", "desk/kit/index.ts"], [
      ["desk/home.ts", "./contract", "desk/contract.ts"],
      ["desk/away.ts", "./contract", "desk/contract.ts"],
      ["desk/home.ts", "desk/contract", "desk/contract.ts"],
      ["desk/away.ts", "desk/contract", "desk/contract.ts"],
      ["desk/home.ts", "./kit", "desk/kit/index.ts"],
      ["desk/away.ts", "./kit", "desk/kit/index.ts"],
    ]);
  });
});

describe("resolveTarget — a module the importer declares below itself", () => {
  const loads = (source: string, ...specifiers: string[]) => ({ source, specifiers, isDefault: false, isNamespace: false, isType: false });
  const files = (declared: Record<string, ReturnType<typeof loads>[]>, ...paths: string[]) =>
    [...Object.keys(declared), ...paths].map((filePath) => ({ filePath, language: "rust", imports: declared[filePath] ?? [] })) as any[];

  it("is the file of its own folder, before the one beside it", () => {
    const map = buildFilePathMap(files({ "desk/home.rs": [loads("self", "contract")], "desk/away.rs": [loads("self", "contract")] },
      "desk/contract.rs", "desk/away/contract/mod.rs", "desk/home/a/contract.rs", "desk/home/contract.rs"));
    expect(resolveTarget("contract", "desk/home.rs", map)).toBe("desk/home/contract.rs");
    expect(resolveTarget("contract", "desk/away.rs", map)).toBe("desk/away/contract/mod.rs");
  });

  it("is not the file of the importer's folder when the importer only sees the name through its parent", () => {
    const map = buildFilePathMap(files({ "desk/home.rs": [loads("super"), loads("./home/contract.rs", "home_contract")] }, "desk/home/contract.rs", "desk/contract.rs"));
    expect(resolveTarget("contract", "desk/home.rs", map)).toBe("desk/contract.rs");
    expect(resolveTarget("home_contract", "desk/home.rs", map)).toBe("desk/home/contract.rs");
  });

  it("is beside a crate root, never a namesake of a folder", () => {
    const map = buildFilePathMap(files({ "src/lib.rs": [loads("self", "contract")], "src/bin/kit.rs": [loads("self", "badge")] },
      "src/away/contract.rs", "src/contract/mod.rs", "src/bin/badge.rs", "src/badge.rs"));
    expect(resolveTarget("contract", "src/lib.rs", map)).toBe("src/contract/mod.rs");
    expect(resolveTarget("badge", "src/bin/kit.rs", map)).toBe("src/bin/badge.rs");
  });
});

describe("resolveTarget — project scope beats path affinity", () => {
  it("gives each file its own sub-project's namesake where two sub-projects share a directory", () => {
    const analyses = [["app/match.pas", "home"], ["app/cup.pas", "away"], ["lib/kit.pas", "home"], ["old/kit.pas", "away"]]
      .map(([filePath, projectId]) => ({ filePath, projectId })) as any[];
    const map = buildFilePathMap(analyses);
    expect(resolveTarget("kit", "app/match.pas", map)).toBe("lib/kit.pas");
    expect(resolveTarget("kit", "app/cup.pas", map)).toBe("old/kit.pas");
  });

  it("prefers the importer's own sub-project even when another candidate is textually closer", () => {
    const analyses = [
      { filePath: "solution/apps/mailer/main.dpr", projectId: "solution/apps/mailer" },
      { filePath: "solution/apps/mail-common/Progress.pas", projectId: "solution/apps/mail-common" },
      { filePath: "solution/apps/mailer/lib/Progress.pas", projectId: "solution/apps/mailer" },
    ] as any[];
    const map = buildFilePathMap(analyses);
    expect(resolveTarget("Progress", "solution/apps/mailer/main.dpr", map)).toBe(
      "solution/apps/mailer/lib/Progress.pas",
    );
  });
});

describe("resolveTarget — language-family fence", () => {
  it("never resolves a Pascal uses-import to a doc-stub .js of the same name", () => {
    const analyses = [
      { filePath: "app/ServerModule.pas", projectId: "app" },
      { filePath: "docs/toc/u_urlOpen.js", projectId: "root" },
    ] as any[];
    const map = buildFilePathMap(analyses);
    expect(resolveTarget("u_urlOpen", "app/ServerModule.pas", map)).toBeNull();
  });

  it("still resolves within the family across extensions (js importer → ts file)", () => {
    const analyses = [
      { filePath: "web/src/services/playerService.ts", projectId: "web" },
      { filePath: "web/src/page.js", projectId: "web" },
    ] as any[];
    const map = buildFilePathMap(analyses);
    expect(resolveTarget("playerService", "web/src/page.js", map)).toBe("web/src/services/playerService.ts");
  });
});

describe("resolveTarget — relative imports stay in the importer's family", () => {
  it("never resolves `./Car` from a Python file to a C# `Car.cs`", () => {
    const map = buildFilePathMap([{ filePath: "garage/Car.cs" }, { filePath: "garage/main.py" }] as any[]);
    expect(resolveTarget("./Car", "garage/main.py", map)).toBeNull();
  });

  it("picks the importer's own family when both files exist", () => {
    // `Car.ts` outranks `Car.py` for the extension-less key; a Python importer still means `Car.py`.
    const map = buildFilePathMap([{ filePath: "garage/Car.ts" }, { filePath: "garage/Car.py" }, { filePath: "garage/main.py" }, { filePath: "garage/main.ts" }] as any[]);
    expect(resolveTarget("./Car", "garage/main.py", map)).toBe("garage/Car.py");
    expect(resolveTarget("./Car", "garage/main.ts", map)).toBe("garage/Car.ts");
  });

  it("still takes a file the import names with its extension, whatever its language", () => {
    const map = buildFilePathMap([{ filePath: "garage/car.scss" }, { filePath: "garage/Car.tsx" }] as any[]);
    expect(resolveTarget("./car.scss", "garage/Car.tsx", map)).toBe("garage/car.scss");
  });
});

describe("resolveTarget — Python relative modules", () => {
  const map = buildFilePathMap([
    { filePath: "pkg/cli.py" },
    { filePath: "pkg/graph.py" },
    { filePath: "pkg/tools/build.py" },
    { filePath: "pkg/tools/__init__.py" },
    { filePath: "pkg/utils/text.py" },
    { filePath: "web/src/page.ts" },
    { filePath: "web/src/api.ts" },
  ] as any[]);

  it("reads leading dots as packages, not as a file name", () => {
    // `.graph` used to be joined as a file literally named `.graph`.
    expect(resolveTarget(".graph", "pkg/cli.py", map)).toBe("pkg/graph.py");
    expect(resolveTarget("..graph", "pkg/tools/build.py", map)).toBe("pkg/graph.py");
    expect(resolveTarget("..utils.text", "pkg/tools/build.py", map)).toBe("pkg/utils/text.py");
  });

  it("resolves a bare package dot to its __init__", () => {
    expect(resolveTarget(".", "pkg/tools/build.py", map)).toBe("pkg/tools/__init__.py");
  });

  it("leaves path-form relative specifiers alone", () => {
    expect(resolveTarget("./api", "web/src/page.ts", map)).toBe("web/src/api.ts");
  });

  it("keeps a discovered leading-dot basename as written (shell .bashrc)", () => {
    const shell = buildFilePathMap([
      { filePath: "scripts/deploy.sh" },
      { filePath: ".bashrc" },
      { filePath: "pkg/graph.py" },
    ] as any[]);
    expect(resolveTarget(".bashrc", "scripts/deploy.sh", shell)).toBe(".bashrc");
    // Without a namesake file in the map, `.graph` is still a relative module.
    expect(resolveTarget(".graph", "pkg/cli.py", map)).toBe("pkg/graph.py");
  });
});

describe("resolveTarget — Python dotted modules", () => {
  const map = buildFilePathMap([
    { filePath: "src/league/__init__.py" },
    { filePath: "src/league/models.py" },
    { filePath: "src/cups/reports.py" },
  ] as any[]);

  it("never takes a package's module for a project file named like its last segment", () => {
    expect(resolveTarget("cloudvendor.ai.docs.models", "src/cups/reports.py", map)).toBeNull();
  });

  it("finds the module whose directories spell the whole path, under any source root", () => {
    expect(resolveTarget("league.models", "src/cups/reports.py", map)).toBe("src/league/models.py");
  });
});

describe("resolveTarget — a file path written without ./", () => {
  const map = buildFilePathMap([
    { filePath: "site/index.php", language: "php" },
    { filePath: "site/inc/db.php", language: "php" },
    { filePath: "site/inc/header.php", language: "php" },
    { filePath: "other/inc/db.php", language: "php" },
    { filePath: "tools/lib/common.sh", language: "bash" },
  ] as any);

  it("tries the project root, then beside the importer, then a unique path suffix", () => {
    // `require 'tools/lib/common.sh'` run from the repository root.
    expect(resolveTarget("tools/lib/common.sh", "tools/build.sh", map)).toBe("tools/lib/common.sh");
    // `include 'inc/header.php'` from the site's own front controller.
    expect(resolveTarget("inc/header.php", "site/index.php", map)).toBe("site/inc/header.php");
    // `require_once 'inc/header.php'` from a file inside inc/ — the include
    // path is the site's, not the includer's directory; one file ends so.
    expect(resolveTarget("inc/header.php", "site/inc/db.php", map)).toBe("site/inc/header.php");
  });

  it("refuses a suffix two files share", () => {
    expect(resolveTarget("inc/db.php", "site/admin/page.php", map)).toBeNull();
  });
});

describe("resolveTarget — an include written with its extension", () => {
  const map = buildFilePathMap([
    { filePath: "src/app/main.c", language: "c" },
    { filePath: "src/league/club.h", language: "c" },
    { filePath: "src/league/club.c", language: "c" },
    { filePath: "vendor/league/match.h", language: "c" },
    { filePath: "src/league/match.h", language: "c" },
    { filePath: "src/league/match.c", language: "c" },
  ] as any);

  it("names the header, never the body file of the same stem", () => {
    expect(resolveTarget("league/club.h", "src/app/main.c", map)).toBe("src/league/club.h");
  });

  it("still refuses a header two directories spell the same way", () => {
    expect(resolveTarget("league/match.h", "src/app/main.c", map)).toBeNull();
  });
});

describe("buildFilePathMap — platform files", () => {
  const map = buildFilePathMap([
    { filePath: "src/Button.ios.tsx", language: "typescript" },
    { filePath: "src/Button.android.tsx", language: "typescript" },
    { filePath: "src/track.native.ts", language: "typescript" },
    { filePath: "src/track.ts", language: "typescript" },
    { filePath: "src/App.tsx", language: "typescript" },
  ] as any);

  it("answers the plain name with a platform file only when no plain file exists", () => {
    expect(resolveTarget("./Button", "src/App.tsx", map)).toBe("src/Button.ios.tsx");
    expect(resolveTarget("./track", "src/App.tsx", map)).toBe("src/track.ts");
  });
});

describe("resolveTarget — a dotted name resolves by its package", () => {
  const base = "server/src/main/java/com/example/league";
  const analyses = [
    { filePath: `${base}/model/Kit.kt` },
    { filePath: `${base}/persistent/tables/Kit.java` },
    { filePath: `${base}/mobile/model/Kit.kt` },
    { filePath: `${base}/rules/Timing.kt` },
    { filePath: `${base}/app/KitService.kt` },
    { filePath: "flat/src/Garage.java" },
  ] as any[];
  const map = buildFilePathMap(analyses);
  const importer = `${base}/app/KitService.kt`;

  it("never takes a same-named class of another package for the imported one", () => {
    expect(resolveTarget("com.example.league.model.Kit", importer, map)).toBe(`${base}/model/Kit.kt`);
    expect(resolveTarget("com.example.league.mobile.model.Kit", importer, map)).toBe(`${base}/mobile/model/Kit.kt`);
  });

  it("names no file for a type its package declares in a file named otherwise", () => {
    expect(resolveTarget("com.example.league.rules.Kit", importer, map)).toBeNull();
  });

  it("reads a directory named with dots as several package segments", () => {
    const m = buildFilePathMap([{ filePath: "src/League.Services/Fixtures.cs" }, { filePath: "src/League.Api/Services/Clubs.cs" }, { filePath: "src/League.Models/Fixtures.cs" }] as any[]);
    expect(resolveTarget("League.Services.Fixtures", "src/League.Api/Services/Clubs.cs", m)).toBe("src/League.Services/Fixtures.cs");
  });

  it("takes the file named as written over one differing only in case, though no directory spells the package", () => {
    const m = buildFilePathMap([
      { filePath: "server/model/cups/TrophyCabinet.kt" },
      { filePath: "server/persistent/tables/Trophycabinet.java" },
      { filePath: "server/handlers/Clubs.kt" },
    ] as any[]);
    expect(resolveTarget("com.example.league.handlers.TrophyCabinet", "server/handlers/Clubs.kt", m)).toBe("server/model/cups/TrophyCabinet.kt");
  });

  it("keeps the leaf-name match where the package spells no directory", () => {
    expect(resolveTarget("com.example.motors.Garage", "flat/src/Main.java", map)).toBe("flat/src/Garage.java");
  });
});

describe("resolveTarget — a dotted module that is a package directory", () => {
  const analyses = [
    { filePath: "core/src/league/core/generation/__init__.py" },
    { filePath: "core/src/league/core/pipeline/phases/generation.py" },
    { filePath: "server/src/league/server/jobs.py" },
  ] as any[];
  const map = buildFilePathMap(analyses);

  it("takes the package's entry file over a module of that name in another package", () => {
    expect(resolveTarget("league.core.generation", "server/src/league/server/jobs.py", map)).toBe("core/src/league/core/generation/__init__.py");
    expect(resolveTarget("league.core.pipeline.phases.generation", "server/src/league/server/jobs.py", map)).toBe("core/src/league/core/pipeline/phases/generation.py");
  });
});

describe("resolveTarget — an alias with no name, no config maps it", () => {
  it("`@/lib/helper` is the one file ending lib/helper; never a namesake elsewhere; two such files are refused", () => {
    const mk = (paths: string[]) => buildFilePathMap(paths.map((p) => ({ filePath: p }) as any));
    const one = mk(["src/lib/helper.ts", "src/other/helper.ts", "src/d.ts"]);
    expect(resolveTarget("@/lib/helper", "src/d.ts", one)).toBe("src/lib/helper.ts");
    expect(resolveTarget("~/lib/helper.ts", "src/d.ts", one)).toBe("src/lib/helper.ts");
    expect(resolveTarget("@/missing/helper", "src/d.ts", one)).toBeNull();
    const two = mk(["a/src/lib/helper.ts", "b/src/lib/helper.ts", "a/src/d.ts"]);
    expect(resolveTarget("@/lib/helper", "a/src/d.ts", two)).toBeNull();
  });
});
