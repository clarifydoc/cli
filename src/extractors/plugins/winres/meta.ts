import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { winresSpec } from "./index.js";
import { winresManifest } from "./manifest.js";
import { winresOpenersPass } from "./openers.js";

export const winresMeta: LanguagePluginMeta = {
  ...winresManifest,
  regexSpec: winresSpec,
  projectPasses: [winresOpenersPass],
};
