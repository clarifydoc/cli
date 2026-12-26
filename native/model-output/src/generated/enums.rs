// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

model::literals! {
    FileReferenceConstruct {
        Copy = Text("copy"),
        EnvFile = Text("env_file"),
        Volume = Text("volume"),
        Config = Text("config"),
        BuildDockerfile = Text("build.dockerfile"),
        Uses = Text("uses"),
        Run = Text("run"),
        TerraformFile = Text("terraform-file"),
        ModuleSource = Text("module-source"),
        Resource = Text("resource"),
        Component = Text("component"),
        Crd = Text("crd"),
        Patch = Text("patch"),
        Transformer = Text("transformer"),
        Generator = Text("generator"),
        AnsibleSrc = Text("ansible-src"),
        Include = Text("include"),
        Role = Text("role"),
        Prerequisite = Text("prerequisite"),
    }
    FileReferenceKind {
        Directory = Text("directory"),
    }
    ProjectAnalysisProjectCommandsKind {
        Build = Text("build"),
        Test = Text("test"),
        Start = Text("start"),
        Dev = Text("dev"),
        Lint = Text("lint"),
    }
    ParamOriginOriginKind {
        RouteParam = Text("route-param"),
        QueryParam = Text("query-param"),
    }
    ParamColumnColumnAccess {
        Read = Text("read"),
        Write = Text("write"),
    }
    ApiCallMissReason {
        Unmatched = Text("unmatched"),
        MethodMismatch = Text("method-mismatch"),
        OriginMismatch = Text("origin-mismatch"),
        AmbiguousSuffix = Text("ambiguous-suffix"),
        SelfRegistration = Text("self-registration"),
    }
    ContractFindingKind {
        MissingField = Text("missing-field"),
        UnknownField = Text("unknown-field"),
        TypeMismatch = Text("type-mismatch"),
        UnknownResponseField = Text("unknown-response-field"),
        MissingExpectedResponseField = Text("missing-expected-response-field"),
    }
    ProjectDependencyKind {
        Http = Text("http"),
        Bus = Text("bus"),
        Package = Text("package"),
        Declared = Text("declared"),
    }
    ServiceAddressSource {
        Service = Text("service"),
        Alias = Text("alias"),
        Port = Text("port"),
        Listen = Text("listen"),
        Name = Text("name"),
    }
    ScreenFlowNodeKind {
        Page = Text("page"),
        Dialog = Text("dialog"),
        Path = Text("path"),
        Shell = Text("shell"),
    }
    ScreenFlowKind {
        Navigate = Text("navigate"),
        Dialog = Text("dialog"),
        Redirect = Text("redirect"),
        ServerRedirect = Text("server-redirect"),
        Submit = Text("submit"),
    }
    AnalysisCoverageGapsKind {
        Routes = Text("routes"),
        Screens = Text("screens"),
    }
    DocReferenceKind {
        Path = Text("path"),
        Route = Text("route"),
        Member = Text("member"),
    }
    DocLinkKind {
        Path = Text("path"),
        Route = Text("route"),
        Member = Text("member"),
    }
    CoverageFormat {
        Lcov = Text("lcov"),
        Cobertura = Text("cobertura"),
        Jacoco = Text("jacoco"),
        Clover = Text("clover"),
        Go = Text("go"),
        CoveragepyJson = Text("coveragepy-json"),
        CoveragepyDb = Text("coveragepy-db"),
    }
    TestFunctionRowKind {
        Suite = Text("suite"),
        Case = Text("case"),
        Hook = Text("hook"),
        Helper = Text("helper"),
    }
    TestFunctionRowScope {
        Folder = Text("folder"),
        File = Text("file"),
    }
    RuleVerdictVerdict {
        Holds = Text("holds"),
        Violated = Text("violated"),
        Vacuous = Text("vacuous"),
    }
    RuleVerdictSeverity {
        Error = Text("error"),
        Warn = Text("warn"),
    }
    RuleVerdictUnmatched {
        From = Text("from"),
        Each = Text("each"),
        To = Text("to"),
        AllowOnly = Text("allowOnly"),
    }
    HealthScoreGrade {
        A = Text("A"),
        B = Text("B"),
        C = Text("C"),
        D = Text("D"),
        F = Text("F"),
    }
    ArchLayer {
        Ui = Text("ui"),
        Components = Text("components"),
        Services = Text("services"),
        Data = Text("data"),
        Utils = Text("utils"),
        Config = Text("config"),
        Test = Text("test"),
        Unknown = Text("unknown"),
    }
    AnalysisProvenanceSignalsLsp {
        Applied = Text("applied"),
        Absent = Text("absent"),
    }
    AnalysisProvenanceSignalsGitHistory {
        Applied = Text("applied"),
        Disabled = Text("disabled"),
        Skipped = Text("skipped"),
    }
    CommunityNameNameBasis {
        Folder = Text("folder"),
        Folders = Text("folders"),
        Routes = Text("routes"),
        Entity = Text("entity"),
    }
    ProjectAnalysisSuggestedQuestionsType {
        AmbiguousEdge = Text("ambiguous-edge"),
        BridgeNode = Text("bridge-node"),
        IsolatedNode = Text("isolated-node"),
        LowCohesion = Text("low-cohesion"),
    }
    PackageScope {
        Prod = Text("prod"),
        Dev = Text("dev"),
        Peer = Text("peer"),
        Optional = Text("optional"),
    }
    PackageCategory {
        Framework = Text("framework"),
        Frontend = Text("frontend"),
        Orm = Text("orm"),
        Database = Text("database"),
        Http = Text("http"),
        State = Text("state"),
        Ui = Text("ui"),
        Testing = Text("testing"),
        Build = Text("build"),
        Lint = Text("lint"),
        Auth = Text("auth"),
        Validation = Text("validation"),
        Logging = Text("logging"),
        Messaging = Text("messaging"),
        Serialization = Text("serialization"),
        Graphql = Text("graphql"),
        Grpc = Text("grpc"),
        Cloud = Text("cloud"),
        Types = Text("types"),
        Util = Text("util"),
        Cache = Text("cache"),
        Filesystem = Text("filesystem"),
        Email = Text("email"),
        Other = Text("other"),
    }
    ExternalPackageUsedBy {
        Script = Text("script"),
        Config = Text("config"),
        Types = Text("types"),
    }
    VulnerableReachStatus {
        Reachable = Text("reachable"),
        Called = Text("called"),
        NotCalled = Text("not-called"),
        NotJudged = Text("not-judged"),
    }
    DeployedTableKeysRole {
        Hash = Text("hash"),
        Range = Text("range"),
    }
    DeploymentEdgeKind {
        Http = Text("http"),
        Db = Text("db"),
        Bus = Text("bus"),
        External = Text("external"),
        Depends = Text("depends"),
    }
    ConfigKeyUseConsumersVia {
        Value = Text("value"),
        Prefix = Text("prefix"),
        Variable = Text("variable"),
    }
    FieldWriteRowVia {
        This = Text("this"),
        Typed = Text("typed"),
        Package = Text("package"),
    }
    FieldReadRowVia {
        This = Text("this"),
        Typed = Text("typed"),
    }
    CiDeployProvider {
        Github = Text("github"),
        Gitlab = Text("gitlab"),
        Azure = Text("azure"),
        Circleci = Text("circleci"),
        Bitbucket = Text("bitbucket"),
        Flux = Text("flux"),
        Argo = Text("argo"),
        Kustomize = Text("kustomize"),
        Terraform = Text("terraform"),
    }
    CiDeployKind {
        Docker = Text("docker"),
        Kubernetes = Text("kubernetes"),
        Helm = Text("helm"),
        Terraform = Text("terraform"),
        Serverless = Text("serverless"),
        Cdk = Text("cdk"),
        Sam = Text("sam"),
        Package = Text("package"),
        Pages = Text("pages"),
        Cloud = Text("cloud"),
    }
    NormSymbolLinkResolvedBy {
        Text = Text("text"),
        Lsp = Text("lsp"),
    }
    NormClassGraphEdgeCategory {
        Inheritance = Text("inheritance"),
        Data = Text("data"),
        Function = Text("function"),
    }
    NormEntityGraphNodeOrigin {
        Contract = Text("contract"),
        Deployed = Text("deployed"),
    }
    NormEntityGraphEdgeSourceCardinality {
        One = Text("one"),
        Many = Text("many"),
    }
    NormEntityGraphEdgeTargetCardinality {
        One = Text("one"),
        Many = Text("many"),
    }
    NormBlastRadiusInfoLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    NormBlastRadiusInfoChangeRisk {
        Safe = Text("safe"),
        Moderate = Text("moderate"),
        Dangerous = Text("dangerous"),
    }
    NormTypeUsageSummaryLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    NormTypeUsageSummaryChangeRisk {
        Safe = Text("safe"),
        Moderate = Text("moderate"),
        Dangerous = Text("dangerous"),
    }
    NormBlastRadiusInfoKind {
        Infra = Text("infra"),
    }
    RiskCategory {
        Foundation = Text("foundation"),
        Boundary = Text("boundary"),
        Flow = Text("flow"),
        Shared = Text("shared"),
        Localized = Text("localized"),
        Unknown = Text("unknown"),
    }
    RiskVerdictLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    LinkProximity {
        N1 = Number(1),
        N2 = Number(2),
        N3 = Number(3),
    }
    ApiRouteLinkSourceRole {
        Test = Text("test"),
        Generated = Text("generated"),
    }
    PatternKind {
        Singleton = Text("singleton"),
        Factory = Text("factory"),
        Observer = Text("observer"),
        CustomHook = Text("custom-hook"),
        Hoc = Text("hoc"),
        ContextProvider = Text("context-provider"),
        Dataclass = Text("dataclass"),
        Abc = Text("abc"),
        Middleware = Text("middleware"),
        GodObject = Text("god-object"),
        LongFile = Text("long-file"),
        QueryInLoop = Text("query-in-loop"),
        BlockingInAsync = Text("blocking-in-async"),
    }
    PatternInfoConfidence {
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    PatternEntryKind {
        Route = Text("route"),
        McpTool = Text("mcp-tool"),
        EditorCommand = Text("editor-command"),
        LmTool = Text("lm-tool"),
        CliCommand = Text("cli-command"),
        ScheduledJob = Text("scheduled-job"),
        MessageConsumer = Text("message-consumer"),
    }
    PatternInfoRole {
        Request = Text("request"),
        Background = Text("background"),
        Command = Text("command"),
    }
    BoundaryKind {
        Database = Text("database"),
        Http = Text("http"),
        Graphql = Text("graphql"),
        Grpc = Text("grpc"),
        Queue = Text("queue"),
        Auth = Text("auth"),
        Logging = Text("logging"),
        Cloud = Text("cloud"),
        Serialization = Text("serialization"),
        Validation = Text("validation"),
        Ui = Text("ui"),
        State = Text("state"),
        Config = Text("config"),
        Cache = Text("cache"),
        Filesystem = Text("filesystem"),
        Email = Text("email"),
    }
    SuggestionPriority {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    DuplicateGroupKind {
        NameBased = Text("name-based"),
        Structural = Text("structural"),
    }
    LayerViolationSeverity {
        Error = Text("error"),
        Warn = Text("warn"),
    }
    MigrationInfoEcosystem {
        Prisma = Text("prisma"),
        Typeorm = Text("typeorm"),
        Sequelize = Text("sequelize"),
        Rails = Text("rails"),
        Django = Text("django"),
        EfCore = Text("ef-core"),
        Gorm = Text("gorm"),
        Diesel = Text("diesel"),
        Doctrine = Text("doctrine"),
        Flyway = Text("flyway"),
        Liquibase = Text("liquibase"),
        Alembic = Text("alembic"),
    }
    SymbolDataAccessAccess {
        QueuePublish = Text("queue-publish"),
        QueueConsume = Text("queue-consume"),
    }
    SymbolDataAccessSitesAccess {
        Read = Text("read"),
        Write = Text("write"),
    }
    WorkflowRole {
        Persistence = Text("persistence"),
        Transport = Text("transport"),
        Messaging = Text("messaging"),
        Security = Text("security"),
        Observability = Text("observability"),
        Integration = Text("integration"),
        Mapping = Text("mapping"),
        Validation = Text("validation"),
        Presentation = Text("presentation"),
        Configuration = Text("configuration"),
        Caching = Text("caching"),
    }
    BoundaryEvidenceSource {
        Import = Text("import"),
        DataSource = Text("data-source"),
        DataMutation = Text("data-mutation"),
        Route = Text("route"),
        Screen = Text("screen"),
    }
    BoundaryEvidenceOperation {
        Read = Text("read"),
        Write = Text("write"),
        Use = Text("use"),
        Call = Text("call"),
        Serve = Text("serve"),
        Publish = Text("publish"),
        Consume = Text("consume"),
        Route = Text("route"),
        Render = Text("render"),
    }
    RefactorPressureBand {
        None = Text("none"),
        Observe = Text("observe"),
        Suggest = Text("suggest"),
        Strong = Text("strong"),
        Urgent = Text("urgent"),
    }
    DataEffectKind {
        Db = Text("db"),
        DbRead = Text("db-read"),
        DbWrite = Text("db-write"),
        QueuePublish = Text("queue-publish"),
        QueueConsume = Text("queue-consume"),
        ApiCall = Text("api-call"),
    }
    DataFlowPathEntryKind {
        Route = Text("route"),
        Screen = Text("screen"),
        Command = Text("command"),
    }
    FlowCriticalityLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    UnusedExportKind {
        Function = Text("function"),
        Class = Text("class"),
        Variable = Text("variable"),
        Type = Text("type"),
        Interface = Text("interface"),
        Enum = Text("enum"),
        Default = Text("default"),
        ReExport = Text("re-export"),
    }
    UnusedExportReason {
        OwnFileOnly = Text("own-file-only"),
        ReExported = Text("re-exported"),
        NameReferenced = Text("name-referenced"),
        UnresolvedImports = Text("unresolved-imports"),
    }
    PayloadSymbolLinkViaUsage0 {
        N0 = Number(0),
    }
    BlastRadiusInfoLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    BlastRadiusInfoChangeRisk {
        Safe = Text("safe"),
        Moderate = Text("moderate"),
        Dangerous = Text("dangerous"),
    }
    BlastRadiusInfoKind {
        Infra = Text("infra"),
    }
    TypeUsageSummaryLevel {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    TypeUsageSummaryChangeRisk {
        Safe = Text("safe"),
        Moderate = Text("moderate"),
        Dangerous = Text("dangerous"),
    }
    ClassGraphEdgeCategory {
        Inheritance = Text("inheritance"),
        Data = Text("data"),
        Function = Text("function"),
    }
    DataAccessNodeKind {
        File = Text("file"),
        Datastore = Text("datastore"),
        Entity = Text("entity"),
        Queue = Text("queue"),
    }
    EntityGraphNodeKind {
        Entity = Text("entity"),
        Enum = Text("enum"),
    }
    EntityGraphNodeOrigin {
        Contract = Text("contract"),
        Deployed = Text("deployed"),
    }
    EntityGraphEdgeSourceCardinality {
        One = Text("one"),
        Many = Text("many"),
    }
    EntityGraphEdgeTargetCardinality {
        One = Text("one"),
        Many = Text("many"),
    }
}

model::open_literals! {
    ApiRouteLinkMatchedVia {
        Exact = "exact",
        MethodFallback = "method-fallback",
        VersionMismatch = "version-mismatch",
        VersionAssumed = "version-assumed",
        BaseUnresolved = "base-unresolved",
        RoutePrefixUnresolved = "route-prefix-unresolved",
        Contract = "contract",
    } open {
        BasePrefixOf = "base-prefix:",
        BaseUnresolvedOf = "base-unresolved:",
        ServiceOf = "service:",
    }
    PayloadApiCallRouteVia {
        Exact = "exact",
        MethodFallback = "method-fallback",
        VersionMismatch = "version-mismatch",
        VersionAssumed = "version-assumed",
        BaseUnresolved = "base-unresolved",
        RoutePrefixUnresolved = "route-prefix-unresolved",
        Contract = "contract",
    } open {
        BasePrefixOf = "base-prefix:",
        BaseUnresolvedOf = "base-unresolved:",
        ServiceOf = "service:",
    }
}
