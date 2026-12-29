// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

crate::records! { [S: HasModel] S;
    PluginFactsTable {
        required {
            shared: Id<SharedFacts> = "shared",
            manifests: Dict<ManifestFacts> = "manifests",
            loaded: Dict<LoadedFacts> = "loaded",
        }
    }
    SharedFacts {
        required {
            builtin_members: Set<Str> = "builtinMembers",
            language_of_extension: Dict<Language> = "languageOfExtension",
            language_of_named_file: Dict<Language> = "languageOfNamedFile",
            path_scoped_extensions: List<SharedFactsPathScopedExtensions> = "pathScopedExtensions",
            extensions_of_family: Dict<List<Str>> = "extensionsOfFamily",
            family_of_extension: Dict<Str> = "familyOfExtension",
            fragment_extensions: Dict<Set<Str>> = "fragmentExtensions",
            source_extension: Id<Pattern> = "sourceExtension",
            match_extensions: List<Str> = "matchExtensions",
            own_import_rule_extensions: Set<Str> = "ownImportRuleExtensions",
            external_module_prefixes: List<Str> = "externalModulePrefixes",
            package_separators: Dict<Str, PackageEcosystem> = "packageSeparators",
            ecosystems_with_import_key: Set<PackageEcosystem> = "ecosystemsWithImportKey",
        }
    }
    SharedFactsPathScopedExtensions {
        required {
            language: Language = "language",
            extension: Str = "extension",
            under: Str = "under",
        }
    }
    Pattern {
        required {
            source: Str = "source",
            flags: Str = "flags",
        }
    }
    ManifestFacts {
        required {
            has: Dict<True, ManifestFactsHas> = "has",
        }
        optional {
            imports_name_declarations: True = "importsNameDeclarations",
            platform_function_types: Id<LanguagePluginManifestPlatformFunctionTypes> = "platformFunctionTypes",
            reopenable_classes: Set<Str> = "reopenableClasses",
            modules_as_receivers: bool = "modulesAsReceivers",
            class_names_by_evidence: Id<LanguagePluginManifestClassNamesByEvidence> = "classNamesByEvidence",
            self_typed_members: Id<LanguagePluginManifestSelfTypedMembers> = "selfTypedMembers",
            marks_end_names: bool = "marksEndNames",
            class_member_holders: List<Str> = "classMemberHolders",
            parenless_member_reads: bool = "parenlessMemberReads",
            imports_name_packages: bool = "importsNamePackages",
            imports_reach_whole_module: bool = "importsReachWholeModule",
            imports_declared_packages: bool = "importsDeclaredPackages",
            single_type_imports_shadow_package: bool = "singleTypeImportsShadowPackage",
            imports_relative_to_package: bool = "importsRelativeToPackage",
            values_rename_types: bool = "valuesRenameTypes",
            imported_types_shadow: bool = "importedTypesShadow",
            default_imported_classes: Set<Str> = "defaultImportedClasses",
            types_only_through_imports: bool = "typesOnlyThroughImports",
            nested_package_lookup: bool = "nestedPackageLookup",
            owner_path_types: bool = "ownerPathTypes",
            enclosing_types_first: bool = "enclosingTypesFirst",
            type_parameter_count_names_class: bool = "typeParameterCountNamesClass",
            passed_name_is_no_class: bool = "passedNameIsNoClass",
            owner_path_namespaces: bool = "ownerPathNamespaces",
            lexical_class_ranges: bool = "lexicalClassRanges",
            twin_classes_by_owner: bool = "twinClassesByOwner",
            nested_classes_are_members: Id<LanguagePluginManifestNestedClassesAreMembers> = "nestedClassesAreMembers",
            property_is_getter: bool = "propertyIsGetter",
            bases_stated_on_class: bool = "basesStatedOnClass",
            member_blocks: Id<LanguagePluginManifestMemberBlocks> = "memberBlocks",
            overloaded_members: bool = "overloadedMembers",
            binding_labels: LanguagePluginManifestBindingLabels = "bindingLabels",
            named_arguments_by_declared_type: bool = "namedArgumentsByDeclaredType",
            self_receivers: List<Str> = "selfReceivers",
            own_object_words: Id<LanguagePluginManifestOwnObjectWords> = "ownObjectWords",
            extensions_need_import: bool = "extensionsNeedImport",
            library_parts_need_interface_in_scope: bool = "libraryPartsNeedInterfaceInScope",
            parts_extend_library_types: bool = "partsExtendLibraryTypes",
            component_extensions: List<Str> = "componentExtensions",
            family: Str = "family",
            types_span_files: bool = "typesSpanFiles",
            companion_pairs: bool = "companionPairs",
            accessor_twins_by_access: bool = "accessorTwinsByAccess",
            type_parts_in_directory: bool = "typePartsInDirectory",
            relative_type_qualifiers: List<Str> = "relativeTypeQualifiers",
            path_call_types_need_scope: Id<LanguagePluginManifestPathCallTypesNeedScope> = "pathCallTypesNeedScope",
            case_insensitive_names: bool = "caseInsensitiveNames",
            case_insensitive_callables: bool = "caseInsensitiveCallables",
            library_namespaces: List<Str> = "libraryNamespaces",
            design_format: bool = "designFormat",
            schema_format: bool = "schemaFormat",
            constructor_calls: List<Str> = "constructorCalls",
            class_call_converts: bool = "classCallConverts",
            constructor_names: List<Str> = "constructorNames",
            overloads_delegate: bool = "overloadsDelegate",
            async_result_types: List<Str> = "asyncResultTypes",
            binds_struct_fields: bool = "bindsStructFields",
            imports_share_scope: bool = "importsShareScope",
            textual_include: bool = "textualInclude",
            entry_qualifier_join: Str = "entryQualifierJoin",
            declaration_extensions: List<Str> = "declarationExtensions",
            multiple_inheritance: bool = "multipleInheritance",
            rightmost_base_first: bool = "rightmostBaseFirst",
            directory_scope: bool = "directoryScope",
            package_scope: bool = "packageScope",
            explicit_self_members: bool = "explicitSelfMembers",
            mixins_call_includers: bool = "mixinsCallIncluders",
            call_paths_from_head: bool = "callPathsFromHead",
            value_paths_name_no_type: bool = "valuePathsNameNoType",
            bare_members_hide_functions: bool = "bareMembersHideFunctions",
            constructors_bear_class_name: bool = "constructorsBearClassName",
            interfaces_give_class_members: bool = "interfacesGiveClassMembers",
            lexical_call_scope: bool = "lexicalCallScope",
            bare_calls_hide_receivers: bool = "bareCallsHideReceivers",
            bare_member_receivers: bool = "bareMemberReceivers",
            imports_bind_names: Id<LanguagePluginManifestImportsBindNames> = "importsBindNames",
            module_locals_in_scope: bool = "moduleLocalsInScope",
            candidate_type_unions: bool = "candidateTypeUnions",
            module_bindings_follow_imports: bool = "moduleBindingsFollowImports",
            directory_names_shared: bool = "directoryNamesShared",
            test_file_patterns: List<Pattern> = "testFilePatterns",
            folder_role_roots: List<Pattern> = "folderRoleRoots",
            builtin_members: List<Str> = "builtinMembers",
            untyped_receiver_members: List<Str> = "untypedReceiverMembers",
            member_forwarders: List<Str> = "memberForwarders",
            untyped_receiver_needs_class_in_sight: bool = "untypedReceiverNeedsClassInSight",
            external_module_prefixes: List<Str> = "externalModulePrefixes",
            package_ecosystems: List<PackageEcosystem> = "packageEcosystems",
            client_only: bool = "clientOnly",
            package_roots: List<Pattern> = "packageRoots",
            main_source_roots: List<Pattern> = "mainSourceRoots",
            types_share_project: bool = "typesShareProject",
            partial_prefix: Str = "partialPrefix",
            directory_index_stems: List<Str> = "directoryIndexStems",
            submodules_are_members: bool = "submodulesAreMembers",
            platform_suffixes: List<Str> = "platformSuffixes",
            api_contract: bool = "apiContract",
            handler_by_service_tie: bool = "handlerByServiceTie",
            imports_name_directories: bool = "importsNameDirectories",
            test_cases_are_no_link_target: bool = "testCasesAreNoLinkTarget",
            value_out: Id<ManifestFactsValueOut> = "valueOut",
            structural_match: Id<ManifestFactsStructuralMatch> = "structuralMatch",
        }
    }
    LanguagePluginManifestPlatformFunctionTypes {
        required {
            names: List<Str> = "names",
            implicit: List<Str> = "implicit",
        }
    }
    LanguagePluginManifestClassNamesByEvidence {
        required {
            separator: Str = "separator",
        }
    }
    LanguagePluginManifestSelfTypedMembers {
        required {
            bases: List<Str> = "bases",
            members: List<Str> = "members",
        }
        optional {
            queries: List<Str> = "queries",
        }
    }
    LanguagePluginManifestNestedClassesAreMembers {
        required {
            own_heads: List<Str> = "ownHeads",
        }
    }
    LanguagePluginManifestMemberBlocks {
        required {
            self_: Str = "self",
            self_type: Str = "selfType",
        }
    }
    LanguagePluginManifestOwnObjectWords {
        required {
            methods: List<Str> = "methods",
            fields: List<Str> = "fields",
        }
    }
    LanguagePluginManifestPathCallTypesNeedScope {
        required {
            separator: Str = "separator",
            self_types: List<Str> = "selfTypes",
        }
        optional {
            type_segment: Id<Pattern> = "typeSegment",
            parent_module: Str = "parentModule",
            own_module: Str = "ownModule",
        }
    }
    LanguagePluginManifestImportsBindNames {
        optional {
            auto_import: Id<Pattern> = "autoImport",
        }
    }
    ManifestFactsValueOut {
        optional {
            index: Str = "index",
            array_index: True = "arrayIndex",
        }
    }
    ManifestFactsStructuralMatch {
        optional {
            receiver_kinds: True = "receiverKinds",
            names_types: True = "namesTypes",
        }
    }
    LoadedFacts {
        required {
            has_loaded: Dict<True, LoadedFactsHasLoaded> = "hasLoaded",
        }
        optional {
            nested_classes_share_nothing: bool = "nestedClassesShareNothing",
            builtin_types: Set<Str> = "builtinTypes",
            transparent_type_wrappers: List<Str> = "transparentTypeWrappers",
            peeled_type_wrappers: List<Str> = "peeledTypeWrappers",
            type_operators: List<Str> = "typeOperators",
            computed_type_text: Id<Pattern> = "computedTypeText",
            nested_type_paths: bool = "nestedTypePaths",
            nested_type_separator: LanguagePluginMetaNestedTypeSeparator = "nestedTypeSeparator",
            nested_types_scope_bare: bool = "nestedTypesScopeBare",
            calls: Id<CallFacts> = "calls",
        }
    }
    CallFacts {
        required {
            has: Dict<True, CallFactsHas> = "has",
        }
        optional {
            generator_binds_element: bool = "generatorBindsElement",
            converting_members: Set<Str> = "convertingMembers",
            enclosed_methods_are_local: bool = "enclosedMethodsAreLocal",
            conversion_ranks: bool = "conversionRanks",
            converts_to: Dict<List<Str>> = "convertsTo",
            converting_constructors: bool = "convertingConstructors",
            implicit_copies: bool = "implicitCopies",
            converts_among: List<Str> = "convertsAmong",
            signed_twin: Dict<Str> = "signedTwin",
            closure_fits_functional_types: CallExtractionHooksClosureFitsFunctionalTypes = "closureFitsFunctionalTypes",
            uncounted_calls_tie: bool = "uncountedCallsTie",
            hides_inherited_overloads: bool = "hidesInheritedOverloads",
            argument_dependent_lookup: bool = "argumentDependentLookup",
            overloads_chosen_at_runtime: bool = "overloadsChosenAtRuntime",
            value_conformances: Dict<CallExtractionHooksValueConformances> = "valueConformances",
            undeclared_types_unknown: bool = "undeclaredTypesUnknown",
            explicit_specializations: bool = "explicitSpecializations",
            no_overloads: bool = "noOverloads",
            strict_arity: bool = "strictArity",
            receiver_never_passed: bool = "receiverNeverPassed",
            imports_bind_over_own_functions: bool = "importsBindOverOwnFunctions",
            result_application: Id<CallFactsResultApplication> = "resultApplication",
        }
    }
    CallExtractionHooksValueConformances {
        required {
            r#type: Str = "type",
            literals: List<Str> = "literals",
        }
    }
    CallFactsResultApplication {
        required {
            members: List<Str> = "members",
        }
    }
}

crate::choices! { [S: HasModel] S;
    LanguagePluginManifestBindingLabels {
        Boolean(bool) = Boolean,
        Text(LanguagePluginManifestBindingLabelsOwn) = Text,
    }
    CallExtractionHooksClosureFitsFunctionalTypes {
        Boolean(bool) = Boolean,
        Text(CallExtractionHooksClosureFitsFunctionalTypesFunctions) = Text,
    }
}
