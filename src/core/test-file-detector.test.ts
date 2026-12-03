import { describe, it, expect } from "vitest";
import { inFixtureFolder, isTestFile, isTestOrStory, isTestSupport, pathRole, testSubjectStem } from "./test-file-detector.js";

/**
 * Guards the test-file detector that keeps unit/integration/e2e specs out of
 * route extraction. The regression that motivated it: Cypress `*_spec.js`
 * files under `cypress/` were being mined for `cy.get('selector')` calls and
 * reported as inbound GET routes.
 */

describe("isTestFile — generic (language-agnostic) conventions", () => {
  it.each([
    "src/__tests__/foo.ts",
    "src/__mocks__/foo.ts",
    "test/helpers.js",
    "tests/helpers.js",
    "spec/models/player.rb",
    "specs/player.rb",
    "frontend/cypress/integration/login.js",
    "e2e/checkout.ts",
    "src/players.test.ts",
    "src/players.spec.js",
  ])("flags %s", (p) => {
    expect(isTestFile(p)).toBe(true);
  });

  it("matches Windows-style backslash paths", () => {
    expect(isTestFile("dsps-web\\cypress\\integration\\adhoc\\foo_spec.js")).toBe(true);
  });

  it.each([
    "src/routes/players.ts",
    "src/latest/index.ts", // "latest" must not look like "test"
    "src/contest/page.ts", // "contest" must not look like "test"
    "src/test-utils/render.ts", // helper dir, not a `test/` segment
    "src/integration/payment-gateway.ts", // real code, not under cypress/e2e
    "app/controllers/players_controller.rb",
  ])("does not flag %s", (p) => {
    expect(isTestFile(p)).toBe(false);
  });
});

describe("isTestFile — the original Cypress regression", () => {
  const cypressSpec =
    "dsps-web/cypress/integration/adhoc/createTrainingCaseForSupportPerson_spec.js";

  it("flags the Cypress spec for JavaScript", () => {
    expect(isTestFile(cypressSpec, "javascript")).toBe(true);
  });

  it("flags it even without a language (matched by cypress/ + _spec generics)", () => {
    expect(isTestFile(cypressSpec)).toBe(true);
  });
});

describe("isTestFile — per-language filename conventions", () => {
  it.each([
    ["main_test.go", "go"],
    ["handlers/server_test.go", "go"],
    ["tests_test.go", "go"],
    ["pkg/foo.cy.ts", "typescript"],
    ["src/club.typecheck.ts", "typescript"],
    ["src/club.test-d.ts", "typescript"],
    ["src/login-spec.tsx", "typescript"],
    ["src/login_spec.js", "javascript"],
    ["src/components/ClubCard.story.vue", "typescript"],
    ["src/components/ClubCard.stories.tsx", "typescript"],
    ["src/components/ClubCard.stories.js", "javascript"],
    ["api/test_views.py", "python"],
    ["api/views_test.py", "python"],
    ["api/conftest.py", "python"],
    ["load/locustfile.py", "python"],
    ["load/locustfiles/garage_load.py", "python"],
    ["src/main/PlayerServiceTest.java", "java"],
    ["src/main/PlayerServiceIT.java", "java"],
    ["src/main/PlayerServiceTest.kt", "kotlin"],
    ["Controllers/PlayersControllerTests.cs", "csharp"],
    ["app/models/player_spec.rb", "ruby"],
    ["app/models/player_test.rb", "ruby"],
    ["src/PlayerControllerTest.php", "php"],
    ["t/basic.t", "perl"],
  ] as const)("flags %s for %s", (p, lang) => {
    expect(isTestFile(p, lang)).toBe(true);
  });

  it.each([
    ["main.go", "go"],
    ["src/views.py", "python"], // "test_" only matches as a filename prefix
    ["src/PlayerService.java", "java"],
    // Maven/Gradle production sources: a controller named `…Test` there is served.
    ["backend/src/main/java/com/example/league/ControllerHealthTest.java", "java"],
    ["src/main/kotlin/com/example/league/ControllerHealthTest.kt", "kotlin"],
    ["Controllers/PlayersController.cs", "csharp"],
    ["app/models/player.rb", "ruby"],
    ["src/PlayerController.php", "php"],
  ] as const)("does not flag %s for %s", (p, lang) => {
    expect(isTestFile(p, lang)).toBe(false);
  });

  it("does not apply Go's _test.go pattern to a TypeScript file", () => {
    // A language's patterns only apply when that language is passed.
    expect(isTestFile("foo_test.go", "typescript")).toBe(false);
  });
});

