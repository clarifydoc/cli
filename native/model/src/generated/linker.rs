// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

crate::records! { [S: HasModel] S;
    LinkerInput {
        required {
            analyses: List<FileAnalysis> = "analyses",
        }
        optional {
            sub_projects: List<SubProject> = "subProjects",
            wants: Id<LinkerInputWants> = "wants",
            test_directories: List<Str> = "testDirectories",
            packages: Id<PackageNames> = "packages",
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
