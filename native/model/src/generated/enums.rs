// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

crate::literals! {
    ValueFlowFactHeld {
        Module = Text("module"),
    }
    Language {
        Typescript = Text("typescript"),
        Javascript = Text("javascript"),
        Csharp = Text("csharp"),
        Python = Text("python"),
        Java = Text("java"),
        Kotlin = Text("kotlin"),
        Pascal = Text("pascal"),
        Dfm = Text("dfm"),
        Go = Text("go"),
        Rust = Text("rust"),
        Ruby = Text("ruby"),
        Php = Text("php"),
        Swift = Text("swift"),
        Lua = Text("lua"),
        Scala = Text("scala"),
        Perl = Text("perl"),
        Vb = Text("vb"),
        Sql = Text("sql"),
        C = Text("c"),
        Cpp = Text("cpp"),
        Prisma = Text("prisma"),
        Dart = Text("dart"),
        Elixir = Text("elixir"),
        Erlang = Text("erlang"),
        Objc = Text("objc"),
        Haskell = Text("haskell"),
        Clojure = Text("clojure"),
        Blazor = Text("blazor"),
        Html = Text("html"),
        Erb = Text("erb"),
        Heex = Text("heex"),
        Handlebars = Text("handlebars"),
        Liquid = Text("liquid"),
        Velocity = Text("velocity"),
        Razor = Text("razor"),
        Gotemplate = Text("gotemplate"),
        Freemarker = Text("freemarker"),
        Ejs = Text("ejs"),
        Qml = Text("qml"),
        Qtui = Text("qtui"),
        Xaml = Text("xaml"),
        Jsp = Text("jsp"),
        Springxml = Text("springxml"),
        Jsight = Text("jsight"),
        Openapi = Text("openapi"),
        Graphql = Text("graphql"),
        Wsdl = Text("wsdl"),
        Groovy = Text("groovy"),
        Powershell = Text("powershell"),
        Bash = Text("bash"),
        Batch = Text("batch"),
        Fsharp = Text("fsharp"),
        Coffeescript = Text("coffeescript"),
        R = Text("r"),
        Julia = Text("julia"),
        Crystal = Text("crystal"),
        Zig = Text("zig"),
        Ocaml = Text("ocaml"),
        Raku = Text("raku"),
        Racket = Text("racket"),
        Scheme = Text("scheme"),
        Commonlisp = Text("commonlisp"),
        Nim = Text("nim"),
        Tcl = Text("tcl"),
        Cobol = Text("cobol"),
        Dlang = Text("dlang"),
        Vlang = Text("vlang"),
        Fortran = Text("fortran"),
        Haxe = Text("haxe"),
        Mojo = Text("mojo"),
        Serverless = Text("serverless"),
        Coredata = Text("coredata"),
        Storyboard = Text("storyboard"),
        Terraform = Text("terraform"),
        Protobuf = Text("protobuf"),
        Thrift = Text("thrift"),
        Nix = Text("nix"),
        Gdscript = Text("gdscript"),
        Robot = Text("robot"),
        Systemverilog = Text("systemverilog"),
        Solidity = Text("solidity"),
        Elm = Text("elm"),
        Jcl = Text("jcl"),
        Scss = Text("scss"),
        Sass = Text("sass"),
        Less = Text("less"),
        Autohotkey = Text("autohotkey"),
        Autoit = Text("autoit"),
        Applescript = Text("applescript"),
        Apex = Text("apex"),
        Sfmarkup = Text("sfmarkup"),
        Bms = Text("bms"),
        Asm = Text("asm"),
        Winres = Text("winres"),
    }
    FileAnalysisExtractionReason {
        GrammarUnavailable = Text("grammar-unavailable"),
        NullTree = Text("null-tree"),
        ParserError = Text("parser-error"),
    }
    FileAnalysisFrontEndParser {
        Antlr = Text("antlr"),
        TreeSitter = Text("tree-sitter"),
    }
    FileAnalysisFrontEndFallback {
        SyntaxErrors = Text("syntax-errors"),
        ParserError = Text("parser-error"),
        Generated = Text("generated"),
        TooLarge = Text("too-large"),
    }
    ExportInfoKind {
        Function = Text("function"),
        Class = Text("class"),
        Variable = Text("variable"),
        Type = Text("type"),
        Interface = Text("interface"),
        Enum = Text("enum"),
        Default = Text("default"),
        ReExport = Text("re-export"),
    }
    FunctionInfoAccessor {
        Get = Text("get"),
        Set = Text("set"),
    }
    FunctionInfoVisibility {
        Public = Text("public"),
        Private = Text("private"),
        Protected = Text("protected"),
        Package = Text("package"),
    }
    ValueBinding {
        Readonly = Text("readonly"),
        Named = Text("named"),
        Temporary = Text("temporary"),
        TemporaryReadonly = Text("temporary-readonly"),
        Changeable = Text("changeable"),
        Any = Text("any"),
        Unqualified = Text("unqualified"),
    }
    FunctionInfoReactiveGetter {
        Computed = Text("computed"),
        Watch = Text("watch"),
    }
    FunctionInfoTemplateParameterKinds {
        Type = Text("type"),
        Value = Text("value"),
        Pack = Text("pack"),
        Template = Text("template"),
        Unknown = Text("unknown"),
    }
    CallInfoKind {
        CrossFile = Text("cross-file"),
        Database = Text("database"),
        ApiCall = Text("api-call"),
        Internal = Text("internal"),
    }
    Confidence {
        Extracted = Text("EXTRACTED"),
        Inferred = Text("INFERRED"),
        Ambiguous = Text("AMBIGUOUS"),
    }
    SymbolLinkRelation {
        Calls = Text("calls"),
        Instantiates = Text("instantiates"),
        Implements = Text("implements"),
        Http = Text("http"),
        Mq = Text("mq"),
        Dispatch = Text("dispatch"),
        Reference = Text("reference"),
        Passes = Text("passes"),
        Decorates = Text("decorates"),
    }
    CallInfoWritten {
        True = Boolean(true),
        Object = Text("object"),
    }
    CallInfoThroughVerb {
        Call = Text("call"),
        Apply = Text("apply"),
    }
    CallInfoConstruction {
        Literal = Text("literal"),
    }
    CallInfoPassed {
        Argument = Text("argument"),
        Attribute = Text("attribute"),
        Return = Text("return"),
        Property = Text("property"),
    }
    CallInfoRead {
        True = Boolean(true),
        Getter = Text("getter"),
    }
    CallInfoEntry {
        Literal = Text("literal"),
        DataName = Text("data-name"),
    }
    EntryPartEntry {
        Literal = Text("literal"),
        DataName = Text("data-name"),
    }
    CallInfoReceiverFromIterator {
        Dereferenced = Text("dereferenced"),
    }
    CallArgOriginOriginKind {
        RouteParam = Text("route-param"),
        QueryParam = Text("query-param"),
    }
    FunctionInfoLocalTypesIterator {
        Iterated = Text("iterated"),
        Dereferenced = Text("dereferenced"),
    }
    FunctionInfoReturnedMembersKind {
        Function = Text("function"),
        Object = Text("object"),
        Value = Text("value"),
        Inline = Text("inline"),
        Outer = Text("outer"),
        Open = Text("open"),
    }
    RouteParamBinding {
        Body = Text("body"),
        Query = Text("query"),
        Route = Text("route"),
        Header = Text("header"),
        Form = Text("form"),
        Services = Text("services"),
    }
    FunctionInfoTestCaseKind {
        Suite = Text("suite"),
        Case = Text("case"),
        Hook = Text("hook"),
        Helper = Text("helper"),
    }
    FunctionInfoTestCaseScope {
        Folder = Text("folder"),
        File = Text("file"),
    }
    ClassInfoCallBuilds {
        False = Boolean(false),
    }
    PropertyInfoVisibility {
        Public = Text("public"),
        Private = Text("private"),
        Protected = Text("protected"),
    }
    PropertyInfoReaches {
        Readonly = Text("readonly"),
        Mutable = Text("mutable"),
    }
    PropertyInfoBoundFromKind {
        RouteParam = Text("route-param"),
        QueryParam = Text("query-param"),
    }
    ClassInfoKind {
        Class = Text("class"),
        Interface = Text("interface"),
        Enum = Text("enum"),
        Type = Text("type"),
    }
    ClassInfoMixinsKind {
        Include = Text("include"),
        Prepend = Text("prepend"),
        Extend = Text("extend"),
    }
    RouteInfoKind {
        Frontend = Text("frontend"),
        Api = Text("api"),
    }
    RouteInfoPropsFromRouteKind {
        RouteParam = Text("route-param"),
        QueryParam = Text("query-param"),
    }
    RouteInfoStartup {
        Main = Text("main"),
    }
    RouteInfoRenderMode {
        Ssr = Text("ssr"),
        Ssg = Text("ssg"),
        Isr = Text("isr"),
        Csr = Text("csr"),
    }
    RouteFilterKind {
        RateLimit = Text("rate-limit"),
        Cors = Text("cors"),
        Csrf = Text("csrf"),
        Validation = Text("validation"),
        Cache = Text("cache"),
        Transaction = Text("transaction"),
        Logging = Text("logging"),
        Error = Text("error"),
        Other = Text("other"),
    }
    RouteFilterEnabled {
        False = Boolean(false),
    }
    SecurityCategory {
        HardcodedSecret = Text("hardcoded-secret"),
        SqlInjection = Text("sql-injection"),
        Xss = Text("xss"),
        EvalExec = Text("eval-exec"),
        CommandInjection = Text("command-injection"),
        DebugStatement = Text("debug-statement"),
        TodoFixme = Text("todo-fixme"),
        Pickle = Text("pickle"),
        SubprocessShell = Text("subprocess-shell"),
        BareExcept = Text("bare-except"),
        Deserialization = Text("deserialization"),
        Xxe = Text("xxe"),
        WeakCrypto = Text("weak-crypto"),
        InsecureConfig = Text("insecure-config"),
        MissingAuth = Text("missing-auth"),
        PathTraversal = Text("path-traversal"),
        Ssrf = Text("ssrf"),
        OpenRedirect = Text("open-redirect"),
        SafeMethodWrite = Text("safe-method-write"),
        WebhookUnverified = Text("webhook-unverified"),
        MissingRateLimit = Text("missing-rate-limit"),
        MissingCsrf = Text("missing-csrf"),
        External = Text("external"),
    }
    CallBaseRefKind {
        Env = Text("env"),
        Config = Text("config"),
        Client = Text("client"),
        Literal = Text("literal"),
        Service = Text("service"),
        OwnServer = Text("own-server"),
    }
    FilePathReadAnchor {
        File = Text("file"),
    }
    ScopeRegistrationKind {
        Component = Text("component"),
        Template = Text("template"),
    }
    DataSourceInfoKind {
        ApiCall = Text("api-call"),
        Prop = Text("prop"),
        State = Text("state"),
        Store = Text("store"),
        Context = Text("context"),
        Import = Text("import"),
        Database = Text("database"),
        Env = Text("env"),
        QueuePublish = Text("queue-publish"),
        QueueConsume = Text("queue-consume"),
    }
    DataSourceInfoConfigReadKind {
        Key = Text("key"),
        Prefix = Text("prefix"),
    }
    DataSourceInfoTopicSyntax {
        Mqtt = Text("mqtt"),
    }
    DataSourceInfoAccess {
        Read = Text("read"),
        Write = Text("write"),
    }
    JsonSchemaNodeType {
        Object = Text("object"),
        Array = Text("array"),
        String = Text("string"),
        Integer = Text("integer"),
        Number = Text("number"),
        Boolean = Text("boolean"),
    }
    CallOriginEvidenceStep {
        Client = Text("client"),
        Env = Text("env"),
        Config = Text("config"),
        Literal = Text("literal"),
        Fallback = Text("fallback"),
        Address = Text("address"),
        Proxy = Text("proxy"),
        Service = Text("service"),
    }
    DataMutationInfoKind {
        SetState = Text("setState"),
        Dispatch = Text("dispatch"),
        Assignment = Text("assignment"),
        RefMutation = Text("ref-mutation"),
        DbWrite = Text("db-write"),
    }
    ComponentSubscriptionResult {
        Close = Text("close"),
        Dismiss = Text("dismiss"),
    }
    ContextValueKind {
        Provide = Text("provide"),
        Inject = Text("inject"),
        ProvideTyped = Text("provide-typed"),
        InjectTyped = Text("inject-typed"),
    }
    BusEventSiteKind {
        Emit = Text("emit"),
        Listen = Text("listen"),
        Call = Text("call"),
    }
    ContractCallSiteVia {
        Options = Text("options"),
        Instance = Text("instance"),
        Named = Text("named"),
    }
    InteractiveElementInfoElement {
        Button = Text("button"),
        Input = Text("input"),
        Form = Text("form"),
        Link = Text("link"),
        Select = Text("select"),
        Textarea = Text("textarea"),
        Custom = Text("custom"),
    }
    TemplateComponentNodeElement {
        Button = Text("button"),
        Input = Text("input"),
        Form = Text("form"),
        Link = Text("link"),
        Select = Text("select"),
        Textarea = Text("textarea"),
    }
    ScreenComponentCategory {
        Container = Text("container"),
        Input = Text("input"),
        Display = Text("display"),
        Data = Text("data"),
        Action = Text("action"),
        Navigation = Text("navigation"),
        Custom = Text("custom"),
    }
    ScreenInfoStartup {
        Main = Text("main"),
        AutoCreated = Text("auto-created"),
    }
    ScreenInfoRenderMode {
        Ssr = Text("ssr"),
        Ssg = Text("ssg"),
        Isr = Text("isr"),
        Csr = Text("csr"),
    }
    SecuritySeverity {
        Critical = Text("critical"),
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    TypeUsageKind {
        Extends = Text("extends"),
        Implements = Text("implements"),
        Parameter = Text("parameter"),
        Return = Text("return"),
        Field = Text("field"),
        Variable = Text("variable"),
        GenericArg = Text("generic-arg"),
        Cast = Text("cast"),
        Instantiation = Text("instantiation"),
        Constant = Text("constant"),
    }
    EntityRelationCardinality {
        OneToOne = Text("one-to-one"),
        OneToMany = Text("one-to-many"),
        ManyToOne = Text("many-to-one"),
        ManyToMany = Text("many-to-many"),
    }
    SchemaOpOp {
        CreateTable = Text("create-table"),
        DropTable = Text("drop-table"),
        RenameTable = Text("rename-table"),
        AddColumn = Text("add-column"),
        DropColumn = Text("drop-column"),
        RenameColumn = Text("rename-column"),
        AddForeignKey = Text("add-foreign-key"),
    }
    DeployedServiceKind {
        App = Text("app"),
        Datastore = Text("datastore"),
        Queue = Text("queue"),
        Cache = Text("cache"),
        Proxy = Text("proxy"),
        Observability = Text("observability"),
        Other = Text("other"),
    }
    DeployedResourceFactEdgesKind {
        Bus = Text("bus"),
        Db = Text("db"),
        Http = Text("http"),
    }
    EntryPointInfoKind {
        McpTool = Text("mcp-tool"),
        EditorCommand = Text("editor-command"),
        LmTool = Text("lm-tool"),
        CliCommand = Text("cli-command"),
        ScheduledJob = Text("scheduled-job"),
        MessageConsumer = Text("message-consumer"),
    }
    HttpClientRegistrationScope {
        File = Text("file"),
        Project = Text("project"),
    }
    GeneratedClientConfigOutputsKind {
        Client = Text("client"),
        Hook = Text("hook"),
    }
    PackageEcosystem {
        Npm = Text("npm"),
        Nuget = Text("nuget"),
        Pypi = Text("pypi"),
        Maven = Text("maven"),
        Gradle = Text("gradle"),
        Composer = Text("composer"),
        Cargo = Text("cargo"),
        Go = Text("go"),
        Rubygems = Text("rubygems"),
        Pub = Text("pub"),
        Swiftpm = Text("swiftpm"),
        Cocoapods = Text("cocoapods"),
        Vcpkg = Text("vcpkg"),
        Conan = Text("conan"),
        Cpan = Text("cpan"),
        Luarocks = Text("luarocks"),
        Hex = Text("hex"),
        Hackage = Text("hackage"),
        Clojars = Text("clojars"),
        Psgallery = Text("psgallery"),
        Cran = Text("cran"),
        Julia = Text("julia"),
        Shards = Text("shards"),
        Zig = Text("zig"),
        Opam = Text("opam"),
        Raku = Text("raku"),
        Racket = Text("racket"),
        Quicklisp = Text("quicklisp"),
        Haxelib = Text("haxelib"),
        Conda = Text("conda"),
        Nimble = Text("nimble"),
        Dub = Text("dub"),
        Vpm = Text("vpm"),
        Terraform = Text("terraform"),
        Git = Text("git"),
    }
    FrameworkDetectionConfidence {
        High = Text("high"),
        Medium = Text("medium"),
        Low = Text("low"),
    }
    SymbolLinkResolvedBy {
        Text = Text("text"),
        Lsp = Text("lsp"),
    }
    HandedNeedSitesText {
        Hands = Text("hands"),
        Other = Text("other"),
    }
    ForeignBindingRuleRename {
        Camel = Text("camel"),
        Same = Text("same"),
    }
    LibraryNameReason {
        Declared = Text("declared"),
        Imported = Text("imported"),
        Unseen = Text("unseen"),
    }
    LanguagePluginManifestBindingLabelsOwn {
        Own = Text("own"),
    }
    ManifestFactsHas {
        ResolveImport = Text("resolveImport"),
        ResolveImportByFiles = Text("resolveImportByFiles"),
        StandardImport = Text("standardImport"),
        ImportedFile = Text("importedFile"),
        ForeignImportTarget = Text("foreignImportTarget"),
        ChildModules = Text("childModules"),
        ImportBindingNames = Text("importBindingNames"),
        ImportedItemName = Text("importedItemName"),
        ImportConfinement = Text("importConfinement"),
        PackageDirectory = Text("packageDirectory"),
        AutoloadedFiles = Text("autoloadedFiles"),
        LexicalConstants = Text("lexicalConstants"),
        SeesRestrictedMember = Text("seesRestrictedMember"),
        DirectoryMemberName = Text("directoryMemberName"),
        TypeNamedByReceiver = Text("typeNamedByReceiver"),
        BeanPropertyReads = Text("beanPropertyReads"),
        CollectionElementOf = Text("collectionElementOf"),
        FunctionTypeParameters = Text("functionTypeParameters"),
        ComposedTypeOf = Text("composedTypeOf"),
        ParameterInjector = Text("parameterInjector"),
    }
    LanguagePluginMetaNestedTypeSeparator {
        U2e = Text("."),
        U3aU3a = Text("::"),
    }
    LoadedFactsHasLoaded {
        TupleElementsOf = Text("tupleElementsOf"),
        GrpcServiceOf = Text("grpcServiceOf"),
        LibraryPropertyType = Text("libraryPropertyType"),
        LibrarySupertypes = Text("librarySupertypes"),
        RecordChoice = Text("recordChoice"),
        KeepUncalledRoutes = Text("keepUncalledRoutes"),
    }
    CallExtractionHooksClosureFitsFunctionalTypesFunctions {
        Functions = Text("functions"),
    }
    CallFactsHas {
        OverloadTypeKey = Text("overloadTypeKey"),
        RefusesArgument = Text("refusesArgument"),
        HandedArguments = Text("handedArguments"),
        ValueForm = Text("valueForm"),
        ValueSupertypes = Text("valueSupertypes"),
        LibraryAncestors = Text("libraryAncestors"),
        IsFunctionType = Text("isFunctionType"),
        EmptyClosurePicks = Text("emptyClosurePicks"),
        ResultTypeHint = Text("resultTypeHint"),
        BracedListType = Text("bracedListType"),
        ForwardedParameter = Text("forwardedParameter"),
        MisfitCheckedParam = Text("misfitCheckedParam"),
        ParameterBinding = Text("parameterBinding"),
        PlaceholderType = Text("placeholderType"),
        PointeeConst = Text("pointeeConst"),
        TemplateArgumentKind = Text("templateArgumentKind"),
        KnownForeignType = Text("knownForeignType"),
        AliasedValue = Text("aliasedValue"),
        LibraryMemberResult = Text("libraryMemberResult"),
        LibraryStaticResult = Text("libraryStaticResult"),
        SuperStartClass = Text("superStartClass"),
    }
}

crate::open_literals! {
    SymbolLinkStrategy {
        Direct = "direct",
        Inheritance = "inheritance",
        InterfaceRedirect = "interface-redirect",
        Injection = "injection",
        DiBinding = "di-binding",
        DeepQualified = "deep-qualified",
        FactoryVia = "factory-via",
        ClassName = "class-name",
        Constructor = "constructor",
        ImportFile = "import-file",
        ImportDir = "import-dir",
        UniqueGlobal = "unique-global",
        UniqueGlobalBlind = "unique-global-blind",
        TypeArgument = "type-argument",
        ValueFlow = "value-flow",
        DialogResult = "dialog-result",
        RouteComponent = "route-component",
        RouteSelf = "route-self",
        RouteScan = "route-scan",
        SpecJoin = "spec-join",
        SpecJoinLoose = "spec-join-loose",
        RouteOverride = "route-override",
        InterfaceFanout = "interface-fanout",
        Reference = "reference",
        ApiRoute = "api-route",
        Queue = "queue",
        LspDefinition = "lsp-definition",
        LspReference = "lsp-reference",
        HeaderPair = "header-pair",
    } open {
        DispatchOf = "dispatch:",
    }
}
