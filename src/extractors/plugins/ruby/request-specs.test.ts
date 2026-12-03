import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { fileTestVerdict } from "../../../core/test-functions.js";
import type { FileAnalysis, ProjectAnalysis } from "../../../types/analysis.js";
import { extractRubyTestRequests } from "./request-specs.js";

describe("Ruby test requests", () => {
  it("reads a request spec's requests by path, never a route or a controller spec's action", () => {
    const rows = extractRubyTestRequests(
      [
        "RSpec.describe 'League clubs', type: :request do",
        "  it 'shows' do",
        "    get '/league/clubs'",
        "    expect { post \"/league/clubs/#{club.id}/transfer\", as: :json }.to change(Transfer, :count)",
        "    delete(\"/league/clubs/#{club.id}\")",
        "    get :index",
        "    # get '/commented'",
        "    client.get('/not/a/test/request')",
        "  end",
        "end",
      ],
    );
    expect(rows.map((r) => `${r.name} ${r.target} @${r.line}`)).toEqual([
      "get /league/clubs @3",
      "post /league/clubs/#{club.id}/transfer @4",
      "delete /league/clubs/#{club.id} @5",
    ]);
    // A routes file or a Sinatra app declares routes; nothing there is a request.
    expect(extractRubyTestRequests(["Rails.application.routes.draw do", "  get '/clubs', to: 'clubs#index'", "end"])).toEqual([]);
    expect(extractRubyTestRequests(["describe 'x' do", "  get '/clubs' do", "  end", "end"])).toEqual([]);
  });
});

/** A request spec's request runs the action, and what the action calls (real-repo FP). */
const FILES: Record<string, string> = {
  "Gemfile": `gem "rails"\ngem "rspec-rails"\n`,
  "config/routes.rb": `Rails.application.routes.draw do
  post "/league/clubs/:id/transfer", to: "league/clubs#transfer"
  get "/league/clubs/:id/scouting", to: "league/clubs#scouting"
end
`,
  "app/controllers/league/clubs_controller.rb": `class League::ClubsController < ApplicationController
  def transfer
    TransferLogger.log('transfer')
    head :ok
  end

  def scouting
    ScoutLogger.log('scouting')
    head :ok
  end
end
`,
  "app/services/transfer_logger.rb": `class TransferLogger
  def self.log(event)
    event
  end
end
`,
  "app/services/scout_logger.rb": `class ScoutLogger
  def self.log(event)
    event
  end
end
`,
  "spec/requests/league/clubs_spec.rb": `require 'rails_helper'

RSpec.describe 'League clubs', type: :request do
  let(:club) { create(:club) }

  describe 'POST /league/clubs/:id/transfer' do
    it 'logs the transfer' do
      expect { post "/league/clubs/#{club.id}/transfer", as: :json }.not_to raise_error
    end
  end
end
`,
};

describe("a request spec reaches the action it requests", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-request-specs-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("links the request to the route as a test's", () => {
    const links = (summary.apiRouteLinks ?? []).filter((l) => l.source === "spec/requests/league/clubs_spec.rb");
    expect(links.map((l) => `${l.method} ${l.routePath} ${l.sourceRole}`)).toEqual(["POST /league/clubs/:id/transfer test"]);
  });

  it("calls what the requested action runs tested, and the other action's untested", async () => {
    const file = async (path: string) => JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
    const verdict = async (path: string) => fileTestVerdict(summary, path, await file(path));
    const tested = await verdict("app/services/transfer_logger.rb");
    expect(tested.state).toBe("tested");
    // The route runs its action's calls as its own.
    expect([...tested.reach.values()][0]!.via).toEqual(["route:POST /league/clubs/:id/transfer"]);
    expect((await verdict("app/services/scout_logger.rb")).state).toBe("untested");
  });
});

describe("Ruby test requests by URL helper", () => {
  it("reads a verb followed by a bare helper, never a receiver's call or a value", () => {
    const rows = extractRubyTestRequests([
      "class ClubsControllerTest < ActionDispatch::IntegrationTest",
      '  test "lists" do',
      "    get club_matches_url(@club)",
      "    post clubs_path, params: { club: { name: 'Reds' } }",
      "    expect { delete(club_url(@club)) }.to change(Club, :count)",
      "    client.get(club_path)",
      "    get @club_path",
      "    get club.profile_path",
      "    get club_urls",
      "    assert_equal club_path(@club), response.location",
      "  end",
      "end",
    ]);
    expect(rows.map((r) => `${r.name} ${r.routeName} ${r.target} @${r.line}`)).toEqual([
      "get club_matches null @3",
      "post clubs null @4",
      "delete club null @5",
    ]);
  });
});

