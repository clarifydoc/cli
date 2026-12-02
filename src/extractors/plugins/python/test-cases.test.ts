import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { PythonExtractor } from "./functions-classes.js";
import { markPythonTests } from "./test-cases.js";

const SRC = `
import pytest
import unittest

@pytest.fixture
def club():
    return "Rovers"

def make_club():
    return "United"

def test_score(club):
    assert score(club)

async def test_async_goal():
    assert make_club()

def testing_helpers():
    return 1

def check_table():
    return make_club()

class TestLeague:
    def setup_method(self):
        self.club = make_club()
    def test_home(self):
        assert score(self.club)
    def table_for(self):
        return 1

class PlayerTests(unittest.TestCase):
    def setUp(self):
        pass
    def test_goal(self):
        self.assertTrue(score("a"))
    def testGoal(self):
        pass
    def check_goal(self):
        pass

class Garage:
    def test_door(self):
        return 1

class BaseCase(Fixtures):
    pass

class SeasonTests(BaseCase):
    def test_table(self):
        return 1
    def helper(self):
        return 2

class TestPlanner:
    def __init__(self):
        pass
    def test_never_collected(self):
        return 1
`;

async function marked(path: boolean) {
  const tree = await parseSource(SRC, "python" as never, "a.py");
  const ex = new PythonExtractor();
  const functions = ex.extractFunctions(tree, SRC);
  const classes = ex.extractClasses(tree, SRC);
  markPythonTests(functions, classes, path);
  const out: Record<string, string> = {};
  for (const f of functions) if (f.testCase) out[f.name] = `${f.testCase.kind}`;
  for (const c of classes) for (const m of c.methods) if (m.testCase) out[`${c.name}.${m.name}`] = `${m.testCase.kind}:${m.testCase.path.join("/")}`;
  return out;
}

describe("Python test cases", () => {
  it("marks pytest functions, Test* methods and unittest methods as cases, fixtures and setUp as hooks", async () => {
    expect(await marked(true)).toEqual({
      club: "hook",
      test_score: "case",
      test_async_goal: "case",
      "TestLeague.setup_method": "hook:TestLeague",
      "TestLeague.test_home": "case:TestLeague",
      "PlayerTests.setUp": "hook:PlayerTests",
      "PlayerTests.test_goal": "case:PlayerTests",
      "PlayerTests.testGoal": "case:PlayerTests",
      "SeasonTests.test_table": "case:SeasonTests",
    });
  });

  it("states nothing for a file that is no test file", async () => {
    expect(await marked(false)).toEqual({});
  });
});
