import type { FileAnalysis, Language } from "../../../../types/analysis.js";
import type { RouteResolver } from "../../../route-resolvers/base.js";
import { ANDROID_MANIFEST, launcherKind, type AndroidManifestFact } from "../../shared/android-manifest.js";
import { classOf, moduleRoot } from "../android-manifest-components.js";

/**
 * The activity an app opens on: the one whose `<intent-filter>` holds `MAIN` with `LAUNCHER` (a TV app's
 * `LEANBACK_LAUNCHER`), or the activity an `<activity-alias>` with such a filter targets. Its screen route
 * (made by the screen-class resolver, which runs first) is marked `startup: "main"`. An activity with only a
 * `VIEW` filter is a deep link another app opens, not the launch screen.
 */
export const androidLauncherResolver: RouteResolver = {
  id: "android-launcher",
  languages: ["springxml", "java", "kotlin"] as Language[],
  priority: 41,
  resolve(analyses: FileAnalysis[]): void {
    const manifests = analyses.filter((a) => a.language === "springxml" && a.routeFacts?.some((f) => f.kind === ANDROID_MANIFEST));
    if (manifests.length === 0) return;
    const code = analyses.filter((a) => a.language === "java" || a.language === "kotlin");
    for (const manifest of manifests) {
      const inModule = code.filter((c) => c.filePath.startsWith(moduleRoot(manifest.filePath)));
      for (const fact of manifest.routeFacts ?? []) {
        if (fact.kind !== ANDROID_MANIFEST) continue;
        const data = fact.data as AndroidManifestFact;
        for (const comp of data.components) {
          if (comp.disabled || !launcherKind(comp.filters)) continue;
          const written = comp.target ?? comp.name;
          const found = classOf(written, data.package, inModule);
          let owner = found && inModule.find((a) => a.filePath === found.file);
          let name = found?.name;
          if (!owner && data.package === null && /^\.?[A-Za-z_]\w*$/.test(written)) {
            // A Gradle `namespace` instead of a `package`: `.KickoffActivity` is the one screen class of the module with that name.
            const simple = written.replace(/^\./, "");
            const hits = inModule.filter((a) => a.routes.some((r) => r.kind === "frontend" && !r.navigation && r.path === simple));
            if (hits.length === 1) [owner, name] = [hits[0], simple];
          }
          if (!owner) continue;
          const at = owner.routes.findIndex((r) => r.kind === "frontend" && !r.navigation && r.path === name);
          // Replaced, not mutated: the runner stamps the rows it sees for the first time.
          if (at >= 0 && !owner.routes[at]!.startup) owner.routes[at] = { ...owner.routes[at]!, startup: "main" };
        }
      }
    }
  },
};
