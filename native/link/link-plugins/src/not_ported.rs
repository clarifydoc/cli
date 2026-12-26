//! The languages without a crate of their own: which hooks their TypeScript plugins have. A language leaves this file when
//! its first function is ported, for a record in its crate.

use link_api::{CallHooks, Hook, Hooks, Lexical, PackageRules, Resolver, ResultApplication, StructuralMatch, ValueOut};
use model::{Language, PackageEcosystem};

pub static CSHARP: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    value_out: Some(&ValueOut { takes: Hook::NotPorted, at: Hook::NotPorted }),
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        refuses_argument: Hook::NotPorted,
        handed_arguments: Hook::NotPorted,
        library_ancestors: Hook::NotPorted,
        ..CallHooks::NONE
    }),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Nuget, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[
        &Resolver::not_ported("mediatr", &[Language::Csharp], 10),
        &Resolver::not_ported("assembly-scan", &[Language::Csharp], 11),
        &Resolver::not_ported("hangfire-trigger", &[Language::Csharp], 12),
        &Resolver::not_ported("dotnet-ui", &[Language::Csharp, Language::Vb, Language::Xaml, Language::Blazor], 20),
    ],
    ..Hooks::NONE
};

pub static PYTHON: Hooks = Hooks {
    resolve_import: Hook::NotPorted,
    resolve_import_by_files: Hook::NotPorted,
    standard_import: Hook::NotPorted,
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    parameter_injector: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    keep_uncalled_routes: Hook::NotPorted,
    calls: Some(&CallHooks { super_start_class: Hook::NotPorted, ..CallHooks::NONE }),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pypi, import_key: Hook::NotPorted, package_key: Hook::NotPorted }],
    resolvers: &[
        &Resolver::not_ported("pytest-fixture", &[Language::Python], 60),
        &Resolver::not_ported("aiosql", &[Language::Python, Language::Sql], 56),
        &Resolver::not_ported("django-template-url", &[Language::Python, Language::Html], 58),
        &Resolver::not_ported("django-command", &[Language::Python], 59),
        &Resolver::not_ported("drf-action", &[Language::Python], 61),
        &Resolver::not_ported("drf-serializer", &[Language::Python], 62),
    ],
    ..Hooks::NONE
};

pub static JAVA: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    value_out: Some(&ValueOut { takes: Hook::NotPorted, at: Hook::NotPorted }),
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        refuses_argument: Hook::NotPorted,
        handed_arguments: Hook::NotPorted,
        value_form: Hook::NotPorted,
        value_supertypes: Hook::NotPorted,
        library_ancestors: Hook::NotPorted,
        result_type_hint: Hook::NotPorted,
        library_member_result: Hook::NotPorted,
        library_static_result: Hook::NotPorted,
        ..CallHooks::NONE
    }),
    resolvers: RESOLVERS_OF_JAVA_KOTLIN,
    ..Hooks::NONE
};

pub static KOTLIN: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    value_out: Some(&ValueOut { takes: Hook::NotPorted, at: Hook::NotPorted }),
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        refuses_argument: Hook::NotPorted,
        value_supertypes: Hook::NotPorted,
        library_ancestors: Hook::NotPorted,
        result_type_hint: Hook::NotPorted,
        ..CallHooks::NONE
    }),
    resolvers: RESOLVERS_OF_JAVA_KOTLIN,
    ..Hooks::NONE
};

pub static PASCAL: Hooks =
    Hooks { calls: Some(&CallHooks::NONE), resolvers: &[&Resolver::not_ported("dfm-ui", &[Language::Pascal, Language::Dfm], 20)], ..Hooks::NONE };

pub static PHP: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Composer, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[
        &Resolver::not_ported("codeigniter-view", &[Language::Php], 56),
        &Resolver::not_ported("laravel-events", &[Language::Php], 12),
        &Resolver::not_ported("laravel-view", &[Language::Php], 57),
        &Resolver::not_ported("livewire-view", &[Language::Php], 58),
    ],
    ..Hooks::NONE
};

