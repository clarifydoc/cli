import type { RouteFact } from "../../../types/analysis.js";

/**
 * An `AndroidManifest.xml`: the components the platform instantiates by NAME
 * (`<activity android:name=".ui.ClubActivity">`, services, receivers,
 * providers) — nothing in code calls them. `.xml` belongs to the springxml
 * plugin, which states the manifest as one `routeFact` and a `<manifest>`
 * function to anchor the edge at; the Java/Kotlin dispatch resolver
 * (`java-kotlin/android-manifest-components.ts`) joins it to the classes.
 */
export const ANDROID_MANIFEST = "android-manifest";
export const ANDROID_MANIFEST_FUNCTION = "<manifest>";

export interface AndroidManifestFact {
  /** The manifest's `package` attribute (modern Gradle projects declare a `namespace` instead: null). */
  package: string | null;
  components: Array<{
    tag: string;
    name: string;
    line: number;
    /** The intent filters of the `<activity>` or `<activity-alias>` this entry names (absent when it has none). */
    filters?: AndroidIntentFilter[];
    /** An `<activity-alias>`'s `android:targetActivity`, on the entry of the alias's own name. */
    target?: string;
    /** `android:enabled="false"` or `tools:node="remove"`: the component is never started, so it is no launcher. */
    disabled?: true;
  }>;
}

/** One `<intent-filter>`: the actions and categories it states, and the `<data>` schemes (a deep link has one). */
export interface AndroidIntentFilter {
  actions: string[];
  categories: string[];
  schemes?: string[];
}

export const ANDROID_MAIN = "android.intent.action.MAIN";
export const ANDROID_LAUNCHER = "android.intent.category.LAUNCHER";
export const ANDROID_LEANBACK_LAUNCHER = "android.intent.category.LEANBACK_LAUNCHER";

/** The way an activity is the app's launch screen — one filter with `MAIN` and a launcher category — or null (a `VIEW` deep link is no launch). */
export function launcherKind(filters: readonly AndroidIntentFilter[] | undefined): "phone" | "tv" | null {
  let tv = false;
  for (const f of filters ?? []) {
    if (!f.actions.includes(ANDROID_MAIN)) continue;
    if (f.categories.includes(ANDROID_LAUNCHER)) return "phone";
    if (f.categories.includes(ANDROID_LEANBACK_LAUNCHER)) tv = true;
  }
  return tv ? "tv" : null;
}

const COMPONENT_TAGS = ["activity", "activity-alias", "service", "receiver", "provider", "application"];
const TAG_RE = /<([a-zA-Z][\w-]*)((?:[^<>"']|"[^"]*"|'[^']*')*?)\/?>/g;
const ATTR_RE = /\bandroid:(name|targetActivity)\s*=\s*"([^"]*)"/g;
const FILTER_TAG_RE = /<(\/?)(activity-alias|activity|intent-filter|action|category|data)\b((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const androidName = (attrs: string, attr = "name"): string | undefined => new RegExp(`\\bandroid:${attr}\\s*=\\s*"([^"]*)"`).exec(attrs)?.[1];

/** The intent filters of each `<activity>` / `<activity-alias>`, keyed by the offset of its opening tag (two components may share a line). */
function intentFiltersByOffset(text: string): Map<number, AndroidIntentFilter[]> {
  const out = new Map<number, AndroidIntentFilter[]>();
  let owner: number | null = null;
  let filter: AndroidIntentFilter | null = null;
  for (const m of text.matchAll(FILTER_TAG_RE)) {
    const [, closing, tag, attrs, selfClosed] = m as unknown as [string, string, string, string, string];
    if (tag === "activity" || tag === "activity-alias") {
      owner = closing || selfClosed ? null : m.index!;
    } else if (tag === "intent-filter") {
      if (closing) {
        if (filter && owner !== null) (out.get(owner) ?? out.set(owner, []).get(owner)!).push(filter);
        filter = null;
      } else if (!selfClosed) filter = { actions: [], categories: [] };
    } else if (filter && !closing) {
      const value = androidName(attrs, tag === "data" ? "scheme" : "name");
      if (value === undefined) continue;
      if (tag === "action") filter.actions.push(value);
      else if (tag === "category") filter.categories.push(value);
      else (filter.schemes ??= []).push(value);
    }
  }
  return out;
}

/** True for a manifest: a `<manifest>` root in the Android namespace. */
export function isAndroidManifest(raw: string): boolean {
  return /<manifest[\s>]/.test(raw) && raw.includes("schemas.android.com/apk/res");
}

export function androidManifestFacts(lines: string[], facts: RouteFact[]): void {
  const text = lines.join("\n").replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  if (!isAndroidManifest(text)) return;
  const fact: AndroidManifestFact = { package: /<manifest\b[^>]*?\bpackage\s*=\s*"([^"]+)"/.exec(text)?.[1] ?? null, components: [] };
  const filters = intentFiltersByOffset(text);
  for (const m of text.matchAll(TAG_RE)) {
    const tag = m[1]!;
    if (!COMPONENT_TAGS.includes(tag)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    const target = androidName(m[2]!, "targetActivity");
    // `android:enabled="false"` or a merge marker `tools:node="remove"`: the platform never starts it.
    const disabled = androidName(m[2]!, "enabled") === "false" || /\btools:node\s*=\s*"remove"/.test(m[2]!);
    const at = m.index!;
    for (const a of m[2]!.matchAll(ATTR_RE)) {
      const own = a[1] === "name";
      fact.components.push({ tag, name: a[2]!, line, ...(own && filters.get(at) ? { filters: filters.get(at)! } : {}), ...(own && target ? { target } : {}), ...(own && disabled ? { disabled: true as const } : {}) });
    }
  }
  if (fact.components.length) facts.push({ kind: ANDROID_MANIFEST, line: 1, data: fact });
}
