import type { ProjectRootView } from "../../../types/language-plugin.js";
import { packageName, packageSection } from "./foreign-bindings.js";

/** A name token that says a crate is test support: `tests-league`, `league-tests`, `test-support`, `club_test_utils`, `harness`. */
const TEST_NAME = /(?:^|[-_])(?:tests?|testing|testkit|testutils?|testsupport|harness)(?:$|[-_])/i;

/**
 * A harness crate is test code: a crate whose manifest says `publish = false` (or `publish = []`) AND whose package
 * name or folder name says test. `publish = false` alone is not enough (an application or a tool is unpublished too),
 * and a name alone could be a published testing library that production code is meant to depend on. Returns `[""]`
 * (the whole project root) for such a crate, `[]` for any other; `rootPath` is the crate's folder from the analysis
 * root, `""` for the root itself (its folder name is then unknown and only the package name counts).
 */
export function rustHarnessDirectories(root: ProjectRootView, rootPath: string): string[] {
  const toml = root.read("Cargo.toml") ?? undefined;
  const pkg = packageSection(toml);
  if (pkg === null) return [];
  if (!/^[ \t]*publish[ \t]*=[ \t]*(?:false|\[[ \t]*\])[ \t]*(?:#.*)?$/m.test(pkg)) return [];
  const name = packageName(toml) ?? "";
  const folder = rootPath.slice(rootPath.lastIndexOf("/") + 1);
  return TEST_NAME.test(name) || TEST_NAME.test(folder) ? [""] : [];
}