const BY_HELPER: Record<string, string> = {
  "Gemfile": `gem "rails"\n`,
  "config/routes.rb": `Rails.application.routes.draw do
  resources :clubs, only: [:index, :create] do
    resources :matches, only: [:show]
  end
  get "referees", to: "referees#index", as: :officials
  resources :referees, only: [:show]
  namespace :admin do
    resources :clubs, only: [:index]
  end
end
`,
  "app/controllers/clubs_controller.rb": `class ClubsController < ApplicationController
  def index
    Standings.refresh
  end

  def create
    Roster.sign
  end
end
`,
  "app/controllers/matches_controller.rb": `class MatchesController < ApplicationController
  def show
    Kickoff.start
  end
end
`,
  "app/controllers/referees_controller.rb": `class RefereesController < ApplicationController
  def index
    Whistle.blow
  end

  def show
    Card.show
  end
end
`,
  "app/controllers/admin/clubs_controller.rb": `class Admin::ClubsController < ApplicationController
  def index
    AuditTrail.record
  end
end
`,
  "app/models/standings.rb": `class Standings\n  def self.refresh; end\nend\n`,
  "app/models/roster.rb": `class Roster\n  def self.sign; end\nend\n`,
  "app/models/kickoff.rb": `class Kickoff\n  def self.start; end\nend\n`,
  "app/models/whistle.rb": `class Whistle\n  def self.blow; end\nend\n`,
  "app/models/card.rb": `class Card\n  def self.show; end\nend\n`,
  "app/models/audit_trail.rb": `class AuditTrail\n  def self.record; end\nend\n`,
  "test/controllers/clubs_controller_test.rb": `require "test_helper"

class ClubsControllerTest < ActionDispatch::IntegrationTest
  test "lists clubs" do
    get clubs_url
    assert_response :success
  end

  test "signs a club" do
    post clubs_path, params: { club: { name: "Reds" } }
    assert_response :redirect
  end

  test "shows a match" do
    get club_match_url(clubs(:reds), matches(:final))
  end

  test "reads a name no route has" do
    get club_trophies_url(clubs(:reds))
  end

  test "reads the officials by their stated name" do
    get officials_url
  end
end
`,
  // A compact namespaced test class: its cases are named `Admin.ClubsControllerTest.…` by the links.
  "test/controllers/admin/clubs_controller_test.rb": `require "test_helper"

class Admin::ClubsControllerTest < ActionDispatch::IntegrationTest
  test "lists the clubs of the admin side" do
    get admin_clubs_url
  end
end
`,
};

describe("a Rails integration test requesting by URL helper reaches the action the route serves", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-ruby-helper-requests-"));
    for (const [rel, text] of Object.entries(BY_HELPER)) {
      await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
      await writeFile(join(dir, "app", rel), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("joins each helper to the one route of that name and method, as a test's request", () => {
    const links = (summary.apiRouteLinks ?? []).filter((l) => l.source === "test/controllers/clubs_controller_test.rb");
    expect(links.map((l) => `${l.method} ${l.routePath} ${l.sourceRole}`).sort()).toEqual([
      "GET /clubs test",
      "GET /clubs/:club_id/matches/:id test",
      "GET /referees test",
      "POST /clubs test",
    ]);
  });

  it("calls what the served action runs tested, and what no test requests untested", async () => {
    const file = async (path: string) => JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
    const state = async (path: string) => fileTestVerdict(summary, path, await file(path)).state;
    for (const tested of ["app/models/standings.rb", "app/models/roster.rb", "app/models/kickoff.rb", "app/models/whistle.rb"]) expect(await state(tested)).toBe("tested");
    // `referee` (the member route) is never requested.
    expect(await state("app/models/card.rb")).toBe("untested");
    // A case of a namespaced test class (`Admin::ClubsControllerTest`) counts as a case, so the admin action it requests is tested.
    expect(await state("app/models/audit_trail.rb")).toBe("tested");
  });

  it("counts the tests reaching a namespaced controller's own file, as the run wrote it", () => {
    const reaching = (path: string) => summary.blastRadius?.find((b) => b.filePath === path)?.tests?.reaching ?? 0;
    expect(reaching("app/controllers/admin/clubs_controller.rb")).toBe(1);
    expect(reaching("app/controllers/clubs_controller.rb")).toBe(2);
    expect(reaching("app/controllers/referees_controller.rb")).toBe(1);
    expect(reaching("app/models/card.rb")).toBe(0);
  });
});
