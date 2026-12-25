import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";
import { isDottedName, isModuleText, isName } from "./identifiers.js";

describe("Python names", () => {
  it.each(["team", "_team2", "équipe", "takım", "チーム", "команда", "équipe"])("takes %s for a name", (name) => {
    expect([isName(name), isDottedName(name), isDottedName(`league.${name}.${name}`)]).toEqual([true, true, true]);
  });

  it.each(["", "2teams", "team-one", "team one", "équipe()", "équipe[0]", "€team", "team\n"])("takes %j for none", (text) => {
    expect([isName(text), isDottedName(text)]).toEqual([false, false]);
  });

  it("takes a path for a dotted name only, and no empty part", () => {
    expect([isName("league.équipe"), isDottedName("league..équipe"), isDottedName("équipe."), isDottedName(".équipe")]).toEqual([false, false, false, false]);
  });

  it("takes a digit at the start of a later part only in a module a text names", () => {
    expect(["league.2fa.urls", "équipe.2fa"].map((m) => [isModuleText(m), isDottedName(m)])).toEqual([[true, false], [true, false]]);
    expect(["", "2fa.urls", "league.", "league..urls", "league/urls"].map(isModuleText)).toEqual([false, false, false, false, false]);
  });
});

/**
 * One folder per place that reads a name: the project is scanned as written and with every `team` spelled `équipe`; `shows`
 * is a piece of the folder's facts, the same in both but for the spelling.
 */
