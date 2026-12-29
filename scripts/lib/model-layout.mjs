/**
 * How the types of the output lie in Rust, where the types themselves do not say it. `generate-model.mjs` reads this
 * beside them; an entry that names nothing in the types is an error there.
 *
 * A field is called after the type that declares it: `FileAnalysis.filePath` also where an `Omit` keeps it. A type without
 * a name of its own is called after its owner and field (`FunctionInfo.localTypes.fromIndex`), an item of a tuple after
 * its label. What a list or a dictionary holds is meant by the field it is in. A record of a union is called after what
 * tells it apart (`ValueFlowFact.arg`), its fields after the union (`ValueFlowFact.index`).
 */

/** The crates, each with the types it starts from and the file they go to. A type lies in the first file that reaches it. */
export const CRATES = [
  {
    folder: "model",
    store: "[S: HasModel] S",
    arenas: "ModelArenas",
    macros: "crate",
    files: [
      { name: "file", roots: [{ file: "src/types/analysis.ts", type: "FileAnalysis" }] },
      {
        name: "project",
        roots: [
          { file: "src/types/analysis.ts", type: "SubProject" },
          { file: "src/types/analysis.ts", type: "SymbolLink" },
          { file: "src/types/analysis.ts", type: "HandedNeed" },
          { file: "src/types/analysis.ts", type: "ForeignBindingRule" },
        ],
      },
      {
        name: "linker",
        roots: [
          { file: "src/core/linker-boundary.ts", type: "LinkerInput" },
          { file: "src/core/linker-boundary.ts", type: "LinkerOutput" },
          { file: "src/core/linker-boundary.ts", type: "ChainInput" },
          { file: "src/core/linker-boundary.ts", type: "ChainOutput" },
        ],
      },
      { name: "plugins", roots: [{ file: "src/types/plugin-facts.ts", type: "PluginFactsTable" }] },
    ],
  },
  {
    folder: "model-output",
    store: "[] Output",
    arenas: "OutputArenas",
    macros: "model",
    files: [
      { name: "summary", roots: [{ file: "src/core/element-registry.ts", type: "NormalizedProjectAnalysis" }] },
      { name: "payload", roots: [{ file: "src/core/report-payload.ts", type: "ReportPayload" }] },
    ],
  },
];

/** The numbers that are no whole number from 0 up to 2^32. */
export const NUMBERS = {
  f64: [
    // With a fraction.
    "AnalysisCoverage.parseErrors.worst.ratio",
    "BlastRadiusInfo.impactScore",
    "CoChangePair.score",
    "FileAnalysis.parseErrors.ratio",
    "FileChurnInfo.fixScore",
    "HealthScore.dimensions.count",
    "HealthScore.dimensions.rate",
    "HotspotInfo.score",
    "NormBlastRadiusInfo.impactScore",
    "NormFileComplexity.averageComplexity",
    "PayloadComplexity.average",
    "ProjectAnalysis.cohesion",
    "RefactorPressureInfo.score",
    "RefactorPressureInfo.confidence",
    "RefactorPressureInfo.components.complexity",
    "RefactorPressureInfo.components.size",
    "RefactorPressureInfo.components.coupling",
    "RefactorPressureInfo.components.churn",
    "RefactorPressureInfo.components.responsibility",
    "ReportPayload.cohesion",
    "RiskVerdict.confidence",
    "Suggestion.confidence",
    // As the analyzed code wrote it, which has no bound.
    "DeployedService.hostPorts",
    "RouteResponseInfo.status",
    "ScreenComponentInfo.origin.left",
    "ScreenComponentInfo.origin.top",
    "ScreenComponentInfo.position.left",
    "ScreenComponentInfo.position.top",
    "ScreenComponentInfo.position.width",
    "ScreenComponentInfo.position.height",
    "ScreenConstraints.maxLength",
    "ScreenInfo.dimensions.width",
    "ScreenInfo.dimensions.height",
    "ServerListen.port",
    "ServiceAddress.port",
    // A time: a clock set back makes it negative.
    "AnalysisProvenance.stageTimings.ms",
    "LspStats.enhancementTimeMs",
  ],
  /** -1 for none. */
  i32: [
    "ValueFlowFact.index",
    "CallArgOrigin.index",
    "ParamColumn.hops.arg",
    "FunctionInfo.localTypes.fromIndex",
    "FunctionInfo.localTypes.fromInner",
  ],
};

