// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;
use model::*;

model::records! { [] Output;
    ReportPayload {
        required {
            project_name: Str = "projectName",
            project_root: Str = "projectRoot",
            analyzed_at: Str = "analyzedAt",
            frameworks: List<ReportPayloadFrameworks> = "frameworks",
            files: List<Str> = "files",
            interactive_elements: List<ProjectAnalysisInteractiveElements> = "interactiveElements",
            link_graph: List<PayloadLink> = "linkGraph",
            screens: List<ScreenInfo> = "screens",
            component_usage: List<ReportPayloadComponentUsage> = "componentUsage",
            symbol_links: List<PayloadSymbolLink> = "symbolLinks",
            component_launches: List<ComponentLaunch> = "componentLaunches",
            sub_projects: List<SubProject> = "subProjects",
            file_projects: Dict<Str> = "fileProjects",
            route_map: List<PayloadRoute> = "routeMap",
            api_calls: List<PayloadApiCall> = "apiCalls",
            project_dependencies: List<ProjectDependency> = "projectDependencies",
            component_graph: List<ReportPayloadComponentGraph> = "componentGraph",
            file_layer_map: Dict<Str> = "fileLayerMap",
            generated_roots: List<Str> = "generatedRoots",
            unused_files: List<Str> = "unusedFiles",
            dead_code: Option<Id<DeadCodeReport>> = "deadCode",
            health_score: Option<Id<HealthScore>> = "healthScore",
            patterns: List<PatternInfo> = "patterns",
            security_issues: List<SecurityIssue> = "securityIssues",
            complexity: List<PayloadComplexity> = "complexity",
            suggestions: List<Suggestion> = "suggestions",
            duplicates: List<DuplicateGroup> = "duplicates",
            layer_violations: List<LayerViolation> = "layerViolations",
            blast_radius: List<PayloadBlastRow> = "blastRadius",
            file_churn: List<ReportPayloadFileChurn> = "fileChurn",
            hotspots: List<ReportPayloadHotspots> = "hotspots",
            god_nodes: List<ProjectAnalysisGodNodes> = "godNodes",
            surprising_connections: List<ProjectAnalysisSurprisingConnections> = "surprisingConnections",
            suggested_questions: List<ProjectAnalysisSuggestedQuestions> = "suggestedQuestions",
            confidence_counts: Option<Id<ProjectAnalysisConfidenceCounts>> = "confidenceCounts",
            communities: Dict<List<Str>> = "communities",
            cohesion: Dict<f64> = "cohesion",
            skipped_sensitive: List<Str> = "skippedSensitive",
            class_graph: Option<Id<PayloadClassGraph>> = "classGraph",
            data_access_graph: Option<Id<DataAccessGraph>> = "dataAccessGraph",
            entity_graph: Option<Id<EntityGraph>> = "entityGraph",
            symbol_data_access: List<SymbolDataAccess> = "symbolDataAccess",
            symbol_reach: List<SymbolReachSummary> = "symbolReach",
            data_flows: List<DataFlowPath> = "dataFlows",
            migrations: List<MigrationInfo> = "migrations",
            external_packages: List<ExternalPackage> = "externalPackages",
            deployment: Option<Id<DeploymentModel>> = "deployment",
            deferred_fields: List<Str> = "deferredFields",
        }
        optional {
            load_safe_edges: Dict<List<Str>> = "loadSafeEdges",
            late_read_edges: Dict<List<Str>> = "lateReadEdges",
            type_only_edges: Dict<List<Str>> = "typeOnlyEdges",
            dynamic_import_edges: Dict<List<Str>> = "dynamicImportEdges",
            community_names: Dict<CommunityName> = "communityNames",
            extractor_version: Str = "extractorVersion",
            screen_flow: Id<ScreenFlow> = "screenFlow",
            entry_points: List<ReportPayloadEntryPoints> = "entryPoints",
            api_calls_linked: bool = "apiCallsLinked",
            route_gaps: Id<ReportPayloadRouteGaps> = "routeGaps",
            contract_findings: List<ContractFinding> = "contractFindings",
            git_history_skipped: Str = "gitHistorySkipped",
            symbol_signatures: List<SymbolSignature> = "symbolSignatures",
            system_calls: List<SystemCallUse> = "systemCalls",
            wire_strings: List<Str> = "wireStrings",
        }
    }
    ReportPayloadFrameworks {
        required {
            name: Str = "name",
            confidence: Str = "confidence",
        }
    }
    ProjectAnalysisInteractiveElements {
        required {
            element: InteractiveElementInfoElement = "element",
            event: Str = "event",
            handler: Option<Str> = "handler",
            line: u32 = "line",
            file_path: Str = "filePath",
        }
        optional {
            handler_object: Str = "handlerObject",
            calls: List<Str> = "calls",
            component: Str = "component",
            component_candidates: List<Str> = "componentCandidates",
            request: Id<InteractiveElementInfoRequest> = "request",
            column: Num = "column",
            own_view_post: True = "ownViewPost",
            component_scope: Str = "componentScope",
            targeted: True = "targeted",
            caption: Str = "caption",
            scope: List<InteractiveElementInfoScope> = "scope",
            selector: Str = "selector",
        }
    }
    ReportPayloadComponentUsage {
        required {
            name: Str = "name",
            target: Option<Str> = "target",
            file_path: Str = "filePath",
            line: u32 = "line",
        }
    }
    ComponentLaunch {
        required {
            source_file: Str = "sourceFile",
            source_symbol: Str = "sourceSymbol",
            target_file: Str = "targetFile",
            launcher: Str = "launcher",
            line: u32 = "line",
        }
        optional {
            source_screen: Str = "sourceScreen",
            target_screen: Str = "targetScreen",
            confidence: Confidence = "confidence",
        }
    }
    ReportPayloadEntryPoints {
        required {
            kind: Str = "kind",
            name: Str = "name",
            file_path: Str = "filePath",
        }
        optional {
            project_id: Str = "projectId",
        }
    }
    PayloadRoute {
        required {
            path: Str = "path",
            http_method: Option<Str> = "httpMethod",
            kind: Str = "kind",
            handler: Option<Str> = "handler",
            line: u32 = "line",
            file_path: Option<Str> = "filePath",
        }
        optional {
            param_feeds: List<ParamFeedsParamFeeds> = "paramFeeds",
            param_untraced: Dict<u32> = "paramUntraced",
            webhook: Id<RouteInfoWebhook> = "webhook",
            middleware: List<Str> = "middleware",
            auth: Id<RouteAuthInfo> = "auth",
            versions: List<Str> = "versions",
            deprecated_versions: List<Str> = "deprecatedVersions",
            params: List<RouteParamInfo> = "params",
            request_schema: Id<JsonSchemaNode> = "requestSchema",
            project_id: Str = "projectId",
            consumed: True = "consumed",
            internal: True = "internal",
        }
    }
    ParamFeedsParamFeeds {
        required {
            param: Str = "param",
            kind: Str = "kind",
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            name: Str = "name",
            value: Str = "value",
            screen: Str = "screen",
            route_path: Str = "routePath",
            in_route_path: bool = "inRoutePath",
            via: List<Str> = "via",
        }
    }
    PayloadApiCall {
        required {
            name: Str = "name",
            target: Option<Str> = "target",
            file_path: Str = "filePath",
            line: u32 = "line",
        }
        optional {
            origin: Id<PayloadApiCallOrigin> = "origin",
            route: Id<PayloadApiCallRoute> = "route",
        }
    }
    PayloadApiCallOrigin {
        required {
            host: Str = "host",
            external: True = "external",
        }
        optional {
            service: Str = "service",
        }
    }
    PayloadApiCallRoute {
        required {
            method: Option<Str> = "method",
            path: Str = "path",
            file: Str = "file",
            line: u32 = "line",
            confidence: Confidence = "confidence",
        }
        optional {
            handler: Str = "handler",
            project: Str = "project",
            via: PayloadApiCallRouteVia = "via",
        }
    }
    ReportPayloadRouteGaps {
        required {
            misses: List<ApiCallMiss> = "misses",
            missed_count: u32 = "missedCount",
            uncalled: List<ApiRouteLinkStatsUncalled> = "uncalled",
            uncalled_count: u32 = "uncalledCount",
        }
    }
    DeadCodeReport {
        required {
            languages: List<Language> = "languages",
            judged_files: u32 = "judgedFiles",
            entry_files: u32 = "entryFiles",
            files: List<UnreachableFile> = "files",
            exports: List<UnusedExport> = "exports",
        }
        optional {
            entries: List<DeadCodeReportEntries> = "entries",
            skipped_projects: List<DeadCodeReportSkippedProjects> = "skippedProjects",
            unresolved_imports: Num = "unresolvedImports",
            unused_imports: List<DeadCodeReportUnusedImports> = "unusedImports",
            unused_import_count: Num = "unusedImportCount",
        }
    }
    UnreachableFile {
        required {
            file_path: Str = "filePath",
            confidence: Confidence = "confidence",
            dead_importers: u32 = "deadImporters",
        }
        optional {
            line_count: Num = "lineCount",
        }
    }
    UnusedExport {
        required {
            file_path: Str = "filePath",
            name: Str = "name",
            kind: UnusedExportKind = "kind",
            line: u32 = "line",
            used_in_file: bool = "usedInFile",
        }
        optional {
            confidence: Confidence = "confidence",
            reasons: List<UnusedExportReason> = "reasons",
        }
    }
    PatternInfo {
        required {
            kind: PatternKind = "kind",
            name: Str = "name",
            file_path: Str = "filePath",
            line: u32 = "line",
            confidence: PatternInfoConfidence = "confidence",
            detail: Str = "detail",
        }
        optional {
            entries: List<PatternEntry> = "entries",
            r#loop: Id<PatternInfoLoop> = "loop",
            role: PatternInfoRole = "role",
            reach: Id<PatternInfoReach> = "reach",
            seams: List<FileSeam> = "seams",
        }
    }
    Suggestion {
        required {
            priority: SuggestionPriority = "priority",
            category: Str = "category",
            message: Str = "message",
            actionable: Str = "actionable",
        }
        optional {
            file_path: Str = "filePath",
            evidence: List<Str> = "evidence",
            confidence: f64 = "confidence",
        }
    }
    DuplicateGroup {
        required {
            function_name: Str = "functionName",
            occurrences: List<DuplicateGroupOccurrences> = "occurrences",
            kind: DuplicateGroupKind = "kind",
        }
    }
    DuplicateGroupOccurrences {
        required {
            file_path: Str = "filePath",
            line: u32 = "line",
            similarity: u32 = "similarity",
        }
    }
    LayerViolation {
        required {
            source_file: Str = "sourceFile",
            source_layer: ArchLayer = "sourceLayer",
            target_file: Str = "targetFile",
            target_layer: ArchLayer = "targetLayer",
            import_specifier: Str = "importSpecifier",
            line: u32 = "line",
        }
        optional {
            rule: Str = "rule",
            severity: LayerViolationSeverity = "severity",
            cycle: List<Str> = "cycle",
        }
    }
    PayloadBlastRow {
        required {
            direct_dependents: u32 = "directDependents",
            transitive_dependents: u32 = "transitiveDependents",
            impact_score: f64 = "impactScore",
            centrality: u32 = "centrality",
            level: BlastRadiusInfoLevel = "level",
            change_risk: BlastRadiusInfoChangeRisk = "changeRisk",
            max_depth: u32 = "maxDepth",
            file_path: PayloadFile = "filePath",
            affected_files: List<PayloadFile> = "affectedFiles",
            transitive_files: List<PayloadFile> = "transitiveFiles",
            depends_on: List<PayloadFile> = "dependsOn",
            exported_symbols: List<PayloadBlastRowExportedSymbols> = "exportedSymbols",
        }
        optional {
            kind: BlastRadiusInfoKind = "kind",
            context_burden: Id<ContextBurden> = "contextBurden",
            verdict: Id<RiskVerdict> = "verdict",
            untested_dependents: Num = "untestedDependents",
            type_usages: List<PayloadBlastRowTypeUsages> = "typeUsages",
            tests: Id<PayloadBlastRowTests> = "tests",
            trace_impact: Id<PayloadBlastRowTraceImpact> = "traceImpact",
        }
    }
    PayloadBlastRowExportedSymbols {
        required {
            name: Str = "name",
            used_by_count: u32 = "usedByCount",
            callers: List<PayloadBlastRowExportedSymbolsCallers> = "callers",
        }
    }
    PayloadBlastRowExportedSymbolsCallers {
        required {
            file: PayloadFile = "file",
            line: u32 = "line",
        }
    }
    PayloadBlastRowTypeUsages {
        required {
            type_name: Str = "typeName",
            defined_at: Id<TypeUsageSummaryDefinedAt> = "definedAt",
            usage_by_kind: Dict<u32, TypeUsageKind> = "usageByKind",
            total_usages: u32 = "totalUsages",
            impact_score: u32 = "impactScore",
            level: TypeUsageSummaryLevel = "level",
            change_risk: TypeUsageSummaryChangeRisk = "changeRisk",
            used_by_files: List<PayloadFile> = "usedByFiles",
            usages_by_file: List<PayloadBlastRowTypeUsagesUsagesByFile> = "usagesByFile",
        }
    }
    TypeUsageSummaryDefinedAt {
        required {
            line: u32 = "line",
            is_interface: bool = "isInterface",
        }
    }
    PayloadBlastRowTypeUsagesUsagesByFile {
        required {
            count: u32 = "count",
            by_kind: Dict<u32, TypeUsageKind> = "byKind",
            sites: List<TypeUsageByFileSites> = "sites",
            file_path: PayloadFile = "filePath",
        }
    }
    TypeUsageByFileSites {
        required {
            symbol: Str = "symbol",
            line: u32 = "line",
            kind: TypeUsageKind = "kind",
        }
    }
    PayloadBlastRowTests {
        required {
            reaching: u32 = "reaching",
            sample: List<PayloadBlastRowTestsSample> = "sample",
        }
    }
    PayloadBlastRowTestsSample {
        required {
            file: PayloadFile = "file",
            symbol: Str = "symbol",
            depth: u32 = "depth",
        }
    }
    PayloadBlastRowTraceImpact {
        required {
            screen_count: u32 = "screenCount",
            route_count: u32 = "routeCount",
            entities: List<Str> = "entities",
            entity_count: u32 = "entityCount",
            queues: List<Str> = "queues",
            queue_count: u32 = "queueCount",
            screens: List<PayloadBlastRowTraceImpactScreens> = "screens",
            routes: List<PayloadBlastRowTraceImpactRoutes> = "routes",
        }
    }
    PayloadBlastRowTraceImpactScreens {
        required {
            name: Str = "name",
            route: Option<Str> = "route",
            file: PayloadFile = "file",
        }
    }
    PayloadBlastRowTraceImpactRoutes {
        required {
            method: Option<Str> = "method",
            path: Str = "path",
            line: u32 = "line",
            file: PayloadFile = "file",
        }
    }
    ReportPayloadFileChurn {
        required {
            commits: u32 = "commits",
            additions: u32 = "additions",
            deletions: u32 = "deletions",
            last_touched: Str = "lastTouched",
            authors: List<Str> = "authors",
            author_count: u32 = "authorCount",
            file: PayloadFile = "file",
        }
        optional {
            author_shares: List<FileChurnInfoAuthorShares> = "authorShares",
            bus_factor: Num = "busFactor",
            fixes: Num = "fixes",
            last_fix: Str = "lastFix",
            fix_score: f64 = "fixScore",
        }
    }
    ReportPayloadHotspots {
        required {
            score: f64 = "score",
            commits: u32 = "commits",
            total_complexity: u32 = "totalComplexity",
            file: PayloadFile = "file",
        }
    }
    ProjectAnalysisGodNodes {
        required {
            file: Str = "file",
            degree: u32 = "degree",
        }
    }
    ProjectAnalysisSurprisingConnections {
        required {
            source: Str = "source",
            target: Str = "target",
            relation: Str = "relation",
            score: u32 = "score",
            reason: Str = "reason",
        }
        optional {
            confidence: Confidence = "confidence",
        }
    }
    PayloadClassGraph {
        required {
            nodes: List<PayloadClassGraphNodes> = "nodes",
            edges: List<PayloadClassGraphEdges> = "edges",
        }
    }
    PayloadClassGraphNodes {
        required {
            id: Str = "id",
            name: Str = "name",
            is_interface: bool = "isInterface",
            is_external: bool = "isExternal",
            is_file: bool = "isFile",
            inbound_count: u32 = "inboundCount",
            outbound_count: u32 = "outboundCount",
            file_path: PayloadFile = "filePath",
        }
        optional {
            is_entity: bool = "isEntity",
            orm: Option<Str> = "orm",
        }
    }
    PayloadClassGraphEdges {
        required {
            by_kind: Dict<u32, TypeUsageKind> = "byKind",
            total: u32 = "total",
            category: ClassGraphEdgeCategory = "category",
            source: PayloadClassGraphEdgesSource = "source",
            target: PayloadClassGraphEdgesTarget = "target",
        }
    }
    DataAccessGraph {
        required {
            nodes: List<DataAccessNode> = "nodes",
            edges: List<DataAccessEdge> = "edges",
        }
    }
    DataAccessNode {
        required {
            id: Str = "id",
            name: Str = "name",
            kind: DataAccessNodeKind = "kind",
            file_path: Str = "filePath",
            inbound_count: u32 = "inboundCount",
            outbound_count: u32 = "outboundCount",
        }
        optional {
            broker: Str = "broker",
            reason: Str = "reason",
            contract: True = "contract",
            unimplemented: True = "unimplemented",
            contract_files: List<Str> = "contractFiles",
        }
    }
    DataAccessEdge {
        required {
            source: Str = "source",
            target: Str = "target",
            calls: List<DataAccessEdgeCall> = "calls",
            total: u32 = "total",
        }
    }
    EntityGraph {
        required {
            nodes: List<EntityGraphNode> = "nodes",
            edges: List<EntityGraphEdge> = "edges",
        }
    }
    EntityGraphNode {
        required {
            id: Str = "id",
            name: Str = "name",
            orm: Option<Str> = "orm",
            kind: EntityGraphNodeKind = "kind",
            file_path: Str = "filePath",
            columns: List<EntityGraphColumn> = "columns",
            line: u32 = "line",
        }
        optional {
            table: Str = "table",
            origin: EntityGraphNodeOrigin = "origin",
            referencing_models: List<EntityModelRef> = "referencingModels",
        }
    }
    EntityModelRef {
        required {
            id: Str = "id",
            name: Str = "name",
            file_path: Str = "filePath",
            is_interface: bool = "isInterface",
            kinds: List<TypeUsageKind> = "kinds",
            count: u32 = "count",
        }
    }
    EntityGraphEdge {
        required {
            source: Str = "source",
            target: Str = "target",
            source_cardinality: EntityGraphEdgeSourceCardinality = "sourceCardinality",
            target_cardinality: EntityGraphEdgeTargetCardinality = "targetCardinality",
            fields: List<Str> = "fields",
        }
        optional {
            foreign_key: Option<Str> = "foreignKey",
            join_table: Option<Str> = "joinTable",
            orm: Option<Str> = "orm",
            confidence: Confidence = "confidence",
            self_ref: bool = "selfRef",
        }
    }
    SymbolDataAccess {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            symbol_line: u32 = "symbolLine",
            entity: Str = "entity",
            entity_matched: bool = "entityMatched",
            datastore: Option<Str> = "datastore",
            sites: List<SymbolDataAccessSites> = "sites",
        }
        optional {
            access: SymbolDataAccessAccess = "access",
            broker: Str = "broker",
        }
    }
    SymbolReachSummary {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            effects: List<ReachedEffect> = "effects",
            effect_counts: Dict<u32, DataEffectKind> = "effectCounts",
            has_transitive: bool = "hasTransitive",
        }
    }
    ReachedEffect {
        required {
            kind: DataEffectKind = "kind",
            resource: Str = "resource",
            origin_file: Str = "originFile",
            origin_symbol: Str = "originSymbol",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
        }
        optional {
            via_binding: True = "viaBinding",
            type_argument: True = "typeArgument",
        }
    }
    SymbolSignature {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            params: List<SignatureType> = "params",
        }
        optional {
            returns: Id<SignatureType> = "returns",
        }
    }
    SignatureType {
        required {
            r#type: Option<Str> = "type",
        }
        optional {
            name: Str = "name",
            models: List<SignatureModel> = "models",
        }
    }
    SignatureModel {
        required {
            name: Str = "name",
            file: Str = "file",
        }
        optional {
            entity: bool = "entity",
        }
    }
    SystemCallUse {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            symbol_line: u32 = "symbolLine",
            name: Str = "name",
            lines: List<u32> = "lines",
        }
    }
    DataFlowPath {
        required {
            entry_kind: DataFlowPathEntryKind = "entryKind",
            entry_label: Str = "entryLabel",
            entry_file: Str = "entryFile",
            effect: DataEffectKind = "effect",
            resource: Str = "resource",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
        }
        optional {
            via: List<FlowHop> = "via",
            via_middleware: bool = "viaMiddleware",
            criticality: Id<FlowCriticality> = "criticality",
        }
    }
    FlowHop {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
        }
        optional {
            line: Num = "line",
        }
    }
    MigrationInfo {
        required {
            file_path: Str = "filePath",
            ecosystem: MigrationInfoEcosystem = "ecosystem",
            name: Str = "name",
            order: Str = "order",
        }
    }
}

