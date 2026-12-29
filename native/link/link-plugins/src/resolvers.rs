//! The dispatch resolvers of all plugins, in the one order that the linker runs equal priorities in: a resolver stands
//! where the first language that has it stands in the plugin registry. The plugin table does not list them.

use link_shared::dispatch::Resolver;
use model::Language;

const SCRIPTS: &[Language] = &[Language::Typescript, Language::Javascript];
const JAVA_KOTLIN: &[Language] = &[Language::Java, Language::Kotlin];
/// The languages that load the plugin of C#.
const DOTNET: &[Language] = &[Language::Csharp, Language::Vb, Language::Xaml];
/// Those that load the plugin of Delphi, which its forms do too.
const PASCAL: &[Language] = &[Language::Pascal, Language::Dfm];
/// Those that load the plugin of QML: a program of Qt is written in C++.
const QML: &[Language] = &[Language::C, Language::Cpp, Language::Objc, Language::Qml];
/// Those that load the plugin of Spring's files.
const SPRING: &[Language] = &[Language::Java, Language::Jsp, Language::Springxml];
/// Those of the one plugin of the template languages.
const TEMPLATES: &[Language] =
    &[Language::Handlebars, Language::Liquid, Language::Velocity, Language::Razor, Language::Gotemplate, Language::Freemarker, Language::Ejs];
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
    Resolver::new("component-emit", [SCRIPTS, SCRIPTS], SCRIPTS, 30, link_javascript::dispatch::tags::component_emit::resolve),
    Resolver::new("vuex-action", [SCRIPTS, SCRIPTS], SCRIPTS, 31, link_javascript::dispatch::stores::vuex_action::resolve),
    Resolver::new("vuex-state-watch", [SCRIPTS, SCRIPTS], SCRIPTS, 32, link_javascript::dispatch::stores::vuex_state_watch::resolve),
    Resolver::new("prop-callback", [SCRIPTS, SCRIPTS], SCRIPTS, 32, link_javascript::dispatch::tags::prop_callback::resolve),
    Resolver::new("renders", [SCRIPTS, SCRIPTS], SCRIPTS, 31, link_javascript::dispatch::tags::renders::resolve),
    Resolver::new("renders-open", [SCRIPTS, SCRIPTS], SCRIPTS, 31, link_javascript::dispatch::tags::renders::resolve_open),
    Resolver::new("provide-inject", [SCRIPTS, SCRIPTS], SCRIPTS, 33, link_javascript::dispatch::tags::provide_inject::resolve),
    Resolver::new("prop-flow", [SCRIPTS, SCRIPTS], SCRIPTS, 34, link_javascript::dispatch::flows::prop_flow::resolve),
    Resolver::new("store-watch", [SCRIPTS, SCRIPTS], SCRIPTS, 35, link_javascript::dispatch::flows::store_watch::resolve),
    Resolver::new("provide-inject-typed", [SCRIPTS, SCRIPTS], SCRIPTS, 35, link_javascript::dispatch::flows::provide_inject_typed::resolve),
    Resolver::new("param-type", [SCRIPTS, SCRIPTS], SCRIPTS, 36, link_javascript::dispatch::flows::param_type::resolve),
    Resolver::new("slot-scope", [SCRIPTS, SCRIPTS], SCRIPTS, 34, link_javascript::dispatch::tags::slot_scope::resolve),
    Resolver::new("loop-item-callback", [SCRIPTS, SCRIPTS], SCRIPTS, 35, link_javascript::dispatch::tags::loop_item_callback::resolve),
    Resolver::new("event-bus", [SCRIPTS, SCRIPTS], SCRIPTS, 34, link_javascript::dispatch::flows::event_bus::resolve),
    Resolver::new(
        "contract-call",
        [SCRIPTS, SCRIPTS],
        &[Language::Typescript, Language::Javascript, Language::Solidity],
        36,
        link_javascript::dispatch::flows::contract_call::resolve,
    ),
    Resolver::new("subject", [SCRIPTS, SCRIPTS], SCRIPTS, 35, link_javascript::dispatch::flows::subject::resolve),
    Resolver::new("template-ref", [SCRIPTS, SCRIPTS], SCRIPTS, 34, link_javascript::dispatch::flows::template_ref::resolve),
    Resolver::new("scoped-handler", [SCRIPTS, SCRIPTS], PAGES, 42, link_javascript::dispatch::stores::scoped_handler::resolve),
    Resolver::new("dom-binding", [SCRIPTS, SCRIPTS], PAGES, 43, link_javascript::dispatch::stores::dom_binding::resolve),
    Resolver::new("job-event", [SCRIPTS, SCRIPTS], SCRIPTS, 33, link_javascript::dispatch::flows::job_event::resolve),
    Resolver::new(
        "lwc-template",
        [SCRIPTS, SCRIPTS],
        &[Language::Javascript, Language::Typescript, Language::Html],
        58,
        link_javascript::dispatch::stores::lwc_template::resolve,
    ),
    Resolver::new("mediatr", [&[Language::Csharp], DOTNET], &[Language::Csharp], 10, link_csharp::dispatch::mediatr::resolve),
    Resolver::new("assembly-scan", [&[Language::Csharp], DOTNET], &[Language::Csharp], 11, link_csharp::dispatch::assembly_scan::resolve),
    Resolver::new("hangfire-trigger", [&[Language::Csharp], DOTNET], &[Language::Csharp], 12, link_csharp::dispatch::hangfire_trigger::resolve),
    Resolver::new(
        "dotnet-ui",
        [&[Language::Csharp], DOTNET],
        &[Language::Csharp, Language::Vb, Language::Xaml, Language::Blazor],
        20,
        link_csharp::dispatch::dotnet_ui::resolve,
    ),
    Resolver::new("pytest-fixture", [&[Language::Python], &[Language::Python]], &[Language::Python], 60, link_python::dispatch::pytest_fixture::resolve),
    Resolver::new("aiosql", [&[Language::Python], &[Language::Python]], &[Language::Python, Language::Sql], 56, link_python::dispatch::aiosql::resolve),
    Resolver::new(
        "django-template-url",
        [&[Language::Python], &[Language::Python]],
        &[Language::Python, Language::Html],
        58,
        link_python::dispatch::django_template_url::resolve,
    ),
    Resolver::new("django-command", [&[Language::Python], &[Language::Python]], &[Language::Python], 59, link_python::dispatch::django_command::resolve),
    Resolver::new("drf-action", [&[Language::Python], &[Language::Python]], &[Language::Python], 61, link_python::dispatch::drf_action::resolve),
    Resolver::new("drf-serializer", [&[Language::Python], &[Language::Python]], &[Language::Python], 62, link_python::dispatch::drf_serializer::resolve),
    Resolver::new(
        "android-manifest",
        [JAVA_KOTLIN, JAVA_KOTLIN],
        &[Language::Springxml, Language::Java, Language::Kotlin],
        12,
        link_java_kotlin::dispatch::android_manifest::resolve,
    ),
    Resolver::new("aop-advice", [JAVA_KOTLIN, JAVA_KOTLIN], JAVA_KOTLIN, 13, link_java_kotlin::dispatch::aop_advice::resolve),
    Resolver::new("dfm-ui", [&[Language::Pascal], PASCAL], &[Language::Pascal, Language::Dfm], 20, link_pascal::dispatch::dfm_ui::resolve),
    Resolver::new("codeigniter-view", [&[Language::Php], &[Language::Php]], &[Language::Php], 56, link_php::dispatch::codeigniter_view::resolve),
    Resolver::new("laravel-events", [&[Language::Php], &[Language::Php]], &[Language::Php], 12, link_php::dispatch::laravel_events::resolve),
    Resolver::new("laravel-view", [&[Language::Php], &[Language::Php]], &[Language::Php], 57, link_php::dispatch::laravel_view::resolve),
    Resolver::new("livewire-view", [&[Language::Php], &[Language::Php]], &[Language::Php], 58, link_php::dispatch::livewire_view::resolve),
    Resolver::new("af-dispatch", [&[Language::Rust], &[Language::Rust]], &[Language::Rust, Language::Dart], 45, link_rust::dispatch::af_dispatch::resolve),
    Resolver::new("rails-view", [&[Language::Ruby], &[Language::Ruby]], &[Language::Ruby], 56, link_ruby::dispatch::rails_view::resolve),
    Resolver::new("ruby-node-renderer", [&[Language::Ruby], &[Language::Ruby]], &[Language::Ruby], 58, link_ruby::dispatch::node_renderer::resolve),
    Resolver::new(
        "sql-routine",
        [&[Language::Sql], &[Language::Sql]],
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
        link_sql::dispatch::routine::resolve,
    ),
    Resolver::new("drift-query", [&[Language::Dart], &[Language::Dart]], &[Language::Dart, Language::Sql], 57, link_dart::dispatch::drift_query::resolve),
    Resolver::new(
        "phoenix-event",
        [&[Language::Elixir], &[Language::Elixir]],
        &[Language::Elixir, Language::Heex],
        41,
        link_elixir::dispatch::phoenix_event::resolve,
    ),
    Resolver::new("rails-view", [&[Language::Erb], &[Language::Erb]], &[Language::Erb, Language::Ruby], 40, link_erb::dispatch::rails_view::resolve),
    Resolver::new("razor-target", [&[Language::Razor], TEMPLATES], &[Language::Razor, Language::Csharp], 42, link_templates::dispatch::razor_target::resolve),
    Resolver::new("qml-cpp", [&[Language::Qml], QML], &[Language::Qml, Language::Cpp, Language::C, Language::Objc], 40, link_qml::dispatch::qml_cpp::resolve),
    Resolver::new(
        "webflow",
        [&[Language::Springxml], SPRING],
        &[Language::Springxml, Language::Jsp, Language::Java],
        50,
        link_springxml::dispatch::webflow::resolve,
    ),
    Resolver::new(
        "mybatis",
        [&[Language::Springxml], SPRING],
        &[Language::Springxml, Language::Java, Language::Kotlin],
        55,
        link_springxml::dispatch::mybatis::resolve,
    ),
    Resolver::new("s4-generic", [&[Language::R], &[Language::R]], &[Language::R], 60, link_r::dispatch::s4_generic::resolve),
    Resolver::new(
        "sf-markup",
        [&[Language::Sfmarkup], &[Language::Sfmarkup]],
        &[Language::Sfmarkup, Language::Javascript, Language::Apex],
        59,
        link_sfmarkup::dispatch::sf_markup::resolve,
    ),
];
