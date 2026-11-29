import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";

/** Constructors whose result is the process entry (`flask run`, gunicorn `app:create_app()`). */
const APP_CTORS = new Set(["Flask", "FastAPI"]);

const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/**
 * A function that builds the app (`Flask(`, `FastAPI(`) is what a process
 * outside the scan invokes. Routes it declares stay; a helper that only
 * mounts routers does not.
 */
export function pythonKeepUncalledRoutes(fn: FunctionInfo, _file: FileAnalysis): boolean {
  return (fn.calls ?? []).some((c) => APP_CTORS.has(leafOf(c.name)));
}
