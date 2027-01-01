// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;
use model::*;

model::records! { [] Output;
    NormalizedProjectAnalysis {
        required {
            project_root: Str = "projectRoot",
            detected_frameworks: List<FrameworkDetection> = "detectedFrameworks",
            sub_projects: List<SubProject> = "subProjects",
            file_projects: Dict<Str> = "fileProjects",
            files: List<Str> = "files",
            analyzed_at: Str = "analyzedAt",
            schema_version: u32 = "schemaVersion",
            elements: List<ElementInfo> = "elements",
            symbol_links: List<NormSymbolLink> = "symbolLinks",
            component_graph: Dict<List<PageRef>> = "componentGraph",
            link_graph: List<NormLinkInfo> = "linkGraph",
            route_map: List<NormRouteInfo> = "routeMap",
            api_calls: List<NormApiCall> = "apiCalls",
            interactive_elements: List<NormInteractiveElement> = "interactiveElements",
            events: List<NormEventEntry> = "events",
            screens: List<NormScreenInfo> = "screens",
        }
        optional {
            file_references: Dict<List<FileReference>> = "fileReferences",
            external_services: List<ProjectAnalysisExternalServices> = "externalServices",
            entry_points: List<ProjectAnalysisEntryPoints> = "entryPoints",
            project_commands: List<ProjectAnalysisProjectCommands> = "projectCommands",
            test_setup_runs: List<ProjectAnalysisTestSetupRuns> = "testSetupRuns",
            test_navigations: List<TestNavigationRow> = "testNavigations",
            page_parts: Dict<List<Str>> = "pageParts",
            mocked_modules: Dict<List<Str>> = "mockedModules",
            param_origins: List<ParamOrigin> = "paramOrigins",
            param_columns: List<ParamColumn> = "paramColumns",
            api_route_link_stats: Id<ApiRouteLinkStats> = "apiRouteLinkStats",
            contract_findings: List<ContractFinding> = "contractFindings",
            project_dependencies: List<ProjectDependency> = "projectDependencies",
            service_addresses: List<ServiceAddress> = "serviceAddresses",
            proxy_rules: List<ProjectAnalysisProxyRules> = "proxyRules",
            screen_flow: Id<ScreenFlow> = "screenFlow",
            lsp_stats: Id<LspStats> = "lspStats",
            test_directories: List<Str> = "testDirectories",
            source_revision: Id<ProjectAnalysisSourceRevision> = "sourceRevision",
            coverage: Id<AnalysisCoverage> = "coverage",
            type_only_edges: Dict<List<Str>> = "typeOnlyEdges",
            star_reexports: Dict<Dict<Str>> = "starReexports",
            dynamic_import_edges: Dict<List<Str>> = "dynamicImportEdges",
            load_safe_edges: Dict<List<Str>> = "loadSafeEdges",
            late_read_edges: Dict<List<Str>> = "lateReadEdges",
            history_secrets: Id<HistorySecretsReport> = "historySecrets",
            doc_drift: Id<DocDriftReport> = "docDrift",
            test_coverage: Id<TestCoverageReport> = "testCoverage",
            test_functions: Dict<List<TestFunctionRow>> = "testFunctions",
            test_suites: Dict<Dict<Str>> = "testSuites",
            test_targets: List<ProjectAnalysisTestTargets> = "testTargets",
            imported_findings: List<ProjectAnalysisImportedFindings> = "importedFindings",
            rule_verdicts: List<RuleVerdict> = "ruleVerdicts",
            health_score: Id<HealthScore> = "healthScore",
            co_change: List<CoChangePair> = "coChange",
            code_owners: Id<ProjectAnalysisCodeOwners> = "codeOwners",
            file_layer_map: Dict<ArchLayer> = "fileLayerMap",
            file_layer_reasons: Dict<Str> = "fileLayerReasons",
            file_layer_alternates: Dict<List<ProjectAnalysisFileLayerAlternates>> = "fileLayerAlternates",
            file_layer_conflicts: List<ProjectAnalysisFileLayerConflicts> = "fileLayerConflicts",
            provenance: Id<AnalysisProvenance> = "provenance",
            generated_roots: List<Str> = "generatedRoots",
            confidence_counts: Id<ProjectAnalysisConfidenceCounts> = "confidenceCounts",
            unread_code: List<UnreadCode> = "unreadCode",
            skipped_sensitive: List<Str> = "skippedSensitive",
            skipped_symlinks: List<Str> = "skippedSymlinks",
            failed_files: List<ProjectAnalysisFailedFiles> = "failedFiles",
            community_names: Dict<CommunityName> = "communityNames",
            cohesion: Dict<f64> = "cohesion",
            suggested_questions: List<ProjectAnalysisSuggestedQuestions> = "suggestedQuestions",
            external_packages: List<ExternalPackage> = "externalPackages",
            deployment: Id<DeploymentModel> = "deployment",
            config_keys: List<ConfigKeyUse> = "configKeys",
            field_writes: List<FieldWriteRow> = "fieldWrites",
            field_reads: List<FieldReadRow> = "fieldReads",
            thrown_types: List<ThrownTypeRow> = "thrownTypes",
            config_files: List<ConfigFileUse> = "configFiles",
            env_vars: List<ProjectAnalysisEnvVars> = "envVars",
            ci_deploys: List<CiDeploy> = "ciDeploys",
            complexity: List<NormFileComplexity> = "complexity",
            class_graph: Id<NormClassGraph> = "classGraph",
            entity_graph: Id<NormEntityGraph> = "entityGraph",
            blast_radius: List<NormBlastRadiusInfo> = "blastRadius",
            data_access_graph: Id<NormDataAccessGraph> = "dataAccessGraph",
            communities: Dict<List<PageRef>> = "communities",
            god_nodes: List<NormalizedProjectAnalysisGodNodes> = "godNodes",
            surprising_connections: List<NormSurprisingConnection> = "surprisingConnections",
            api_route_links: List<NormApiRouteLink> = "apiRouteLinks",
            component_usage: List<NormComponentUsage> = "componentUsage",
            component_launches: List<NormComponentLaunch> = "componentLaunches",
            patterns: List<NormPatternInfo> = "patterns",
            security_issues: List<NormSecurityIssue> = "securityIssues",
            suggestions: List<NormSuggestion> = "suggestions",
            duplicates: List<NormDuplicateGroup> = "duplicates",
            layer_violations: List<NormLayerViolation> = "layerViolations",
            migrations: List<NormMigrationInfo> = "migrations",
            symbol_data_access: List<NormSymbolDataAccess> = "symbolDataAccess",
            file_churn: List<NormFileChurnInfo> = "fileChurn",
            hotspots: List<NormHotspotInfo> = "hotspots",
            responsibility_profiles: List<NormResponsibilityProfile> = "responsibilityProfiles",
            refactor_pressure: List<NormRefactorPressureInfo> = "refactorPressure",
            symbol_reach: List<NormSymbolReachSummary> = "symbolReach",
            symbol_signatures: List<NormSymbolSignature> = "symbolSignatures",
            system_calls: List<NormSystemCallUse> = "systemCalls",
            data_flows: List<NormDataFlowPath> = "dataFlows",
            unused_files: List<PageRef> = "unusedFiles",
            dead_code: Id<NormDeadCodeReport> = "deadCode",
        }
    }
    FileReference {
        required {
            to: Str = "to",
            construct: FileReferenceConstruct = "construct",
            resolved: bool = "resolved",
        }
        optional {
            line: Num = "line",
            kind: FileReferenceKind = "kind",
        }
    }
    ProjectAnalysisExternalServices {
        required {
            name: Str = "name",
            known: bool = "known",
            hosts: List<Str> = "hosts",
            calls: u32 = "calls",
            files: List<Str> = "files",
        }
    }
    ProjectAnalysisEntryPoints {
        required {
            kind: EntryPointInfoKind = "kind",
            name: Str = "name",
            line: u32 = "line",
            file_path: Str = "filePath",
        }
        optional {
            handler: Str = "handler",
            framework: Str = "framework",
            schedule: Str = "schedule",
            project_id: Str = "projectId",
        }
    }
    ProjectAnalysisProjectCommands {
        required {
            project_id: Str = "projectId",
            root: Str = "root",
            kind: ProjectAnalysisProjectCommandsKind = "kind",
            command: Str = "command",
            source: Str = "source",
        }
    }
    ProjectAnalysisTestSetupRuns {
        required {
            file: Str = "file",
            reason: Str = "reason",
        }
    }
    TestNavigationRow {
        required {
            file: Str = "file",
            line: u32 = "line",
            path: Str = "path",
        }
        optional {
            symbol: Str = "symbol",
            screens: List<Str> = "screens",
            entry: Str = "entry",
        }
    }
    ParamOrigin {
        required {
            sink: Id<ParamOriginSink> = "sink",
            origin: ParamOriginOrigin = "origin",
            hops: List<ParamOriginHops> = "hops",
            confidence: Confidence = "confidence",
        }
        optional {
            derivation: List<ParamOriginDerivation> = "derivation",
            route: Id<ParamOriginRoute> = "route",
        }
    }
    ParamOriginSink {
        required {
            file: Str = "file",
            line: u32 = "line",
            url: Str = "url",
            slot: Str = "slot",
        }
    }
    ParamOriginOriginRouteParamOrQueryParam {
        required {
            kind: ParamOriginOriginKind = "kind",
            name: Str = "name",
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            screen: Str = "screen",
            route_path: Str = "routePath",
            in_route_path: bool = "inRoutePath",
        }
    }
    ParamOriginOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
            file: Str = "file",
            line: u32 = "line",
        }
    }
    ParamOriginOriginUnknown {
        only {
            "kind": "unknown",
        }
        required {
            file: Str = "file",
            line: u32 = "line",
        }
    }
    ParamOriginHops {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            line: u32 = "line",
            arg: u32 = "arg",
        }
        optional {
            field: Str = "field",
        }
    }
    ParamOriginDerivationLookup {
        only {
            "kind": "lookup",
        }
        required {
            object: Str = "object",
            line: u32 = "line",
            file: Str = "file",
        }
        optional {
            field: Str = "field",
            from: Str = "from",
            from_line: Num = "fromLine",
            target: Id<ParamOriginDerivationTarget> = "target",
        }
    }
    ParamOriginDerivationTarget {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
        }
    }
    ParamOriginDerivationHelper {
        only {
            "kind": "helper",
        }
        required {
            name: Str = "name",
            line: u32 = "line",
            index: u32 = "index",
            file: Str = "file",
        }
        optional {
            field: Str = "field",
            query: True = "query",
            target: Id<ParamOriginDerivationTarget> = "target",
        }
    }
    ParamOriginDerivationReturned {
        only {
            "kind": "returned",
        }
        required {
            name: Str = "name",
            line: u32 = "line",
            index: u32 = "index",
            file: Str = "file",
        }
        optional {
            key: Str = "key",
            field: Str = "field",
            target: Id<ParamOriginDerivationTarget> = "target",
        }
    }
    ParamOriginRoute {
        required {
            file: Str = "file",
            line: u32 = "line",
            method: Option<Str> = "method",
            path: Str = "path",
            param: Str = "param",
        }
        optional {
            binding: Str = "binding",
            r#type: Str = "type",
        }
    }
    ParamColumn {
        required {
            route: Id<ParamColumnRoute> = "route",
            column: Id<ParamColumnColumn> = "column",
            hops: List<ParamColumnHops> = "hops",
            confidence: Confidence = "confidence",
        }
        optional {
            transform: Str = "transform",
        }
    }
    ParamColumnRoute {
        required {
            file: Str = "file",
            line: u32 = "line",
            method: Option<Str> = "method",
            path: Str = "path",
            param: Str = "param",
        }
        optional {
            binding: Str = "binding",
        }
    }
    ParamColumnColumn {
        required {
            entity: Option<Str> = "entity",
            field: Str = "field",
            file: Str = "file",
            line: u32 = "line",
            call: Str = "call",
        }
        optional {
            access: ParamColumnColumnAccess = "access",
        }
    }
    ParamColumnHops {
        required {
            file: Str = "file",
            symbol: Str = "symbol",
            line: u32 = "line",
            arg: i32 = "arg",
        }
        optional {
            field: Str = "field",
        }
    }
    ApiRouteLinkStats {
        required {
            calls: u32 = "calls",
            joinable: u32 = "joinable",
            linked: u32 = "linked",
            refused: Id<ApiRouteLinkStatsRefused> = "refused",
            unmatched: u32 = "unmatched",
        }
        optional {
            cross_project: Num = "crossProject",
            other_host: Num = "otherHost",
            unresolved_base: Num = "unresolvedBase",
            by_role: Id<ApiRouteLinkStatsByRole> = "byRole",
            misses: List<ApiCallMiss> = "misses",
            uncalled: List<ApiRouteLinkStatsUncalled> = "uncalled",
            uncalled_count: Num = "uncalledCount",
        }
    }
    ApiRouteLinkStatsRefused {
        required {
            method_mismatch: u32 = "methodMismatch",
            wildcard_only: u32 = "wildcardOnly",
            ambiguous_suffix: u32 = "ambiguousSuffix",
        }
        optional {
            origin_mismatch: Num = "originMismatch",
        }
    }
    ApiRouteLinkStatsByRole {
        required {
            production: u32 = "production",
            test: u32 = "test",
            generated: u32 = "generated",
        }
    }
    ApiCallMiss {
        required {
            file: Str = "file",
            line: u32 = "line",
            method: Option<Str> = "method",
            url: Str = "url",
            reason: ApiCallMissReason = "reason",
        }
        optional {
            existing: List<ApiCallMissExisting> = "existing",
        }
    }
    ApiCallMissExisting {
        required {
            method: Option<Str> = "method",
            path: Str = "path",
            file: Str = "file",
            line: u32 = "line",
        }
    }
    ApiRouteLinkStatsUncalled {
        required {
            file: Str = "file",
            line: u32 = "line",
            method: Option<Str> = "method",
            path: Str = "path",
        }
    }
    ContractFinding {
        required {
            file: Str = "file",
            line: u32 = "line",
            method: Option<Str> = "method",
            url: Str = "url",
            route: Id<ContractFindingRoute> = "route",
            kind: ContractFindingKind = "kind",
            field: Str = "field",
        }
        optional {
            expected: Str = "expected",
            actual: Str = "actual",
        }
    }
    ContractFindingRoute {
        required {
            file: Str = "file",
            line: u32 = "line",
            path: Str = "path",
        }
    }
    ProjectDependency {
        required {
            from: Str = "from",
            to: Str = "to",
            kind: ProjectDependencyKind = "kind",
            links: u32 = "links",
            confidence: Dict<u32, Confidence> = "confidence",
            endpoints: List<ProjectDependencyEndpoints> = "endpoints",
            endpoint_count: u32 = "endpointCount",
        }
        optional {
            deployment: Id<ProjectDependencyDeployment> = "deployment",
            manifest: Id<ProjectDependencyManifest> = "manifest",
            declared: Id<ProjectDependencyDeclared> = "declared",
        }
    }
    ProjectDependencyEndpoints {
        required {
            name: Str = "name",
            links: u32 = "links",
        }
    }
    ProjectDependencyDeployment {
        required {
            file: Str = "file",
        }
        optional {
            via: Str = "via",
        }
    }
    ProjectDependencyManifest {
        required {
            file: Str = "file",
            package: Str = "package",
        }
    }
    ProjectDependencyDeclared {
        required {
            file: Str = "file",
        }
    }
    ServiceAddress {
        required {
            host: Str = "host",
            project: Str = "project",
            source: ServiceAddressSource = "source",
            file: Str = "file",
        }
        optional {
            port: f64 = "port",
        }
    }
    ProjectAnalysisProxyRules {
        required {
            path_prefix: Str = "pathPrefix",
            target: Str = "target",
            via: Str = "via",
            file: FileRef = "file",
            project: Str = "project",
        }
        optional {
            rewrite_to: Str = "rewriteTo",
            line: Num = "line",
        }
    }
    ScreenFlow {
        required {
            nodes: List<ScreenFlowNode> = "nodes",
            edges: List<ScreenFlowEdge> = "edges",
        }
    }
    ScreenFlowNode {
        required {
            id: Str = "id",
            name: Str = "name",
            kind: ScreenFlowNodeKind = "kind",
        }
        optional {
            path: Str = "path",
            project_id: Str = "projectId",
            start: True = "start",
        }
    }
    ScreenFlowEdge {
        required {
            from: Str = "from",
            to: Str = "to",
            kind: ScreenFlowKind = "kind",
        }
        optional {
            via: Str = "via",
            confidence: Confidence = "confidence",
        }
    }
    LspStats {
        required {
            servers_used: List<Str> = "serversUsed",
            lsp_resolved_count: u32 = "lspResolvedCount",
            reference_links_count: u32 = "referenceLinksCount",
            enhancement_time_ms: f64 = "enhancementTimeMs",
        }
        optional {
            source: Str = "source",
            enhanced_at: Str = "enhancedAt",
            stale: bool = "stale",
            carried: Num = "carried",
        }
    }
    ProjectAnalysisSourceRevision {
        required {
            commit: Str = "commit",
            branch: Option<Str> = "branch",
            dirty: u32 = "dirty",
        }
    }
    AnalysisCoverage {
        required {
            files: u32 = "files",
            parse_errors: Id<AnalysisCoverageParseErrors> = "parseErrors",
            imports: Id<AnalysisCoverageImports> = "imports",
            gaps: List<AnalysisCoverageGaps> = "gaps",
        }
        optional {
            approximate: Id<AnalysisCoverageApproximate> = "approximate",
        }
    }
    AnalysisCoverageParseErrors {
        required {
            files: u32 = "files",
            worst: List<AnalysisCoverageParseErrorsWorst> = "worst",
        }
    }
    AnalysisCoverageParseErrorsWorst {
        required {
            file: Str = "file",
            ratio: f64 = "ratio",
            nodes: u32 = "nodes",
        }
    }
    AnalysisCoverageImports {
        required {
            local: u32 = "local",
            resolved: u32 = "resolved",
            worst: List<AnalysisCoverageImportsWorst> = "worst",
        }
    }
    AnalysisCoverageImportsWorst {
        required {
            file: Str = "file",
            unresolved: u32 = "unresolved",
            total: u32 = "total",
        }
    }
    AnalysisCoverageGaps {
        required {
            project: Str = "project",
            kind: AnalysisCoverageGapsKind = "kind",
            dependencies: List<Str> = "dependencies",
        }
        optional {
            handlers: Id<AnalysisCoverageGapsHandlers> = "handlers",
        }
    }
    AnalysisCoverageGapsHandlers {
        required {
            count: u32 = "count",
            examples: List<Str> = "examples",
        }
    }
    AnalysisCoverageApproximate {
        required {
            files: u32 = "files",
            languages: List<AnalysisCoverageApproximateLanguages> = "languages",
        }
    }
    AnalysisCoverageApproximateLanguages {
        required {
            language: Str = "language",
            files: u32 = "files",
        }
    }
    HistorySecretsReport {
        required {
            commits: u32 = "commits",
            truncated: bool = "truncated",
            findings: List<HistorySecret> = "findings",
        }
        optional {
            incomplete: Str = "incomplete",
        }
    }
    HistorySecret {
        required {
            format: Str = "format",
            commit: Str = "commit",
            date: Str = "date",
            file: Str = "file",
            line: u32 = "line",
            snippet: Str = "snippet",
            in_tree: bool = "inTree",
        }
    }
    DocDriftReport {
        required {
            docs: u32 = "docs",
            references: u32 = "references",
            findings: List<DocDriftFinding> = "findings",
        }
        optional {
            links: List<DocLink> = "links",
        }
    }
    DocDriftFinding {
        required {
            doc: Str = "doc",
            line: u32 = "line",
            kind: DocReferenceKind = "kind",
            text: Str = "text",
            reason: Str = "reason",
            confidence: Confidence = "confidence",
        }
        optional {
            link: bool = "link",
            renamed_to: Str = "renamedTo",
        }
    }
    DocLink {
        required {
            doc: Str = "doc",
            line: u32 = "line",
            kind: DocLinkKind = "kind",
            text: Str = "text",
            file: Str = "file",
        }
    }
    TestCoverageReport {
        required {
            sources: List<TestCoverageReportSources> = "sources",
            total: u32 = "total",
            covered: u32 = "covered",
            files: List<FileTestCoverage> = "files",
            unmatched: List<Str> = "unmatched",
        }
        optional {
            tests: List<CoverageTest> = "tests",
        }
    }
    TestCoverageReportSources {
        required {
            file: Str = "file",
            format: CoverageFormat = "format",
            files: u32 = "files",
            matched: u32 = "matched",
            stale: bool = "stale",
        }
        optional {
            tests: Num = "tests",
            unread: Str = "unread",
        }
    }
    FileTestCoverage {
        required {
            file: Str = "file",
            total: u32 = "total",
            covered: u32 = "covered",
            uncovered: Str = "uncovered",
        }
        optional {
            functions: List<FileTestCoverageFunctions> = "functions",
        }
    }
    FileTestCoverageFunctions {
        required {
            name: Str = "name",
            line: u32 = "line",
            end_line: u32 = "endLine",
            total: u32 = "total",
            covered: u32 = "covered",
        }
        optional {
            tests: List<u32> = "tests",
            test_count: Num = "testCount",
        }
    }
    CoverageTest {
        required {
            id: Str = "id",
        }
        optional {
            file: Str = "file",
            symbol: Str = "symbol",
            line: Num = "line",
        }
    }
    TestFunctionRow {
        required {
            symbol: Str = "symbol",
            line: u32 = "line",
            kind: TestFunctionRowKind = "kind",
            title: Str = "title",
        }
        optional {
            path: List<Str> = "path",
            subject: Str = "subject",
            scope: TestFunctionRowScope = "scope",
            under: List<Str> = "under",
        }
    }
    ProjectAnalysisTestTargets {
        required {
            name: Str = "name",
            dir: Str = "dir",
        }
    }
    ProjectAnalysisImportedFindings {
        required {
            source: Str = "source",
            tool: Str = "tool",
            results: u32 = "results",
            matched: u32 = "matched",
        }
    }
    RuleVerdict {
        required {
            name: Str = "name",
            verdict: RuleVerdictVerdict = "verdict",
            violations: u32 = "violations",
            severity: RuleVerdictSeverity = "severity",
        }
        optional {
            unmatched: List<RuleVerdictUnmatched> = "unmatched",
        }
    }
    HealthScore {
        required {
            score: u32 = "score",
            grade: HealthScoreGrade = "grade",
            penalties: List<HealthScorePenalties> = "penalties",
        }
        optional {
            model: Str = "model",
            basis: Num = "basis",
            dimensions: List<HealthScoreDimensions> = "dimensions",
        }
    }
    HealthScorePenalties {
        required {
            reason: Str = "reason",
            points: u32 = "points",
        }
    }
    HealthScoreDimensions {
        required {
            id: Str = "id",
            count: f64 = "count",
            rate: f64 = "rate",
            points: u32 = "points",
            cap: u32 = "cap",
        }
    }
    CoChangePair {
        required {
            a: Str = "a",
            b: Str = "b",
            count: u32 = "count",
            score: f64 = "score",
        }
        optional {
            hidden: bool = "hidden",
        }
    }
    ProjectAnalysisCodeOwners {
        required {
            file: Str = "file",
            rules: List<ProjectAnalysisCodeOwnersRules> = "rules",
        }
    }
    ProjectAnalysisCodeOwnersRules {
        required {
            pattern: Str = "pattern",
            owners: List<Str> = "owners",
        }
    }
    ProjectAnalysisFileLayerAlternates {
        required {
            layer: ArchLayer = "layer",
            reason: Str = "reason",
        }
    }
    ProjectAnalysisFileLayerConflicts {
        required {
            file: Str = "file",
            layer: ArchLayer = "layer",
            evidence: Str = "evidence",
        }
    }
    AnalysisProvenance {
        required {
            extractor_version: Str = "extractorVersion",
            schema_version: u32 = "schemaVersion",
            tool_version: Str = "toolVersion",
            incremental: bool = "incremental",
            config: Id<AnalysisProvenanceConfig> = "config",
            signals: Id<AnalysisProvenanceSignals> = "signals",
            extractor_warning_files: u32 = "extractorWarningFiles",
        }
        optional {
            reused_files: Num = "reusedFiles",
            parse_fallbacks: Dict<u32> = "parseFallbacks",
            stage_timings: List<AnalysisProvenanceStageTimings> = "stageTimings",
        }
    }
    AnalysisProvenanceConfig {
        required {
            present: bool = "present",
            warnings: List<Str> = "warnings",
        }
    }
    AnalysisProvenanceSignals {
        required {
            lsp: AnalysisProvenanceSignalsLsp = "lsp",
            git_history: AnalysisProvenanceSignalsGitHistory = "gitHistory",
        }
        optional {
            git_skip_reason: Str = "gitSkipReason",
        }
    }
    AnalysisProvenanceStageTimings {
        required {
            stage: Str = "stage",
            ms: f64 = "ms",
        }
    }
    ProjectAnalysisConfidenceCounts {
        required {
            extracted: u32 = "extracted",
            inferred: u32 = "inferred",
            ambiguous: u32 = "ambiguous",
        }
    }
    UnreadCode {
        required {
            extension: Str = "extension",
            language: Str = "language",
            files: u32 = "files",
            examples: List<Str> = "examples",
        }
    }
    ProjectAnalysisFailedFiles {
        required {
            path: Str = "path",
            reason: Str = "reason",
        }
    }
    CommunityName {
        required {
            name: Str = "name",
            slug: Str = "slug",
            subsystem: Str = "subsystem",
        }
        optional {
            system: Str = "system",
            name_basis: CommunityNameNameBasis = "nameBasis",
            group: Str = "group",
            orphan: True = "orphan",
        }
    }
    ProjectAnalysisSuggestedQuestions {
        required {
            r#type: ProjectAnalysisSuggestedQuestionsType = "type",
            question: Str = "question",
            why: Str = "why",
        }
    }
    ExternalPackage {
        required {
            name: Str = "name",
            version: Option<Str> = "version",
            ecosystem: PackageEcosystem = "ecosystem",
            scope: PackageScope = "scope",
            category: PackageCategory = "category",
            declared_in: Str = "declaredIn",
        }
        optional {
            used: bool = "used",
            usage_count: Num = "usageCount",
            used_by: List<ExternalPackageUsedBy> = "usedBy",
            transitive: bool = "transitive",
            local: Str = "local",
            resolved_version: Str = "resolvedVersion",
            license: Str = "license",
            advisories: List<ExternalPackageAdvisories> = "advisories",
            declarations: List<ExternalPackageDeclarations> = "declarations",
            version_skew: bool = "versionSkew",
        }
    }
    ExternalPackageAdvisories {
        required {
            id: Str = "id",
        }
        optional {
            summary: Str = "summary",
            severity: Str = "severity",
            aliases: List<Str> = "aliases",
            functions: List<ExternalPackageAdvisoriesFunctions> = "functions",
            reach: Id<VulnerableReach> = "reach",
        }
    }
    ExternalPackageAdvisoriesFunctions {
        required {
            path: Str = "path",
            symbols: List<Str> = "symbols",
        }
    }
    VulnerableReach {
        required {
            status: VulnerableReachStatus = "status",
        }
        optional {
            calls: List<VulnerableReachCalls> = "calls",
        }
    }
    VulnerableReachCalls {
        required {
            symbol: Str = "symbol",
            file: Str = "file",
            line: u32 = "line",
            caller: Str = "caller",
        }
        optional {
            from: Str = "from",
            path: List<Str> = "path",
        }
    }
    ExternalPackageDeclarations {
        required {
            version: Option<Str> = "version",
            declared_in: Str = "declaredIn",
            scope: PackageScope = "scope",
        }
    }
    DeploymentModel {
        required {
            compose_files: List<Str> = "composeFiles",
            services: List<DeployedService> = "services",
            externals: List<DeploymentExternal> = "externals",
            edges: List<DeploymentEdge> = "edges",
        }
    }
    DeployedService {
        required {
            name: Str = "name",
            compose_file: Str = "composeFile",
            kind: DeployedServiceKind = "kind",
        }
        optional {
            compose_files: List<Str> = "composeFiles",
            image: Str = "image",
            entrypoint: Str = "entrypoint",
            family: Str = "family",
            destination: bool = "destination",
            tech: Str = "tech",
            url_env: Dict<Str> = "urlEnv",
            host_ports: List<f64> = "hostPorts",
            aliases: List<Str> = "aliases",
            project: Str = "project",
            bus: bool = "bus",
            cache: bool = "cache",
            databases: List<DeployedServiceDatabases> = "databases",
            hosted_databases: List<Str> = "hostedDatabases",
            dockerfile: Str = "dockerfile",
            entry_file: Str = "entryFile",
            env_keys: List<Str> = "envKeys",
            tables: List<DeployedTable> = "tables",
        }
    }
    DeployedServiceDatabases {
        required {
            name: Str = "name",
            primary: bool = "primary",
        }
    }
    DeployedTable {
        required {
            name: Str = "name",
            keys: List<DeployedTableKeys> = "keys",
            line: u32 = "line",
        }
    }
    DeployedTableKeys {
        required {
            name: Str = "name",
            r#type: Option<Str> = "type",
            role: DeployedTableKeysRole = "role",
        }
    }
    DeploymentExternal {
        required {
            id: Str = "id",
            name: Str = "name",
        }
        optional {
            url: Str = "url",
        }
    }
    DeploymentEdge {
        required {
            from: Str = "from",
            to: Str = "to",
            kind: DeploymentEdgeKind = "kind",
        }
        optional {
            label: Str = "label",
            via: Str = "via",
        }
    }
    ConfigKeyUse {
        required {
            key: Str = "key",
            file: Str = "file",
            consumers: List<ConfigKeyUseConsumers> = "consumers",
        }
        optional {
            line: Num = "line",
            project: Str = "project",
            profile: Str = "profile",
            test: bool = "test",
        }
    }
    ConfigKeyUseConsumers {
        required {
            file: Str = "file",
            line: u32 = "line",
            via: ConfigKeyUseConsumersVia = "via",
        }
        optional {
            project: Str = "project",
        }
    }
    FieldWriteRow {
        required {
            class: Str = "class",
            class_file: Str = "classFile",
            member: Str = "member",
            function: Str = "function",
            file: Str = "file",
            line: u32 = "line",
            via: FieldWriteRowVia = "via",
        }
    }
    FieldReadRow {
        required {
            class: Str = "class",
            class_file: Str = "classFile",
            member: Str = "member",
            function: Str = "function",
            file: Str = "file",
            line: u32 = "line",
            via: FieldReadRowVia = "via",
        }
    }
    ThrownTypeRow {
        required {
            r#type: Str = "type",
            function: Str = "function",
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            declared: True = "declared",
            class_file: Str = "classFile",
            transitive: True = "transitive",
            case_of: Str = "caseOf",
        }
    }
    ConfigFileUse {
        required {
            file: Str = "file",
            consumers: List<ConfigFileUseConsumers> = "consumers",
        }
        optional {
            project: Str = "project",
        }
    }
    ConfigFileUseConsumers {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            project: Str = "project",
        }
    }
    ProjectAnalysisEnvVars {
        required {
            name: Str = "name",
            read_by: List<ProjectAnalysisEnvVarsReadBy> = "readBy",
            set_by: List<ProjectAnalysisEnvVarsSetBy> = "setBy",
        }
    }
    ProjectAnalysisEnvVarsReadBy {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            project: Str = "project",
        }
    }
    ProjectAnalysisEnvVarsSetBy {
        required {
            service: Str = "service",
            file: Str = "file",
        }
    }
    CiDeploy {
        required {
            file: Str = "file",
            provider: CiDeployProvider = "provider",
            job: Str = "job",
            line: u32 = "line",
            triggers: List<Str> = "triggers",
            kind: CiDeployKind = "kind",
            via: Str = "via",
        }
        optional {
            workflow: Str = "workflow",
            path: Str = "path",
            project: Str = "project",
        }
    }
    ElementInfo {
        required {
            id: Str = "id",
        }
        optional {
            kind: Str = "kind",
            line: Num = "line",
            end_line: Num = "endLine",
            is_interface: bool = "isInterface",
            is_external: bool = "isExternal",
        }
    }
    NormSymbolLink {
        required {
            from: u32 = "from",
            from_line: u32 = "fromLine",
            to: u32 = "to",
            call_name: Str = "callName",
        }
        optional {
            resolved_by: NormSymbolLinkResolvedBy = "resolvedBy",
            confidence: Confidence = "confidence",
            strategy: SymbolLinkStrategy = "strategy",
            relation: SymbolLinkRelation = "relation",
            via_usage: List<NormSymbolLinkViaUsage> = "viaUsage",
            overloads_fit: Num = "overloadsFit",
            call_columns: List<u32> = "callColumns",
            via_macro: Str = "viaMacro",
            decorator: Str = "decorator",
            jump: True = "jump",
            navigational: True = "navigational",
            own_instance: True = "ownInstance",
        }
    }
    NormFileComplexity {
        required {
            file: u32 = "file",
            total_complexity: u32 = "totalComplexity",
            max_complexity: u32 = "maxComplexity",
            average_complexity: f64 = "averageComplexity",
            functions: List<NormComplexityFn> = "functions",
        }
        optional {
            total_cognitive: Num = "totalCognitive",
            max_cognitive: Num = "maxCognitive",
            max_nesting_depth: Num = "maxNestingDepth",
        }
    }
    NormComplexityFn {
        required {
            r#fn: u32 = "fn",
            complexity: u32 = "complexity",
        }
        optional {
            cognitive: Num = "cognitive",
            nesting_depth: Num = "nestingDepth",
            param_count: Num = "paramCount",
        }
    }
    NormClassGraph {
        required {
            nodes: List<NormClassGraphNode> = "nodes",
            edges: List<NormClassGraphEdge> = "edges",
        }
    }
    NormClassGraphNode {
        required {
            el: u32 = "el",
            inbound_count: u32 = "inboundCount",
            outbound_count: u32 = "outboundCount",
        }
        optional {
            name: Str = "name",
            is_entity: bool = "isEntity",
            orm: Option<Str> = "orm",
        }
    }
    NormClassGraphEdge {
        required {
            source: u32 = "source",
            target: u32 = "target",
            by_kind: Dict<u32> = "byKind",
            total: u32 = "total",
            category: NormClassGraphEdgeCategory = "category",
        }
    }
    NormEntityGraph {
        required {
            nodes: List<NormEntityGraphNode> = "nodes",
            edges: List<NormEntityGraphEdge> = "edges",
        }
    }
    NormEntityGraphNode {
        required {
            r#ref: u32 = "ref",
            orm: Option<Str> = "orm",
            columns: List<EntityGraphColumn> = "columns",
        }
        optional {
            name: Str = "name",
            table: Str = "table",
            origin: NormEntityGraphNodeOrigin = "origin",
            referencing_models: List<NormEntityModelRef> = "referencingModels",
        }
    }
    EntityGraphColumn {
        required {
            name: Str = "name",
            r#type: Option<Str> = "type",
        }
        optional {
            column: Str = "column",
            is_primary_key: bool = "isPrimaryKey",
            is_foreign_key: bool = "isForeignKey",
        }
    }
    NormEntityModelRef {
        required {
            r#ref: u32 = "ref",
            is_interface: bool = "isInterface",
            kinds: List<TypeUsageKind> = "kinds",
            count: u32 = "count",
        }
        optional {
            name: Str = "name",
        }
    }
    NormEntityGraphEdge {
        required {
            source: u32 = "source",
            target: u32 = "target",
            source_cardinality: NormEntityGraphEdgeSourceCardinality = "sourceCardinality",
            target_cardinality: NormEntityGraphEdgeTargetCardinality = "targetCardinality",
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
    NormBlastRadiusInfo {
        required {
            file: u32 = "file",
            direct_dependents: u32 = "directDependents",
            transitive_dependents: u32 = "transitiveDependents",
            impact_score: f64 = "impactScore",
            centrality: u32 = "centrality",
            level: NormBlastRadiusInfoLevel = "level",
            change_risk: NormBlastRadiusInfoChangeRisk = "changeRisk",
            max_depth: u32 = "maxDepth",
            affected_files: List<u32> = "affectedFiles",
            transitive_files: List<u32> = "transitiveFiles",
            depends_on: List<u32> = "dependsOn",
            exported_symbols: List<NormBlastSymbolUsage> = "exportedSymbols",
        }
        optional {
            type_usages: List<NormTypeUsageSummary> = "typeUsages",
            trace_impact: Id<TraceImpactInfo> = "traceImpact",
            context_burden: Id<ContextBurden> = "contextBurden",
            kind: NormBlastRadiusInfoKind = "kind",
            verdict: Id<RiskVerdict> = "verdict",
            tests: Id<NormBlastRadiusInfoTests> = "tests",
            untested_dependents: Num = "untestedDependents",
        }
    }
    NormBlastSymbolUsage {
        required {
            name: Str = "name",
            used_by_count: u32 = "usedByCount",
            callers: List<NormCaller> = "callers",
        }
    }
    NormCaller {
        required {
            r#ref: u32 = "ref",
            line: u32 = "line",
        }
    }
    NormTypeUsageSummary {
        required {
            r#type: u32 = "type",
            usage_by_kind: Dict<u32, TypeUsageKind> = "usageByKind",
            total_usages: u32 = "totalUsages",
            usages_by_file: List<NormTypeUsageByFile> = "usagesByFile",
            impact_score: u32 = "impactScore",
            level: NormTypeUsageSummaryLevel = "level",
            change_risk: NormTypeUsageSummaryChangeRisk = "changeRisk",
        }
    }
    NormTypeUsageByFile {
        required {
            file: u32 = "file",
            count: u32 = "count",
            by_kind: Dict<u32, TypeUsageKind> = "byKind",
            sites: List<NormSite> = "sites",
        }
    }
    NormSite {
        required {
            symbol: Str = "symbol",
            line: u32 = "line",
            kind: TypeUsageKind = "kind",
        }
    }
    TraceImpactInfo {
        required {
            screens: List<TraceImpactScreen> = "screens",
            screen_count: u32 = "screenCount",
            routes: List<TraceImpactRoute> = "routes",
            route_count: u32 = "routeCount",
            entities: List<Str> = "entities",
            entity_count: u32 = "entityCount",
            queues: List<Str> = "queues",
            queue_count: u32 = "queueCount",
        }
    }
    TraceImpactScreen {
        required {
            name: Str = "name",
            file: Str = "file",
            route: Option<Str> = "route",
        }
    }
    TraceImpactRoute {
        required {
            method: Option<Str> = "method",
            path: Str = "path",
            file: Str = "file",
            line: u32 = "line",
        }
    }
    ContextBurden {
        required {
            files: u32 = "files",
            lines: Option<Num> = "lines",
            estimated_tokens: Option<Num> = "estimatedTokens",
        }
    }
    RiskVerdict {
        required {
            category: RiskCategory = "category",
            level: RiskVerdictLevel = "level",
            summary: Str = "summary",
            behaviour_at_risk: List<Str> = "behaviourAtRisk",
            reasons: List<Str> = "reasons",
            confidence: f64 = "confidence",
        }
        optional {
            level_basis: Str = "levelBasis",
        }
    }
    NormBlastRadiusInfoTests {
        required {
            reaching: u32 = "reaching",
            sample: List<NormBlastRadiusInfoTestsSample> = "sample",
        }
    }
    NormBlastRadiusInfoTestsSample {
        required {
            file: u32 = "file",
            symbol: Str = "symbol",
            depth: u32 = "depth",
        }
    }
    NormDataAccessGraph {
        required {
            nodes: List<NormDataAccessNode> = "nodes",
            edges: List<NormDataAccessEdge> = "edges",
        }
    }
    NormDataAccessNode {
        required {
            el: u32 = "el",
            inbound_count: u32 = "inboundCount",
            outbound_count: u32 = "outboundCount",
        }
        optional {
            name: Str = "name",
            broker: Str = "broker",
            reason: Str = "reason",
            contract: True = "contract",
            unimplemented: True = "unimplemented",
            contract_files: List<Str> = "contractFiles",
            file_path: Str = "filePath",
        }
    }
    NormDataAccessEdge {
        required {
            source: u32 = "source",
            target: u32 = "target",
            calls: List<DataAccessEdgeCall> = "calls",
            total: u32 = "total",
        }
    }
    DataAccessEdgeCall {
        required {
            name: Str = "name",
            line: u32 = "line",
        }
        optional {
            entity: Str = "entity",
        }
    }
    NormLinkInfo {
        required {
            proximity: LinkProximity = "proximity",
            reason: Str = "reason",
            calls: List<Str> = "calls",
            source: PageRef = "source",
            target: PageRef = "target",
        }
        optional {
            confidence: Confidence = "confidence",
        }
    }
    NormalizedProjectAnalysisGodNodes {
        required {
            file: PageRef = "file",
            degree: u32 = "degree",
        }
    }
    NormSurprisingConnection {
        required {
            relation: Str = "relation",
            score: u32 = "score",
            reason: Str = "reason",
            source: PageRef = "source",
            target: PageRef = "target",
        }
        optional {
            confidence: Confidence = "confidence",
        }
    }
    NormRouteInfo {
        required {
            path: Str = "path",
            http_method: Option<Str> = "httpMethod",
            kind: RouteInfoKind = "kind",
            handler: Option<Str> = "handler",
            calls: List<CallInfo> = "calls",
            middleware: List<Str> = "middleware",
            line: u32 = "line",
            file_path: PageRef = "filePath",
        }
        optional {
            registered_at: Id<RouteInfoRegisteredAt> = "registeredAt",
            handler_types: List<Str> = "handlerTypes",
            contract: Id<ApiContract> = "contract",
            component_path: Option<FileRef> = "componentPath",
            props_from_route: RouteInfoPropsFromRoute = "propsFromRoute",
            redirect_to: Str = "redirectTo",
            leads_to: List<RouteInfoLeadsTo> = "leadsTo",
            shell: Id<RouteInfoShell> = "shell",
            redirects_to: List<Str> = "redirectsTo",
            navigation: True = "navigation",
            startup: RouteInfoStartup = "startup",
            screen_kind: Str = "screenKind",
            webhook: Id<RouteInfoWebhook> = "webhook",
            render_mode: RouteInfoRenderMode = "renderMode",
            consumed: True = "consumed",
            internal: True = "internal",
            implemented_by: Id<RouteInfoImplementedBy> = "implementedBy",
            path_template: Str = "pathTemplate",
            path_unresolved: List<Str> = "pathUnresolved",
            local_types: List<FunctionInfoLocalTypes> = "localTypes",
            middleware_calls: List<Str> = "middlewareCalls",
            inherited_middleware: List<RouteInfoInheritedMiddleware> = "inheritedMiddleware",
            test_coverage: Id<RouteInfoTestCoverage> = "testCoverage",
            filters: List<RouteFilter> = "filters",
            auth: Id<RouteAuthInfo> = "auth",
            versions: List<Str> = "versions",
            deprecated_versions: List<Str> = "deprecatedVersions",
            params: List<RouteParamInfo> = "params",
            responses: List<RouteResponseInfo> = "responses",
            mount: True = "mount",
            mount_module: Str = "mountModule",
            mount_scope: Str = "mountScope",
            consumes: List<Str> = "consumes",
            owner: Str = "owner",
            declared_in: Str = "declaredIn",
            mounted_from: List<RouteInfoMountedFrom> = "mountedFrom",
            registrar: Str = "registrar",
            registrar_holes: List<RouteInfoRegistrarHoles> = "registrarHoles",
            prefix_unresolved: Str = "prefixUnresolved",
            handler_end_line: Num = "handlerEndLine",
            resolved_by: Str = "resolvedBy",
            base_path: Id<RouteInfoBasePath> = "basePath",
            local_path: Str = "localPath",
            aliases: List<Str> = "aliases",
            name: Str = "name",
            derived_name: Str = "derivedName",
            project_id: Str = "projectId",
            request_schema: Id<JsonSchemaNode> = "requestSchema",
            response_schema: Id<JsonSchemaNode> = "responseSchema",
        }
    }
    NormApiCall {
        required {
            kind: DataSourceInfoKind = "kind",
            name: Str = "name",
            target: Option<Str> = "target",
            calls: List<CallInfo> = "calls",
            line: u32 = "line",
            file_path: PageRef = "filePath",
        }
        optional {
            http_method: Str = "httpMethod",
            route_name: Str = "routeName",
            target_ref: Str = "targetRef",
            env_ref: Str = "envRef",
            via_relationship: Id<DataSourceInfoViaRelationship> = "viaRelationship",
            broker: Str = "broker",
            from_contract: True = "fromContract",
            unresolved_reason: Str = "unresolvedReason",
            url_attribute: Str = "urlAttribute",
            config_read: Id<DataSourceInfoConfigRead> = "configRead",
            column: Num = "column",
            entity: Str = "entity",
            entity_confidence: Confidence = "entityConfidence",
            receiver_is_instance: bool = "receiverIsInstance",
            auth_user: True = "authUser",
            related_field: Str = "relatedField",
            entity_attribute: Str = "entityAttribute",
            mixin_self: Str = "mixinSelf",
            entity_type_parameter: Str = "entityTypeParameter",
            entity_type: Str = "entityType",
            entity_parameter: Str = "entityParameter",
            entity_producer: Id<DataSourceInfoEntityProducer> = "entityProducer",
            channel_parameter: Str = "channelParameter",
            topic: Str = "topic",
            topic_syntax: DataSourceInfoTopicSyntax = "topicSyntax",
            topic_from_binding: bool = "topicFromBinding",
            handler: Str = "handler",
            payload_parameter: Num = "payloadParameter",
            named_query: Str = "namedQuery",
            routine: True = "routine",
            store: True = "store",
            joined: True = "joined",
            base_env: Str = "baseEnv",
            endpoint: Str = "endpoint",
            client: Str = "client",
            client_unconfirmed: True = "clientUnconfirmed",
            via_subclass: Str = "viaSubclass",
            target_alternatives: List<Str> = "targetAlternatives",
            target_choice: bool = "targetChoice",
            method_param: Num = "methodParam",
            this_unbound: True = "thisUnbound",
            access: DataSourceInfoAccess = "access",
            target_confidence: Confidence = "targetConfidence",
            request_body: Id<JsonSchemaNode> = "requestBody",
            path_values: Id<DataSourceInfoPathValues> = "pathValues",
            response_reads: List<Str> = "responseReads",
            expected_response_fields: List<Str> = "expectedResponseFields",
            where_fields: List<DataSourceInfoWhereFields> = "whereFields",
            where_objects: List<DataSourceInfoWhereObjects> = "whereObjects",
            base_expr: Str = "baseExpr",
            via: Str = "via",
            contract: Id<ApiContract> = "contract",
            base_ref: Id<CallBaseRef> = "baseRef",
            origin: Id<CallOrigin> = "origin",
            declared: True = "declared",
        }
    }
    NormApiRouteLink {
        required {
            source_line: u32 = "sourceLine",
            method: Option<Str> = "method",
            url: Str = "url",
            target_line: u32 = "targetLine",
            handler: Option<Str> = "handler",
            route_path: Str = "routePath",
            confidence: Confidence = "confidence",
            source: PageRef = "source",
            target: PageRef = "target",
        }
        optional {
            via_subclasses: List<Str> = "viaSubclasses",
            variant: True = "variant",
            source_project: Str = "sourceProject",
            target_project: Str = "targetProject",
            matched_via: ApiRouteLinkMatchedVia = "matchedVia",
            source_role: ApiRouteLinkSourceRole = "sourceRole",
        }
    }
    NormInteractiveElement {
        required {
            element: InteractiveElementInfoElement = "element",
            event: Str = "event",
            handler: Option<Str> = "handler",
            line: u32 = "line",
            file_path: PageRef = "filePath",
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
    NormEventEntry {
        required {
            name: Str = "name",
            params: List<ParamInfo> = "params",
            line: u32 = "line",
            file_path: PageRef = "filePath",
        }
        optional {
            sites: List<u32> = "sites",
        }
    }
    NormComponentUsage {
        required {
            name: Str = "name",
            import_source: Option<Str> = "importSource",
            props: List<Str> = "props",
            line: u32 = "line",
            file_path: PageRef = "filePath",
        }
        optional {
            listeners: List<Str> = "listeners",
            global: True = "global",
            registered_by_name: True = "registeredByName",
            refs: List<Str> = "refs",
            namespace_member: Id<SubComponentInfoNamespaceMember> = "namespaceMember",
        }
    }
    NormScreenInfo {
        required {
            name: Str = "name",
            form_type: Str = "formType",
            caption: Option<Str> = "caption",
            dimensions: Option<Id<ScreenInfoDimensions>> = "dimensions",
            components: List<ScreenComponentInfo> = "components",
            route_path: Option<Str> = "routePath",
            navigates_to: List<Str> = "navigatesTo",
            file_path: PageRef = "filePath",
        }
        optional {
            startup: ScreenInfoStartup = "startup",
            other_routes: List<Str> = "otherRoutes",
            view_model: Str = "viewModel",
            rendered_by: List<ScreenInfoRenderedBy> = "renderedBy",
            code_files: List<FileRef> = "codeFiles",
            render_mode: ScreenInfoRenderMode = "renderMode",
            invoked_by: List<ScreenInfoInvokedBy> = "invokedBy",
            language: Str = "language",
            other_languages: List<Str> = "otherLanguages",
        }
    }
    NormComponentLaunch {
        required {
            source_symbol: Str = "sourceSymbol",
            launcher: Str = "launcher",
            line: u32 = "line",
            source_file: PageRef = "sourceFile",
            target_file: PageRef = "targetFile",
        }
        optional {
            source_screen: Str = "sourceScreen",
            target_screen: Str = "targetScreen",
            confidence: Confidence = "confidence",
        }
    }
    NormPatternInfo {
        required {
            kind: PatternKind = "kind",
            name: Str = "name",
            line: u32 = "line",
            confidence: PatternInfoConfidence = "confidence",
            detail: Str = "detail",
            file_path: PageRef = "filePath",
        }
        optional {
            entries: List<PatternEntry> = "entries",
            r#loop: Id<PatternInfoLoop> = "loop",
            role: PatternInfoRole = "role",
            reach: Id<PatternInfoReach> = "reach",
            seams: List<FileSeam> = "seams",
        }
    }
    PatternEntry {
        required {
            kind: PatternEntryKind = "kind",
            entry: Str = "entry",
            file: Str = "file",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
        }
    }
    PatternInfoLoop {
        optional {
            iterates: Str = "iterates",
            bound: Num = "bound",
            relation: Str = "relation",
        }
    }
    PatternInfoReach {
        required {
            routes: u32 = "routes",
            screens: u32 = "screens",
        }
    }
    FileSeam {
        required {
            functions: List<Str> = "functions",
            function_count: u32 = "functionCount",
            lines: u32 = "lines",
            boundaries: List<BoundaryKind> = "boundaries",
            moves: u32 = "moves",
            external_facing: u32 = "externalFacing",
            caller_files: u32 = "callerFiles",
        }
    }
    NormSecurityIssue {
        required {
            category: SecurityCategory = "category",
            severity: SecuritySeverity = "severity",
            message: Str = "message",
            line: u32 = "line",
            snippet: Str = "snippet",
            file_path: PageRef = "filePath",
        }
        optional {
            cwe: Str = "cwe",
            entries: List<SecurityIssueEntries> = "entries",
            flow: List<SecurityIssueFlow> = "flow",
            tool: Str = "tool",
            rule_id: Str = "ruleId",
        }
    }
    NormSuggestion {
        required {
            priority: SuggestionPriority = "priority",
            category: Str = "category",
            message: Str = "message",
            actionable: Str = "actionable",
        }
        optional {
            evidence: List<Str> = "evidence",
            confidence: f64 = "confidence",
            file_path: PageRef = "filePath",
        }
    }
    NormDuplicateGroup {
        required {
            function_name: Str = "functionName",
            kind: DuplicateGroupKind = "kind",
            occurrences: List<NormDuplicateGroupOccurrences> = "occurrences",
        }
    }
    NormDuplicateGroupOccurrences {
        required {
            file_path: PageRef = "filePath",
            line: u32 = "line",
            similarity: u32 = "similarity",
        }
    }
    NormLayerViolation {
        required {
            source_layer: ArchLayer = "sourceLayer",
            target_layer: ArchLayer = "targetLayer",
            import_specifier: Str = "importSpecifier",
            line: u32 = "line",
            source_file: PageRef = "sourceFile",
            target_file: PageRef = "targetFile",
        }
        optional {
            rule: Str = "rule",
            severity: LayerViolationSeverity = "severity",
            cycle: List<Str> = "cycle",
        }
    }
    NormMigrationInfo {
        required {
            ecosystem: MigrationInfoEcosystem = "ecosystem",
            name: Str = "name",
            order: Str = "order",
            file_path: PageRef = "filePath",
        }
    }
    NormSymbolDataAccess {
        required {
            symbol: Str = "symbol",
            symbol_line: u32 = "symbolLine",
            entity: Str = "entity",
            entity_matched: bool = "entityMatched",
            datastore: Option<Str> = "datastore",
            sites: List<SymbolDataAccessSites> = "sites",
            file: PageRef = "file",
        }
        optional {
            access: SymbolDataAccessAccess = "access",
            broker: Str = "broker",
        }
    }
    SymbolDataAccessSites {
        required {
            name: Str = "name",
            line: u32 = "line",
        }
        optional {
            access: SymbolDataAccessSitesAccess = "access",
        }
    }
    NormFileChurnInfo {
        required {
            commits: u32 = "commits",
            additions: u32 = "additions",
            deletions: u32 = "deletions",
            last_touched: Str = "lastTouched",
            authors: List<Str> = "authors",
            author_count: u32 = "authorCount",
            file: PageRef = "file",
        }
        optional {
            author_shares: List<FileChurnInfoAuthorShares> = "authorShares",
            bus_factor: Num = "busFactor",
            fixes: Num = "fixes",
            last_fix: Str = "lastFix",
            fix_score: f64 = "fixScore",
        }
    }
    FileChurnInfoAuthorShares {
        required {
            name: Str = "name",
            commits: u32 = "commits",
        }
    }
    NormHotspotInfo {
        required {
            score: f64 = "score",
            commits: u32 = "commits",
            total_complexity: u32 = "totalComplexity",
            file: PageRef = "file",
        }
    }
    NormResponsibilityProfile {
        required {
            boundaries: List<BoundaryKind> = "boundaries",
            roles: List<WorkflowRole> = "roles",
            concern_count: u32 = "concernCount",
            external_package_count: u32 = "externalPackageCount",
            reads_state: bool = "readsState",
            writes_state: bool = "writesState",
            emits_events: bool = "emitsEvents",
            consumes_events: bool = "consumesEvents",
            serves_requests: bool = "servesRequests",
            calls_external: bool = "callsExternal",
            evidence_count: u32 = "evidenceCount",
            evidence: List<BoundaryEvidence> = "evidence",
            file_path: PageRef = "filePath",
        }
        optional {
            symbols_with_boundary: Num = "symbolsWithBoundary",
            mixed_symbols: Num = "mixedSymbols",
            max_symbol_concerns: Num = "maxSymbolConcerns",
            top_symbols: List<ResponsibilityProfileTopSymbols> = "topSymbols",
        }
    }
    BoundaryEvidence {
        required {
            kind: BoundaryKind = "kind",
            source: BoundaryEvidenceSource = "source",
            name: Str = "name",
        }
        optional {
            line: Num = "line",
            operation: BoundaryEvidenceOperation = "operation",
        }
    }
    ResponsibilityProfileTopSymbols {
        required {
            symbol: Str = "symbol",
            line: u32 = "line",
            boundaries: List<BoundaryKind> = "boundaries",
        }
    }
    NormRefactorPressureInfo {
        required {
            score: f64 = "score",
            band: RefactorPressureBand = "band",
            components: Id<RefactorPressureInfoComponents> = "components",
            drivers: List<Str> = "drivers",
            gates: List<Str> = "gates",
            confidence: f64 = "confidence",
            evidence: Id<RefactorPressureInfoEvidence> = "evidence",
            file_path: PageRef = "filePath",
        }
        optional {
            concentration: Id<RefactorPressureInfoConcentration> = "concentration",
        }
    }
    RefactorPressureInfoComponents {
        required {
            complexity: Option<f64> = "complexity",
            size: Option<f64> = "size",
            responsibility: f64 = "responsibility",
            coupling: f64 = "coupling",
            churn: Option<f64> = "churn",
        }
    }
    RefactorPressureInfoConcentration {
        required {
            symbols_with_boundary: u32 = "symbolsWithBoundary",
            mixed_symbols: u32 = "mixedSymbols",
            top_symbols: List<RefactorPressureInfoConcentrationTopSymbols> = "topSymbols",
        }
    }
    RefactorPressureInfoConcentrationTopSymbols {
        required {
            symbol: Str = "symbol",
            line: u32 = "line",
            boundaries: List<BoundaryKind> = "boundaries",
        }
    }
    RefactorPressureInfoEvidence {
        required {
            loc: Option<Num> = "loc",
            functions: u32 = "functions",
            max_cyclomatic: u32 = "maxCyclomatic",
            total_cyclomatic: u32 = "totalCyclomatic",
            max_cognitive: Option<Num> = "maxCognitive",
            total_cognitive: Option<Num> = "totalCognitive",
            max_nesting_depth: Option<Num> = "maxNestingDepth",
            concern_count: u32 = "concernCount",
            roles: List<WorkflowRole> = "roles",
            direct_dependents: u32 = "directDependents",
            transitive_dependents: u32 = "transitiveDependents",
            depends_on: u32 = "dependsOn",
            in_cycle: bool = "inCycle",
            layer_violations: u32 = "layerViolations",
            commits: Option<Num> = "commits",
            authors: Option<Num> = "authors",
        }
    }
    NormSymbolReachSummary {
        required {
            symbol: Str = "symbol",
            effect_counts: Dict<u32, DataEffectKind> = "effectCounts",
            has_transitive: bool = "hasTransitive",
            file: PageRef = "file",
            effects: List<NormReachedEffect> = "effects",
        }
    }
    NormReachedEffect {
        required {
            kind: DataEffectKind = "kind",
            resource: Str = "resource",
            origin_symbol: Str = "originSymbol",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
            origin_file: PageRef = "originFile",
        }
        optional {
            via_binding: True = "viaBinding",
            type_argument: True = "typeArgument",
        }
    }
    NormSymbolSignature {
        required {
            symbol: Str = "symbol",
            file: PageRef = "file",
            params: List<NormSignatureType> = "params",
        }
        optional {
            returns: Id<NormSignatureType> = "returns",
        }
    }
    NormSignatureType {
        required {
            r#type: Option<Str> = "type",
        }
        optional {
            name: Str = "name",
            models: List<NormSignatureModel> = "models",
        }
    }
    NormSignatureModel {
        required {
            name: Str = "name",
            file: PageRef = "file",
        }
        optional {
            entity: bool = "entity",
        }
    }
    NormSystemCallUse {
        required {
            symbol: Str = "symbol",
            symbol_line: u32 = "symbolLine",
            name: Str = "name",
            lines: List<u32> = "lines",
            file: PageRef = "file",
        }
    }
    NormDataFlowPath {
        required {
            entry_kind: DataFlowPathEntryKind = "entryKind",
            entry_label: Str = "entryLabel",
            effect: DataEffectKind = "effect",
            resource: Str = "resource",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
            entry_file: PageRef = "entryFile",
        }
        optional {
            via_middleware: bool = "viaMiddleware",
            criticality: Id<FlowCriticality> = "criticality",
            via: List<NormFlowHop> = "via",
        }
    }
    FlowCriticality {
        required {
            score: u32 = "score",
            level: FlowCriticalityLevel = "level",
            reasons: List<Str> = "reasons",
        }
        optional {
            shared_by: Num = "sharedBy",
        }
    }
    NormFlowHop {
        required {
            symbol: Str = "symbol",
            file: PageRef = "file",
        }
        optional {
            line: Num = "line",
        }
    }
    NormDeadCodeReport {
        required {
            languages: List<Language> = "languages",
            judged_files: u32 = "judgedFiles",
            entry_files: u32 = "entryFiles",
            files: List<NormDeadCodeReportFiles> = "files",
            exports: List<NormDeadCodeReportExports> = "exports",
        }
        optional {
            entries: List<DeadCodeReportEntries> = "entries",
            skipped_projects: List<DeadCodeReportSkippedProjects> = "skippedProjects",
            unresolved_imports: Num = "unresolvedImports",
            unused_imports: List<DeadCodeReportUnusedImports> = "unusedImports",
            unused_import_count: Num = "unusedImportCount",
        }
    }
    DeadCodeReportEntries {
        required {
            file_path: Str = "filePath",
            reason: Str = "reason",
        }
    }
    DeadCodeReportSkippedProjects {
        required {
            root: Str = "root",
            files: u32 = "files",
            reason: Str = "reason",
        }
        optional {
            languages: List<Language> = "languages",
        }
    }
    DeadCodeReportUnusedImports {
        required {
            file_path: Str = "filePath",
            line: u32 = "line",
            source: Str = "source",
            names: List<Str> = "names",
        }
    }
    NormDeadCodeReportFiles {
        required {
            confidence: Confidence = "confidence",
            dead_importers: u32 = "deadImporters",
            file_path: PageRef = "filePath",
        }
        optional {
            line_count: Num = "lineCount",
        }
    }
    NormDeadCodeReportExports {
        required {
            name: Str = "name",
            kind: UnusedExportKind = "kind",
            line: u32 = "line",
            used_in_file: bool = "usedInFile",
            file_path: PageRef = "filePath",
        }
        optional {
            confidence: Confidence = "confidence",
            reasons: List<UnusedExportReason> = "reasons",
        }
    }
}

model::tuples! { [] Output;
    NormSymbolLinkViaUsage {
        required {
            file: u32 = "file",
            line: u32 = "line",
        }
        rest {
            through: u32 = "through",
        }
    }
}

model::variants! { [] Output;
    ParamOriginOrigin by "kind" {
        RouteParamOrQueryParam(ParamOriginOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        Literal(ParamOriginOriginLiteral) = "literal",
        Unknown(ParamOriginOriginUnknown) = "unknown",
    }
    ParamOriginDerivation by "kind" {
        Lookup(ParamOriginDerivationLookup) = "lookup",
        Helper(ParamOriginDerivationHelper) = "helper",
        Returned(ParamOriginDerivationReturned) = "returned",
    }
}

model::choices! { [] Output;
    PageRef {
        Number(u32) = Number,
        Text(Str) = Text,
    }
}