/** The texts that are paths of files. The others may be one, but a run holds none that must be. */
export const FILES = {
  /** Always an analyzed file. */
  FileId: ["FileAnalysis.filePath", "TypeReference.sourceFile", "HandedNeed.owner.file", "AnalysisPatch.file", "AttributeWriteSite.file", "AttributeWriteSite.typeFile", "LibraryTypeNames.file"],
  /** An analyzed file, or another path. */
  FileRef: [
    // A language server answers for every file of the project, analyzed or not (`node_modules/scoreboard/index.d.ts`).
    "SymbolLink.sourceFile",
    "SymbolLink.targetFile",
    "ScreenInfo.filePath",
    "ScreenInfo.renderedBy.filePath",
    "ScreenInfo.invokedBy.filePath",
    "ScreenInfo.codeFiles",
    "SecurityIssue.filePath",
    "SecurityIssue.entries.file",
    "SecurityIssue.flow.file",
    "ProxyRule.file",
    "CallOrigin.evidence.file",
    "RouteInfo.componentPath",
  ],
};

/** The fields whose value is data no type describes. It is kept as JSON. */
export const OPAQUE = ["RouteFact.data"];

/** The fields that are not in the JSON of an output. */
export const MEMORY = {
  /** The Rust record holds it too: a run sets it. A recording of one has it. */
  rust: ["SymbolLink.handed"],
  /** Only the TypeScript side of a run has it. */
  typescript: ["CallInfo.headIsSubject", "TypeReference.resolvedTargetFile", "DataSourceInfo.getterReads"],
};

/**
 * The records with many optional fields, each with those that lie in it: what at least one in twenty of them has, or
 * what is a byte. The others lie outside it (`rare.rs`). A record not listed holds all of its fields.
 */
export const INLINE = {
  FileAnalysis: [
    "lineCount",
    "templateTree",
    "complexities",
    "typeReferences",
    "frontEnd",
    "packageReferences",
    "propFlows",
    "moduleNames",
    "pathArgCalls",
    "inlineModules",
    "pathReferences",
    "declaredNamespace",
    "routeFacts",
    "moduleValueFlow",
    "unreadPropBindings",
  ],
  CallInfo: ["column", "argCount", "argCountApproximate", "confidence", "receiverType", "member", "read", "moduleMember"],
  FunctionInfo: ["valueFlow", "localTypes", "restrictedTo", "fieldReads", "testCase", "doc", "fieldWrites", "visibility"],
  "FunctionInfo.localTypes": ["from", "awaited", "fromIndex", "line"],
  ImportInfo: ["inScope", "rewritten", "namesOnly", "lateReads", "includeStem"],
  ParamInfo: ["argumentLabel", "typeAsWritten"],
  PropertyInfo: ["isRequired", "decorators"],
  ClassInfo: ["callBuilds", "restrictedTo", "kind", "doc", "markers", "idPath", "extension", "namespace"],
  DataSourceInfo: ["access", "entity", "column"],
  ValueCell: ["member"],
  "ValueFlowFact.arg": ["name"],
  RouteInfo: ["auth", "middlewareCalls", "owner", "params", "componentPath", "name", "responses"],
  SymbolLink: ["sourceColumn", "strategy", "relation", "confidence"],
};

/** The most bytes a record may take, for those a run holds the most of: a new field that few have belongs outside them. */
export const SIZES = {
  CallInfo: 40,
  FunctionInfo: 92,
  "FunctionInfo.localTypes": 32,
  SymbolLink: 60,
  TypeReference: 28,
  ValueCell: 12,
  ValueFlowFact: 8,
  "ValueFlowFact.arg": 24,
};

/** Names in Rust where the one of the type says too little there. */
export const NAMES = {
  "src/core/report-payload.ts#FileRef": "PayloadFile",
};
