import { collectionElementText } from "../../shared/collection-element.js";
import { pythonMigrationFiles } from "./migration-files.js";
import { pythonProjectCommands } from "./project-commands.js";
import { djangoTestSetupRuns } from "./django/test-setup.js";
import { pythonTestCommand } from "./test-command.js";
import type { LanguagePluginManifest } from "../../../types/language-plugin.js";
import { pythonFrameworkRules } from "./frameworks.js";
import { distributionNamesOfImport, pypiPackageManager } from "./package-manifests.js";
import { pythonStandardImport } from "./standard-library.js";
import { resolvePythonImport, resolvePythonImportByFiles } from "./module-resolver.js";
import { azureHostJson, azureRouteBase } from "../shared/azure-functions.js";
import { PYTHON_DOCS } from "../../shared/doc-comment-specs.js";

/**
 * Static tier of this plugin — the cheap pure data the registry aggregates
 * EAGERLY (extensions, grammar location, framework rules, …). The heavy
 * body (meta.ts and everything it imports) is loaded lazily per language;
 * this module must stay a leaf: types, frameworks.ts and package-manifests.ts only.
 */
export const pythonManifest: LanguagePluginManifest = {
  docComments: PYTHON_DOCS,
  migrationFiles: pythonMigrationFiles,
  blockingCalls: /^(?:time\.sleep|requests\.(?:get|post|put|patch|delete|head|request)|urllib\.request\.urlopen|urlopen|subprocess\.(?:run|call|check_call|check_output))$/,
  testCommand: pythonTestCommand,
  projectCommands: pythonProjectCommands,
  testSetupRuns: djangoTestSetupRuns,
  language: "python",
  lexicalClassRanges: true,
  // `class Club:` … `class Kit:` — `self.Kit()`, `club.Kit()`, `Club().Kit()` construct the nested class.
  nestedClassesAreMembers: true,
  basesStatedOnClass: true,
  directoryIndexStems: ["__init__"],
  // `from league import cup` … `cup.draw.pick()`: `league/cup/draw.py`.
  submodulesAreMembers: true,
  shebangInterpreter: /^python\d*(?:\.\d+)*$/,
  shebangInterpreterNames: ["python", "python3"],
  callPathsFromHead: true,
  // A function sees the module's typed names unless it rebinds them (`FunctionInfo.boundNames`).
  moduleLocalsInScope: true,
  collectionElementOf: collectionElementText,
  tupleElementsOf(returnType) {
    const m = /^(?:typing\.)?(?:tuple|Tuple)\[([\s\S]+)\]$/.exec(returnType.trim());
    if (!m) return null;
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    const body = m[1]!;
    for (let i = 0; i <= body.length; i++) {
      const ch = body[i];
      if (ch === "[" || ch === "(") depth++;
      else if (ch === "]" || ch === ")") depth--;
      else if ((ch === "," && depth === 0) || i === body.length) {
        out.push(body.slice(start, i).trim().replace(/^(['"])(.*)\1$/, "$2"));
        start = i + 1;
      }
    }
    return out.length > 0 && !out.includes("...") ? out : null;
  },
  // An Azure Functions app serves its HTTP triggers under host.json's route prefix.
  serviceConfig: { sources: [azureHostJson], routeBaseOf: azureRouteBase },
  family: "python",
  packageManagers: [pypiPackageManager],
  packageEcosystems: ["pypi"],
  importPackageNames: distributionNamesOfImport,
  parsing: "tree-sitter",
  extensions: [".py", ".pyw", ".ipynb"],
  // A field is only reached through the instance (`this.x`); a bare name never is one.
  explicitSelfMembers: true,
  // A parameter, or a class declared in a function, shadows the module's and an import's namesake.
  lexicalCallScope: true,
  // pytest hands a fixture to every parameter of its name, from the test's own file or a `conftest.py` above it.
  parameterInjector(fn, defFile, callerFile) {
    if (!fn.decorators.some((d) => /^(?:pytest\.)?fixture\b/.test(d))) return false;
    if (defFile === callerFile) return true;
    const slash = defFile.lastIndexOf("/");
    if (defFile.slice(slash + 1) !== "conftest.py") return false;
    const dir = defFile.slice(0, slash + 1);
    return callerFile.startsWith(dir);
  },
  // A name a module neither defines nor imports is a builtin, never another module's.
  importsBindNames: {},
  // `class D(B, C)`: bases are classes, searched in C3 order.
  multipleInheritance: true,
  // A class is named by an import, an annotation or a base class, all of which the analysis records.
  typeUsageComplete: true,
  statesModuleNames: true,
  // A decorator may inject or rewrite parameters (`@inject`, `@click.option`); these keep them.
  callArity: {
    signatureKeepingDecorators: [
      "staticmethod", "classmethod", "property", "cached_property", "functools.cached_property",
      "abstractmethod", "abc.abstractmethod", "override", "typing.override", "typing_extensions.override",
      "cache", "functools.cache", "lru_cache", "functools.lru_cache",
      "contextmanager", "contextlib.contextmanager", "asynccontextmanager", "contextlib.asynccontextmanager",
    ],
  },
  grammar: { variants: { python: { pkg: "tree-sitter-python", wasm: "tree-sitter-python.wasm" } } },
  // Locust load tests (`locustfile.py`, a `locustfiles/` folder) drive the API as tooling.
  testFilePatterns: [/(^|[\\/])test_[^\\/]*\.py$/, /_test\.py$/, /(^|[\\/])conftest\.py$/, /(^|[\\/])locustfile[^\\/]*\.py$/, /(^|[\\/])locustfiles[\\/]/],
  testSubjectAffixes: { prefixes: ["test_"], suffixes: ["_test"] },
  builtinMembers: ["append", "extend", "insert", "remove", "pop", "clear", "index", "count", "sort", "reverse", "copy", "items", "keys", "values", "update", "setdefault", "strip", "lstrip", "rstrip", "lower", "upper", "title", "capitalize", "startswith", "endswith", "split", "rsplit", "splitlines", "join", "format", "replace", "encode", "decode", "find", "rfind", "isdigit", "isalpha", "read", "readline", "readlines", "write", "writelines", "close", "flush", "seek", "tell", "open", "connect", "login", "sendmail", "quit", "send", "recv", "bind", "listen", "accept", "get", "add", "discard", "union", "intersection", "difference"],
  externalModulePrefixes: ["os", "sys", "json", "re", "math", "datetime", "typing", "enum", "collections", "itertools", "functools", "pathlib", "hashlib", "asyncio", "logging", "unittest", "abc", "fastapi", "flask", "django", "pydantic", "sqlalchemy", "requests", "httpx", "aiohttp", "pytest", "numpy", "pandas", "scipy"],
  // `import types` is the standard library's unless a top-level project module shadows it.
  standardImport: pythonStandardImport,
  // A dotted import names the module file from a source root (`from clubs.models import Club` → `clubs/models.py`).
  resolveImport: resolvePythonImport,
  // The same rules from the file set alone, for core's generic resolver.
  resolveImportByFiles: resolvePythonImportByFiles,
  frameworkImportHints: { sqlalchemy: "sqlalchemy", "django.db.models": "django-orm", "django.db": "django-orm", tortoise: "tortoise-orm", peewee: "peewee", pony: "pony-orm", "pony.orm": "pony-orm" },
  frameworkRules: pythonFrameworkRules,
  activationFiles: ["requirements.txt", "pyproject.toml"],
  // protoc output for Python.
  generatedFilePatterns: [/_pb2\.py$/, /_pb2_grpc\.py$/],
  // Files that mark a sub-project root (core's project detector); a lower `priority` wins a directory holding several kinds.
  projectMarkers: [
    { pattern: "**/pyproject.toml", kind: "python", priority: 120 },
    { pattern: "**/setup.py", kind: "python", priority: 120 },
    { pattern: "**/requirements.txt", kind: "python", priority: 120 },
  ],
};
