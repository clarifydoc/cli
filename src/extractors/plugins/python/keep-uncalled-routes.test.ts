import { describe, expect, it } from "vitest";
import { createEmptyAnalysis, type FunctionInfo } from "../../../types/analysis.js";
import { pythonKeepUncalledRoutes } from "./keep-uncalled-routes.js";

const fn = (name: string, calls: string[] = []): FunctionInfo =>
  ({ name, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: calls.map((c) => ({ name: c }) as never), line: 1, endLine: 1 });

describe("pythonKeepUncalledRoutes", () => {
  it("keeps a Flask, FastAPI, Quart, Sanic or connexion.App factory, not a helper that only mounts routers", () => {
    const file = createEmptyAnalysis("app.py", "python");
    expect(pythonKeepUncalledRoutes(fn("create_app", ["Flask"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("create_app", ["fastapi.FastAPI"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("make_app", ["Quart"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("create_app", ["Sanic"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("create_app", ["FlaskApp"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("create_app", ["connexion.App"]), file)).toBe(true);
    expect(pythonKeepUncalledRoutes(fn("create_app", ["App"]), file)).toBe(false);
    expect(pythonKeepUncalledRoutes(fn("register_old", ["include_router"]), file)).toBe(false);
  });
});
