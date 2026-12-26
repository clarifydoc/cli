// Written by scripts/generate-model.mjs from the TypeScript types. Change those, and run it again.

use crate::*;

crate::records! { [S: HasModel] S;
    SubProject {
        required {
            id: Str = "id",
            name: Str = "name",
            root: Str = "root",
            kind: Str = "kind",
            markers: List<Str> = "markers",
        }
        optional {
            package_name: Str = "packageName",
            package_ecosystem: PackageEcosystem = "packageEcosystem",
            packages: List<SubProjectPackages> = "packages",
            required_packages: List<SubProjectRequiredPackages> = "requiredPackages",
            implicit_imports: List<Str> = "implicitImports",
            root_namespaces: List<Str> = "rootNamespaces",
            references: List<SubProjectReferences> = "references",
            frameworks: List<FrameworkDetection> = "frameworks",
        }
    }
    SubProjectPackages {
        required {
            name: Str = "name",
            ecosystem: PackageEcosystem = "ecosystem",
        }
        optional {
            root: Str = "root",
        }
    }
    SubProjectRequiredPackages {
        required {
            name: Str = "name",
            ecosystem: PackageEcosystem = "ecosystem",
        }
    }
    SubProjectReferences {
        required {
            project: Str = "project",
            file: Str = "file",
        }
    }
    FrameworkDetection {
        required {
            id: Str = "id",
            name: Str = "name",
            confidence: FrameworkDetectionConfidence = "confidence",
            detected_via: Str = "detectedVia",
        }
    }
    SymbolLink {
        required {
            source_file: FileRef = "sourceFile",
            source_symbol: Str = "sourceSymbol",
            source_line: u32 = "sourceLine",
            call_name: Str = "callName",
            target_file: FileRef = "targetFile",
            target_symbol: Str = "targetSymbol",
            target_line: u32 = "targetLine",
        }
        optional {
            confidence: Confidence = "confidence",
            strategy: SymbolLinkStrategy = "strategy",
            relation: SymbolLinkRelation = "relation",
            source_column: Num = "sourceColumn",
        }
        rare(Rare) {
            overloads_fit: Num = "overloadsFit",
            call_columns: List<u32> = "callColumns",
            via_macro: Str = "viaMacro",
            resolved_by: SymbolLinkResolvedBy = "resolvedBy",
            decorator: Str = "decorator",
            entry: True = "entry",
            jump: True = "jump",
            own_instance: True = "ownInstance",
            navigational: bool = "navigational",
            via_type: Str = "viaType",
            via_type_file: Str = "viaTypeFile",
            twin: Str = "twin",
            overload: True = "overload",
            target_column: Num = "targetColumn",
            declared: True = "declared",
            chosen: True = "chosen",
            type_args: List<Option<Str>> = "typeArgs",
            also_at: List<SymbolLinkAlsoAt> = "alsoAt",
            via_usage: List<UsageSite> = "viaUsage",
        }
        memory {
            handed: Num = "handed",
        }
    }
    SymbolLinkAlsoAt {
        required {
            line: u32 = "line",
        }
        optional {
            column: Num = "column",
            confidence: Confidence = "confidence",
        }
    }
    UsageSite {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
        optional {
            through: List<UsageSiteThrough> = "through",
        }
    }
    UsageSiteThrough {
        required {
            file: Str = "file",
            line: u32 = "line",
        }
    }
    HandedNeed {
        required {
            id: u32 = "id",
            in_solve: u32 = "inSolve",
            owner: Id<HandedNeedOwner> = "owner",
            sites: Dict<HandedNeedSites> = "sites",
        }
        optional {
            unknown: True = "unknown",
        }
    }
    HandedNeedOwner {
        required {
            file: FileId = "file",
            symbol: Str = "symbol",
            line: u32 = "line",
        }
    }
}

crate::choices! { [S: HasModel] S;
    HandedNeedSites {
        Number(u32) = Number,
        Text(HandedNeedSitesText) = Text,
    }
}