model::tuples! { [] Output;
    PayloadLink {
        required {
            source: PayloadFile = "source",
            target: PayloadFile = "target",
            proximity: LinkProximity = "proximity",
            reason: u32 = "reason",
            calls: List<u32> = "calls",
        }
        optional {
            confidence: Num = "confidence",
        }
    }
    PayloadSymbolLink {
        required {
            source_file: PayloadFile = "sourceFile",
            source_symbol: u32 = "sourceSymbol",
            source_line: u32 = "sourceLine",
            call_name: u32 = "callName",
            target_file: PayloadFile = "targetFile",
            target_symbol: u32 = "targetSymbol",
            target_line: u32 = "targetLine",
        }
        optional {
            meta: Num = "meta",
            via_usage: PayloadSymbolLinkViaUsage = "viaUsage",
            gate_kind: Num = "gateKind",
            via_macro: Str = "viaMacro",
        }
    }
    PayloadSymbolLinkViaUsageItem {
        required {
            file: PayloadFile = "file",
            line: u32 = "line",
        }
        rest {
            through: PayloadFile = "through",
        }
    }
    ReportPayloadComponentGraph {
        required {
            file: PayloadFile = "file",
            dependencies: List<PayloadFile> = "dependencies",
        }
    }
    PayloadComplexity {
        required {
            file: PayloadFile = "file",
            total: u32 = "total",
            max: u32 = "max",
            average: f64 = "average",
            functions: List<PayloadComplexityFunctions> = "functions",
        }
    }
    PayloadComplexityFunctions {
        required {
            name: u32 = "name",
            complexity: u32 = "complexity",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
}

model::choices! { [] Output;
    PayloadFile {
        Number(u32) = Number,
        Text(Str) = Text,
    }
    PayloadSymbolLinkViaUsage {
        Number(PayloadSymbolLinkViaUsage0) = Number,
        List(List<PayloadSymbolLinkViaUsageItem>) = List,
    }
    PayloadClassGraphEdgesSource {
        Number(u32) = Number,
        Text(Str) = Text,
    }
    PayloadClassGraphEdgesTarget {
        Number(u32) = Number,
        Text(Str) = Text,
    }
}
