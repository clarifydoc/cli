import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { jvmLibraryAncestors } from "../shared/jvm-library-ancestors.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { http4sRouterResolver } from "./http4s.js";
import { scalaSpec } from "./index.js";
import { scalaPackages } from "./packages.js";
import { scalaManifest } from "./manifest.js";
import { applyScalaExtensions } from "./extensions.js";
import { scalaRequestSchema } from "./request-schema.js";
import { scalaLibraryMemberResult } from "./value-chains.js";
import { scalaHandedArguments, scalaOverloadTypeKey, scalaResultNeverApplied, scalaResultTakes } from "./arg-kinds.js";
import { scalaReachability } from "./reachability.js";
import { SCALA_SECURITY_RULES } from "./security-rules.js";

const SCALA_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "Int", "Long", "Short", "Byte", "Float", "Double", "Boolean", "Char",
  "List", "Seq", "Vector", "Array", "Map", "Set", "Option", "Some", "None",
  "Either", "Left", "Right", "Try", "Success", "Failure",
  "Future", "Promise",
  "String", "AnyVal", "AnyRef", "Nothing", "Unit",
]);

/**
 * A Scala declaration opening a line — what every Scala script has and a
 * SuperCollider `.sc` class file (`MyClass : Object { *new { … } }`) or
 * session file (`SynthDef(\x, { … }).add;`) does not.
 */
const SCALA_DECLARATION_RE = /^[ \t]*(?:import|def|val|object|class|trait|enum|given|package|case\s+class|@main|\/\/>\s*using)\b/m;

export const scalaMeta: LanguagePluginMeta = {
  // Dead-code reachability (see reachability.ts).
  reachability: scalaReachability,
  ...scalaManifest,
  preprocess: (rawSource, relativePath) => {
    if (relativePath.toLowerCase().endsWith(".sc") && !SCALA_DECLARATION_RE.test(rawSource)) {
      return { skip: "not a Scala script (no Scala declaration — SuperCollider?)" };
    }
    // Scala 3 `extension (c: Club) def …` and Scala 2 `implicit class ClubOps(c: Club)`: the parameter is its methods' receiver (extensions.ts).
    return /^[^\S\r\n\u2028\u2029]*extension\s*[(\[]/m.test(rawSource) || /\bimplicit\s+(?:(?:final|private|protected)\s+)*class\b/.test(rawSource)
      ? { sourceText: rawSource, language: "scala", postExtract: applyScalaExtensions }
      : null;
  },
  regexSpec: scalaSpec,
  routeResolvers: [http4sRouterResolver],
  // The reader states what a lowercase-named call passes to its first list (parentheses, a block, a spread) and how many lists
  // it writes (arg-kinds.ts); the linker picks among overloads by them. A call it states nothing for (a file the grammar
  // refuses, read by the patterns) is a tie of every overload (`uncountedCallsTie`), never the last one declared.
  calls: { callNodeTypes: new Set<string>(), overloadTypeKey: scalaOverloadTypeKey, libraryAncestors: jvmLibraryAncestors, generatorBindsElement: true, handedArguments: scalaHandedArguments, libraryMemberResult: scalaLibraryMemberResult, uncountedCallsTie: true, resultApplication: { members: ["apply"], never: scalaResultNeverApplied, takes: scalaResultTakes }, enclosedMethodsAreLocal: true },
  securityRules: SCALA_SECURITY_RULES,
  // Functions and calls read by tree-sitter-scala while the `tree-sitter:scala` feature is on (tree-sitter.ts).
  treeSitter: { grammar: "scala", extensions: [".scala", ".sc"], load: () => import("./tree-sitter.js").then((m) => m.loadScalaReader()) },
  knownPackages: scalaPackages,
  builtinTypes: SCALA_BUILTINS,
  requestSchema: scalaRequestSchema,
};
