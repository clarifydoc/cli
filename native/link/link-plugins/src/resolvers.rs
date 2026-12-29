//! The dispatch resolvers of all plugins, in the one order that the linker runs equal priorities in: a resolver stands
//! where the first language that has it stands in the plugin registry. The plugin table does not list them.

use link_shared::dispatch::{Owner, Resolver};
use model::Language;

const JAVASCRIPT: Owner = Owner::alone(&[Language::Typescript, Language::Javascript]);
const CSHARP: Owner = Owner { of: &[Language::Csharp], loaded_with: &[Language::Csharp, Language::Vb, Language::Xaml] };
const PYTHON: Owner = Owner::alone(&[Language::Python]);
const JAVA_KOTLIN: Owner = Owner::alone(&[Language::Java, Language::Kotlin]);
/// The forms of Delphi load its plugin too.
const PASCAL: Owner = Owner { of: &[Language::Pascal], loaded_with: &[Language::Pascal, Language::Dfm] };
const PHP: Owner = Owner::alone(&[Language::Php]);
const RUST: Owner = Owner::alone(&[Language::Rust]);
const RUBY: Owner = Owner::alone(&[Language::Ruby]);
const SQL: Owner = Owner::alone(&[Language::Sql]);
const DART: Owner = Owner::alone(&[Language::Dart]);
const ELIXIR: Owner = Owner::alone(&[Language::Elixir]);
const ERB: Owner = Owner::alone(&[Language::Erb]);
/// One plugin has all template languages, and Razor alone the resolver.
const RAZOR: Owner = Owner {
    of: &[Language::Razor],
    loaded_with: &[Language::Handlebars, Language::Liquid, Language::Velocity, Language::Razor, Language::Gotemplate, Language::Freemarker, Language::Ejs],
};
/// A program of Qt is written in C++.
const QML: Owner = Owner { of: &[Language::Qml], loaded_with: &[Language::C, Language::Cpp, Language::Objc, Language::Qml] };
const SPRINGXML: Owner = Owner { of: &[Language::Springxml], loaded_with: &[Language::Java, Language::Jsp, Language::Springxml] };
const R: Owner = Owner::alone(&[Language::R]);
const SFMARKUP: Owner = Owner::alone(&[Language::Sfmarkup]);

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
    Resolver::new("component-emit", JAVASCRIPT, JAVASCRIPT.of, 30, link_javascript::dispatch::tags::component_emit::resolve),
    Resolver::new("vuex-action", JAVASCRIPT, JAVASCRIPT.of, 31, link_javascript::dispatch::stores::vuex_action::resolve),
    Resolver::new("vuex-state-watch", JAVASCRIPT, JAVASCRIPT.of, 32, link_javascript::dispatch::stores::vuex_state_watch::resolve),
    Resolver::new("prop-callback", JAVASCRIPT, JAVASCRIPT.of, 32, link_javascript::dispatch::tags::prop_callback::resolve),
    Resolver::new("renders", JAVASCRIPT, JAVASCRIPT.of, 31, link_javascript::dispatch::tags::renders::resolve),
    Resolver::new("renders-open", JAVASCRIPT, JAVASCRIPT.of, 31, link_javascript::dispatch::tags::renders::resolve_open),
    Resolver::new("provide-inject", JAVASCRIPT, JAVASCRIPT.of, 33, link_javascript::dispatch::tags::provide_inject::resolve),
    Resolver::new("prop-flow", JAVASCRIPT, JAVASCRIPT.of, 34, link_javascript::dispatch::flows::prop_flow::resolve),
    Resolver::new("store-watch", JAVASCRIPT, JAVASCRIPT.of, 35, link_javascript::dispatch::flows::store_watch::resolve),
    Resolver::new("provide-inject-typed", JAVASCRIPT, JAVASCRIPT.of, 35, link_javascript::dispatch::flows::provide_inject_typed::resolve),
    Resolver::new("param-type", JAVASCRIPT, JAVASCRIPT.of, 36, link_javascript::dispatch::flows::param_type::resolve),
    Resolver::new("slot-scope", JAVASCRIPT, JAVASCRIPT.of, 34, link_javascript::dispatch::tags::slot_scope::resolve),
    Resolver::new("loop-item-callback", JAVASCRIPT, JAVASCRIPT.of, 35, link_javascript::dispatch::tags::loop_item_callback::resolve),
    Resolver::new("event-bus", JAVASCRIPT, JAVASCRIPT.of, 34, link_javascript::dispatch::flows::event_bus::resolve),
    Resolver::new(
        "contract-call",
        JAVASCRIPT,
        &[Language::Typescript, Language::Javascript, Language::Solidity],
        36,
        link_javascript::dispatch::flows::contract_call::resolve,
    ),
    Resolver::new("subject", JAVASCRIPT, JAVASCRIPT.of, 35, link_javascript::dispatch::flows::subject::resolve),
    Resolver::new("template-ref", JAVASCRIPT, JAVASCRIPT.of, 34, link_javascript::dispatch::flows::template_ref::resolve),
    Resolver::new("scoped-handler", JAVASCRIPT, PAGES, 42, link_javascript::dispatch::stores::scoped_handler::resolve),
    Resolver::new("dom-binding", JAVASCRIPT, PAGES, 43, link_javascript::dispatch::stores::dom_binding::resolve),
    Resolver::new("job-event", JAVASCRIPT, JAVASCRIPT.of, 33, link_javascript::dispatch::flows::job_event::resolve),
    Resolver::new(
        "lwc-template",
        JAVASCRIPT,
        &[Language::Javascript, Language::Typescript, Language::Html],
        58,
        link_javascript::dispatch::stores::lwc_template::resolve,
    ),
    Resolver::new("mediatr", CSHARP, CSHARP.of, 10, link_csharp::dispatch::mediatr::resolve),
    Resolver::new("assembly-scan", CSHARP, CSHARP.of, 11, link_csharp::dispatch::assembly_scan::resolve),
    Resolver::new("hangfire-trigger", CSHARP, CSHARP.of, 12, link_csharp::dispatch::hangfire_trigger::resolve),
    Resolver::new("dotnet-ui", CSHARP, &[Language::Csharp, Language::Vb, Language::Xaml, Language::Blazor], 20, link_csharp::dispatch::dotnet_ui::resolve),
    Resolver::new("pytest-fixture", PYTHON, PYTHON.of, 60, link_python::dispatch::pytest_fixture::resolve),
    Resolver::new("aiosql", PYTHON, &[Language::Python, Language::Sql], 56, link_python::dispatch::aiosql::resolve),
    Resolver::new("django-template-url", PYTHON, &[Language::Python, Language::Html], 58, link_python::dispatch::django_template_url::resolve),
    Resolver::new("django-command", PYTHON, PYTHON.of, 59, link_python::dispatch::django_command::resolve),
    Resolver::new("drf-action", PYTHON, PYTHON.of, 61, link_python::dispatch::drf_action::resolve),
    Resolver::new("drf-serializer", PYTHON, PYTHON.of, 62, link_python::dispatch::drf_serializer::resolve),
    Resolver::new(
        "android-manifest",
        JAVA_KOTLIN,
        &[Language::Springxml, Language::Java, Language::Kotlin],
        12,
        link_java_kotlin::dispatch::android_manifest::resolve,
    ),
    Resolver::new("aop-advice", JAVA_KOTLIN, JAVA_KOTLIN.of, 13, link_java_kotlin::dispatch::aop_advice::resolve),
    Resolver::new("dfm-ui", PASCAL, &[Language::Pascal, Language::Dfm], 20, link_pascal::dispatch::dfm_ui::resolve),
    Resolver::new("codeigniter-view", PHP, PHP.of, 56, link_php::dispatch::codeigniter_view::resolve),
    Resolver::new("laravel-events", PHP, PHP.of, 12, link_php::dispatch::laravel_events::resolve),
    Resolver::new("laravel-view", PHP, PHP.of, 57, link_php::dispatch::laravel_view::resolve),
    Resolver::new("livewire-view", PHP, PHP.of, 58, link_php::dispatch::livewire_view::resolve),
    Resolver::new("af-dispatch", RUST, &[Language::Rust, Language::Dart], 45, link_rust::dispatch::af_dispatch::resolve),
    Resolver::new("rails-view", RUBY, RUBY.of, 56, link_ruby::dispatch::rails_view::resolve),
    Resolver::new("ruby-node-renderer", RUBY, RUBY.of, 58, link_ruby::dispatch::node_renderer::resolve),
    Resolver::new(
        "sql-routine",
        SQL,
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
    Resolver::new("drift-query", DART, &[Language::Dart, Language::Sql], 57, link_dart::dispatch::drift_query::resolve),
    Resolver::new("phoenix-event", ELIXIR, &[Language::Elixir, Language::Heex], 41, link_elixir::dispatch::phoenix_event::resolve),
    Resolver::new("rails-view", ERB, &[Language::Erb, Language::Ruby], 40, link_erb::dispatch::rails_view::resolve),
    Resolver::new("razor-target", RAZOR, &[Language::Razor, Language::Csharp], 42, link_templates::dispatch::razor_target::resolve),
    Resolver::new("qml-cpp", QML, &[Language::Qml, Language::Cpp, Language::C, Language::Objc], 40, link_qml::dispatch::qml_cpp::resolve),
    Resolver::new("webflow", SPRINGXML, &[Language::Springxml, Language::Jsp, Language::Java], 50, link_springxml::dispatch::webflow::resolve),
    Resolver::new("mybatis", SPRINGXML, &[Language::Springxml, Language::Java, Language::Kotlin], 55, link_springxml::dispatch::mybatis::resolve),
    Resolver::new("s4-generic", R, R.of, 60, link_r::dispatch::s4_generic::resolve),
    Resolver::new("sf-markup", SFMARKUP, &[Language::Sfmarkup, Language::Javascript, Language::Apex], 59, link_sfmarkup::dispatch::sf_markup::resolve),
];
