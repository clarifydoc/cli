//! What the plugin of JavaScript and TypeScript gives the linker.

mod imports;

use link_api::{CallHooks, Hook, Hooks, PackageRules, Resolver};
use model::{Language, PackageEcosystem};

pub static JAVASCRIPT: Hooks = Hooks {
    standard_import: Hook::There(imports::standard_import),
    imported_file: Hook::There(imports::imported_file),
    foreign_import_target: Hook::There(imports::foreign_import_target),
    collection_element_of: Hook::NotPorted,
    tuple_elements_of: Hook::NotPorted,
    record_choice: Hook::NotPorted,
    keep_uncalled_routes: Hook::NotPorted,
    calls: Some(&CallHooks::NONE),
    resolvers: RESOLVERS,
    ..Hooks::NONE
};

pub static TYPESCRIPT: Hooks =
    Hooks { packages: &[PackageRules { ecosystem: PackageEcosystem::Npm, import_key: Hook::NotPorted, package_key: Hook::Absent }], ..JAVASCRIPT };

const SCRIPTS: &[Language] = &[Language::Typescript, Language::Javascript];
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

/// The two languages have the same ones, so each runs once.
static RESOLVERS: &[&Resolver] = &[
    &Resolver::not_ported("component-emit", SCRIPTS, 30),
    &Resolver::not_ported("vuex-action", SCRIPTS, 31),
    &Resolver::not_ported("vuex-state-watch", SCRIPTS, 32),
    &Resolver::not_ported("prop-callback", SCRIPTS, 32),
    &Resolver::not_ported("renders", SCRIPTS, 31),
    &Resolver::not_ported("renders-open", SCRIPTS, 31),
    &Resolver::not_ported("provide-inject", SCRIPTS, 33),
    &Resolver::not_ported("prop-flow", SCRIPTS, 34),
    &Resolver::not_ported("store-watch", SCRIPTS, 35),
    &Resolver::not_ported("provide-inject-typed", SCRIPTS, 35),
    &Resolver::not_ported("param-type", SCRIPTS, 36),
    &Resolver::not_ported("slot-scope", SCRIPTS, 34),
    &Resolver::not_ported("loop-item-callback", SCRIPTS, 35),
    &Resolver::not_ported("event-bus", SCRIPTS, 34),
    &Resolver::not_ported("contract-call", &[Language::Typescript, Language::Javascript, Language::Solidity], 36),
    &Resolver::not_ported("subject", SCRIPTS, 35),
    &Resolver::not_ported("template-ref", SCRIPTS, 34),
    &Resolver::not_ported("scoped-handler", PAGES, 42),
    &Resolver::not_ported("dom-binding", PAGES, 43),
    &Resolver::not_ported("job-event", SCRIPTS, 33),
    &Resolver::not_ported("lwc-template", &[Language::Javascript, Language::Typescript, Language::Html], 58),
];
