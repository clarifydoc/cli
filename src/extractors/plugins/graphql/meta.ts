import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { BUILTIN_SCALARS, graphqlSpec } from "./index.js";
import { graphqlManifest } from "./manifest.js";
import { graphqlRequestSchema } from "./request-schema.js";

/**
 * GraphQL schema (`.graphql`/`.gql`). A declarative contract, not code — the
 * `.graphql` extension is unambiguous, so no content sniff is needed. Security
 * scanning is skipped (no executable code to flag).
 */
export const graphqlMeta: LanguagePluginMeta = {
  ...graphqlManifest,
  regexSpec: graphqlSpec,
  requestSchema: graphqlRequestSchema,
  builtinTypes: BUILTIN_SCALARS,
  skipSecurityScan: true,
};