pub static GO: Hooks = Hooks {
    import_binding_names: Hook::NotPorted,
    package_directory: Hook::NotPorted,
    directory_member_name: Hook::NotPorted,
    collection_element_of: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    keep_uncalled_routes: Hook::NotPorted,
    structural_match: Some(&StructuralMatch { type_key: Hook::NotPorted, type_names: Hook::NotPorted, package_private: Hook::NotPorted }),
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Go, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    ..Hooks::NONE
};

pub static RUBY: Hooks = Hooks {
    resolve_import: Hook::NotPorted,
    autoloaded_files: Hook::NotPorted,
    type_named_by_receiver: Hook::NotPorted,
    lexical_constants: Some(&Lexical { path_of: Hook::NotPorted, nesting: Hook::NotPorted }),
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Rubygems, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[&Resolver::not_ported("rails-view", &[Language::Ruby], 56), &Resolver::not_ported("ruby-node-renderer", &[Language::Ruby], 58)],
    ..Hooks::NONE
};

pub static SWIFT: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    library_property_type: Hook::NotPorted,
    library_supertypes: Hook::NotPorted,
    value_out: Some(&ValueOut { takes: Hook::NotPorted, at: Hook::NotPorted }),
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        refuses_argument: Hook::NotPorted,
        is_function_type: Hook::NotPorted,
        empty_closure_picks: Hook::NotPorted,
        library_member_result: Hook::NotPorted,
        result_application: Some(&ResultApplication { never: Hook::NotPorted, takes: Hook::Absent }),
        ..CallHooks::NONE
    }),
    packages: &[
        PackageRules { ecosystem: PackageEcosystem::Swiftpm, import_key: Hook::NotPorted, package_key: Hook::Absent },
        PackageRules { ecosystem: PackageEcosystem::Cocoapods, import_key: Hook::NotPorted, package_key: Hook::Absent },
    ],
    ..Hooks::NONE
};

pub static LUA: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Luarocks, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static SCALA: Hooks = Hooks {
    type_named_by_receiver: Hook::NotPorted,
    collection_element_of: Hook::NotPorted,
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        handed_arguments: Hook::NotPorted,
        library_ancestors: Hook::NotPorted,
        library_member_result: Hook::NotPorted,
        result_application: Some(&ResultApplication { never: Hook::NotPorted, takes: Hook::NotPorted }),
        ..CallHooks::NONE
    }),
    ..Hooks::NONE
};

pub static PERL: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Cpan, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static SQL: Hooks = Hooks {
    resolvers: &[&Resolver::not_ported(
        "sql-routine",
        &[
            Language::Sql,
            Language::Csharp,
            Language::Vb,
            Language::Fsharp,
            Language::Java,
            Language::Kotlin,
            Language::Scala,
            Language::Groovy,
            Language::Springxml,
            Language::Python,
            Language::Php,
            Language::Ruby,
            Language::Perl,
            Language::Javascript,
            Language::Typescript,
            Language::Go,
            Language::Rust,
            Language::Pascal,
            Language::Dfm,
            Language::C,
            Language::Cpp,
            Language::Objc,
            Language::Dart,
            Language::Elixir,
            Language::Powershell,
        ],
        56,
    )],
    ..Hooks::NONE
};

pub static CPP: Hooks = Hooks {
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    grpc_service_of: Hook::NotPorted,
    calls: Some(&CallHooks {
        overload_type_key: Hook::NotPorted,
        braced_list_type: Hook::NotPorted,
        forwarded_parameter: Hook::NotPorted,
        misfit_checked_param: Hook::NotPorted,
        parameter_binding: Hook::NotPorted,
        placeholder_type: Hook::NotPorted,
        pointee_const: Hook::NotPorted,
        template_argument_kind: Hook::NotPorted,
        known_foreign_type: Hook::NotPorted,
        aliased_value: Hook::NotPorted,
        ..CallHooks::NONE
    }),
    packages: &[
        PackageRules { ecosystem: PackageEcosystem::Vcpkg, import_key: Hook::NotPorted, package_key: Hook::Absent },
        PackageRules { ecosystem: PackageEcosystem::Conan, import_key: Hook::NotPorted, package_key: Hook::Absent },
    ],
    ..Hooks::NONE
};