const CASES: Array<{ name: string; files: Record<string, string>; shows: string }> = [
  {
    name: "a Flask file that assigns it keeps its routes",
    files: { "app.py": 'from flask import Flask\n\napp = Flask(__name__)\nteam = "red"\nhome, team = "red", "blue"\n\n\n@app.route("/teams")\ndef teams():\n    return []\n' },
    shows: '"path":"/teams"',
  },
  {
    // The parser reads an empty name before the `=`.
    name: "a Flask file with a line broken off keeps its routes",
    files: { "app.py": 'from flask import Flask\n\napp = Flask(__name__)\n\n\n@app.route("/teams")\ndef teams():\n    return []\n\n\n:\n    best = app\n' },
    shows: '"path":"/teams"',
  },
  {
    name: "a blueprint of that name keeps its prefix",
    files: {
      "views.py": 'from flask import Blueprint\n\nteam = Blueprint("team", __name__)\n\n\n@team.route("/players")\ndef players():\n    return []\n',
      "app.py": 'from flask import Flask\nfrom .views import team\n\napp = Flask(__name__)\napp.register_blueprint(team, url_prefix="/league")\n',
    },
    shows: '"path":"/league/players"',
  },
  {
    // Nothing in the view file names flask but the decorator.
    name: "a blueprint of that name keeps its own prefix in a file that imports it",
    files: {
      "league/bp.py": 'from flask import Blueprint\n\nteam_bp = Blueprint("club", __name__, url_prefix="/api/v2/club")\n',
      "league/views.py": 'from .bp import team_bp\n\n\n@team_bp.route("/players")\ndef players():\n    return []\n',
    },
    shows: '"path":"/api/v2/club/players"',
  },
  {
    name: "a Flask file that registers a view of that name keeps its routes",
    files: { "app.py": 'from flask import Flask\n\napp = Flask(__name__)\n\n\ndef team():\n    return []\n\n\napp.add_url_rule("/seats", view_func=team)\n' },
    shows: '"path":"/seats"',
  },
  {
    name: "a Flask path parameter",
    files: { "app.py": 'from flask import Flask\n\napp = Flask(__name__)\n\n\n@app.route("/seats/<int:team>")\ndef seats(team):\n    return team\n' },
    shows: '"name":"team","type":"int","binding":"route"',
  },
  {
    name: "a FastAPI path parameter",
    files: { "a.py": 'from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get("/seats/{team}")\ndef seats(team: int):\n    return team\n' },
    shows: '"name":"team","type":"int","binding":"route"',
  },
  {
    name: "a lookup that starts above the class of that name",
    files: { "c.py": "class Club:\n    def kick(self):\n        return 1\n\n\nclass team_a(Club):\n    def kick(self):\n        return 2\n\n\nclass Youth(team_a):\n    def kick(self):\n        return super(team_a, self).kick()\n" },
    shows: "c.py::Club.kick",
  },
  {
    name: "a decorator",
    files: { "d.py": "def team(fn):\n    return fn\n\n\n@team\ndef draw():\n    return 1\n" },
    shows: '"relation":"decorates","decorator":"team"',
  },
  {
    name: "a column looked up by its name in a dictionary",
    files: { "q.py": 'def of(session, wanted):\n    return session.query(Club).filter_by(**{"team": wanted}).all()\n' },
    shows: '"field":"team"',
  },
  {
    name: "a column compared",
    files: { "q.py": "from sqlalchemy import select\n\n\ndef of(session, wanted):\n    return session.execute(select(Club).where(Club.team == wanted)).all()\n" },
    shows: '"field":"team"',
  },
  {
    name: "the model of a selected column",
    files: { "q.py": "def of(session):\n    return session.query(Club.team).all()\n" },
    shows: '"entity":"Club"',
  },
  {
    name: "a member named through getattr",
    files: { "g.py": 'def start(team):\n    getattr(team, "kickoff")()\n' },
    shows: '"name":"team.kickoff"',
  },
  {
    name: "a value handed to the base class's constructor",
    files: { "c.py": "class Cup(Base):\n    def __init__(self, team):\n        super().__init__(team)\n" },
    shows: '"args":["team"]',
  },
  {
    name: "a queue named by a variable",
    files: { "s.py": 'import boto3\n\nsqs = boto3.client("sqs")\n\n\ndef send(team):\n    sqs.send_message(QueueUrl=team, MessageBody="goal")\n' },
    shows: '"target":"team"',
  },
  {
    name: "an address another module defines",
    files: {
      "team.py": 'CLUBS = "/api/clubs"\n',
      "c.py": "import requests\nfrom . import team\n\n\ndef load():\n    return requests.get(team.CLUBS)\n",
    },
    shows: "${team.CLUBS}",
  },
  {
    name: "a type variable bound to a class of that module",
    files: {
      "c.py": 'from typing import TypeVar\nfrom . import team\n\nC = TypeVar("C", bound="team.Club")\n\n\ndef save(club: C) -> C:\n    club.store()\n    return club\n',
      "team.py": "class Club:\n    def store(self):\n        pass\n",
    },
    shows: '"type":"team.Club"',
  },
  {
    name: "a FastAPI dependency",
    files: { "a.py": 'from fastapi import APIRouter, Depends\n\nrouter = APIRouter()\n\n\ndef team():\n    return 1\n\n\n@router.get("/seats")\ndef seats(who=Depends(team)):\n    return who\n' },
    shows: '"qualifier":"team"',
  },
  {
    name: "a FastAPI dependency replaced in a test",
    files: { "a.py": "from app import app, team\n\n\nclass FakeTeams:\n    pass\n\n\napp.dependency_overrides[team] = lambda: FakeTeams()\n" },
    shows: '"service":"team"',
  },
  {
    name: "a model a relationship names",
    files: { "m.py": 'class Player(Base):\n    __tablename__ = "players"\n    club = relationship("team")\n' },
    shows: '"toEntity":"team"',
  },
  {
    name: "a table a foreign key names",
    files: { "m.py": 'class Player(Base):\n    __tablename__ = "players"\n    club_id = Column(Integer, ForeignKey("teams.id"))\n' },
    shows: '"toEntity":"Team"',
  },
  {
    name: "a module put in place of this one",
    files: { "shim.py": 'import importlib\nimport sys\n\nsys.modules[__name__] = importlib.import_module("league.team")\n' },
    shows: '"league.team"',
  },
  {
    name: "an exception of that module",
    files: { "e.py": "import team\n\n\ndef leave():\n    raise team.ClubError()\n" },
    shows: '"throws":[{"type":"team.ClubError"',
  },
  {
    name: "a class bound in a class body",
    files: { "b.py": "import team\n\n\nclass Cup:\n    Repo = team.ClubRepo\n" },
    shows: '"of":"team.ClubRepo"',
  },
  {
    name: "an import of a file of that name",
    files: { "src/team.py": "def draw():\n    return 1\n", "src/run.py": "from team import draw\n\n\ndef go():\n    draw()\n" },
    shows: "/src/team.py::draw",
  },
  {
    name: "an import from another source root",
    files: { "src/league/team.py": "def play():\n    return 1\n", "e2e/seed.py": "from league.team import play\n\n\ndef go():\n    play()\n" },
    shows: "/src/league/team.py::play",
  },
  {
    name: "a receiver a nearer binding holds",
    files: { "n.py": "def run(team: Club, clubs: list[Coach]):\n    for team in clubs:\n        team.save()\n" },
    shows: '"receiverFrom":{"from":"clubs"',
  },
  {
    name: "the class a fixture yields",
    files: {
      "models.py": "class team:\n    def play(self):\n        return 1\n",
      "conftest.py": "import pytest\nfrom .models import team\n\n\n@pytest.fixture\ndef side() -> team:\n    return team()\n",
      "test_side.py": "def test_play(side):\n    side.play()\n",
    },
    shows: "models.py::team.play",
  },
  {
    name: "a management command run by its name",
    files: {
      "league/management/commands/team.py": "from django.core.management.base import BaseCommand\n\n\nclass Command(BaseCommand):\n    def handle(self, *args, **options):\n        pass\n",
      "league/jobs.py": 'from django.core.management import call_command\n\n\ndef nightly():\n    call_command("team")\n',
    },
    shows: "commands/team.py::Command.handle",
  },
  {
    name: "a serializer's field",
    files: { "s.py": "from rest_framework import serializers\n\n\nclass ClubSerializer(serializers.Serializer):\n    team = serializers.CharField()\n" },
    shows: '"fields":["team"',
  },
  {
    name: "a serializer held by another",
    files: { "s.py": "from rest_framework import serializers\n\n\nclass ClubSerializer(serializers.Serializer):\n    team = SquadSerializer()\n" },
    shows: '"nested":["SquadSerializer"',
  },
  {
    name: "a serializer's field a method gives",
    files: { "s.py": "from rest_framework import serializers\n\n\nclass ClubSerializer(serializers.Serializer):\n    team = serializers.SerializerMethodField()\n" },
    shows: '"method":"get_team"',
  },
];