describe("isTestFile — a .NET test project", () => {
  it("treats a file anywhere in a *.Test / *.Tests project as a test, not one merely named Test-something", async () => {
    await import("../extractors/registry.js").then((r) => r.ensureLanguagesLoaded(["csharp"]));
    expect(isTestFile("src/League.Core.Test/Datastore/Migration/238_kitsFixture.cs", "csharp")).toBe(true);
    expect(isTestFile("src/League.Api.IntegrationTests/ClubsFixture.cs", "csharp")).toBe(true);
    expect(isTestFile("src/League.Core/Testing/KitService.cs", "csharp")).toBe(false);
  });
});

describe("testSubjectStem", () => {
  it("reads the subject's stem off each language's test naming", () => {
    expect(testSubjectStem("pkg/league/club_test.go", "go")).toBe("club");
    expect(testSubjectStem("tests/test_club.py", "python")).toBe("club");
    expect(testSubjectStem("tests/club_test.py", "python")).toBe("club");
    expect(testSubjectStem("src/test/java/com/example/GarageTest.java", "java")).toBe("Garage");
    expect(testSubjectStem("src/test/java/com/example/GarageIT.java", "java")).toBe("Garage");
    expect(testSubjectStem("spec/models/club_spec.rb", "ruby")).toBe("club");
    expect(testSubjectStem("src/club.service.spec.ts", "typescript")).toBe("club.service");
    expect(testSubjectStem("tests/CarTests.cs", "csharp")).toBe("Car");
    expect(testSubjectStem("tests/garage.rs", "rust")).toBe("garage");
    expect(testSubjectStem("src/club.ts", "typescript")).toBeNull();
  });
});

describe("isTestFile — a folder role holds for a folder, not a route segment or a package", () => {
  it("reads a `test` segment below a file-system routing root as a URL segment", () => {
    for (const p of ["app/test/page.tsx", "web/pages/test/index.tsx", "src/pages/tests.tsx", "src/routes/test/+page.svelte", "server/api/spec/list.ts", "src/routes/test/+page.ts"]) {
      expect(isTestFile(p, "typescript"), p).toBe(false);
      expect(isTestFile(p), p).toBe(false);
    }
    expect(isTestFile("pages/test/index.vue", "typescript")).toBe(false);
  });

  it("keeps the explicit test conventions below a routing root and a test folder above it", () => {
    for (const p of ["app/__tests__/page.test.tsx", "pages/test/club.test.tsx", "src/routes/test/+page.test.ts", "pages/__tests__/helper.ts", "test/pages/club.tsx", "tests/app/club/page.tsx"]) {
      expect(isTestFile(p, "typescript"), p).toBe(true);
    }
    // `app/` is a routing root only for the router's own files; a co-located folder is a folder.
    expect(isTestFile("src/app/test/club.component.ts", "typescript")).toBe(true);
  });

  it("reads a package path below a source root as a package, a test source set as a test", () => {
    expect(isTestFile("src/main/java/com/example/demo/Kick.java", "java")).toBe(false);
    expect(isTestFile("src/main/kotlin/com/example/test/Kick.kt", "kotlin")).toBe(false);
    expect(isTestFile("src/test/java/com/league/KickTest.java", "java")).toBe(true);
    expect(isTestFile("src/test/java/com/league/Kick.java", "java")).toBe(true);
    expect(isTestFile("modules/test/src/main/java/com/league/Kick.java", "java")).toBe(true);
  });
});

