import { describe, it, expect } from "vitest";
import "../../registry.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { scanLinks } from "../../../core/scan-testkit.js";

/** The links from an action or a view to the views it renders, that the analyzer draws over these files. */
const viewLinks = (files: Record<string, string>) => scanLinks(files, "dispatch:rails-view");

describe("Rails actions render their Jbuilder view", () => {
  it("links an action to the view its controller path and name select, and reads the view's own queries", async () => {
    const index = `json.array! @clubs do |club|
  json.id club.id
  json.players club.players.where(active: true)
end`;
    const links = await viewLinks({
      "app/controllers/api/v1/clubs_controller.rb": `class Api::V1::ClubsController < Api::BaseController
  def index
    @clubs = Current.league.clubs
  end

  def show
    @club = Club.find(params[:id])
  end
end`,
      "app/views/api/v1/clubs/index.json.jbuilder": index,
      "app/views/api/v1/garages/show.json.jbuilder": `json.partial! 'api/v1/models/club', club: @club`,
      // The same path, stated by the modules the class is nested in.
      "app/controllers/api/v2/players_controller.rb": `module Api
  module V2
    class PlayersController < BaseController
      def show
        @player = Player.find(params[:id])
      end
    end
  end
end`,
      "app/views/api/v2/players/show.json.jbuilder": `json.id @player.id`,
    });
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetFile}::${l.targetSymbol}`)).toEqual([
      "Api.V1.ClubsController.index -> app/views/api/v1/clubs/index.json.jbuilder::<setup>",
      "Api.V2.PlayersController.show -> app/views/api/v2/players/show.json.jbuilder::<setup>",
    ]);
    const view = extractWithRegex(index, "app/views/api/v1/clubs/index.json.jbuilder", "ruby");
    expect(view.dataSources.filter((d) => d.kind === "database").map((d) => d.name)).toEqual(["club.players.where"]);
  });
});

describe("Rails explicit renders and Jbuilder partials", () => {
  it("links `render :x` / `render 'dir/x'` to that template and a view to the partials it renders", async () => {
    const links = await viewLinks({
      "app/controllers/api/v1/clubs_controller.rb": `class Api::V1::ClubsController < Api::BaseController
  def update
    @club.update!(club_params)
    render :show
  end

  def transfer
    render 'api/v1/players/index'
  end

  def table
    render json: { ok: true }
  end
end`,
      "app/views/api/v1/clubs/show.json.jbuilder": `json.partial! 'api/v1/models/club', formats: [:json], club: @club`,
      "app/views/api/v1/players/index.json.jbuilder": `json.array! @players, partial: 'player', as: :player`,
      "app/views/api/v1/models/_club.json.jbuilder": `json.id club.id\njson.sponsors club.sponsors.where(active: true)`,
      "app/views/api/v1/players/_player.json.jbuilder": `json.id player.id\njson.goals player.goals.count`,
    });
    expect(links.map((l) => `${l.sourceSymbol} -> ${l.targetFile}`).sort()).toEqual([
      "<setup> -> app/views/api/v1/models/_club.json.jbuilder",
      "<setup> -> app/views/api/v1/players/_player.json.jbuilder",
      "Api.V1.ClubsController.transfer -> app/views/api/v1/players/index.json.jbuilder",
      "Api.V1.ClubsController.update -> app/views/api/v1/clubs/show.json.jbuilder",
    ]);
  });
});