const spelled = (text: string): string => text.replaceAll("team", "équipe");

describe("A Python name outside ASCII gives the facts of an ASCII one", () => {
  const scans: Scan[] = [];
  const facts: Array<Map<string, string>> = [];

  /** The facts of each case's folder: its files' analyses, then the links and routes of the summary that start there. */
  const read = (scan: Scan): Map<string, string> => {
    const out = new Map<string, string>();
    const add = (folder: string, text: string) => out.set(folder, `${out.get(folder) ?? ""}${text.normalize("NFC").replaceAll("équipe", "team").replaceAll("Équipe", "Team")}\n`);
    const top = scan.out;
    for (const rel of readdirSync(top, { recursive: true, encoding: "utf8" })) {
      if (rel.endsWith(".py.json")) add(rel.replaceAll("\\", "/").split("/")[0]!, readFileSync(join(top, rel), "utf8"));
    }
    for (const l of scan.summary.symbolLinks ?? []) add(l.sourceFile.split("/")[0]!, `${l.targetFile}::${l.targetSymbol} ${JSON.stringify(l)}`);
    for (const r of scan.summary.routeMap ?? []) add((r.filePath ?? "").split("/")[0]!, JSON.stringify(r));
    return out;
  };

  beforeAll(async () => {
    const files = Object.fromEntries(CASES.flatMap((c, i) => Object.entries(c.files).map(([rel, text]) => [`case${i}/${rel}`, text] as const)));
    const twin = Object.fromEntries(Object.entries(files).map(([rel, text]) => [spelled(rel), spelled(text)]));
    for (const project of [files, twin]) {
      const scan = await scanFiles(project);
      scans.push(scan);
      facts.push(read(scan));
    }
  }, 60_000);
  afterAll(() => Promise.all(scans.map((s) => s.done())));

  it.each(CASES.map((c, i) => [c.name, i] as const))("%s", (_name, i) => {
    for (const written of facts) expect(written.get(`case${i}`)).toContain(CASES[i]!.shows);
  });
});
