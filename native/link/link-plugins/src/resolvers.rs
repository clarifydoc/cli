//! The dispatch resolvers of all plugins, in the one order that the linker runs equal priorities in: a resolver stands
//! where the first language that has it stands in the plugin registry. The plugin table does not list them, so each is here
//! before it is ported.

use link_api::Resolver;
use model::Language;

const SCRIPTS: &[Language] = &[Language::Typescript, Language::Javascript];
const JAVA_KOTLIN: &[Language] = &[Language::Java, Language::Kotlin];
/// The languages whose files hold markup with scripts in it.
const PAGES: &[Language] = &[
    Language::Javascript,
    Language::Typescript,
    Language::Html,
    Language::Handlebars,
    Language::Liquid,
    Language::Velocity,
    Language::Razor,
    Language::Ejs,
    Language::Erb,
    Language::Jsp,
    Language::Php,
    Language::Heex,
];

pub static RESOLVERS: &[Resolver] = &[
    not_ported("component-emit", SCRIPTS, SCRIPTS, 30),
    not_ported("vuex-action", SCRIPTS, SCRIPTS, 31),
    not_ported("vuex-state-watch", SCRIPTS, SCRIPTS, 32),
    not_ported("prop-callback", SCRIPTS, SCRIPTS, 32),
    not_ported("renders", SCRIPTS, SCRIPTS, 31),
    not_ported("renders-open", SCRIPTS, SCRIPTS, 31),
    not_ported("provide-inject", SCRIPTS, SCRIPTS, 33),
    not_ported("prop-flow", SCRIPTS, SCRIPTS, 34),
    not_ported("store-watch", SCRIPTS, SCRIPTS, 35),
    not_ported("provide-inject-typed", SCRIPTS, SCRIPTS, 35),
    not_ported("param-type", SCRIPTS, SCRIPTS, 36),
    not_ported("slot-scope", SCRIPTS, SCRIPTS, 34),
    not_ported("loop-item-callback", SCRIPTS, SCRIPTS, 35),
    not_ported("event-bus", SCRIPTS, SCRIPTS, 34),
    not_ported("contract-call", SCRIPTS, &[Language::Typescript, Language::Javascript, Language::Solidity], 36),
    not_ported("subject", SCRIPTS, SCRIPTS, 35),
    not_ported("template-ref", SCRIPTS, SCRIPTS, 34),
    not_ported("scoped-handler", SCRIPTS, PAGES, 42),
    not_ported("dom-binding", SCRIPTS, PAGES, 43),
    not_ported("job-event", SCRIPTS, SCRIPTS, 33),
    not_ported("lwc-template", SCRIPTS, &[Language::Javascript, Language::Typescript, Language::Html], 58),
    not_ported("mediatr", &[Language::Csharp], &[Language::Csharp], 10),
    not_ported("assembly-scan", &[Language::Csharp], &[Language::Csharp], 11),
    not_ported("hangfire-trigger", &[Language::Csharp], &[Language::Csharp], 12),
    not_ported("dotnet-ui", &[Language::Csharp], &[Language::Csharp, Language::Vb, Language::Xaml, Language::Blazor], 20),
    not_ported("pytest-fixture", &[Language::Python], &[Language::Python], 60),
    not_ported("aiosql", &[Language::Python], &[Language::Python, Language::Sql], 56),
    not_ported("django-template-url", &[Language::Python], &[Language::Python, Language::Html], 58),
    not_ported("django-command", &[Language::Python], &[Language::Python], 59),
    not_ported("drf-action", &[Language::Python], &[Language::Python], 61),
    not_ported("drf-serializer", &[Language::Python], &[Language::Python], 62),
    not_ported("android-manifest", JAVA_KOTLIN, &[Language::Springxml, Language::Java, Language::Kotlin], 12),
    not_ported("aop-advice", JAVA_KOTLIN, JAVA_KOTLIN, 13),
    not_ported("dfm-ui", &[Language::Pascal], &[Language::Pascal, Language::Dfm], 20),
    not_ported("codeigniter-view", &[Language::Php], &[Language::Php], 56),
    not_ported("laravel-events", &[Language::Php], &[Language::Php], 12),
    not_ported("laravel-view", &[Language::Php], &[Language::Php], 57),
    not_ported("livewire-view", &[Language::Php], &[Language::Php], 58),
    not_ported("af-dispatch", &[Language::Rust], &[Language::Rust, Language::Dart], 45),
    not_ported("rails-view", &[Language::Ruby], &[Language::Ruby], 56),
    not_ported("ruby-node-renderer", &[Language::Ruby], &[Language::Ruby], 58),
    not_ported(
        "sql-routine",
        &[Language::Sql],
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
    ),
    not_ported("drift-query", &[Language::Dart], &[Language::Dart, Language::Sql], 57),
    not_ported("phoenix-event", &[Language::Elixir], &[Language::Elixir, Language::Heex], 41),
    not_ported("rails-view", &[Language::Erb], &[Language::Erb, Language::Ruby], 40),
    not_ported("razor-target", &[Language::Razor], &[Language::Razor, Language::Csharp], 42),
    not_ported("qml-cpp", &[Language::Qml], &[Language::Qml, Language::Cpp, Language::C, Language::Objc], 40),
    not_ported("webflow", &[Language::Springxml], &[Language::Springxml, Language::Jsp, Language::Java], 50),
    not_ported("mybatis", &[Language::Springxml], &[Language::Springxml, Language::Java, Language::Kotlin], 55),
    not_ported("s4-generic", &[Language::R], &[Language::R], 60),
    not_ported("sf-markup", &[Language::Sfmarkup], &[Language::Sfmarkup, Language::Javascript, Language::Apex], 59),
];

/// `of`: whose plugins have it. `languages`: whose files it sees.
const fn not_ported(id: &'static str, of: &'static [Language], languages: &'static [Language], priority: i32) -> Resolver {
    Resolver { id, of, languages, priority, resolve: None }
}
