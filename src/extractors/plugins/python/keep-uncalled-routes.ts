import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";

/**
 * Constructors whose result is the process entry (`flask run`, gunicorn
 * `app:create_app()`, `quart run`). `App` alone is too wide; connexion's is
 * the qualified `connexion.App`.
 */
const APP_CTORS = new Set(["Flask", "FastAPI", "Quart", "Sanic", "FlaskApp"]);

const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/**
 * A function that builds the app (`Flask(`, `FastAPI(`, `Quart(`, `Sanic(`,
 * `connexion.App(`) is what a process outside the scan invokes. Routes it
 * declares stay; a helper that only mounts routers does not.
 */
export function pythonKeepUncalledRoutes(fn: FunctionInfo, _file: FileAnalysis): boolean {
  return (fn.calls ?? []).some((c) => APP_CTORS.has(leafOf(c.name)) || c.name === "connexion.App");
}