describe("isTestFile — Kotlin Gradle test source sets", () => {
  it.each([
    "shared/src/jvmTest/kotlin/league/ClubSpec.kt",
    "shared/src/commonTest/kotlin/league/Fixtures.kt",
    "app/src/androidInstrumentedTest/kotlin/league/GarageSpec.kt",
  ])("flags %s", (p) => {
    expect(isTestFile(p, "kotlin")).toBe(true);
  });

  it("leaves a production source set and a folder merely containing the word alone", () => {
    expect(isTestFile("shared/src/commonMain/kotlin/league/Contest.kt", "kotlin")).toBe(false);
    expect(isTestFile("shared/src/jvmMain/kotlin/league/Match.kt", "kotlin")).toBe(false);
    expect(isTestFile("shared/src/testFixtures/kotlin/league/Club.kt", "kotlin")).toBe(false);
  });
});

describe("isTestFile — Java Gradle and Maven integration source sets", () => {
  it.each([
    "league-api/src/integrationTest/java/com/example/league/KickoffHelper.java",
    "league-api/src/functionalTest/java/com/example/league/Scenarios.java",
    "league-api/src/testIntegration/java/com/example/league/MatchDatabase.java",
    "league-api/src/it/java/com/example/league/ClubFixtures.java",
  ])("flags %s", (p) => {
    expect(isTestFile(p, "java")).toBe(true);
  });

  it("leaves the production source set, a package named like the folder and the fixtures library alone", () => {
    expect(isTestFile("league-api/src/main/java/com/example/league/Kickoff.java", "java")).toBe(false);
    expect(isTestFile("league-api/src/main/java/com/example/it/Kickoff.java", "java")).toBe(false);
    expect(isTestFile("league-api/src/main/java/com/example/integrationTest/Kickoff.java", "java")).toBe(false);
    expect(isTestFile("league-api/src/testFixtures/java/com/example/league/Club.java", "java")).toBe(false);
    expect(isTestFile("league-api/src/integrationTest/resources/club.json", "java")).toBe(false);
  });
});

describe("pathRole: one role per path, folders read inside the repository only", () => {
  it.each([
    ["src/test/java/com/league/KickTest.java", "test"],
    ["pages/test/club.test.tsx", "test"],
    ["app/__tests__/page.test.tsx", "test"],
    ["src/Club.stories.tsx", "story"],
    ["src/Club.story.vue", "story"],
    ["mocks/ClubApi.ts", "double"],
    ["src/main/java/com/league/Referee.java", null],
    ["testdata/clubs.json", "fixture"],
    ["examples/demo-app/src/main/java/com/league/Kick.java", "sample"],
  ] as const)("%s is %s", (path, role) => {
    expect(pathRole(path)).toBe(role);
  });

  it.each([
    "pages/test/index.tsx",
    "app/test/page.tsx",
    "src/main/java/com/example/demo/Kick.java",
    "src/main/java/com/league/mocks/ClubStub.java",
    "src/main/java/com/league/testdata/Clubs.java",
    "src/main/java/com/example/league/test/Kickoff.java",
  ])("%s is no role (a URL or package segment)", (path) => {
    expect(pathRole(path)).toBeNull();
    expect(isTestSupport(path)).toBe(false);
    expect(inFixtureFolder(path)).toBe(false);
  });

  it("reads the folder roles of a repository as test support and fixture folders", () => {
    expect(isTestSupport("mocks/ClubApi.go")).toBe(true);
    expect(isTestSupport("src/test/java/com/league/mock/MockClub.java")).toBe(true);
    expect(inFixtureFolder("tests/fixtures/club.json")).toBe(true);
    expect(isTestOrStory("src/Club.stories.tsx")).toBe(true);
    expect(isTestOrStory("src/Club.tsx")).toBe(false);
  });
});
