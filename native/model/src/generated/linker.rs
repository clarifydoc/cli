// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

crate::records! { [S: HasModel] S;
    LinkerInput {
        required {
            analyses: List<FileAnalysis> = "analyses",
            test_directories: List<Str> = "testDirectories",
        }
        optional {
            sub_projects: List<SubProject> = "subProjects",
            wants: Id<LinkerInputWants> = "wants",
            packages: Id<PackageNames> = "packages",
            package_keys: List<PackageKey> = "packageKeys",
            loop_order: List<u32> = "loopOrder",
        }
    }
    LinkerInputWants {
        optional {
            attribute_writes: bool = "attributeWrites",
            library_types: bool = "libraryTypes",
        }
    }
    PackageNames {
        required {
            declared: List<PackageNamesDeclared> = "declared",
            workspace_names: List<Str> = "workspaceNames",
        }
    }
    PackageNamesDeclared {
        required {
            name: Str = "name",
            ecosystem: PackageEcosystem = "ecosystem",
        }
    }
    PackageKey {
        required {
            ecosystem: PackageEcosystem = "ecosystem",
            name: Str = "name",
            key: Str = "key",
        }
    }
    LinkerOutput {
        required {
            links: List<SymbolLink> = "links",
            needs: List<HandedNeed> = "needs",
            patches: List<AnalysisPatch> = "patches",
        }
        optional {
            attribute_writes: List<AttributeWriteSite> = "attributeWrites",
            library_types: List<LibraryTypeNames> = "libraryTypes",
        }
    }
    AnalysisPatchImport {
        required {
            file: FileId = "file",
            import: u32 = "import",
            specifiers: List<Str> = "specifiers",
        }
    }
    AnalysisPatchClass {
        required {
            file: FileId = "file",
            class: u32 = "class",
            name: Str = "name",
            namespace: Str = "namespace",
        }
    }
    AttributeWriteSite {
        required {
            function: Str = "function",
            file: FileId = "file",
            line: u32 = "line",
            member: Str = "member",
            type_name: Str = "typeName",
            type_file: FileId = "typeFile",
        }
    }
    LibraryTypeNames {
        required {
            file: FileId = "file",
            names: List<LibraryTypeNamesNames> = "names",
        }
    }
    ChainInput {
        required {
            analyses: List<FileAnalysis> = "analyses",
            test_directories: List<Str> = "testDirectories",
            pending_links: List<SymbolLink> = "pendingLinks",
        }
        optional {
            sub_projects: List<SubProject> = "subProjects",
            wants: Id<LinkerInputWants> = "wants",
            packages: Id<PackageNames> = "packages",
            package_keys: List<PackageKey> = "packageKeys",
            loop_order: List<u32> = "loopOrder",
        }
    }
    ChainOutput {
        required {
            links: List<SymbolLink> = "links",
            needs: List<HandedNeed> = "needs",
            dropped_routes: u32 = "droppedRoutes",
            dispatch_links: u32 = "dispatchLinks",
        }
        optional {
            attribute_writes: List<AttributeWriteSite> = "attributeWrites",
            library_types: List<LibraryTypeNames> = "libraryTypes",
        }
    }
}

crate::tuples! { [S: HasModel] S;
    LibraryTypeNamesNames {
        required {
            name: Str = "name",
            reason: LibraryNameReason = "reason",
        }
    }
}

crate::variants! { [S: HasModel] S;
    AnalysisPatch by field {
        Import(AnalysisPatchImport) = "import",
        Class(AnalysisPatchClass) = "class",
    }
}
