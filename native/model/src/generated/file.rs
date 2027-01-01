// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

crate::records! { [S: HasModel] S;
    FileAnalysis {
        required {
            file_path: FileId = "filePath",
            language: Language = "language",
            frameworks: List<Str> = "frameworks",
            project_id: Str = "projectId",
            imports: List<ImportInfo> = "imports",
            exports: List<ExportInfo> = "exports",
            functions: List<FunctionInfo> = "functions",
            classes: List<ClassInfo> = "classes",
            routes: List<RouteInfo> = "routes",
            data_sources: List<DataSourceInfo> = "dataSources",
            data_mutations: List<DataMutationInfo> = "dataMutations",
            sub_components: List<SubComponentInfo> = "subComponents",
            interactive_elements: List<InteractiveElementInfo> = "interactiveElements",
            events: List<EventInfo> = "events",
            screens: List<ScreenInfo> = "screens",
        }
        optional {
            inline_modules: List<InlineModuleSpan> = "inlineModules",
            module_value_flow: List<ValueFlowFact> = "moduleValueFlow",
            line_count: Num = "lineCount",
            front_end: Id<FileAnalysisFrontEnd> = "frontEnd",
            package_references: List<Str> = "packageReferences",
            route_facts: List<RouteFact> = "routeFacts",
            path_arg_calls: List<PathArgCall> = "pathArgCalls",
            unread_prop_bindings: List<FileAnalysisUnreadPropBindings> = "unreadPropBindings",
            prop_flows: Id<PropFlows> = "propFlows",
            template_tree: List<TemplateComponentNode> = "templateTree",
            path_references: List<Str> = "pathReferences",
            complexities: List<ComplexityInfo> = "complexities",
            type_references: List<TypeReference> = "typeReferences",
            module_names: List<ModuleNameSpan> = "moduleNames",
            declared_namespace: Str = "declaredNamespace",
        }
        rare(Rare) {
            function_type_aliases: List<Str> = "functionTypeAliases",
            tuple_type_aliases: List<Str> = "tupleTypeAliases",
            other_type_aliases: List<Str> = "otherTypeAliases",
            extraction: Id<FileAnalysisExtraction> = "extraction",
            parse_errors: Id<FileAnalysisParseErrors> = "parseErrors",
            taint_facts: Id<TaintFacts> = "taintFacts",
            config_key_reads: List<FileAnalysisConfigKeyReads> = "configKeyReads",
            file_path_reads: List<FilePathRead> = "filePathReads",
            dom_bindings: List<DomBinding> = "domBindings",
            scope_registrations: List<ScopeRegistration> = "scopeRegistrations",
            instantiations: List<Instantiation> = "instantiations",
            module_values: Dict<Str> = "moduleValues",
            ambiguous_module_values: List<Str> = "ambiguousModuleValues",
            attribute_reads: List<FileAnalysisAttributeReads> = "attributeReads",
            browser_navigations: List<BrowserNavigation> = "browserNavigations",
            app_mount: Id<FileAnalysisAppMount> = "appMount",
            bus_contracts: List<DataSourceInfo> = "busContracts",
            string_constants: Dict<Str> = "stringConstants",
            component_subscriptions: List<ComponentSubscription> = "componentSubscriptions",
            dynamic_emits: List<u32> = "dynamicEmits",
            declared_props: List<Str> = "declaredProps",
            prop_locals: Dict<Str> = "propLocals",
            component_name: Str = "componentName",
            declared_emits: List<Str> = "declaredEmits",
            event_literals: List<Str> = "eventLiterals",
            event_literals_by_tag: Dict<List<Str>> = "eventLiteralsByTag",
            context_values: List<ContextValue> = "contextValues",
            prop_bindings: List<PropBinding> = "propBindings",
            prop_elements: List<FileAnalysisPropElements> = "propElements",
            store_watch: Id<StoreWatch> = "storeWatch",
            function_props: List<FunctionPropBinding> = "functionProps",
            slot_functions: List<SlotFunction> = "slotFunctions",
            template_loops: List<FileAnalysisTemplateLoops> = "templateLoops",
            bus_events: List<BusEventSite> = "busEvents",
            contract_calls: List<ContractCallSite> = "contractCalls",
            subject_flows: Id<SubjectFlows> = "subjectFlows",
            reactive_cells: Id<ReactiveCells> = "reactiveCells",
            angular_template_url: Str = "angularTemplateUrl",
            custom_elements: List<CustomElementDef> = "customElements",
            global_members: List<GlobalMemberDef> = "globalMembers",
            ui_components: List<UiComponentInfo> = "uiComponents",
            navigation_helpers: List<Str> = "navigationHelpers",
            extractor_warnings: List<ExtractorWarning> = "extractorWarnings",
            security_issues: List<SecurityIssue> = "securityIssues",
            minified: bool = "minified",
            local_definitions: True = "localDefinitions",
            vendored: bool = "vendored",
            vendored_library: Str = "vendoredLibrary",
            excluded_from_default_build: Str = "excludedFromDefaultBuild",
            mocked_modules: List<Str> = "mockedModules",
            generated: bool = "generated",
            entity_relations: List<EntityRelation> = "entityRelations",
            rails_schema_tables: List<RailsSchemaTable> = "railsSchemaTables",
            schema_ops: List<SchemaOp> = "schemaOps",
            di_bindings: List<DiBinding> = "diBindings",
            addressed_types: List<Str> = "addressedTypes",
            test_suites: List<FileAnalysisTestSuites> = "testSuites",
            test_targets: List<FileAnalysisTestTargets> = "testTargets",
            declared_modules: List<FileAnalysisDeclaredModules> = "declaredModules",
            handed_on_types: List<FileAnalysisHandedOnTypes> = "handedOnTypes",
            type_aliases: List<TypeAliasInfo> = "typeAliases",
            collection_types: List<TypeAliasInfo> = "collectionTypes",
            namespace_aliases: List<NamespaceAliasInfo> = "namespaceAliases",
            inline_namespaces: List<Str> = "inlineNamespaces",
            namespace_bodies: List<Str> = "namespaceBodies",
            template_parameter_names: List<Str> = "templateParameterNames",
            renaming_macros: List<Str> = "renamingMacros",
            macros: List<MacroInfo> = "macros",
            name_aliases: List<NameAliasInfo> = "nameAliases",
            module_bindings: List<ModuleBindingInfo> = "moduleBindings",
            block_names: List<Str> = "blockNames",
            package_variables: List<FileAnalysisPackageVariables> = "packageVariables",
            facade_class: Str = "facadeClass",
            package_heads: List<Str> = "packageHeads",
            package_name: Str = "packageName",
            package_blocks: List<PackageBlock> = "packageBlocks",
            local_types: List<Str> = "localTypes",
            package_clause: Str = "packageClause",
            http_client_bases: Dict<Str> = "httpClientBases",
            http_client_rebases: List<Str> = "httpClientRebases",
            server_listens: List<ServerListen> = "serverListens",
            project_globals: List<ProjectGlobal> = "projectGlobals",
            implicit_members: List<Str> = "implicitMembers",
            open_namespaces: List<Str> = "openNamespaces",
            store_modules: List<FileAnalysisStoreModules> = "storeModules",
            store_shapes: Id<StoreShapes> = "storeShapes",
            message_handlers: List<FileAnalysisMessageHandlers> = "messageHandlers",
            channel_bindings: List<FileAnalysisChannelBindings> = "channelBindings",
            deployed_resources: List<DeployedResourceFact> = "deployedResources",
            entry_points: List<EntryPointInfo> = "entryPoints",
            http_client_registrations: List<HttpClientRegistration> = "httpClientRegistrations",
            proxy_rules: List<ProxyRule> = "proxyRules",
            generated_clients: List<GeneratedClientConfig> = "generatedClients",
        }
    }
    InlineModuleSpan {
        required {
            name: Str = "name",
            path: Str = "path",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    ValueFlowFactSeed {
        only {
            "kind": "seed",
        }
        required {
            to: Id<ValueCell> = "to",
            r#fn: Str = "fn",
            line: u32 = "line",
        }
        optional {
            lambda: Str = "lambda",
            within: List<Str> = "within",
            calls: List<HeldCallSite> = "calls",
        }
    }
    ValueCell {
        required {
            name: Str = "name",
        }
        optional {
            member: Str = "member",
        }
        rare(Rare) {
            module: bool = "module",
            package: True = "package",
            field: True = "field",
            positional: Id<ValueCellPositional> = "positional",
            kept: True = "kept",
            into: True = "into",
        }
    }
    ValueCellPositional {
        required {
            index: u32 = "index",
            count: u32 = "count",
        }
    }
    HeldCallSite {
        required {
            line: u32 = "line",
            column: u32 = "column",
        }
        optional {
            r#as: Id<HeldCallSiteAs> = "as",
        }
    }
    HeldCallSiteAs {
        required {
            line: u32 = "line",
            column: u32 = "column",
        }
    }
    ValueFlowFactCopy {
        only {
            "kind": "copy",
        }
        required {
            from: Id<ValueCell> = "from",
            to: Id<ValueCell> = "to",
            line: u32 = "line",
        }
        optional {
            lambda: Str = "lambda",
            if_fn_type: Str = "ifFnType",
        }
    }
    ValueFlowFactArg {
        only {
            "kind": "arg",
        }
        required {
            call: Str = "call",
            line: u32 = "line",
            index: i32 = "index",
            from: Id<ValueCell> = "from",
        }
        optional {
            name: Str = "name",
        }
        rare(Rare) {
            elements: True = "elements",
        }
    }
    ValueFlowFactResult {
        only {
            "kind": "result",
        }
        required {
            call: Str = "call",
            line: u32 = "line",
            to: Id<ValueCell> = "to",
        }
    }
    ValueFlowFactReturn {
        only {
            "kind": "return",
        }
        required {
            from: Id<ValueCell> = "from",
            line: u32 = "line",
        }
    }
    ValueFlowFactInvoke {
        only {
            "kind": "invoke",
        }
        required {
            cell: Id<ValueCell> = "cell",
            call: Str = "call",
            line: u32 = "line",
        }
        optional {
            held: ValueFlowFactHeld = "held",
            if_fn_type: Str = "ifFnType",
            unresolved: True = "unresolved",
            nearer: True = "nearer",
            declared: Id<DeclarationSpan> = "declared",
        }
    }
    DeclarationSpan {
        required {
            line: u32 = "line",
            end_line: u32 = "endLine",
            column: u32 = "column",
            end_column: u32 = "endColumn",
        }
    }
    FileAnalysisExtraction {
        only {
            "method": "regex",
        }
        required {
            fallback: True = "fallback",
            reason: FileAnalysisExtractionReason = "reason",
        }
    }
    FileAnalysisParseErrors {
        required {
            nodes: u32 = "nodes",
            missing: u32 = "missing",
            ratio: f64 = "ratio",
        }
    }
    FileAnalysisFrontEnd {
        required {
            parser: FileAnalysisFrontEndParser = "parser",
            grammar: Str = "grammar",
        }
        optional {
            fallback: FileAnalysisFrontEndFallback = "fallback",
            syntax_errors: Num = "syntaxErrors",
            variant: Str = "variant",
        }
    }
    ImportInfo {
        required {
            source: Str = "source",
            specifiers: List<Str> = "specifiers",
            is_default: bool = "isDefault",
            is_namespace: bool = "isNamespace",
            is_type: bool = "isType",
            line: u32 = "line",
        }
        optional {
            include_stem: Str = "includeStem",
            names_only: True = "namesOnly",
            rewritten: True = "rewritten",
            late_reads: True = "lateReads",
            in_scope: Id<ImportInfoInScope> = "inScope",
        }
        rare(Rare) {
            glob: True = "glob",
            reexported: True = "reexported",
            scope: Id<ImportInfoScope> = "scope",
            executes: True = "executes",
            constant: True = "constant",
            common_js: True = "commonJs",
            declared_in: Str = "declaredIn",
            dynamic: True = "dynamic",
            load_safe: True = "loadSafe",
            aliases: Dict<Str> = "aliases",
            project_wide: True = "projectWide",
            unused: List<Str> = "unused",
        }
    }
    ImportInfoScope {
        required {
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    ImportInfoInScope {
        required {
            module: Str = "module",
        }
        optional {
            names: List<Str> = "names",
            except: List<Str> = "except",
            shared: True = "shared",
            transitive: True = "transitive",
        }
    }
    ExportInfo {
        required {
            name: Str = "name",
            kind: ExportInfoKind = "kind",
            line: u32 = "line",
        }
        optional {
            source: Str = "source",
            source_name: Str = "sourceName",
            instance_of: Str = "instanceOf",
            factory_of: Str = "factoryOf",
            returns_entry_of: Id<ExportInfoReturnsEntryOf> = "returnsEntryOf",
        }
    }
    ExportInfoReturnsEntryOf {
        required {
            table: Str = "table",
            param: Str = "param",
        }
    }
    FunctionInfo {
        required {
            name: Str = "name",
            params: List<ParamInfo> = "params",
            return_type: Option<Str> = "returnType",
            is_async: bool = "isAsync",
            is_exported: bool = "isExported",
            decorators: List<Str> = "decorators",
            calls: List<CallInfo> = "calls",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
        optional {
            value_flow: List<ValueFlowFact> = "valueFlow",
            restricted_to: Str = "restrictedTo",
            visibility: Option<FunctionInfoVisibility> = "visibility",
            field_writes: List<FunctionInfoFieldWrites> = "fieldWrites",
            field_reads: List<FunctionInfoFieldReads> = "fieldReads",
            doc: Str = "doc",
            local_types: List<FunctionInfoLocalTypes> = "localTypes",
            test_case: Id<FunctionInfoTestCase> = "testCase",
        }
        rare(Rare) {
            block_scope: Id<FunctionInfoBlockScope> = "blockScope",
            variadic: bool = "variadic",
            param_lists: Num = "paramLists",
            context_list: True = "contextList",
            generic: Id<FunctionInfoGeneric> = "generic",
            type_parameter_names: List<Str> = "typeParameterNames",
            declared_return_type: Str = "declaredReturnType",
            return_type_path: Str = "returnTypePath",
            is_constructor: True = "isConstructor",
            convenience: True = "convenience",
            overrides: True = "overrides",
            property: True = "property",
            held_closure: True = "heldClosure",
            getter: True = "getter",
            accessor: FunctionInfoAccessor = "accessor",
            accessor_object: True = "accessorObject",
            trait_impl: Str = "traitImpl",
            cfg: Str = "cfg",
            paired_with: Id<FunctionInfoPairedWith> = "pairedWith",
            reactive_getter: FunctionInfoReactiveGetter = "reactiveGetter",
            friend: True = "friend",
            open_owner: True = "openOwner",
            is_static: True = "isStatic",
            object_binding: ValueBinding = "objectBinding",
            no_conversion: True = "noConversion",
            sees_outer_type_parameters: bool = "seesOuterTypeParameters",
            pointer_receiver: True = "pointerReceiver",
            specialized_on: List<Str> = "specializedOn",
            specialized_in: Str = "specializedIn",
            params_approximate: True = "paramsApproximate",
            requires_template_args: True = "requiresTemplateArgs",
            deducing_arg_count: Num = "deducingArgCount",
            templated: True = "templated",
            template_parameter_kinds: List<FunctionInfoTemplateParameterKinds> = "templateParameterKinds",
            synthetic: True = "synthetic",
            r#abstract: True = "abstract",
            default_body: True = "defaultBody",
            explicit_interface: Str = "explicitInterface",
            class_level: True = "classLevel",
            given_to_includers: True = "givenToIncluders",
            returns_instance: True = "returnsInstance",
            enclosing_class: Str = "enclosingClass",
            injected: True = "injected",
            markers: List<Str> = "markers",
            property_reads: List<FunctionInfoPropertyReads> = "propertyReads",
            throws: List<FunctionInfoThrows> = "throws",
            column: Num = "column",
            end_column: Num = "endColumn",
            iife_local: True = "iifeLocal",
            local_to: Id<DeclarationSpan> = "localTo",
            instance_of: List<Str> = "instanceOf",
            only_called: True = "onlyCalled",
            local_aliases: List<TypeAliasInfo> = "localAliases",
            untyped_locals: List<Str> = "untypedLocals",
            dependent_typed: List<Str> = "dependentTyped",
            bound_names: List<Str> = "boundNames",
            returned_spreads: List<Str> = "returnedSpreads",
            returned_members: List<FunctionInfoReturnedMembers> = "returnedMembers",
            returned_listed: List<FunctionInfoReturnedMembers> = "returnedListed",
            returned_from: List<Str> = "returnedFrom",
            result_hops: Dict<Str> = "resultHops",
            derived_locals: List<FunctionInfoDerivedLocals> = "derivedLocals",
            namespace: Str = "namespace",
            used_owner_paths: List<Str> = "usedOwnerPaths",
            scope_namespace: Str = "scopeNamespace",
            url_template: Str = "urlTemplate",
            returns_module: Str = "returnsModule",
            returns_own_class: True = "returnsOwnClass",
            returns_string: Str = "returnsString",
            url_template_base: Str = "urlTemplateBase",
            url_template_alternatives: List<Str> = "urlTemplateAlternatives",
            request_descriptor: Id<FunctionInfoRequestDescriptor> = "requestDescriptor",
            returns_entry_of: Id<FunctionInfoReturnsEntryOf> = "returnsEntryOf",
            constructed_with: List<Str> = "constructedWith",
            request_access: List<RouteParamInfo> = "requestAccess",
            responses: List<RouteResponseInfo> = "responses",
        }
    }
    ParamInfo {
        required {
            name: Str = "name",
            r#type: Option<Str> = "type",
            default_value: Option<Str> = "defaultValue",
        }
        optional {
            type_as_written: Str = "typeAsWritten",
            argument_label: Str = "argumentLabel",
        }
        rare(Rare) {
            type_path: Str = "typePath",
            type_parameter: Str = "typeParameter",
            default_callback: Str = "defaultCallback",
            qualifier: Str = "qualifier",
            is_receiver: bool = "isReceiver",
            is_operand: True = "isOperand",
            injected: bool = "injected",
            variadic: bool = "variadic",
            optional: bool = "optional",
            phantom: True = "phantom",
            assigned_to: Str = "assignedTo",
        }
    }
    FunctionInfoBlockScope {
        required {
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    FunctionInfoGeneric {
        required {
            type_params: List<Str> = "typeParams",
            params: List<Option<Str>> = "params",
        }
    }
    FunctionInfoPairedWith {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            object_binding: ValueBinding = "objectBinding",
            member: Str = "member",
            no_conversion: True = "noConversion",
        }
    }
    CallInfo {
        required {
            name: Str = "name",
            kind: CallInfoKind = "kind",
            target: Option<Str> = "target",
            line: u32 = "line",
        }
        optional {
            column: Num = "column",
            confidence: Confidence = "confidence",
            member: Str = "member",
            module_member: True = "moduleMember",
            read: CallInfoRead = "read",
            receiver_type: Str = "receiverType",
            arg_count: Num = "argCount",
            arg_count_approximate: True = "argCountApproximate",
        }
        rare(Rare) {
            global_scope: True = "globalScope",
            namespace_qualified: Str = "namespaceQualified",
            bare_self: True = "bareSelf",
            noise_named: True = "noiseNamed",
            link_as: Id<CallInfoLinkAs> = "linkAs",
            alternative: bool = "alternative",
            via: Str = "via",
            head_member: Str = "headMember",
            bound_locally: True = "boundLocally",
            declared_at: Id<DeclarationSpan> = "declaredAt",
            bound_outside: True = "boundOutside",
            callback_param: True = "callbackParam",
            from_template: True = "fromTemplate",
            with_member: True = "withMember",
            written: CallInfoWritten = "written",
            receiver_rebound: True = "receiverRebound",
            receiver_untyped: True = "receiverUntyped",
            receiver_declared: Id<DeclaredReceiver> = "receiverDeclared",
            own_export: Id<CallInfoOwnExport> = "ownExport",
            through_verb: CallInfoThroughVerb = "throughVerb",
            construction: CallInfoConstruction = "construction",
            passed: CallInfoPassed = "passed",
            name_only: True = "nameOnly",
            with_subjects: List<Str> = "withSubjects",
            may_be_element: True = "mayBeElement",
            syntax: True = "syntax",
            entry: CallInfoEntry = "entry",
            entry_qualifiers: List<EntryPart> = "entryQualifiers",
            jump: True = "jump",
            system_call: True = "systemCall",
            site_lines: List<u32> = "siteLines",
            returned_as: Str = "returnedAs",
            library_option: Str = "libraryOption",
            map_member: True = "mapMember",
            receiver_from: Id<CallInfoReceiverFrom> = "receiverFrom",
            arg_from: List<CallInfoArgFrom> = "argFrom",
            handed: Id<CallInfoHanded> = "handed",
            chain_arg_types: List<Option<Str>> = "chainArgTypes",
            receiver_qualifier: Str = "receiverQualifier",
            receiver_cut: True = "receiverCut",
            receiver_is_element: True = "receiverIsElement",
            self_member: True = "selfMember",
            constructed_receiver: True = "constructedReceiver",
            fallback_name: Str = "fallbackName",
            fallback_receiver_type: Str = "fallbackReceiverType",
            fallback_trait: Str = "fallbackTrait",
            key: Str = "key",
            args: List<Str> = "args",
            arg_origins: List<CallArgOrigin> = "argOrigins",
            arg_sources: List<CallInfoArgSources> = "argSources",
            index_origin: CallInfoIndexOrigin = "indexOrigin",
            route_params_by_name: True = "routeParamsByName",
            arg_lists: Num = "argLists",
            passes_context: True = "passesContext",
            arg_kinds: List<Str> = "argKinds",
            unsure_args: List<u32> = "unsureArgs",
            condition_args: List<u32> = "conditionArgs",
            rebound_args: List<u32> = "reboundArgs",
            arg_labels: List<Str> = "argLabels",
            trailing_closure: True = "trailingClosure",
            trailing_labels: List<Str> = "trailingLabels",
            arg_pointee: Str = "argPointee",
            arg_values: Str = "argValues",
            object_value: Str = "objectValue",
            delegates: True = "delegates",
            template_args: List<Str> = "templateArgs",
        }
    }
    CallInfoLinkAs {
        optional {
            strategy: SymbolLinkStrategy = "strategy",
            confidence: Confidence = "confidence",
            relation: SymbolLinkRelation = "relation",
        }
    }
    DeclaredReceiver {
        optional {
            path: Str = "path",
            library: List<Str> = "library",
        }
    }
    CallInfoOwnExport {
        required {
            name: Str = "name",
        }
        optional {
            local: Str = "local",
        }
    }
    EntryPart {
        required {
            name: Str = "name",
            entry: EntryPartEntry = "entry",
        }
    }
    CallInfoReceiverFrom {
        required {
            from: Str = "from",
        }
        optional {
            r#type: Str = "type",
            element: True = "element",
            iterator: CallInfoReceiverFromIterator = "iterator",
            awaited: True = "awaited",
            member: True = "member",
            handed: Id<CallInfoReceiverFromHanded> = "handed",
            arg_types: List<Option<Str>> = "argTypes",
        }
    }
    CallInfoReceiverFromHanded {
        required {
            line: u32 = "line",
            arg: u32 = "arg",
            param: u32 = "param",
        }
    }
    CallInfoArgFrom {
        required {
            at: u32 = "at",
        }
        optional {
            r#type: Str = "type",
            from: Str = "from",
            element: True = "element",
            nth: Num = "nth",
            arg_types: List<Option<Str>> = "argTypes",
        }
    }
    CallInfoHanded {
        optional {
            by: Str = "by",
            count: Num = "count",
            more: Str = "more",
            through_type: True = "throughType",
            r#type: Str = "type",
            from: Str = "from",
            element: True = "element",
            awaited: True = "awaited",
            arg_types: List<Option<Str>> = "argTypes",
        }
    }
    CallArgOrigin {
        required {
            index: i32 = "index",
            origin: CallArgOriginOrigin = "origin",
        }
        optional {
            transform: Str = "transform",
            field: Str = "field",
            param: Str = "param",
            derivation: List<ValueStep> = "derivation",
        }
    }
    CallArgOriginOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    CallArgOriginOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    CallArgOriginOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    CallArgOriginOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    CallArgOriginOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    CallArgOriginOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    CallArgOriginOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    CallArgOriginOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    CallArgOriginOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    CallArgOriginOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    ValueStepLookup {
        only {
            "kind": "lookup",
        }
        required {
            object: Str = "object",
            line: u32 = "line",
        }
        optional {
            field: Str = "field",
            from: Str = "from",
            from_line: Num = "fromLine",
        }
    }
    ValueStepHelper {
        only {
            "kind": "helper",
        }
        required {
            name: Str = "name",
            line: u32 = "line",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
            query: True = "query",
        }
    }
    ValueStepReturned {
        only {
            "kind": "returned",
        }
        required {
            name: Str = "name",
            line: u32 = "line",
            index: u32 = "index",
        }
        optional {
            key: Str = "key",
            field: Str = "field",
        }
    }
    CallInfoArgSources {
        required {
            index: u32 = "index",
        }
        optional {
            line: Num = "line",
            literal: Str = "literal",
            param: Num = "param",
            method: Str = "method",
            builds: Str = "builds",
        }
    }
    CallInfoIndexOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    CallInfoIndexOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    CallInfoIndexOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    CallInfoIndexOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    CallInfoIndexOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    CallInfoIndexOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    CallInfoIndexOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    CallInfoIndexOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    CallInfoIndexOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    CallInfoIndexOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    FunctionInfoPropertyReads {
        required {
            name: Str = "name",
            line: u32 = "line",
        }
    }
    FunctionInfoFieldWrites {
        required {
            member: Str = "member",
            receiver: Str = "receiver",
            line: u32 = "line",
        }
        optional {
            init: True = "init",
            package: True = "package",
            class: Str = "class",
        }
    }
    FunctionInfoThrows {
        required {
            r#type: Str = "type",
            line: u32 = "line",
        }
        optional {
            declared: True = "declared",
            member: True = "member",
        }
    }
    FunctionInfoFieldReads {
        required {
            member: Str = "member",
            receiver: Str = "receiver",
            line: u32 = "line",
        }
    }
    TypeAliasInfo {
        required {
            name: Str = "name",
            r#type: Str = "type",
            line: u32 = "line",
        }
        optional {
            written: Str = "written",
            file_scoped: bool = "fileScoped",
        }
    }
    FunctionInfoLocalTypes {
        required {
            name: Str = "name",
            r#type: Str = "type",
        }
        optional {
            line: Num = "line",
            from: Str = "from",
            awaited: bool = "awaited",
            from_index: i32 = "fromIndex",
        }
        rare(Rare) {
            end_line: Num = "endLine",
            pointer: True = "pointer",
            type_path: Str = "typePath",
            choice: Num = "choice",
            inferred: True = "inferred",
            qualifier: Str = "qualifier",
            called_as: Str = "calledAs",
            from_inner: List<i32> = "fromInner",
            entered: True = "entered",
            element: True = "element",
            iterator: FunctionInfoLocalTypesIterator = "iterator",
            destructured: True = "destructured",
            member: True = "member",
            field: True = "field",
            soft: True = "soft",
            alias_of: Str = "aliasOf",
            element_of_type: Str = "elementOfType",
            received: True = "received",
            key: Str = "key",
            index_origin: FunctionInfoLocalTypesIndexOrigin = "indexOrigin",
            module: Str = "module",
            type_args: List<Str> = "typeArgs",
            arg_types: List<Option<Str>> = "argTypes",
        }
    }
    FunctionInfoLocalTypesIndexOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    FunctionInfoLocalTypesIndexOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    FunctionInfoLocalTypesIndexOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    FunctionInfoLocalTypesIndexOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    FunctionInfoLocalTypesIndexOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    FunctionInfoLocalTypesIndexOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    FunctionInfoLocalTypesIndexOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    FunctionInfoLocalTypesIndexOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    FunctionInfoLocalTypesIndexOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    FunctionInfoLocalTypesIndexOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    FunctionInfoReturnedMembers {
        required {
            key: Str = "key",
            kind: FunctionInfoReturnedMembersKind = "kind",
        }
        optional {
            local: Str = "local",
            from: Str = "from",
        }
    }
    FunctionInfoDerivedLocals {
        required {
            local: Str = "local",
            param: u32 = "param",
        }
        optional {
            derivation: List<ValueStep> = "derivation",
        }
    }
    FunctionInfoRequestDescriptor {
        required {
            key: Str = "key",
            url_templates: List<Str> = "urlTemplates",
        }
    }
    FunctionInfoReturnsEntryOf {
        required {
            table: Str = "table",
            param: Str = "param",
        }
    }
    RouteParamInfo {
        required {
            name: Str = "name",
            r#type: Option<Str> = "type",
            binding: Option<RouteParamBinding> = "binding",
        }
        optional {
            inferred: bool = "inferred",
            variable: Str = "variable",
            r#ref: Str = "ref",
        }
    }
    RouteResponseInfo {
        required {
            status: Option<f64> = "status",
        }
        optional {
            r#type: Str = "type",
            keys: List<Str> = "keys",
        }
    }
    FunctionInfoTestCase {
        required {
            title: Str = "title",
            path: List<Str> = "path",
            kind: FunctionInfoTestCaseKind = "kind",
        }
        optional {
            subject: Str = "subject",
            scope: FunctionInfoTestCaseScope = "scope",
            under: List<Str> = "under",
            inherited: True = "inherited",
        }
    }
    ClassInfo {
        required {
            name: Str = "name",
            extends: Option<Str> = "extends",
            implements: List<Str> = "implements",
            decorators: List<Str> = "decorators",
            methods: List<FunctionInfo> = "methods",
            properties: List<PropertyInfo> = "properties",
            is_exported: bool = "isExported",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
        optional {
            namespace: Str = "namespace",
            id_path: Str = "idPath",
            doc: Str = "doc",
            call_builds: ClassInfoCallBuilds = "callBuilds",
            markers: List<Str> = "markers",
            kind: ClassInfoKind = "kind",
            extension: True = "extension",
            restricted_to: Str = "restrictedTo",
        }
        rare(Rare) {
            base_members: List<Str> = "baseMembers",
            scope_namespace: Str = "scopeNamespace",
            synthetic: True = "synthetic",
            yields_to: Str = "yieldsTo",
            nested_path: Str = "nestedPath",
            type_members: Dict<Str> = "typeMembers",
            owner: Str = "owner",
            registered: True = "registered",
            grpc_service: Str = "grpcService",
            partial: True = "partial",
            table_name: Str = "tableName",
            route_key: Str = "routeKey",
            field_order: True = "fieldOrder",
            supertype_paths: Dict<Str> = "supertypePaths",
            opaque_base: True = "opaqueBase",
            dependent_bases: List<Str> = "dependentBases",
            base_paths: Dict<Str> = "basePaths",
            refuses_temporary_of: List<Str> = "refusesTemporaryOf",
            inherits_constructors: True = "inheritsConstructors",
            declared_members: List<FunctionInfo> = "declaredMembers",
            static_proxy_of: Id<ClassInfoStaticProxyOf> = "staticProxyOf",
            member_holder: Str = "memberHolder",
            type_parameters: List<Str> = "typeParameters",
            type_parameter_names: List<Str> = "typeParameterNames",
            member_type_aliases: Dict<Str> = "memberTypeAliases",
            sees_outer_type_parameters: bool = "seesOuterTypeParameters",
            events: List<Str> = "events",
            field_values: Dict<Str> = "fieldValues",
            super_args: List<Str> = "superArgs",
            module: True = "module",
            from_top_level: True = "fromTopLevel",
            companion_object: True = "companionObject",
            r#abstract: True = "abstract",
            structural: bool = "structural",
            embeds: List<Str> = "embeds",
            defined_over: Str = "definedOver",
            mixins: List<ClassInfoMixins> = "mixins",
            includer_extends: List<Str> = "includerExtends",
            open_members: True = "openMembers",
            assigned_members: List<Str> = "assignedMembers",
            bound_members: List<BoundMember> = "boundMembers",
            injected_aliases: Dict<Str> = "injectedAliases",
            injected_uses: List<Str> = "injectedUses",
            adds_methods: True = "addsMethods",
            member_span_only: True = "memberSpanOnly",
            file_local: True = "fileLocal",
        }
    }
    ClassInfoStaticProxyOf {
        optional {
            token: Str = "token",
            r#type: Str = "type",
            constant: Str = "constant",
        }
    }
    PropertyInfo {
        required {
            name: Str = "name",
            r#type: Option<Str> = "type",
            visibility: Option<PropertyInfoVisibility> = "visibility",
            is_static: bool = "isStatic",
            is_readonly: bool = "isReadonly",
        }
        optional {
            decorators: List<Str> = "decorators",
            is_required: bool = "isRequired",
        }
        rare(Rare) {
            type_path: Str = "typePath",
            sees_outer_type_parameters: bool = "seesOuterTypeParameters",
            pointer: True = "pointer",
            reaches: PropertyInfoReaches = "reaches",
            references: Str = "references",
            markers: List<Str> = "markers",
            qualifier: Str = "qualifier",
            read_accessor: Str = "readAccessor",
            callable: True = "callable",
            command_handler: Str = "commandHandler",
            accessor: True = "accessor",
            from: Str = "from",
            constructed_with: List<Str> = "constructedWith",
            assigned_from: Str = "assignedFrom",
            column: Str = "column",
            primary_key: bool = "primaryKey",
            r#ref: Str = "ref",
            bound_from: Id<PropertyInfoBoundFrom> = "boundFrom",
        }
    }
    PropertyInfoBoundFrom {
        required {
            kind: PropertyInfoBoundFromKind = "kind",
            name: Str = "name",
        }
    }
    ClassInfoMixins {
        required {
            name: Str = "name",
            kind: ClassInfoMixinsKind = "kind",
        }
        optional {
            excludes: List<Str> = "excludes",
            aliases: Dict<Str> = "aliases",
            injected_only: True = "injectedOnly",
        }
    }
    BoundMember {
        required {
            name: Str = "name",
        }
        optional {
            of: Str = "of",
        }
    }
    RouteInfo {
        required {
            path: Str = "path",
            http_method: Option<Str> = "httpMethod",
            kind: RouteInfoKind = "kind",
            handler: Option<Str> = "handler",
            calls: List<CallInfo> = "calls",
            middleware: List<Str> = "middleware",
            line: u32 = "line",
        }
        optional {
            component_path: Option<FileRef> = "componentPath",
            middleware_calls: List<Str> = "middlewareCalls",
            auth: Id<RouteAuthInfo> = "auth",
            params: List<RouteParamInfo> = "params",
            responses: List<RouteResponseInfo> = "responses",
            owner: Str = "owner",
            name: Str = "name",
        }
        rare(Rare) {
            registered_at: Id<RouteInfoRegisteredAt> = "registeredAt",
            handler_types: List<Str> = "handlerTypes",
            contract: Id<ApiContract> = "contract",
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
            inherited_middleware: List<RouteInfoInheritedMiddleware> = "inheritedMiddleware",
            test_coverage: Id<RouteInfoTestCoverage> = "testCoverage",
            filters: List<RouteFilter> = "filters",
            versions: List<Str> = "versions",
            deprecated_versions: List<Str> = "deprecatedVersions",
            mount: True = "mount",
            mount_module: Str = "mountModule",
            mount_scope: Str = "mountScope",
            consumes: List<Str> = "consumes",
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
            derived_name: Str = "derivedName",
        }
    }
    RouteInfoRegisteredAt {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
    }
    ApiContract {
        required {
            r#type: Str = "type",
            method: Str = "method",
        }
    }
    RouteInfoPropsFromRouteItem {
        required {
            prop: Str = "prop",
            kind: RouteInfoPropsFromRouteKind = "kind",
            name: Str = "name",
        }
    }
    RouteInfoLeadsTo {
        required {
            path: Str = "path",
        }
        optional {
            on: Str = "on",
            redirect: True = "redirect",
        }
    }
    RouteInfoShell {
        required {
            component: Str = "component",
        }
        optional {
            tab: True = "tab",
        }
    }
    RouteInfoWebhook {
        optional {
            provider: Str = "provider",
            verified: bool = "verified",
            via: Str = "via",
        }
    }
    RouteInfoImplementedBy {
        required {
            file_path: Str = "filePath",
            line: u32 = "line",
        }
        optional {
            confidence: Confidence = "confidence",
        }
    }
    RouteInfoInheritedMiddleware {
        required {
            file: Str = "file",
            calls: List<Str> = "calls",
        }
    }
    RouteInfoTestCoverage {
        required {
            covered: u32 = "covered",
            total: u32 = "total",
            functions: u32 = "functions",
        }
    }
    RouteFilter {
        required {
            text: Str = "text",
            kind: RouteFilterKind = "kind",
        }
        optional {
            inherited: bool = "inherited",
            enabled: RouteFilterEnabled = "enabled",
        }
    }
    RouteAuthInfo {
        required {
            policies: List<Str> = "policies",
            roles: List<Str> = "roles",
            schemes: List<Str> = "schemes",
            anonymous: bool = "anonymous",
            inherited: bool = "inherited",
        }
    }
    RouteInfoMountedFrom {
        required {
            file: Str = "file",
            r#fn: Str = "fn",
        }
    }
    RouteInfoRegistrarHoles {
        required {
            hole: Str = "hole",
        }
        optional {
            param: Num = "param",
            method: Str = "method",
        }
    }
    RouteInfoBasePath {
        required {
            path: Str = "path",
            key: Str = "key",
            file: Str = "file",
        }
    }
    RouteFact {
        required {
            kind: Str = "kind",
            line: u32 = "line",
            data: Opaque = "data",
        }
        optional {
            owner: Str = "owner",
        }
    }
    TaintFacts {
        required {
            summaries: List<TaintFactsSummaries> = "summaries",
            calls: List<TaintFactsCalls> = "calls",
        }
        optional {
            guarded: List<TaintFactsGuarded> = "guarded",
        }
    }
    TaintFactsSummaries {
        required {
            name: Str = "name",
            line: u32 = "line",
            sinks: List<TaintFactsSummariesSinks> = "sinks",
        }
        optional {
            exact: True = "exact",
        }
    }
    TaintFactsSummariesSinks {
        required {
            param: u32 = "param",
            line: u32 = "line",
            category: SecurityCategory = "category",
            cwe: Str = "cwe",
            what: Str = "what",
            callee: Str = "callee",
            path: List<TaintStep> = "path",
        }
    }
    TaintStep {
        required {
            line: u32 = "line",
            note: Str = "note",
        }
    }
    TaintFactsCalls {
        required {
            line: u32 = "line",
            callee: Str = "callee",
            args: List<TaintFactsCallsArgs> = "args",
        }
        optional {
            column: Num = "column",
        }
    }
    TaintFactsCallsArgs {
        required {
            index: u32 = "index",
            from: u32 = "from",
            path: List<TaintStep> = "path",
        }
    }
    TaintFactsGuarded {
        required {
            line: u32 = "line",
            category: SecurityCategory = "category",
        }
    }
    PathArgCall {
        required {
            callee: Str = "callee",
            args: List<Option<Str>> = "args",
            line: u32 = "line",
        }
        optional {
            arg_names: List<Option<Str>> = "argNames",
            arg_alternatives: List<Option<List<Str>>> = "argAlternatives",
            arg_base_refs: List<Option<CallBaseRef>> = "argBaseRefs",
            receiver_type: Str = "receiverType",
            receiver_fields: List<Str> = "receiverFields",
            receiver: Str = "receiver",
            method: Str = "method",
            bare: True = "bare",
        }
    }
    CallBaseRef {
        required {
            kind: CallBaseRefKind = "kind",
            key: Str = "key",
        }
        optional {
            fallback: Str = "fallback",
        }
    }
    FileAnalysisConfigKeyReads {
        only {
            "kind": "variable",
        }
        required {
            key: Str = "key",
            line: u32 = "line",
        }
    }
    FilePathRead {
        required {
            parts: List<Str> = "parts",
            line: u32 = "line",
        }
        optional {
            anchor: FilePathReadAnchor = "anchor",
            embedded: True = "embedded",
        }
    }
    DomBinding {
        required {
            selector: Str = "selector",
            event: Str = "event",
            handler: Option<Str> = "handler",
            line: u32 = "line",
        }
    }
    ScopeRegistration {
        required {
            kind: ScopeRegistrationKind = "kind",
            name: Str = "name",
            line: u32 = "line",
        }
        optional {
            value: Str = "value",
        }
    }
    Instantiation {
        required {
            class_name: Str = "className",
            args: List<Str> = "args",
            line: u32 = "line",
        }
        optional {
            name: Str = "name",
        }
    }
    FileAnalysisAttributeReads {
        required {
            attribute: Str = "attribute",
            line: u32 = "line",
        }
        optional {
            method: Str = "method",
        }
    }
    BrowserNavigation {
        required {
            path: Str = "path",
            line: u32 = "line",
        }
    }
    FileAnalysisAppMount {
        required {
            line: u32 = "line",
        }
        optional {
            routed: True = "routed",
        }
    }
    DataSourceInfo {
        required {
            kind: DataSourceInfoKind = "kind",
            name: Str = "name",
            target: Option<Str> = "target",
            calls: List<CallInfo> = "calls",
            line: u32 = "line",
        }
        optional {
            column: Num = "column",
            entity: Str = "entity",
            access: DataSourceInfoAccess = "access",
        }
        rare(Rare) {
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
    DataSourceInfoViaRelationship {
        required {
            parent: Str = "parent",
            name: Str = "name",
        }
    }
    DataSourceInfoConfigRead {
        required {
            kind: DataSourceInfoConfigReadKind = "kind",
        }
    }
    DataSourceInfoEntityProducer {
        required {
            r#type: Str = "type",
            method: Str = "method",
        }
        optional {
            receiver: Str = "receiver",
        }
    }
    JsonSchemaNode {
        optional {
            r#type: JsonSchemaNodeType = "type",
            format: Str = "format",
            nullable: bool = "nullable",
            properties: Dict<JsonSchemaNode> = "properties",
            required: List<Str> = "required",
            items: Id<JsonSchemaNode> = "items",
            r#ref: Str = "$ref",
            r#enum: List<Str> = "enum",
            additional_properties: JsonSchemaNodeAdditionalProperties = "additionalProperties",
        }
    }
    DataSourceInfoPathValues {
        required {
            index: u32 = "index",
            field: Str = "field",
        }
    }
    DataSourceInfoWhereFields {
        required {
            field: Str = "field",
            origin: DataSourceInfoWhereFieldsOrigin = "origin",
        }
        optional {
            transform: Str = "transform",
            field_of: Str = "fieldOf",
            field_param: Num = "fieldParam",
        }
    }
    DataSourceInfoWhereFieldsOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    DataSourceInfoWhereFieldsOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    DataSourceInfoWhereFieldsOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    DataSourceInfoWhereFieldsOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    DataSourceInfoWhereFieldsOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereFieldsOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    DataSourceInfoWhereFieldsOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereFieldsOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereFieldsOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    DataSourceInfoWhereFieldsOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    DataSourceInfoWhereObjects {
        required {
            origin: DataSourceInfoWhereObjectsOrigin = "origin",
        }
        optional {
            except: List<Str> = "except",
            columns: Dict<Str> = "columns",
        }
    }
    DataSourceInfoWhereObjectsOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    DataSourceInfoWhereObjectsOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    DataSourceInfoWhereObjectsOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    DataSourceInfoWhereObjectsOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    DataSourceInfoWhereObjectsOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereObjectsOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    DataSourceInfoWhereObjectsOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereObjectsOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    DataSourceInfoWhereObjectsOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    DataSourceInfoWhereObjectsOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    CallOrigin {
        required {
            confidence: Confidence = "confidence",
            evidence: List<CallOriginEvidence> = "evidence",
        }
        optional {
            base_ref: Id<CallBaseRef> = "baseRef",
            host: Str = "host",
            project: Str = "project",
            external: bool = "external",
            service: Str = "service",
            env_names: List<Str> = "envNames",
            path: Str = "path",
        }
    }
    CallOriginEvidence {
        required {
            step: CallOriginEvidenceStep = "step",
            detail: Str = "detail",
        }
        optional {
            file: FileRef = "file",
            line: Num = "line",
        }
    }
    DataMutationInfo {
        required {
            kind: DataMutationInfoKind = "kind",
            target: Str = "target",
            value: Option<Str> = "value",
            line: u32 = "line",
        }
    }
    ComponentSubscription {
        required {
            component: Str = "component",
            event: Str = "event",
            line: u32 = "line",
        }
        optional {
            result: ComponentSubscriptionResult = "result",
            takes_result: bool = "takesResult",
        }
    }
    ContextValue {
        required {
            kind: ContextValueKind = "kind",
            key: Str = "key",
            name: Str = "name",
            line: u32 = "line",
        }
        optional {
            key_ref: True = "keyRef",
            factory: True = "factory",
            from: Str = "from",
            member: Str = "member",
        }
    }
    PropBinding {
        required {
            component: Str = "component",
            prop: Str = "prop",
            line: u32 = "line",
            origin: PropBindingOrigin = "origin",
        }
        optional {
            transform: Str = "transform",
            derivation: List<ValueStep> = "derivation",
        }
    }
    PropBindingOriginLiteral {
        only {
            "kind": "literal",
        }
        required {
            value: Str = "value",
        }
    }
    PropBindingOriginConstant {
        only {
            "kind": "constant",
        }
        required {
            r#ref: Str = "ref",
        }
    }
    PropBindingOriginParam {
        only {
            "kind": "param",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
        }
    }
    PropBindingOriginRouteParamOrQueryParam {
        required {
            kind: CallArgOriginOriginKind = "kind",
            name: Str = "name",
        }
    }
    PropBindingOriginRequestParam {
        only {
            "kind": "request-param",
        }
        required {
            name: Str = "name",
        }
    }
    PropBindingOriginInvoked {
        only {
            "kind": "invoked",
        }
        required {
            via: List<Str> = "via",
            index: u32 = "index",
        }
        optional {
            field: Str = "field",
        }
    }
    PropBindingOriginProp {
        only {
            "kind": "prop",
        }
        required {
            name: Str = "name",
        }
    }
    PropBindingOriginReceiverField {
        only {
            "kind": "receiver-field",
        }
        required {
            name: Str = "name",
        }
    }
    PropBindingOriginParamField {
        only {
            "kind": "param-field",
        }
        required {
            name: Str = "name",
            index: u32 = "index",
            member: Str = "member",
        }
    }
    PropBindingOriginReceiver {
        only {
            "kind": "receiver",
        }
    }
    FileAnalysisUnreadPropBindings {
        required {
            component: Str = "component",
            prop: Str = "prop",
            line: u32 = "line",
        }
    }
    FileAnalysisPropElements {
        required {
            source: Str = "source",
            local: Str = "local",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    PropFlows {
        optional {
            watchers: List<PropFlowsWatchers> = "watchers",
            bindings: List<PropFlowsBindings> = "bindings",
            arg_locals: List<PropFlowsArgLocals> = "argLocals",
        }
    }
    PropFlowsWatchers {
        required {
            prop: Str = "prop",
            function: Str = "function",
            line: u32 = "line",
        }
        optional {
            registered_by: Id<PropFlowsWatchersRegisteredBy> = "registeredBy",
        }
    }
    PropFlowsWatchersRegisteredBy {
        required {
            function: Str = "function",
            hook: Str = "hook",
        }
    }
    PropFlowsBindings {
        required {
            component: Str = "component",
            prop: Str = "prop",
            line: u32 = "line",
            local: Str = "local",
            writes: List<PropFlowsBindingsWrites> = "writes",
        }
        optional {
            state: Id<PropFlowsBindingsState> = "state",
            function: Str = "function",
        }
    }
    PropFlowsBindingsWrites {
        required {
            function: Str = "function",
            line: u32 = "line",
            spelling: Str = "spelling",
        }
    }
    PropFlowsBindingsState {
        optional {
            r#type: Str = "type",
            factory: Str = "factory",
        }
    }
    PropFlowsArgLocals {
        required {
            callee: Str = "callee",
            line: u32 = "line",
            function: Str = "function",
            args: List<Option<Str>> = "args",
        }
        optional {
            reference: True = "reference",
        }
    }
    StoreWatch {
        optional {
            watchers: List<StoreWatchWatchers> = "watchers",
            writes: List<StoreWatchWrites> = "writes",
            state_writes: List<StoreWatchStateWrites> = "stateWrites",
            getter_reads: List<StoreWatchGetterReads> = "getterReads",
            derived: List<StoreWatchDerived> = "derived",
        }
    }
    StoreWatchWatchers {
        required {
            reads: List<StoreWatchWatchersReads> = "reads",
            function: Str = "function",
            line: u32 = "line",
        }
        optional {
            immediate: bool = "immediate",
            truthy_only: bool = "truthyOnly",
        }
    }
    StoreWatchWatchersReads {
        required {
            factory: Str = "factory",
            path: Str = "path",
        }
    }
    StoreWatchWrites {
        required {
            store: Str = "store",
            path: Str = "path",
            function: Str = "function",
            line: u32 = "line",
            spelling: Str = "spelling",
        }
        optional {
            falsy: bool = "falsy",
            via_factory: True = "viaFactory",
            instance: True = "instance",
        }
    }
    StoreWatchStateWrites {
        required {
            path: Str = "path",
            function: Str = "function",
            line: u32 = "line",
            spelling: Str = "spelling",
        }
        optional {
            falsy: bool = "falsy",
        }
    }
    StoreWatchGetterReads {
        required {
            name: Str = "name",
            table: Str = "table",
            paths: List<Str> = "paths",
        }
        optional {
            getters: List<Str> = "getters",
            root_paths: List<Str> = "rootPaths",
            root_getters: List<Str> = "rootGetters",
        }
    }
    StoreWatchDerived {
        required {
            store: Str = "store",
            member: Str = "member",
            reads: List<Str> = "reads",
        }
    }
    FunctionPropBinding {
        required {
            component: Str = "component",
            prop: Str = "prop",
            handler: Str = "handler",
            line: u32 = "line",
        }
        optional {
            import_source: Str = "importSource",
            handler_import: Id<FunctionPropBindingHandlerImport> = "handlerImport",
            map_import: Id<FunctionPropBindingMapImport> = "mapImport",
        }
    }
    FunctionPropBindingHandlerImport {
        required {
            source: Str = "source",
            name: Str = "name",
        }
    }
    FunctionPropBindingMapImport {
        required {
            source: Str = "source",
            name: Str = "name",
        }
    }
    SlotFunction {
        required {
            slot: Str = "slot",
            prop: Str = "prop",
            handler: Str = "handler",
            line: u32 = "line",
        }
    }
    FileAnalysisTemplateLoops {
        required {
            name: Str = "name",
            source: Str = "source",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
        optional {
            source_type: Str = "sourceType",
        }
    }
    BusEventSite {
        required {
            kind: BusEventSiteKind = "kind",
            bus: Str = "bus",
            line: u32 = "line",
        }
        optional {
            event: Str = "event",
            handler: Str = "handler",
            args: List<Str> = "args",
            within: Str = "within",
        }
    }
    ContractCallSite {
        required {
            function_name: Str = "functionName",
            via: ContractCallSiteVia = "via",
            line: u32 = "line",
        }
        optional {
            abi: Str = "abi",
            arg_count: Num = "argCount",
        }
    }
    SubjectFlows {
        optional {
            subjects: List<SubjectFlowsSubjects> = "subjects",
            nexts: List<SubjectFlowsNexts> = "nexts",
            listens: List<SubjectFlowsListens> = "listens",
            types: Dict<Dict<Str>> = "types",
        }
    }
    SubjectFlowsSubjects {
        required {
            class: Str = "class",
            field: Str = "field",
        }
        optional {
            observes: Str = "observes",
            via: Str = "via",
        }
    }
    SubjectFlowsNexts {
        required {
            function: Str = "function",
            class: Str = "class",
            field: Str = "field",
            line: u32 = "line",
        }
        optional {
            via: Str = "via",
        }
    }
    SubjectFlowsListens {
        required {
            function: Str = "function",
            class: Str = "class",
            field: Str = "field",
            via: Str = "via",
            line: u32 = "line",
        }
        optional {
            member: Str = "member",
        }
    }
    ReactiveCells {
        required {
            writes: List<ReactiveCellsWrites> = "writes",
            triggers: List<ReactiveCellsTriggers> = "triggers",
        }
        optional {
            component: True = "component",
        }
    }
    ReactiveCellsWrites {
        required {
            cell: Str = "cell",
            function: Str = "function",
            line: u32 = "line",
            spelling: Str = "spelling",
        }
        optional {
            falsy: bool = "falsy",
        }
    }
    ReactiveCellsTriggers {
        required {
            cells: List<Str> = "cells",
            function: Str = "function",
            line: u32 = "line",
        }
        optional {
            truthy_only: bool = "truthyOnly",
            immediate: bool = "immediate",
        }
    }
    SubComponentInfo {
        required {
            name: Str = "name",
            import_source: Option<Str> = "importSource",
            props: List<Str> = "props",
            line: u32 = "line",
        }
        optional {
            listeners: List<Str> = "listeners",
            global: True = "global",
            registered_by_name: True = "registeredByName",
            refs: List<Str> = "refs",
            namespace_member: Id<SubComponentInfoNamespaceMember> = "namespaceMember",
        }
    }
    SubComponentInfoNamespaceMember {
        required {
            source: Str = "source",
            member: Str = "member",
        }
        optional {
            through: Str = "through",
        }
    }
    InteractiveElementInfo {
        required {
            element: InteractiveElementInfoElement = "element",
            event: Str = "event",
            handler: Option<Str> = "handler",
            line: u32 = "line",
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
    InteractiveElementInfoRequest {
        required {
            method: Str = "method",
            target: Str = "target",
        }
        optional {
            attribute: Str = "attribute",
        }
    }
    InteractiveElementInfoScope {
        required {
            name: Str = "name",
        }
        optional {
            r#type: Str = "type",
            slot: Id<InteractiveElementInfoScopeSlot> = "slot",
            callbacks: Dict<List<Str>> = "callbacks",
            element_of: Str = "elementOf",
            from_prop: Str = "fromProp",
        }
    }
    InteractiveElementInfoScopeSlot {
        required {
            component: Str = "component",
            name: Str = "name",
            prop: Str = "prop",
        }
    }
    TemplateComponentNode {
        required {
            name: Str = "name",
            props: List<Str> = "props",
            line: u32 = "line",
            repeated: bool = "repeated",
            children: List<TemplateComponentNode> = "children",
        }
        optional {
            listeners: List<Str> = "listeners",
            element: TemplateComponentNodeElement = "element",
        }
    }
    CustomElementDef {
        required {
            tag: Str = "tag",
            class_name: Str = "className",
            line: u32 = "line",
        }
    }
    GlobalMemberDef {
        required {
            name: Str = "name",
            binding: Str = "binding",
            line: u32 = "line",
        }
    }
    EventInfo {
        required {
            name: Str = "name",
            params: List<ParamInfo> = "params",
            line: u32 = "line",
        }
        optional {
            sites: List<u32> = "sites",
        }
    }
    ScreenInfo {
        required {
            name: Str = "name",
            form_type: Str = "formType",
            caption: Option<Str> = "caption",
            dimensions: Option<Id<ScreenInfoDimensions>> = "dimensions",
            components: List<ScreenComponentInfo> = "components",
            file_path: FileRef = "filePath",
            route_path: Option<Str> = "routePath",
            navigates_to: List<Str> = "navigatesTo",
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
    ScreenInfoDimensions {
        required {
            width: f64 = "width",
            height: f64 = "height",
        }
    }
    ScreenComponentInfo {
        required {
            name: Str = "name",
            component_type: Str = "componentType",
            category: ScreenComponentCategory = "category",
            caption: Option<Str> = "caption",
            position: Option<Id<ScreenComponentInfoPosition>> = "position",
            align: Option<Str> = "align",
            visible: bool = "visible",
            children: List<ScreenComponentInfo> = "children",
            events: List<Str> = "events",
            data_bindings: List<Str> = "dataBindings",
            line: u32 = "line",
        }
        optional {
            repeated: bool = "repeated",
            origin: Id<ScreenComponentInfoOrigin> = "origin",
            constraints: Id<ScreenConstraints> = "constraints",
        }
    }
    ScreenComponentInfoPosition {
        required {
            left: f64 = "left",
            top: f64 = "top",
            width: f64 = "width",
            height: f64 = "height",
        }
    }
    ScreenComponentInfoOrigin {
        required {
            left: f64 = "left",
            top: f64 = "top",
        }
    }
    ScreenConstraints {
        optional {
            min: Str = "min",
            max: Str = "max",
            max_length: f64 = "maxLength",
            required: bool = "required",
            read_only: bool = "readOnly",
            disabled: bool = "disabled",
            format: Str = "format",
            mask: Str = "mask",
        }
    }
    ScreenInfoRenderedBy {
        required {
            file_path: FileRef = "filePath",
            method: Option<Str> = "method",
            path: Str = "path",
            line: u32 = "line",
        }
    }
    ScreenInfoInvokedBy {
        required {
            file_path: FileRef = "filePath",
            symbol: Str = "symbol",
            line: u32 = "line",
            call_name: Str = "callName",
        }
    }
    UiComponentInfo {
        required {
            name: Str = "name",
            line: u32 = "line",
            builds: List<Str> = "builds",
            navigates_to: List<Str> = "navigatesTo",
        }
        optional {
            passes: Dict<List<Str>> = "passes",
            defaults: Dict<List<Str>> = "defaults",
            navigates_via: Dict<List<Str>> = "navigatesVia",
        }
    }
    ExtractorWarning {
        required {
            field: Str = "field",
            message: Str = "message",
        }
    }
    ComplexityInfo {
        required {
            function_name: Str = "functionName",
            complexity: u32 = "complexity",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
        optional {
            cognitive: Num = "cognitive",
            nesting_depth: Num = "nestingDepth",
            param_count: Num = "paramCount",
            approximate: True = "approximate",
        }
    }
    SecurityIssue {
        required {
            category: SecurityCategory = "category",
            severity: SecuritySeverity = "severity",
            message: Str = "message",
            file_path: FileRef = "filePath",
            line: u32 = "line",
            snippet: Str = "snippet",
        }
        optional {
            cwe: Str = "cwe",
            entries: List<SecurityIssueEntries> = "entries",
            flow: List<SecurityIssueFlow> = "flow",
            tool: Str = "tool",
            rule_id: Str = "ruleId",
        }
    }
    SecurityIssueEntries {
        required {
            route: Str = "route",
            file: FileRef = "file",
            distance: u32 = "distance",
            confidence: Confidence = "confidence",
        }
    }
    SecurityIssueFlow {
        required {
            line: u32 = "line",
            note: Str = "note",
        }
        optional {
            file: FileRef = "file",
        }
    }
    TypeReference {
        required {
            raw_type: Str = "rawType",
            type_name: Str = "typeName",
            usage_kind: TypeUsageKind = "usageKind",
            source_file: FileId = "sourceFile",
            source_line: u32 = "sourceLine",
            source_symbol: Str = "sourceSymbol",
        }
        optional {
            source_class: Str = "sourceClass",
            confidence: Confidence = "confidence",
        }
    }
    EntityRelation {
        required {
            from_entity: Str = "fromEntity",
            from_field: Str = "fromField",
            to_entity: Str = "toEntity",
            cardinality: EntityRelationCardinality = "cardinality",
        }
        optional {
            from_line: Num = "fromLine",
            foreign_key: Option<Str> = "foreignKey",
            inverse_field: Option<Str> = "inverseField",
            join_table: Option<Str> = "joinTable",
            optional: bool = "optional",
            orm: Str = "orm",
            confidence: Confidence = "confidence",
        }
    }
    RailsSchemaTable {
        required {
            table: Str = "table",
            columns: List<PropertyInfo> = "columns",
        }
    }
    SchemaOp {
        required {
            op: SchemaOpOp = "op",
            table: Str = "table",
            line: u32 = "line",
        }
        optional {
            column: Str = "column",
            to: Str = "to",
            r#type: Option<Str> = "type",
        }
    }
    DiBinding {
        required {
            service: Str = "service",
            implementation: Str = "implementation",
            line: u32 = "line",
            via: Str = "via",
        }
        optional {
            qualifier: Str = "qualifier",
            keyed_only: bool = "keyedOnly",
            primary: bool = "primary",
            matches_member_name: bool = "matchesMemberName",
            consumer: Str = "consumer",
            if_absent: bool = "ifAbsent",
            conditional: Id<DiBindingConditional> = "conditional",
            all_interfaces: bool = "allInterfaces",
            abstract_bases: bool = "abstractBases",
        }
    }
    DiBindingConditional {
        optional {
            profiles: List<Str> = "profiles",
            condition: Str = "condition",
        }
    }
    FileAnalysisTestSuites {
        required {
            r#type: Str = "type",
            runner: Str = "runner",
        }
    }
    FileAnalysisTestTargets {
        required {
            name: Str = "name",
            dir: Str = "dir",
        }
    }
    FileAnalysisDeclaredModules {
        required {
            name: Str = "name",
            dir: Str = "dir",
        }
    }
    FileAnalysisHandedOnTypes {
        required {
            name: Str = "name",
            module: Str = "module",
        }
    }
    NamespaceAliasInfo {
        required {
            name: Str = "name",
            target: Str = "target",
            line: u32 = "line",
        }
        optional {
            declared_in: Str = "declaredIn",
            end_line: Num = "endLine",
        }
    }
    MacroInfo {
        required {
            name: Str = "name",
            params: List<Str> = "params",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
        optional {
            file_scoped: True = "fileScoped",
            calls: List<Str> = "calls",
        }
    }
    NameAliasInfo {
        required {
            name: Str = "name",
            target: Str = "target",
            line: u32 = "line",
        }
    }
    ModuleBindingInfo {
        required {
            name: Str = "name",
            r#type: Str = "type",
            line: u32 = "line",
            exported: bool = "exported",
        }
        optional {
            from: Str = "from",
            lexical: Id<ModuleBindingInfoLexical> = "lexical",
        }
    }
    ModuleBindingInfoLexical {
        required {
            name: Str = "name",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    ModuleNameSpan {
        required {
            name: Str = "name",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    FileAnalysisPackageVariables {
        required {
            name: Str = "name",
            line: u32 = "line",
        }
    }
    PackageBlock {
        required {
            name: Str = "name",
            line: u32 = "line",
            end_line: u32 = "endLine",
        }
    }
    ServerListen {
        required {
            line: u32 = "line",
        }
        optional {
            port: f64 = "port",
        }
    }
    ProjectGlobal {
        required {
            name: Str = "name",
            symbol: Str = "symbol",
        }
        optional {
            module: Str = "module",
            namespace: Str = "namespace",
            of_type: True = "ofType",
        }
    }
    FileAnalysisStoreModules {
        required {
            name: Str = "name",
            r#ref: Str = "ref",
            line: u32 = "line",
        }
    }
    StoreShapes {
        optional {
            values: Dict<ShapeExpr> = "values",
            functions: Dict<ShapeFunction> = "functions",
            namespaced: List<Str> = "namespaced",
            spreads: Dict<List<Str>> = "spreads",
            root: True = "root",
        }
    }
    ShapeExprRef {
        required {
            r#ref: Str = "ref",
        }
    }
    ShapeExprMember {
        required {
            member: Option<ShapeExpr> = "member",
            key: Str = "key",
        }
    }
    ShapeExprCall {
        required {
            call: Option<ShapeExpr> = "call",
            args: List<Option<ShapeExpr>> = "args",
        }
    }
    ShapeExprObject {
        required {
            object: List<ShapeEntry> = "object",
        }
    }
    ShapeEntryKey {
        required {
            key: Str = "key",
            value: Option<ShapeExpr> = "value",
        }
    }
    ShapeEntrySpread {
        required {
            spread: Option<ShapeExpr> = "spread",
        }
    }
    ShapeExprFn {
        required {
            r#fn: u32 = "fn",
        }
        optional {
            end: Num = "end",
            returns: List<Option<ShapeExpr>> = "returns",
        }
    }
    ShapeExprEither {
        required {
            either: List<Option<ShapeExpr>> = "either",
        }
    }
    ShapeFunction {
        required {
            params: List<Option<Str>> = "params",
            returns: List<Option<ShapeExpr>> = "returns",
        }
        optional {
            locals: Dict<Option<ShapeExpr>> = "locals",
        }
    }
    FileAnalysisMessageHandlers {
        required {
            message: Str = "message",
            handler: Str = "handler",
            line: u32 = "line",
        }
    }
    FileAnalysisChannelBindings {
        required {
            module: Str = "module",
            topic: Str = "topic",
            line: u32 = "line",
        }
    }
    DeployedResourceFact {
        required {
            name: Str = "name",
            kind: DeployedServiceKind = "kind",
            line: u32 = "line",
        }
        optional {
            family: Str = "family",
            handler: Str = "handler",
            runs: Str = "runs",
            env: Dict<Str> = "env",
            edges: List<DeployedResourceFactEdges> = "edges",
        }
    }
    DeployedResourceFactEdges {
        required {
            to: Str = "to",
            kind: DeployedResourceFactEdgesKind = "kind",
            via: Str = "via",
        }
    }
    EntryPointInfo {
        required {
            kind: EntryPointInfoKind = "kind",
            name: Str = "name",
            line: u32 = "line",
        }
        optional {
            handler: Str = "handler",
            framework: Str = "framework",
            schedule: Str = "schedule",
        }
    }
    HttpClientRegistration {
        required {
            client: Str = "client",
            scope: HttpClientRegistrationScope = "scope",
            line: u32 = "line",
        }
        optional {
            base: Id<CallBaseRef> = "base",
            proxy_of: Str = "proxyOf",
            not_http: True = "notHttp",
        }
    }
    ProxyRule {
        required {
            path_prefix: Str = "pathPrefix",
            target: Str = "target",
            via: Str = "via",
            file: FileRef = "file",
        }
        optional {
            rewrite_to: Str = "rewriteTo",
            line: Num = "line",
        }
    }
    GeneratedClientConfig {
        required {
            generator: Str = "generator",
            spec: Str = "spec",
            root: Str = "root",
            outputs: List<GeneratedClientConfigOutputs> = "outputs",
            line: u32 = "line",
        }
    }
    GeneratedClientConfigOutputs {
        required {
            dir: Str = "dir",
            kind: GeneratedClientConfigOutputsKind = "kind",
        }
    }
}

crate::variants! { [S: HasModel] S;
    ValueFlowFact by "kind" {
        Seed(ValueFlowFactSeed) = "seed",
        Copy(ValueFlowFactCopy) = "copy",
        Arg(ValueFlowFactArg) = "arg",
        Result(ValueFlowFactResult) = "result",
        Return(ValueFlowFactReturn) = "return",
        Invoke(ValueFlowFactInvoke) = "invoke",
    }
    CallArgOriginOrigin by "kind" {
        Literal(CallArgOriginOriginLiteral) = "literal",
        Constant(CallArgOriginOriginConstant) = "constant",
        Param(CallArgOriginOriginParam) = "param",
        RouteParamOrQueryParam(CallArgOriginOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(CallArgOriginOriginRequestParam) = "request-param",
        Invoked(CallArgOriginOriginInvoked) = "invoked",
        Prop(CallArgOriginOriginProp) = "prop",
        ReceiverField(CallArgOriginOriginReceiverField) = "receiver-field",
        ParamField(CallArgOriginOriginParamField) = "param-field",
        Receiver(CallArgOriginOriginReceiver) = "receiver",
    }
    ValueStep by "kind" {
        Lookup(ValueStepLookup) = "lookup",
        Helper(ValueStepHelper) = "helper",
        Returned(ValueStepReturned) = "returned",
    }
    CallInfoIndexOrigin by "kind" {
        Literal(CallInfoIndexOriginLiteral) = "literal",
        Constant(CallInfoIndexOriginConstant) = "constant",
        Param(CallInfoIndexOriginParam) = "param",
        RouteParamOrQueryParam(CallInfoIndexOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(CallInfoIndexOriginRequestParam) = "request-param",
        Invoked(CallInfoIndexOriginInvoked) = "invoked",
        Prop(CallInfoIndexOriginProp) = "prop",
        ReceiverField(CallInfoIndexOriginReceiverField) = "receiver-field",
        ParamField(CallInfoIndexOriginParamField) = "param-field",
        Receiver(CallInfoIndexOriginReceiver) = "receiver",
    }
    FunctionInfoLocalTypesIndexOrigin by "kind" {
        Literal(FunctionInfoLocalTypesIndexOriginLiteral) = "literal",
        Constant(FunctionInfoLocalTypesIndexOriginConstant) = "constant",
        Param(FunctionInfoLocalTypesIndexOriginParam) = "param",
        RouteParamOrQueryParam(FunctionInfoLocalTypesIndexOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(FunctionInfoLocalTypesIndexOriginRequestParam) = "request-param",
        Invoked(FunctionInfoLocalTypesIndexOriginInvoked) = "invoked",
        Prop(FunctionInfoLocalTypesIndexOriginProp) = "prop",
        ReceiverField(FunctionInfoLocalTypesIndexOriginReceiverField) = "receiver-field",
        ParamField(FunctionInfoLocalTypesIndexOriginParamField) = "param-field",
        Receiver(FunctionInfoLocalTypesIndexOriginReceiver) = "receiver",
    }
    DataSourceInfoWhereFieldsOrigin by "kind" {
        Literal(DataSourceInfoWhereFieldsOriginLiteral) = "literal",
        Constant(DataSourceInfoWhereFieldsOriginConstant) = "constant",
        Param(DataSourceInfoWhereFieldsOriginParam) = "param",
        RouteParamOrQueryParam(DataSourceInfoWhereFieldsOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(DataSourceInfoWhereFieldsOriginRequestParam) = "request-param",
        Invoked(DataSourceInfoWhereFieldsOriginInvoked) = "invoked",
        Prop(DataSourceInfoWhereFieldsOriginProp) = "prop",
        ReceiverField(DataSourceInfoWhereFieldsOriginReceiverField) = "receiver-field",
        ParamField(DataSourceInfoWhereFieldsOriginParamField) = "param-field",
        Receiver(DataSourceInfoWhereFieldsOriginReceiver) = "receiver",
    }
    DataSourceInfoWhereObjectsOrigin by "kind" {
        Literal(DataSourceInfoWhereObjectsOriginLiteral) = "literal",
        Constant(DataSourceInfoWhereObjectsOriginConstant) = "constant",
        Param(DataSourceInfoWhereObjectsOriginParam) = "param",
        RouteParamOrQueryParam(DataSourceInfoWhereObjectsOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(DataSourceInfoWhereObjectsOriginRequestParam) = "request-param",
        Invoked(DataSourceInfoWhereObjectsOriginInvoked) = "invoked",
        Prop(DataSourceInfoWhereObjectsOriginProp) = "prop",
        ReceiverField(DataSourceInfoWhereObjectsOriginReceiverField) = "receiver-field",
        ParamField(DataSourceInfoWhereObjectsOriginParamField) = "param-field",
        Receiver(DataSourceInfoWhereObjectsOriginReceiver) = "receiver",
    }
    PropBindingOrigin by "kind" {
        Literal(PropBindingOriginLiteral) = "literal",
        Constant(PropBindingOriginConstant) = "constant",
        Param(PropBindingOriginParam) = "param",
        RouteParamOrQueryParam(PropBindingOriginRouteParamOrQueryParam) = "route-param" | "query-param",
        RequestParam(PropBindingOriginRequestParam) = "request-param",
        Invoked(PropBindingOriginInvoked) = "invoked",
        Prop(PropBindingOriginProp) = "prop",
        ReceiverField(PropBindingOriginReceiverField) = "receiver-field",
        ParamField(PropBindingOriginParamField) = "param-field",
        Receiver(PropBindingOriginReceiver) = "receiver",
    }
    ShapeExpr by field {
        Ref(ShapeExprRef) = "ref",
        Member(ShapeExprMember) = "member",
        Call(ShapeExprCall) = "call",
        Object(ShapeExprObject) = "object",
        Fn(ShapeExprFn) = "fn",
        Either(ShapeExprEither) = "either",
    }
    ShapeEntry by field {
        Key(ShapeEntryKey) = "key",
        Spread(ShapeEntrySpread) = "spread",
    }
}

crate::choices! { [S: HasModel] S;
    RouteInfoPropsFromRoute {
        Boolean(True) = Boolean,
        List(List<RouteInfoPropsFromRouteItem>) = List,
    }
    JsonSchemaNodeAdditionalProperties {
        Object(Id<JsonSchemaNode>) = Object,
        Boolean(bool) = Boolean,
    }
}