pub static DART: Hooks = Hooks {
    imported_file: Hook::NotPorted,
    collection_element_of: Hook::NotPorted,
    packages: &[PackageRules { ecosystem: PackageEcosystem::Pub, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[&Resolver::not_ported("drift-query", &[Language::Dart, Language::Sql], 57)],
    ..Hooks::NONE
};

pub static ELIXIR: Hooks = Hooks {
    resolve_import: Hook::NotPorted,
    packages: &[PackageRules { ecosystem: PackageEcosystem::Hex, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[&Resolver::not_ported("phoenix-event", &[Language::Elixir, Language::Heex], 41)],
    ..Hooks::NONE
};

pub static HASKELL: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Hackage, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static ERB: Hooks = Hooks { resolvers: &[&Resolver::not_ported("rails-view", &[Language::Erb, Language::Ruby], 40)], ..Hooks::NONE };

pub static RAZOR: Hooks = Hooks { resolvers: &[&Resolver::not_ported("razor-target", &[Language::Razor, Language::Csharp], 42)], ..Hooks::NONE };

pub static QML: Hooks =
    Hooks { resolvers: &[&Resolver::not_ported("qml-cpp", &[Language::Qml, Language::Cpp, Language::C, Language::Objc], 40)], ..Hooks::NONE };

pub static SPRINGXML: Hooks = Hooks {
    resolvers: &[
        &Resolver::not_ported("webflow", &[Language::Springxml, Language::Jsp, Language::Java], 50),
        &Resolver::not_ported("mybatis", &[Language::Springxml, Language::Java, Language::Kotlin], 55),
    ],
    ..Hooks::NONE
};

pub static GROOVY: Hooks = Hooks {
    bean_property_reads: Hook::NotPorted,
    calls: Some(&CallHooks { overload_type_key: Hook::NotPorted, library_ancestors: Hook::NotPorted, ..CallHooks::NONE }),
    ..Hooks::NONE
};

pub static POWERSHELL: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Psgallery, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static BASH: Hooks = Hooks { calls: Some(&CallHooks::NONE), ..Hooks::NONE };

pub static FSHARP: Hooks = Hooks { calls: Some(&CallHooks::NONE), ..Hooks::NONE };

pub static R: Hooks = Hooks {
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Cran, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    resolvers: &[&Resolver::not_ported("s4-generic", &[Language::R], 60)],
    ..Hooks::NONE
};

pub static JULIA: Hooks = Hooks {
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Julia, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    ..Hooks::NONE
};

pub static CRYSTAL: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Shards, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static ZIG: Hooks = Hooks {
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Zig, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    ..Hooks::NONE
};

pub static OCAML: Hooks = Hooks {
    calls: Some(&CallHooks::NONE),
    packages: &[PackageRules { ecosystem: PackageEcosystem::Opam, import_key: Hook::NotPorted, package_key: Hook::Absent }],
    ..Hooks::NONE
};

pub static RAKU: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Raku, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static RACKET: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Racket, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static COMMONLISP: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Quicklisp, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static HAXE: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Haxelib, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static MOJO: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Conda, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static NIM: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Nimble, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static GDSCRIPT: Hooks = Hooks { resolve_import_by_files: Hook::NotPorted, ..Hooks::NONE };

pub static SYSTEMVERILOG: Hooks = Hooks { resolve_import: Hook::NotPorted, ..Hooks::NONE };

pub static COBOL: Hooks = Hooks { resolve_import: Hook::NotPorted, ..Hooks::NONE };

pub static JCL: Hooks = Hooks { resolve_import: Hook::NotPorted, ..Hooks::NONE };

pub static DLANG: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Dub, import_key: Hook::NotPorted, package_key: Hook::NotPorted }], ..Hooks::NONE };

pub static VLANG: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Vpm, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..Hooks::NONE };

pub static SFMARKUP: Hooks =
    Hooks { resolvers: &[&Resolver::not_ported("sf-markup", &[Language::Sfmarkup, Language::Javascript, Language::Apex], 59)], ..Hooks::NONE };

static RESOLVERS_OF_JAVA_KOTLIN: &[&Resolver] = &[
    &Resolver::not_ported("android-manifest", &[Language::Springxml, Language::Java, Language::Kotlin], 12),
    &Resolver::not_ported("aop-advice", &[Language::Java, Language::Kotlin], 13),
];
