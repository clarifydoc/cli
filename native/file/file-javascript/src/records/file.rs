//! The analysis of a file: every key that one can have, in the order of the TypeScript.

use super::column::record;
use super::*;

record! {
    /// What is known of a file (`FileAnalysis`). The issues and the references to types stand behind all of it, and are written
    /// by what collects them.
    pub struct Analysis<'t> [ordered] {
        path: &'t str = "filePath" always,
        language: &'t str = "language" always,
        frameworks: Vec<Text<'t>> = "frameworks" always,
        project: &'t str = "projectId" always,
        imports: Vec<Import<'t>> = "imports" always,
        exports: Vec<Export<'t>> = "exports" always,
        functions: Vec<Function<'t>> = "functions" always,
        classes: Vec<Class<'t>> = "classes" always,
        routes: Vec<Route<'t>> = "routes" always,
        sources: Vec<DataSource<'t>> = "dataSources" always,
        mutations: Vec<Mutation<'t>> = "dataMutations" always,
        components: Vec<SubComponent<'t>> = "subComponents" always,
        elements: Vec<InteractiveElement<'t>> = "interactiveElements" always,
        template: Vec<TemplateNode<'t>> = "templateTree" always,
        events: Vec<Event<'t>> = "events" always,
        /// No file of these languages has one; the list is there.
        screens: Vec<Json> = "screens" always,
        line_count: u32 = "lineCount" always,
        parse_errors: Option<ParseErrors> = "parseErrors",
        minified: bool = "minified",
        vendored: bool = "vendored",
        generated: bool = "generated",
        /// They stand at the end where only the place of the file gives some.
        route_facts: Vec<RouteFact<'t>> = "routeFacts",
        relations: Vec<EntityRelation<'t>> = "entityRelations",
        schema_ops: Vec<SchemaOp<'t>> = "schemaOps",
        bindings: Vec<Binding<'t>> = "diBindings",
        type_aliases: Vec<TypeAlias<'t>> = "typeAliases",
        name_aliases: Vec<NameAlias<'t>> = "nameAliases",
        module_names: Vec<ModuleName<'t>> = "moduleNames",
        template_url: Option<Text<'t>> = "angularTemplateUrl",
        custom_elements: Vec<CustomElement<'t>> = "customElements",
        global_members: Vec<GlobalMember<'t>> = "globalMembers",
        client_bases: Keyed<'t, Text<'t>> = "httpClientBases",
        listens: Vec<ServerListen> = "serverListens",
        store_modules: Vec<StoreModule<'t>> = "storeModules",
        store_shapes: Option<StoreShapes<'t>> = "storeShapes",
        entry_points: Vec<EntryPoint<'t>> = "entryPoints",
        deployed: Vec<DeployedResource<'t>> = "deployedResources",
        client_registrations: Vec<ClientRegistration<'t>> = "httpClientRegistrations",
        proxy_rules: Vec<ProxyRule<'t>> = "proxyRules",
        generated_clients: Vec<GeneratedClient<'t>> = "generatedClients",
        mocked_modules: Vec<Text<'t>> = "mockedModules",
        path_reads: Vec<FilePathRead<'t>> = "filePathReads",
        path_calls: Vec<PathCall<'t>> = "pathArgCalls",
        dom_bindings: Vec<DomBinding<'t>> = "domBindings",
        scope_registrations: Vec<ScopeRegistration<'t>> = "scopeRegistrations",
        instantiations: Vec<Instantiation<'t>> = "instantiations",
        module_values: Keyed<'t, Text<'t>> = "moduleValues",
        constants: Keyed<'t, Text<'t>> = "stringConstants",
        module_flow: Vec<Flow<'t>> = "moduleValueFlow",
        attribute_reads: Vec<AttributeRead<'t>> = "attributeReads",
        navigations: Vec<BrowserNavigation<'t>> = "browserNavigations",
        mounted: Option<AppMount> = "appMount",
        path_references: Vec<Text<'t>> = "pathReferences",
        slot_functions: Vec<SlotFunction<'t>> = "slotFunctions",
        template_loops: Vec<TemplateLoop<'t>> = "templateLoops",
        /// A component can say that it has none.
        declared_props: Option<Vec<Text<'t>>> = "declaredProps",
        prop_locals: Keyed<'t, Text<'t>> = "propLocals",
        component_name: Option<Text<'t>> = "componentName",
        declared_emits: Option<Vec<Text<'t>>> = "declaredEmits",
        dynamic_emits: Vec<u32> = "dynamicEmits",
        event_literals: Vec<Text<'t>> = "eventLiterals",
        event_literals_by_tag: Keyed<'t, Vec<Text<'t>>> = "eventLiteralsByTag",
        prop_bindings: Vec<PropBinding<'t>> = "propBindings",
        unread_prop_bindings: Vec<UnreadPropBinding<'t>> = "unreadPropBindings",
        prop_elements: Vec<PropElement<'t>> = "propElements",
        /// They stand before `propBindings` where the template gives some.
        function_props: Vec<FunctionProp<'t>> = "functionProps",
        subscriptions: Vec<ComponentSubscription<'t>> = "componentSubscriptions",
        context_values: Vec<ContextValue<'t>> = "contextValues",
        bus_events: Vec<BusEvent<'t>> = "busEvents",
        contract_calls: Vec<ContractCall<'t>> = "contractCalls",
        prop_flows: Option<PropFlows<'t>> = "propFlows",
        subject_flows: Option<SubjectFlows<'t>> = "subjectFlows",
        store_watch: Option<StoreWatch<'t>> = "storeWatch",
        cells: Option<ReactiveCells<'t>> = "reactiveCells",
        taint: Json = "taintFacts",
        complexities: Vec<FunctionComplexity<'t>> = "complexities",
    }

    /// A type of the project that a line of the file names (`TypeReference`).
    pub struct NamedType<'t> {
        raw: Text<'t> = "rawType" always,
        name: &'t str = "typeName" always,
        usage: &'static str = "usageKind" always,
        path: &'t str = "sourceFile" always,
        line: u32 = "sourceLine" always,
        /// What names it: a function, a class, a field of one, a variable.
        symbol: Text<'t> = "sourceSymbol" always,
        confidence: &'static str = "confidence" always,
        class: Option<Text<'t>> = "sourceClass",
    }

    /// How much of a text the grammar does not read.
    pub struct ParseErrors {
        nodes: u32 = "nodes" always,
        missing: u32 = "missing" always,
        ratio: f64 = "ratio" always,
    }

    /// What stands for a type where it is asked for (`DiBinding`).
    pub struct Binding<'t> [ordered] {
        service: Text<'t> = "service" always,
        implementation: Text<'t> = "implementation" always,
        line: u32 = "line" always,
        /// The registration that says it: `useClass`, `bind.to`, …
        via: Text<'t> = "via" always,
        qualifier: Option<Text<'t>> = "qualifier",
        /// Only who asks by the qualifier gets it.
        keyed_only: bool = "keyedOnly",
        /// The only class that gets it.
        consumer: Option<Text<'t>> = "consumer",
        /// Any other registration of the service comes before it.
        if_absent: bool = "ifAbsent",
    }

    pub struct TypeAlias<'t> {
        name: Text<'t> = "name" always,
        of: Text<'t> = "type" always,
        line: u32 = "line" always,
    }

    pub struct NameAlias<'t> {
        name: Text<'t> = "name" always,
        target: Text<'t> = "target" always,
        line: u32 = "line" always,
    }

    pub struct ModuleName<'t> {
        name: Text<'t> = "name" always,
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
    }

    /// A member that the file gives to an object of all files.
    pub struct GlobalMember<'t> {
        name: Text<'t> = "name" always,
        binding: Text<'t> = "binding" always,
        line: u32 = "line" always,
    }

    pub struct ServerListen {
        line: u32 = "line" always,
        port: Option<u32> = "port",
    }

    pub struct EntryPoint<'t> {
        kind: &'static str = "kind" always,
        name: Text<'t> = "name" always,
        line: u32 = "line" always,
        framework: Option<Text<'t>> = "framework",
        handler: Option<Text<'t>> = "handler",
        schedule: Option<Text<'t>> = "schedule",
    }

    pub struct DeployedResource<'t> {
        name: Text<'t> = "name" always,
        kind: &'static str = "kind" always,
        family: Option<&'static str> = "family",
        line: u32 = "line" always,
        handler: Option<Text<'t>> = "handler",
        /// The variables it is given, each with its value or, in `${…}`, what gives it.
        env: Option<Keyed<'t, Text<'t>>> = "env",
        edges: Vec<DeployedEdge<'t>> = "edges",
    }

    pub struct DeployedEdge<'t> {
        to: Text<'t> = "to" always,
        kind: &'static str = "kind" always,
        via: Text<'t> = "via" always,
    }

    pub struct ClientRegistration<'t> {
        client: Text<'t> = "client" always,
        /// `file` or `project`.
        scope: &'static str = "scope" always,
        base: Option<Base<'t>> = "base",
        proxy_of: Option<Text<'t>> = "proxyOf",
        line: u32 = "line" always,
    }

    /// Where the address of a client comes from (`CallBaseRef`).
    pub struct Base<'t> {
        kind: &'static str = "kind" always,
        key: Text<'t> = "key" always,
        fallback: Option<Text<'t>> = "fallback",
    }

    pub struct ProxyRule<'t> {
        path_prefix: Text<'t> = "pathPrefix" always,
        target: Text<'t> = "target" always,
        rewrite_to: Option<Text<'t>> = "rewriteTo",
        via: Text<'t> = "via" always,
        file: Text<'t> = "file" always,
        line: Option<u32> = "line",
    }

    pub struct GeneratedClient<'t> {
        generator: Text<'t> = "generator" always,
        spec: Text<'t> = "spec" always,
        root: Text<'t> = "root" always,
        outputs: Vec<GeneratedOutput<'t>> = "outputs" always,
        line: u32 = "line" always,
    }

    pub struct GeneratedOutput<'t> {
        dir: Text<'t> = "dir" always,
        kind: &'static str = "kind" always,
    }

    pub struct FilePathRead<'t> {
        parts: Vec<Text<'t>> = "parts" always,
        line: u32 = "line" always,
        anchor: Option<&'static str> = "anchor",
    }

    /// A call that is given a path (`PathArgCall`).
    pub struct PathCall<'t> {
        callee: Text<'t> = "callee" always,
        args: Vec<Option<Text<'t>>> = "args" always,
        /// The other addresses that an argument can be, for each argument, where one has some.
        arg_alternatives: Vec<Option<Vec<Text<'t>>>> = "argAlternatives",
        line: u32 = "line" always,
        method: Option<Text<'t>> = "method",
        receiver: Option<Text<'t>> = "receiver",
        bare: bool = "bare",
    }

    pub struct Instantiation<'t> {
        class_name: Text<'t> = "className" always,
        args: Vec<Text<'t>> = "args" always,
        line: u32 = "line" always,
        name: Option<Text<'t>> = "name",
    }

    pub struct BrowserNavigation<'t> {
        path: Text<'t> = "path" always,
        line: u32 = "line" always,
    }

    pub struct AppMount {
        line: u32 = "line" always,
        routed: bool = "routed",
    }

    pub struct FunctionComplexity<'t> {
        function_name: Text<'t> = "functionName" always,
        complexity: u32 = "complexity" always,
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
        cognitive: u32 = "cognitive" always,
        nesting_depth: u32 = "nestingDepth" always,
        param_count: u32 = "paramCount" always,
    }
}
